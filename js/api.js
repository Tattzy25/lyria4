/* Lyria 4 Playground — Gemini API client.
 * Classic script. Exposes window.L4.api.
 *
 * - Sends generateContent requests with no API key at all. The app runs inside AI Studio, which adds the key the
 *   person chose in its key picker to each request on the way out, so the key never reaches this page.
 * - Streams with SSE so the song plan can show while the audio is still being made, and falls back to a
 *   single response if the model doesn't stream.
 * - Keeps every model part unmodified (including thoughtSignature) so an edit can pass the song back.
 * - Turns HTTP and safety failures into short messages a person can act on.
 */
(function () {
  const L4 = (window.L4 = window.L4 || {});

  const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
  const DEFAULT_MODEL = 'lyria-4';
  const MODEL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;

  const cfg = { baseUrl: DEFAULT_BASE_URL, model: DEFAULT_MODEL };

  function configure(o) {
    if (o && typeof o.model === 'string') cfg.model = cleanModel(o.model);
  }

  /** Accepts "lyria-x" or "models/lyria-x" and rejects anything that could change the request path. */
  function cleanModel(model) {
    const id = String(model || '').trim().replace(/^models\//, '');
    if (!MODEL_ID_RE.test(id)) throw new ApiError({ kind: 'bad_model', message: "That model ID doesn't look right." });
    return id;
  }

  function modelUrl(method) {
    return DEFAULT_BASE_URL + '/models/' + encodeURIComponent(cfg.model) + (method ? ':' + method : '');
  }

  // ------------------------------------------------------------------ errors
  class ApiError extends Error {
    constructor(o) { super(o.message || 'Request failed'); Object.assign(this, o); this.name = 'ApiError'; }
  }

  // Failures that choosing a different key can fix.
  const KEY_PROBLEMS = new Set(['no_key', 'invalid_key', 'no_access', 'not_found']);

  const FRIENDLY = {
    no_key: 'Choose an API key to make songs.',
    invalid_key: "That API key didn't work. Choose another one.",
    no_access: "This API key can't use this model yet. Choose another key, or ask for early access.",
    not_found: "This API key can't find this model. Choose another key, or check the model ID in run settings.",
    quota: "You've reached this key's limit for now. Try again in a little while.",
    unavailable: 'The model is busy. Try again in a moment.',
    server: 'Something went wrong on the server. Try again.',
    network: "Couldn't reach the Gemini API. Check your connection.",
  };

  function classify(status, json, textFallback) {
    const err = (Array.isArray(json) ? json[0] && json[0].error : json && json.error) || {};
    const detail = String(err.message || textFallback || '').slice(0, 400);
    const details = Array.isArray(err.details) ? err.details : [];
    const info = details.find((d) => String(d['@type'] || '').includes('ErrorInfo')) || {};
    const reason = info.reason || '';
    let kind = 'unknown';
    if (/PROXY_GENERATION_DISABLED|unregistered callers|API key is missing|API_KEY_SERVICE_BLOCKED/i.test(detail + reason)) kind = 'no_key';
    else if (reason === 'API_KEY_INVALID' || /API key not valid|API key expired/i.test(detail) || status === 401) kind = 'invalid_key';
    else if (status === 400) kind = 'bad_request';
    else if (status === 403) kind = 'no_access';
    else if (status === 404) kind = 'not_found';
    else if (status === 429) kind = 'quota';
    else if (status === 503) kind = 'unavailable';
    else if (status >= 500) kind = 'server';
    return new ApiError({ kind, status, detail, keyProblem: KEY_PROBLEMS.has(kind),
      message: FRIENDLY[kind] || detail || 'The request failed (' + status + ').' });
  }
  function networkError() { return new ApiError({ kind: 'network', status: 0, message: FRIENDLY.network }); }
  function abortError() { return new ApiError({ kind: 'aborted', status: 0, message: 'Stopped' }); }

  async function readError(res) {
    let text = ''; let json = null;
    try { text = await res.text(); json = JSON.parse(text); } catch (e) { /* not JSON */ }
    return classify(res.status, json, text);
  }

  // ------------------------------------------------------------------ request building
  /**
   * @param {object} o
   *   prompt: string                       this turn's text
   *   reference: { mime, b64 } | null      one audio reference for this turn
   *   previous: { userText, parts } | null the song being edited: the prompt that made it, and the model's
   *                                        parts exactly as returned (song plan, audio and its signature)
   *   format: 'mp3' | 'wav'                audio encoding. MP3 is the model's default, so only WAV is sent.
   */
  function buildBody(o) {
    const contents = [];
    if (o.previous) {
      contents.push({ role: 'user', parts: [{ text: o.previous.userText }] });
      contents.push({ role: 'model', parts: o.previous.parts });
    }
    const parts = [];
    if (o.reference) parts.push({ inlineData: { mimeType: o.reference.mime, data: o.reference.b64 } });
    parts.push({ text: o.prompt });
    contents.push({ role: 'user', parts });
    const generationConfig = { responseModalities: ['AUDIO', 'TEXT'] };
    if (o.format === 'wav') generationConfig.responseFormat = { audio: { mimeType: 'AUDIO_WAV' } };
    return { contents, generationConfig };
  }

  // ------------------------------------------------------------------ aggregation
  function createAggregator() {
    const agg = { parts: [], text: '', audio: null, usageMetadata: null, modelVersion: '', finishReason: '',
      finishMessage: '', promptFeedback: null };
    function pushPart(p) {
      if (typeof p.text === 'string' && !p.inlineData) {
        if (p.thought) return; // Thought summaries aren't part of the song plan and aren't passed back.
        const last = agg.parts[agg.parts.length - 1];
        if (last && typeof last.text === 'string' && !last.inlineData && !(last.thoughtSignature && p.thoughtSignature)) {
          last.text += p.text;
          if (p.thoughtSignature) last.thoughtSignature = p.thoughtSignature;
        } else {
          agg.parts.push(Object.assign({}, p));
        }
        agg.text += p.text;
        return;
      }
      agg.parts.push(Object.assign({}, p));
      if (p.inlineData && /^audio\//.test(p.inlineData.mimeType || '') && !agg.audio) {
        agg.audio = { mime: p.inlineData.mimeType, b64: p.inlineData.data };
      }
    }
    function push(resp) {
      if (!resp || typeof resp !== 'object') return;
      if (resp.promptFeedback) agg.promptFeedback = resp.promptFeedback;
      if (resp.usageMetadata) agg.usageMetadata = resp.usageMetadata;
      if (resp.modelVersion) agg.modelVersion = resp.modelVersion;
      const c = resp.candidates && resp.candidates[0];
      if (!c) return;
      ((c.content && c.content.parts) || []).forEach(pushPart);
      if (c.finishReason) agg.finishReason = c.finishReason;
      if (c.finishMessage) agg.finishMessage = c.finishMessage;
    }
    return { agg, push };
  }

  const BLOCK_MESSAGES = {
    SAFETY: 'This request was blocked by the safety filters. Try describing the song differently.',
    PROHIBITED_CONTENT: 'This request was blocked by the safety filters. Try describing the song differently.',
    RECITATION: 'The result was too close to existing music. Try a more original description.',
    BLOCKLIST: "This request includes terms that can't be used. Try describing the song differently.",
    OTHER: "The model couldn't make this song. Try describing it differently.",
  };

  /** Throws a readable error when the response finished without a song. */
  function assertSong(agg) {
    if (agg.audio) return;
    const block = agg.promptFeedback && agg.promptFeedback.blockReason;
    const reason = block || (agg.finishReason && agg.finishReason !== 'STOP' ? agg.finishReason : '');
    const pushback = String(agg.text || '').trim();
    if (!reason && pushback) {
      const shortText = pushback.length > 400 ? pushback.slice(0, 397).trimEnd() + '…' : pushback;
      throw new ApiError({ kind: 'pushback', status: 200, message: shortText, detail: agg.finishMessage || '' });
    }
    const message = BLOCK_MESSAGES[reason] || (reason ? BLOCK_MESSAGES.OTHER : "The model didn't return any audio. Try again.");
    throw new ApiError({ kind: 'no_audio', reason, status: 200, message, detail: agg.finishMessage || reason });
  }

  // ------------------------------------------------------------------ transport
  function handleSSEBlock(block, onFrame) {
    const data = block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
    if (!data || data === '[DONE]') return;
    let j;
    try { j = JSON.parse(data); } catch (e) { return; }
    if (j && j.error) throw classify(j.error.code || 500, j);
    onFrame(j);
  }

  /**
   * Settles with `promise`, or rejects as soon as `signal` aborts. Inside AI Studio requests travel through the
   * host page, which doesn't cancel them when asked, so Stop has to stop waiting on this side.
   */
  function untilAborted(promise, signal) {
    if (!signal) return promise;
    if (signal.aborted) return Promise.reject(abortError());
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(abortError());
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        (v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
        (e) => { signal.removeEventListener('abort', onAbort); reject(e); });
    });
  }

  /**
   * Reads a response nobody is waiting on any more to its end and throws the data away. The stream is not
   * cancelled: inside AI Studio the host keeps delivering the rest of the response, and delivering into a
   * cancelled stream raises errors on the page.
   */
  function drain(reader) {
    (async () => {
      try { for (;;) { const { done } = await reader.read(); if (done) break; } } catch (e) { /* the request ended */ }
    })();
  }

  async function post(method, body, signal) {
    try {
      return await untilAborted(fetch(modelUrl(method), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      }), signal);
    } catch (e) {
      if (e instanceof ApiError) throw e;
      if (signal && signal.aborted) throw abortError();
      throw networkError();
    }
  }

  async function streamRequest(body, signal, onFrame) {
    const res = await post('streamGenerateContent?alt=sse', body, signal);
    if (!res.ok) throw await untilAborted(readError(res), signal);
    if (!res.body || !res.body.getReader) {
      (await res.text()).split(/\r?\n\r?\n/).forEach((b) => handleSSEBlock(b, onFrame));
      return;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    try {
      for (;;) {
        const { value, done } = await untilAborted(reader.read(), signal);
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buf.search(/\r?\n\r?\n/)) >= 0) {
          const block = buf.slice(0, idx);
          buf = buf.slice(idx).replace(/^\r?\n\r?\n/, '');
          handleSSEBlock(block, onFrame);
        }
      }
      if (buf.trim()) handleSSEBlock(buf, onFrame);
    } catch (e) {
      drain(reader);
      if (e instanceof ApiError) throw e;
      if (signal && signal.aborted) throw abortError();
      throw networkError();
    }
  }

  async function unaryRequest(body, signal, onFrame) {
    const res = await post('generateContent', body, signal);
    if (!res.ok) throw await untilAborted(readError(res), signal);
    onFrame(await untilAborted(res.json(), signal));
  }

  let streamingUnsupported = false;

  /**
   * Generates a song. Resolves the aggregated response { parts, text, audio:{mime,b64}, usageMetadata, modelVersion,
   * latencyMs }. onUpdate(agg) fires as frames arrive so the song plan can render before the audio lands.
   */
  async function generate(body, opts) {
    const { signal, onUpdate } = opts || {};
    const started = performance.now();
    let current = body;
    let formatFallback = false;
    for (;;) {
      const { agg, push } = createAggregator();
      const onFrame = (resp) => { push(resp); if (onUpdate) onUpdate(agg); };
      try {
        let unary = streamingUnsupported;
        if (!unary) {
          try {
            await streamRequest(current, signal, onFrame);
          } catch (e) {
            // Some models only answer the non-streaming method. Try that once before giving up.
            const methodMissing = e instanceof ApiError && (e.status === 404 || e.status === 400) && agg.parts.length === 0 &&
              /stream|method|not supported|not found for/i.test(e.detail || '');
            if (!methodMissing) throw e;
            unary = true;
          }
        }
        if (unary && !agg.parts.length) {
          await unaryRequest(current, signal, onFrame);
          // Only remember this once the other method has actually worked, so a key without access to the model
          // (which fails both ways) doesn't switch streaming off for the next key.
          streamingUnsupported = true;
        }
      } catch (e) {
        // If this key's API version doesn't take the output format field yet, ask again for the default format.
        const formatRejected = e instanceof ApiError && e.kind === 'bad_request' && current.generationConfig.responseFormat &&
          /response_?format|mime_?type/i.test(e.detail || '');
        if (!formatRejected) throw e;
        const generationConfig = Object.assign({}, current.generationConfig);
        delete generationConfig.responseFormat;
        current = Object.assign({}, current, { generationConfig });
        formatFallback = true;
        continue;
      }
      if (signal && signal.aborted) throw abortError();
      assertSong(agg);
      agg.latencyMs = Math.round(performance.now() - started);
      agg.formatFallback = formatFallback;
      return agg;
    }
  }

  L4.api = { cfg, configure, cleanModel, ApiError, buildBody, generate, DEFAULT_MODEL, DEFAULT_BASE_URL };
})();
