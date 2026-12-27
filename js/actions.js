/* Lyria 4 Playground — edit prompts and song settings.
 * Classic script. Exposes window.L4.actions and window.L4.settings.
 *
 * Lyria 4 takes every edit as a plain prompt sent with the previous song. Each chip in the prompt bar writes one
 * of the prompts below into the prompt box, in full, where it can be read and changed before it is sent.
 */
(function () {
  const L4 = (window.L4 = window.L4 || {});
  const fmt = (s) => L4.plan.formatTime(s);

  const LIST = [
    { id: 'edit', label: 'Edit', icon: 'edit' },
    { id: 'extend', label: 'Extend', icon: 'arrow_range' },
    { id: 'restyle', label: 'Restyle', icon: 'palette' },
    { id: 'lyrics', label: 'Lyrics', icon: 'lyrics' },
    { id: 'translate', label: 'Translate', icon: 'translate' },
    { id: 'stems', label: 'Stems', icon: 'instant_mix', variants: [
      { id: 'isolate', label: 'Isolate a stem' },
      { id: 'remove', label: 'Remove a stem' },
      { id: 'add', label: 'Add a stem' },
      { id: 'swap', label: 'Replace a stem' },
    ] },
  ];

  /** Which edits can be limited to one section or one time range. */
  const SCOPED = new Set(['edit', 'restyle', 'lyrics']);

  /** "the chorus", "0:12 to 0:24" or '' for the whole song. */
  function scopeLabel(scope) {
    if (!scope) return '';
    if (scope.sectionName) return 'the ' + scope.sectionName.toLowerCase();
    return fmt(scope.start) + ' to ' + fmt(scope.end);
  }

  /**
   * Pins a section name to something the model can't relabel. Lyria often divides a song differently when it edits
   * than it did in the first song plan (a "Bridge" can come back as the "Chorus"), so a section name alone can land
   * on the wrong part. The section's first lyric line, or its time range when it has no lyrics, removes the doubt.
   */
  function anchor(scope) {
    if (!scope || !scope.sectionName) return '';
    const line = String(scope.firstLine || '').replace(/["\u201c\u201d]/g, "'").replace(/\s+/g, ' ').trim().slice(0, 80);
    if (line) return ' (the part that starts "' + line + '")';
    if (scope.start !== undefined && scope.end !== undefined && scope.end > scope.start) return ' (' + fmt(scope.start) + ' to ' + fmt(scope.end) + ')';
    return '';
  }

  function sentence(text) {
    const t = String(text || '').trim();
    if (!t) return '';
    return /[.!?…]$/.test(t) ? t : t + '.';
  }

  /**
   * The prompt a chip writes, in three pieces: the full prompt is before + value + after. `value` is the part
   * most worth changing (the style, the language, the stem), so it is the part the prompt box selects.
   * Returns null for a plain "Edit song" of the whole song, which starts from an empty prompt box.
   */
  function template(action, scope, variant) {
    const where = SCOPED.has(action) && scope ? scopeLabel(scope) + anchor(scope) : '';
    switch (action) {
      case 'edit':
        if (!where) return null;
        return { before: 'Only change ' + where + ': ', value: 'make it quieter and more intimate', after: '. Keep the rest of the song unchanged.' };
      case 'extend':
        return { before: 'Extend the song by about ', value: '30 seconds', after: ' at the end. Add a final chorus and a gentle outro. Keep everything before it unchanged.' };
      case 'restyle':
        if (where) return { before: 'Restyle only ' + where + ' as ', value: 'lo-fi hip hop', after: '. Keep the rest of the song unchanged.' };
        return { before: 'Restyle the whole song as ', value: 'lo-fi hip hop', after: '. Keep the lyrics and the melody.' };
      case 'lyrics': {
        const value = 'the ocean at sunset';
        if (scope && scope.sectionName) {
          return { before: 'Rewrite ' + scopeLabel(scope) + ' lyrics' + anchor(scope) + ' so they are about ', value, after: '. Keep the melody and every other section unchanged.' };
        }
        if (where) return { before: 'Rewrite the lyrics from ' + where + ' so they are about ', value, after: '. Keep the melody and the rest of the song unchanged.' };
        return { before: 'Rewrite the lyrics so they are about ', value, after: '. Keep the melody and the arrangement.' };
      }
      case 'translate':
        return { before: 'Translate the lyrics to ', value: 'Spanish', after: ' and sing the whole song in that language. Keep the melody, the voice and the arrangement.' };
      case 'stems':
        if (variant === 'remove') return { before: 'Remove the ', value: 'drums', after: '. Keep everything else unchanged.' };
        if (variant === 'add') return { before: 'Add ', value: 'strings', after: ' to the song. Keep everything else unchanged.' };
        if (variant === 'swap') return { before: 'Replace the ', value: 'bass with a synth bass', after: '. Keep everything else unchanged.' };
        return { before: 'Isolate the ', value: 'vocals', after: ' and return them with nothing else.' };
      default:
        return null;
    }
  }

  /**
   * The value now sitting in a prompt written from `t`, or null once the prompt has been rewritten around it.
   * Anything added after the prompt (an extra sentence) doesn't count as rewriting it.
   */
  function valueIn(t, text) {
    if (!t) return null;
    const s = String(text || '').trim();
    if (!s.startsWith(t.before)) return null;
    const end = s.indexOf(t.after, t.before.length);
    if (end < 0) return null;
    const value = s.slice(t.before.length, end).trim();
    return value || null;
  }

  const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const short = (s) => (s && s.length <= 24 ? s : '');

  /** The short tag a song made by this edit wears, e.g. "Extended" or "Spanish". */
  function tag(action, variant, value) {
    const v = short(value);
    switch (action) {
      case 'edit': return 'Edited';
      case 'extend': return 'Extended';
      case 'restyle': return v ? capital(v) : 'Restyled';
      case 'lyrics': return 'New lyrics';
      case 'translate': return v ? capital(v) : 'Translated';
      case 'stems':
        if (!v || variant === 'swap') return 'Stems';
        if (variant === 'remove') return 'No ' + v;
        if (variant === 'add') return '+ ' + capital(v);
        return capital(v) + ' only';
      default: return '';
    }
  }

  L4.actions = { LIST, SCOPED, template, valueIn, tag, scopeLabel, sentence };

  // ------------------------------------------------------------------ song settings
  const VOCALS = [
    { id: 'auto', label: 'Auto' },
    { id: 'female', label: 'Female vocal', prompt: 'Female lead vocal.' },
    { id: 'male', label: 'Male vocal', prompt: 'Male lead vocal.' },
    { id: 'duet', label: 'Duet', prompt: 'A duet between two singers who trade lines.' },
    { id: 'instrumental', label: 'Instrumental', prompt: 'Instrumental, no vocals.' },
  ];
  const LYRIC_LANGUAGES = ['English', 'Spanish', 'French', 'Portuguese', 'German', 'Italian', 'Japanese', 'Korean', 'Hindi', 'Arabic'];
  const NOTES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
  const KEYS = NOTES.map((n) => n + ' major').concat(NOTES.map((n) => n + ' minor'));
  const LENGTH = { min: 45, max: 300, step: 15, initial: 150 };
  const TEMPO = { min: 40, max: 200, step: 1, initial: 110 };

  function initial() {
    return { length: 'auto', vocals: 'auto', language: 'auto', tempo: 'auto', key: 'auto', format: 'mp3' };
  }

  function isDefault(s) {
    const d = initial();
    return Object.keys(d).every((k) => s[k] === d[k]);
  }

  function lengthWords(secs) {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    const parts = [];
    if (m) parts.push(m + (m === 1 ? ' minute' : ' minutes'));
    if (s) parts.push(s + ' seconds');
    return parts.join(' ');
  }

  /** Sentences appended to a new song's prompt. Lyria reads length, vocals, tempo and key from the prompt. */
  function toPrompt(s) {
    const out = [];
    if (s.length !== 'auto') out.push('About ' + lengthWords(s.length) + ' long.');
    const vocal = VOCALS.find((v) => v.id === s.vocals);
    if (vocal && vocal.prompt) out.push(vocal.prompt);
    if (s.language !== 'auto' && s.vocals !== 'instrumental') out.push('Lyrics in ' + s.language + '.');
    if (s.tempo !== 'auto') out.push(s.tempo + ' BPM.');
    if (s.key !== 'auto') out.push('In ' + s.key.replace('♯', ' sharp').replace('♭', ' flat') + '.');
    return out.join(' ');
  }

  /** Short labels shown under the prompt in the conversation. */
  function toLabels(s) {
    const out = [];
    if (s.length !== 'auto') out.push(fmt(s.length));
    const vocal = VOCALS.find((v) => v.id === s.vocals);
    if (vocal && vocal.id !== 'auto') out.push(vocal.label);
    if (s.language !== 'auto' && s.vocals !== 'instrumental') out.push(s.language);
    if (s.tempo !== 'auto') out.push(s.tempo + ' BPM');
    if (s.key !== 'auto') out.push(s.key);
    return out;
  }

  const FORMATS = [{ id: 'mp3', label: 'MP3' }, { id: 'wav', label: 'WAV' }];

  L4.settings = { VOCALS, LYRIC_LANGUAGES, KEYS, LENGTH, TEMPO, FORMATS, initial, isDefault, toPrompt, toLabels };
})();
