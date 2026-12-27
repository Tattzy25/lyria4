/* Lyria 4 Playground — starters.
 * Classic script. Exposes window.L4.starters.
 *
 * The prompts on the zero state, and the short sample melody used to try audio input.
 */
(function () {
  const L4 = (window.L4 = window.L4 || {});

  const TILES = [
    { id: 'golden', title: 'Golden Hour', label: 'Write a song with lyrics', cover: 'assets/covers/golden_hour_cover.webp',
      prompt: 'Golden Hour: warm indie folk song with female vocals, fingerpicked acoustic guitar, soft brushed drums and harmonies. Verse, chorus, bridge. About 60 seconds.' },
    { id: 'city', title: 'City Lights', label: 'Make a bilingual pop hit', cover: 'assets/covers/city_lights_cover.webp',
      prompt: 'City Lights: a bright bilingual K-pop and English dance-pop song about driving through Seoul at night. Female lead vocal, verses in English, chorus mixing Korean and English, glossy synths, funky slap bass, four-on-the-floor drums. About 60 seconds.' },
  ];

  const PROMPTS = [
    { id: 'duet', icon: 'music_note', label: 'Write a soulful duet with a gospel choir',
      prompt: 'Coming Home: a soulful duet between a male and a female singer who trade lines, backed by a gospel choir. Piano, Hammond organ, handclaps and a warm rhythm section. About 75 seconds.' },
    { id: 'northbound', icon: 'movie', label: 'Score a film scene, beat by beat',
      prompt: 'Northbound: an instrumental cinematic score for a night train crossing snowy mountains. No vocals.\nBPM: 84. Key: D minor.\n[0:00-0:12] Intro: lone felt piano motif with soft room tone.\n[0:12-0:30] Build: low strings and pulsing ostinato join the piano.\n[0:30-0:48] Peak: full orchestra, French horns carry the theme, big timpani hits.\n[0:48-1:00] Outro: strings fall away, the piano motif returns alone.' },
    { id: 'melody', icon: 'graphic_eq', label: 'Turn a hummed melody into a full band', reference: true,
      prompt: 'Turn this melody into a full indie rock band arrangement with drums, bass, electric guitars and a male vocal singing new lyrics about leaving home. Keep the melody recognisable. About 60 seconds.' },
  ];

  const SAMPLE = { src: 'assets/sample-melody.mp3', name: 'Sample melody', mime: 'audio/mpeg' };
  let samplePromise = null;

  /** Loads the sample melody once. Resolves a reference clip ({ name, mime, b64, duration, peaks, url }). */
  function sampleMelody() {
    if (!samplePromise) {
      samplePromise = (async () => {
        const res = await fetch(SAMPLE.src);
        if (!res.ok) throw new Error('sample melody unavailable');
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (L4.audio.sniff(bytes) !== SAMPLE.mime) throw new Error('sample melody unreadable');
        const info = await L4.audio.analyse(bytes, L4.songcard.PEAK_BUCKETS);
        return { name: SAMPLE.name, mime: SAMPLE.mime, b64: L4.audio.bytesToB64(bytes), duration: info.duration, peaks: info.peaks,
          url: SAMPLE.src, builtIn: true };
      })();
      // Let a later attempt retry after a failed load.
      samplePromise.catch(() => { samplePromise = null; });
    }
    return samplePromise;
  }

  L4.starters = { TILES, PROMPTS, sampleMelody };
})();
