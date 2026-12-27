/* Lyria 4 Playground — audio helpers.
 * Classic script. Exposes window.L4.audio.
 *
 * - base64 <-> bytes
 * - waveform peaks straight from PCM WAV bytes (no decode needed), with a Web Audio fallback
 * - WAV encoding, used to turn uploads in other formats and microphone takes into audio/wav
 * - content sniffing so only real WAV or MP3 bytes are ever sent to the API
 */
(function () {
  const L4 = (window.L4 = window.L4 || {});

  const MAX_UPLOAD_BYTES = 30 * 1024 * 1024; // One reference clip. Keeps the request body well under API limits.
  const MAX_REFERENCE_SECONDS = 300;

  function b64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function bytesToB64(bytes) {
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    return btoa(bin);
  }

  function ascii(bytes, start, len) {
    let s = '';
    for (let i = 0; i < len; i++) s += String.fromCharCode(bytes[start + i]);
    return s;
  }

  /** Returns 'audio/wav', 'audio/mpeg' or '' from the file's leading bytes. The file name is never trusted. */
  function sniff(bytes) {
    if (bytes.length < 12) return '';
    if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WAVE') return 'audio/wav';
    if (ascii(bytes, 0, 3) === 'ID3') return 'audio/mpeg';
    if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0 && (bytes[1] & 0x06) !== 0) return 'audio/mpeg';
    return '';
  }

  /** Reads the fmt and data chunks of a PCM WAV. Returns null when the bytes aren't plain PCM. */
  function readWav(bytes) {
    if (sniff(bytes) !== 'audio/wav') return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let pos = 12;
    let fmt = null;
    while (pos + 8 <= bytes.length) {
      const id = ascii(bytes, pos, 4);
      const size = view.getUint32(pos + 4, true);
      const body = pos + 8;
      if (id === 'fmt ') {
        fmt = { format: view.getUint16(body, true), channels: view.getUint16(body + 2, true),
          sampleRate: view.getUint32(body + 4, true), bits: view.getUint16(body + 14, true) };
      } else if (id === 'data') {
        if (!fmt) return null;
        const length = Math.min(size, bytes.length - body);
        return Object.assign({ dataOffset: body, dataLength: length }, fmt);
      }
      pos = body + size + (size % 2);
    }
    return null;
  }

  function wavDuration(bytes) {
    const w = readWav(bytes);
    if (!w || !w.sampleRate || !w.channels || !w.bits) return 0;
    return w.dataLength / (w.sampleRate * w.channels * (w.bits / 8));
  }

  function normalise(peaks) {
    let max = 0;
    for (const p of peaks) if (p > max) max = p;
    if (max <= 0) return peaks.map(() => 0.08);
    // A gentle curve keeps quiet passages visible without flattening the loud ones.
    return peaks.map((p) => Math.round(Math.max(0.06, Math.pow(p / max, 0.75)) * 1000) / 1000);
  }

  /** Peak amplitude per bucket from 16-bit PCM WAV bytes. Returns null for other encodings. */
  function peaksFromWav(bytes, buckets) {
    const w = readWav(bytes);
    if (!w || w.format !== 1 || w.bits !== 16) return null;
    const frameSize = w.channels * 2;
    const frames = Math.floor(w.dataLength / frameSize);
    if (!frames) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset + w.dataOffset, frames * frameSize);
    const peaks = new Array(buckets).fill(0);
    const perBucket = frames / buckets;
    // Sample sparsely: ~400 probes per bucket is plenty for a bar chart and stays fast on 5 minute songs.
    const stride = Math.max(1, Math.floor(perBucket / 400));
    for (let b = 0; b < buckets; b++) {
      const start = Math.floor(b * perBucket);
      const end = Math.min(frames, Math.floor((b + 1) * perBucket));
      let sum = 0; let n = 0;
      for (let f = start; f < end; f += stride) {
        const v = view.getInt16(f * frameSize, true) / 32768;
        sum += v * v; n++;
      }
      peaks[b] = n ? Math.sqrt(sum / n) : 0;
    }
    return normalise(peaks);
  }

  let sharedContext = null;
  function audioContext() {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return null;
    if (!sharedContext) sharedContext = new Ctor();
    return sharedContext;
  }

  function decode(bytes) {
    const ctx = audioContext();
    if (!ctx) return Promise.reject(new Error('Audio decoding is not available in this browser.'));
    const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    return new Promise((resolve, reject) => { ctx.decodeAudioData(copy, resolve, reject); });
  }

  function peaksFromBuffer(buffer, buckets) {
    const data = buffer.getChannelData(0);
    const perBucket = data.length / buckets;
    const stride = Math.max(1, Math.floor(perBucket / 400));
    const peaks = new Array(buckets).fill(0);
    for (let b = 0; b < buckets; b++) {
      const start = Math.floor(b * perBucket);
      const end = Math.min(data.length, Math.floor((b + 1) * perBucket));
      let sum = 0; let n = 0;
      for (let i = start; i < end; i += stride) { sum += data[i] * data[i]; n++; }
      peaks[b] = n ? Math.sqrt(sum / n) : 0;
    }
    return normalise(peaks);
  }

  /** Resolves { peaks, duration } for any audio the browser can play. Never rejects: falls back to a flat line. */
  async function analyse(bytes, buckets) {
    const direct = peaksFromWav(bytes, buckets);
    if (direct) return { peaks: direct, duration: wavDuration(bytes) };
    try {
      const buffer = await decode(bytes);
      return { peaks: peaksFromBuffer(buffer, buckets), duration: buffer.duration };
    } catch (e) {
      return { peaks: new Array(buckets).fill(0.2), duration: 0 };
    }
  }

  /** Encodes an AudioBuffer as 16-bit PCM WAV (mono or stereo). */
  function encodeWav(buffer) {
    const channels = Math.min(2, buffer.numberOfChannels);
    const frames = buffer.length;
    const out = new Uint8Array(44 + frames * channels * 2);
    const view = new DataView(out.buffer);
    const write = (offset, text) => { for (let i = 0; i < text.length; i++) out[offset + i] = text.charCodeAt(i); };
    write(0, 'RIFF'); view.setUint32(4, 36 + frames * channels * 2, true); write(8, 'WAVE');
    write(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true);
    view.setUint32(24, buffer.sampleRate, true); view.setUint32(28, buffer.sampleRate * channels * 2, true);
    view.setUint16(32, channels * 2, true); view.setUint16(34, 16, true);
    write(36, 'data'); view.setUint32(40, frames * channels * 2, true);
    const data = [];
    for (let c = 0; c < channels; c++) data.push(buffer.getChannelData(c));
    let pos = 44;
    for (let i = 0; i < frames; i++) {
      for (let c = 0; c < channels; c++) {
        const s = Math.max(-1, Math.min(1, data[c][i]));
        view.setInt16(pos, s < 0 ? s * 0x8000 : s * 0x7fff, true);
        pos += 2;
      }
    }
    return out;
  }

  /**
   * Turns a picked or recorded file into a reference clip the API accepts.
   * WAV and MP3 pass through untouched; anything else the browser can decode is re-encoded as WAV.
   * Resolves { bytes, mime, duration, peaks } or rejects with a user-facing Error.
   */
  async function prepareReference(blob, buckets) {
    if (blob.size > MAX_UPLOAD_BYTES) throw new Error('That file is over 30 MB. Use a shorter clip.');
    let bytes = new Uint8Array(await blob.arrayBuffer());
    let mime = sniff(bytes);
    if (!mime) {
      let buffer;
      try { buffer = await decode(bytes); } catch (e) { throw new Error("That file isn't audio this browser can read. Use WAV or MP3."); }
      bytes = encodeWav(buffer);
      mime = 'audio/wav';
      if (bytes.length > MAX_UPLOAD_BYTES) throw new Error('That clip is too long once converted. Use a shorter one.');
    }
    const info = await analyse(bytes, buckets);
    if (info.duration > MAX_REFERENCE_SECONDS) throw new Error('Reference clips can be up to 5 minutes long.');
    return { bytes, mime, duration: info.duration, peaks: info.peaks };
  }

  /**
   * True when this page can ask for the microphone: it needs a real origin, a secure context, and, when the page
   * is framed, the frame has to be allowed to use the microphone.
   */
  function canRecord() {
    try {
      if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder &&
        window.isSecureContext && window.origin !== 'null')) return false;
      const policy = document.permissionsPolicy || document.featurePolicy;
      return !policy || typeof policy.allowsFeature !== 'function' || policy.allowsFeature('microphone');
    } catch (e) { return false; }
  }

  /** Starts a microphone take. Resolves { stop(): Promise<Blob>, cancel() }. */
  async function startRecording() {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const recorder = new MediaRecorder(stream);
    const chunks = [];
    recorder.addEventListener('dataavailable', (e) => { if (e.data && e.data.size) chunks.push(e.data); });
    recorder.start();
    const release = () => stream.getTracks().forEach((t) => t.stop());
    return {
      stop: () => new Promise((resolve) => {
        recorder.addEventListener('stop', () => { release(); resolve(new Blob(chunks, { type: recorder.mimeType })); }, { once: true });
        recorder.stop();
      }),
      cancel: () => { try { recorder.stop(); } catch (e) { /* already stopped */ } release(); },
    };
  }

  L4.audio = { b64ToBytes, bytesToB64, sniff, readWav, wavDuration, peaksFromWav, analyse, encodeWav, prepareReference,
    canRecord, startRecording, MAX_REFERENCE_SECONDS };
})();
