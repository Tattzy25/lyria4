/* Lyria 4 Playground — song card.
 * Classic script. Exposes window.L4.SongCard.
 *
 * One card per model turn: play button, waveform, the song's sections, and a single Lyrics dropdown that shows
 * either every lyric or one section's plan. On the latest song, dragging across the waveform picks a time range
 * to edit.
 */
(function () {
  const L4 = (window.L4 = window.L4 || {});
  const { h, icon, clear } = L4.ui;
  const fmt = (s) => L4.plan.formatTime(s);

  const PEAK_BUCKETS = 240;
  const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth'];

  // Section colors come from the AI Studio accent tokens. The same kind of section always gets the same color.
  const COLOR_BY_KIND = [
    [/pre[- ]?chorus|build|rise/i, 'var(--color-v3-accent-7)'],
    [/chorus|hook|drop|refrain/i, 'var(--color-v3-accent-2)'],
    [/verse/i, 'var(--color-v3-accent-5)'],
    [/bridge|middle|breakdown|solo|interlude/i, 'var(--color-v3-accent-1)'],
    [/intro|opening/i, 'var(--color-v3-accent-6)'],
    [/outro|ending|coda|finale/i, 'var(--color-v3-accent-4)'],
  ];
  const COLOR_CYCLE = ['var(--color-v3-accent-5)', 'var(--color-v3-accent-2)', 'var(--color-v3-accent-4)', 'var(--color-v3-accent-1)', 'var(--color-v3-accent-7)', 'var(--color-v3-accent-6)'];

  function colorFor(name, index) {
    for (const [re, color] of COLOR_BY_KIND) if (re.test(name)) return color;
    return COLOR_CYCLE[index % COLOR_CYCLE.length];
  }

  /** "Chorus", or "second verse" when the song has more than one section with that name. */
  function spokenName(sections, index) {
    const name = sections[index].name;
    const same = sections.map((s, i) => (s.name.toLowerCase() === name.toLowerCase() ? i : -1)).filter((i) => i >= 0);
    if (same.length < 2) return name;
    return (ORDINALS[same.indexOf(index)] || 'last') + ' ' + name.toLowerCase();
  }

  function resample(peaks, count) {
    if (!peaks || !peaks.length) return new Array(count).fill(0.2);
    const out = new Array(count);
    for (let i = 0; i < count; i++) {
      const a = Math.floor((i * peaks.length) / count);
      const b = Math.max(a + 1, Math.floor(((i + 1) * peaks.length) / count));
      let max = 0;
      for (let j = a; j < b && j < peaks.length; j++) if (peaks[j] > max) max = peaks[j];
      out[i] = max;
    }
    return out;
  }

  function slug(text) {
    return String(text || 'song').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'song';
  }

  let nowPlaying = null;

  class SongCard {
    /**
     * @param turn  model turn (see app.js)
     * @param hooks { isEditable(turn), getScope(turn), onScope(turn, range|null), onSectionAction(turn, action, section),
     *                onRetry(turn), canChooseKey(), onChooseKey(), isRunning() }
     */
    constructor(turn, hooks) {
      this.turn = turn;
      this.hooks = hooks;
      this.el = h('div', { class: 'song' });
      this.audio = null;
      this.currentTime = 0;
      this.loadedDuration = 0;
      this.isPlaying = false;
      this.lyricsOpen = false;
      this.selected = null; // index of the section shown in the dropdown
      this.barCount = 0;
      this.bars = [];
      this.raf = 0;
      this.drag = null;
      this.tick = null;
      this.resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(() => this.onResize()) : null;
      this.render();
    }

    // ---------------------------------------------------------------- derived
    get song() { return this.turn.song; }
    get duration() { return this.turn.duration || this.loadedDuration || (this.song && this.song.durationSecs) || 0; }
    get editable() { return this.turn.status === 'done' && this.hooks.isEditable(this.turn); }
    /** True when the song is sung, including when an edit only says its lyrics are the same as before. */
    get hasWords() { return !!this.song && (this.song.hasLyrics || this.song.sections.some((s) => s.unchangedLyrics)); }

    sectionViews() {
      const song = this.song;
      if (!song || !song.sections.length) return [];
      const duration = this.duration;
      const timed = song.isTimed && duration > 0;
      return song.sections.map((section, i) => {
        const start = timed ? Math.min(section.startSec, duration) : undefined;
        let end = timed ? (section.endSec !== undefined ? section.endSec : duration) : undefined;
        if (timed) end = Math.max(start, Math.min(end, duration));
        return {
          index: i, section, timed, start, end,
          color: colorFor(section.name, i),
          weight: timed ? Math.max(end - start, duration * 0.02) : 1,
          spoken: spokenName(song.sections, i),
          timeLabel: timed ? fmt(start) + ' – ' + fmt(end) : '',
        };
      });
    }

    metaLine() {
      const song = this.song;
      const parts = [];
      if (this.duration > 0) parts.push(fmt(this.duration));
      if (song && song.bpm) parts.push(song.bpm + ' BPM');
      if (song && song.musicalKey) parts.push(song.musicalKey);
      if (song && (song.isInstrumental || (!this.hasWords && song.sections.length > 0))) parts.push('Instrumental');
      const changed = this.changedRanges();
      if (changed.length) {
        parts.push((changed.every((c) => c.kind === 'GENERATE') ? 'New ' : 'Changed ') +
          changed.slice(0, 2).map((c) => fmt(c.start) + '–' + fmt(c.end)).join(', '));
      }
      return parts.join(' · ');
    }

    /** The parts of the audio an edit made new, clamped to the song. Empty when the whole song changed. */
    changedRanges() {
      const duration = this.duration;
      const list = (this.song && this.song.changes) || [];
      if (!duration || !list.length) return [];
      const ranges = list.map((c) => ({ kind: c.kind, start: Math.min(c.start, duration), end: Math.min(c.end, duration) }))
        .filter((c) => c.end - c.start >= 0.5);
      const total = ranges.reduce((sum, c) => sum + (c.end - c.start), 0);
      return total >= duration * 0.95 ? [] : ranges;
    }

    /** Draws a thin line over the waveform where an edit changed the audio. */
    renderChanges() {
      if (!this.changesEl) return;
      clear(this.changesEl);
      const duration = this.duration;
      this.changedRanges().forEach((c) => {
        this.changesEl.appendChild(h('span', { class: 'changed', style: { left: (c.start / duration) * 100 + '%', width: ((c.end - c.start) / duration) * 100 + '%' } }));
      });
    }

    // ---------------------------------------------------------------- render
    render() {
      const turn = this.turn;
      this.stopTick();
      if (this.resizeObserver) this.resizeObserver.disconnect();
      this.el.classList.toggle('running', turn.status === 'running');
      clear(this.el);
      this.bars = [];
      this.waveEl = null;
      this.changesEl = null;
      if (turn.status === 'running') this.el.appendChild(this.renderPending());
      else if (turn.status === 'error') this.el.appendChild(this.renderError());
      else this.el.appendChild(this.renderSong());
    }

    renderPending() {
      const song = this.song;
      const title = h('span', { class: 'song-title', text: (song && song.title) || 'Composing your song…' });
      const meta = h('span', { class: 'song-meta' });
      const started = this.turn.startedAt || Date.now();
      const update = () => {
        const secs = Math.floor((Date.now() - started) / 1000);
        const base = song && song.title ? 'Composing' : 'Songs with vocals can take a minute or two';
        meta.textContent = secs >= 4 ? base + ' · ' + fmt(secs) : base;
      };
      update();
      this.tick = setInterval(update, 1000);
      const wave = h('div', { class: 'wave pending', 'aria-hidden': 'true' });
      for (let i = 0; i < 64; i++) wave.appendChild(h('span', { class: 'bar', style: { '--i': i } }));
      const card = h('div', { class: 'card', 'aria-live': 'polite' },
        h('div', { class: 'song-head' },
          h('span', { class: 'pending-art', 'aria-hidden': 'true' }, icon('music_note')),
          h('div', { class: 'song-heading' }, h('span', { class: 'song-title-row' }, title), meta)),
        wave);
      // The song plan streams in before the audio, so lyrics can be read while the song is being made.
      if (song && song.sections.length) {
        const views = this.sectionViews();
        card.appendChild(this.renderSections(views, false));
        card.appendChild(this.renderLyrics(views));
      }
      return card;
    }

    renderError() {
      const e = this.turn.error || {};
      const actions = h('div', { class: 'message-actions' });
      // A key that is missing, wrong, or without access to the model is fixed in AI Studio's key picker.
      if (e.keyProblem && this.hooks.canChooseKey()) {
        actions.appendChild(h('button', { class: 'btn sm', type: 'button', onclick: () => this.hooks.onChooseKey() }, icon('key', 'xs'), 'Choose API key'));
      }
      actions.appendChild(h('button', { class: 'btn sm', type: 'button', onclick: () => this.hooks.onRetry(this.turn) }, icon('refresh', 'xs'), 'Try again'));
      return h('div', { class: 'card message error', role: 'alert' },
        icon(e.kind === 'aborted' ? 'stop_circle' : 'error'),
        h('div', { class: 'message-body' },
          h('div', { class: 'message-text', text: e.message || 'Something went wrong.' }),
          e.detail && e.detail !== e.message ? h('div', { class: 'message-sub', text: e.detail }) : null,
          actions));
    }

    renderSong() {
      const turn = this.turn;
      this.ensureAudio();
      const views = this.sectionViews();

      this.playBtn = h('button', { class: 'play', type: 'button', onclick: () => this.togglePlay() }, icon('play_arrow'));
      this.metaEl = h('span', { class: 'song-meta' });
      const head = h('div', { class: 'song-head' },
        this.playBtn,
        h('div', { class: 'song-heading' },
          h('span', { class: 'song-title-row' },
            h('span', { class: 'song-title', text: turn.title || 'Untitled song' }),
            turn.tag ? h('span', { class: 'tag', text: turn.tag }) : null),
          this.metaEl),
        h('button', { class: 'btn-icon', type: 'button', 'aria-label': 'Song details', title: 'Details', 'aria-haspopup': 'dialog', onclick: (e) => this.showDetails(e.currentTarget) }, icon('info')),
        h('button', { class: 'btn-icon', type: 'button', 'aria-label': 'Download', title: 'Download', onclick: () => this.download() }, icon('download')));

      this.waveEl = h('div', {
        class: 'wave', role: 'slider', tabindex: '0', 'aria-label': 'Seek', 'aria-valuemin': '0',
        title: this.editable ? 'Drag to pick a part to edit' : null,
        onpointerdown: (e) => this.onPointerDown(e), onpointermove: (e) => this.onPointerMove(e),
        onpointerup: (e) => this.onPointerUp(e), onpointercancel: () => { this.drag = null; this.renderRange(); },
        onkeydown: (e) => this.onWaveKey(e),
      });
      this.rangeEl = h('div', { class: 'range hidden' });
      this.changesEl = h('div', { class: 'changes', 'aria-hidden': 'true' });
      const waveWrap = h('div', { class: 'wave-wrap' }, this.waveEl, this.rangeEl, this.changesEl);

      const card = h('div', { class: 'card' }, head, waveWrap);
      if (views.length) {
        this.sectionsEl = this.renderSections(views, true);
        card.appendChild(this.sectionsEl);
        this.lyricsEl = this.renderLyrics(views);
        card.appendChild(this.lyricsEl);
      }
      this.views = views;
      this.buildBars(this.barCount || 96);
      this.renderChanges();
      if (this.resizeObserver) this.resizeObserver.observe(this.waveEl);
      this.updateProgress();
      return card;
    }

    renderSections(views, interactive) {
      const timed = views.length > 0 && views[0].timed;
      const row = h('div', { class: 'sections' + (timed ? ' timed' : ''), 'aria-label': 'Song sections' });
      this.sectionEls = views.map((view) => {
        const el = h('button', {
          class: 'section', type: 'button', style: { 'flex-grow': view.weight, '--section-color': view.color },
          'aria-pressed': String(this.selected === view.index), 'aria-label': 'Show song plan for ' + view.section.name,
          onclick: () => this.toggleSection(view.index),
        }, h('span', { class: 'line' }), h('span', { class: 'label', text: view.section.name }));
        if (this.selected === view.index) el.classList.add('selected');
        else if (this.selected !== null) el.classList.add('dimmed');
        return el;
      });
      this.sectionEls.forEach((el) => row.appendChild(el));
      return row;
    }

    renderLyrics(views) {
      const song = this.song;
      const wrap = h('div', { class: 'lyrics' });
      const firstLine = song.sections.reduce((found, s) => found || (s.lines[0] && s.lines[0].text) || '', '');
      const toggle = h('button', { class: 'lyrics-toggle', type: 'button', 'aria-expanded': String(this.lyricsOpen), onclick: () => this.toggleLyrics() },
        h('span', { text: this.hasWords ? 'Lyrics' : 'Song plan' }),
        icon('keyboard_arrow_down', 'sm chev'),
        !this.lyricsOpen && firstLine ? h('span', { class: 'preview', text: firstLine }) : null);
      wrap.appendChild(toggle);
      if (!this.lyricsOpen) return wrap;

      const selected = this.selected !== null ? views[this.selected] : null;
      this.lineEls = [];
      if (selected) {
        wrap.appendChild(this.renderSectionPanel(selected));
        return wrap;
      }
      const body = h('div', { class: 'lyrics-body' });
      views.forEach((view) => {
        const block = h('div', { class: 'lyrics-section', style: { '--section-color': view.color } },
          h('button', { class: 'lyrics-name', type: 'button', 'aria-label': 'Show song plan for ' + view.section.name, onclick: () => this.toggleSection(view.index) },
            h('span', { class: 'dot' }), view.section.name,
            this.sectionTag(view.section)));
        if (view.section.lines.length) view.section.lines.forEach((line) => block.appendChild(this.renderLine(line)));
        else if (view.section.caption) block.appendChild(h('span', { class: 'lyrics-note', text: view.section.caption }));
        body.appendChild(block);
      });
      wrap.appendChild(body);
      return wrap;
    }

    /**
     * The small tag next to a section name. "Unchanged" marks lyrics an edit kept from the song before.
     * "No lyrics" marks a section the model wrote no words for (an intro, an outro, a solo), so it is clear why
     * that section shows only notes about the music.
     */
    sectionTag(section) {
      if (section.unchangedLyrics) return h('span', { class: 'unchanged', text: 'Unchanged' });
      if (!section.lines.length) return h('span', { class: 'unchanged', text: 'No lyrics' });
      return null;
    }

    renderLine(line) {
      const timed = line.startSec !== undefined;
      const el = timed
        ? h('button', { class: 'lyrics-line timed', type: 'button', text: line.text, onclick: () => this.seek(line.startSec, true) })
        : h('span', { class: 'lyrics-line', text: line.text });
      if (timed) this.lineEls.push({ el, line });
      return el;
    }

    renderSectionPanel(view) {
      const s = view.section;
      const panel = h('div', { class: 'section-panel', style: { '--section-color': view.color } },
        h('div', { class: 'section-panel-head' },
          h('span', { class: 'dot' }),
          h('span', { class: 'name', text: s.name }),
          view.timeLabel ? h('span', { class: 'time', text: view.timeLabel }) : null,
          this.sectionTag(s),
          h('span', { class: 'grow' }),
          h('button', { class: 'btn sm borderless', type: 'button', onclick: () => { this.selected = null; this.refreshPlan(); } },
            this.hasWords ? 'All lyrics' : 'Whole song')));
      if (s.caption) panel.appendChild(h('p', { class: 'caption', text: s.caption }));
      if (s.lines.length) {
        const lines = h('div', { class: 'lines' });
        s.lines.forEach((line) => lines.appendChild(this.renderLine(line)));
        panel.appendChild(lines);
      }
      if (this.editable && !this.hooks.isRunning()) {
        const act = (action) => () => this.hooks.onSectionAction(this.turn, action, {
          name: s.name, spoken: view.spoken, index: view.index, start: view.start, end: view.end, color: view.color,
          firstLine: s.lines.length ? s.lines[0].text : '' });
        panel.appendChild(h('div', { class: 'section-actions' },
          h('button', { class: 'chip', type: 'button', onclick: act('edit') }, icon('edit'), 'Edit'),
          s.lines.length ? h('button', { class: 'chip', type: 'button', onclick: act('lyrics') }, icon('lyrics'), 'Rewrite lyrics') : null,
          h('button', { class: 'chip', type: 'button', onclick: act('restyle') }, icon('palette'), 'Restyle')));
      }
      return panel;
    }

    /** Re-renders the sections strip and the dropdown without touching the audio or the waveform. */
    refreshPlan() {
      if (this.turn.status === 'running') { this.render(); return; }
      if (this.turn.status !== 'done' || !this.sectionsEl) return;
      const views = this.sectionViews();
      this.views = views;
      const sections = this.renderSections(views, true);
      this.sectionsEl.replaceWith(sections);
      this.sectionsEl = sections;
      const lyrics = this.renderLyrics(views);
      this.lyricsEl.replaceWith(lyrics);
      this.lyricsEl = lyrics;
      this.paintBars();
      this.updateProgress();
    }

    /** Called when the latest song changes or a run starts or ends, so edit affordances appear and disappear. */
    refreshEditable() {
      if (this.turn.status !== 'done') return;
      if (this.waveEl) {
        if (this.editable) this.waveEl.setAttribute('title', 'Drag to pick a part to edit');
        else this.waveEl.removeAttribute('title');
      }
      this.renderRange();
      if (this.lyricsOpen && this.selected !== null) this.refreshPlan();
    }

    // ---------------------------------------------------------------- waveform
    buildBars(count) {
      if (!this.waveEl || count === this.barCount && this.bars.length) return;
      this.barCount = count;
      const heights = resample(this.turn.peaks, count);
      clear(this.waveEl);
      this.bars = heights.map((v) => {
        const el = h('span', { class: 'bar', style: { height: Math.max(6, Math.round(v * 100)) + '%' } });
        this.waveEl.appendChild(el);
        return el;
      });
      this.paintBars();
    }

    onResize() {
      if (!this.waveEl) return;
      const width = this.waveEl.clientWidth;
      if (!width) return;
      const count = Math.max(40, Math.min(180, Math.floor(width / 5)));
      if (count !== this.barCount) { this.buildBars(count); this.updateProgress(); }
      this.renderRange();
    }

    /** Tints bars with their section color and dims the ones outside the selected section. */
    paintBars() {
      const views = this.views || [];
      const timed = views.length > 0 && views[0].timed;
      const duration = this.duration;
      const selected = this.selected !== null ? views[this.selected] : null;
      this.bars.forEach((el, i) => {
        const t = ((i + 0.5) / this.bars.length) * duration;
        let view = null;
        if (timed) view = views.find((v) => t >= v.start && t < v.end) || null;
        el.classList.toggle('tinted', !!view);
        if (view) el.style.setProperty('--bar-color', view.color); else el.style.removeProperty('--bar-color');
        el.classList.toggle('dimmed', !!(timed && selected && view !== selected));
      });
    }

    renderRange() {
      if (!this.rangeEl) return;
      const live = this.drag && this.drag.selecting ? { start: Math.min(this.drag.t0, this.drag.t1), end: Math.max(this.drag.t0, this.drag.t1) } : null;
      const scope = live || (this.editable ? this.hooks.getScope(this.turn) : null);
      const duration = this.duration;
      if (!scope || scope.start === undefined || !duration) { this.rangeEl.classList.add('hidden'); return; }
      this.rangeEl.classList.remove('hidden');
      this.rangeEl.style.setProperty('left', (scope.start / duration) * 100 + '%');
      this.rangeEl.style.setProperty('width', (Math.max(0, scope.end - scope.start) / duration) * 100 + '%');
    }

    timeAt(clientX) {
      const rect = this.waveEl.getBoundingClientRect();
      const ratio = rect.width ? (clientX - rect.left) / rect.width : 0;
      return Math.max(0, Math.min(1, ratio)) * this.duration;
    }

    onPointerDown(e) {
      if (e.button !== undefined && e.button !== 0) return;
      if (!this.duration) return;
      this.drag = { x0: e.clientX, t0: this.timeAt(e.clientX), t1: this.timeAt(e.clientX), selecting: false, id: e.pointerId };
      try { this.waveEl.setPointerCapture(e.pointerId); } catch (err) { /* capture is best effort */ }
    }

    onPointerMove(e) {
      const d = this.drag;
      if (!d || d.id !== e.pointerId) return;
      if (!d.selecting && this.editable && !this.hooks.isRunning() && Math.abs(e.clientX - d.x0) > 6) d.selecting = true;
      if (!d.selecting) return;
      e.preventDefault();
      d.t1 = this.timeAt(e.clientX);
      this.renderRange();
    }

    onPointerUp(e) {
      const d = this.drag;
      if (!d || d.id !== e.pointerId) return;
      this.drag = null;
      if (d.selecting) {
        const start = Math.round(Math.min(d.t0, d.t1));
        const end = Math.round(Math.max(d.t0, d.t1));
        if (end - start >= 2) this.hooks.onScope(this.turn, { start, end });
        this.renderRange();
        return;
      }
      this.seek(this.timeAt(e.clientX), false);
    }

    onWaveKey(e) {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        this.seek(this.currentTime + (e.key === 'ArrowRight' ? 5 : -5), false);
      } else if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        this.togglePlay();
      } else if (e.key === 'Home') { e.preventDefault(); this.seek(0, false); }
    }

    // ---------------------------------------------------------------- playback
    ensureAudio() {
      if (this.audio || !this.turn.audio) return;
      const audio = new Audio();
      audio.preload = 'metadata';
      audio.src = this.turn.audio.url;
      audio.addEventListener('loadedmetadata', () => {
        if (Number.isFinite(audio.duration) && audio.duration > 0) {
          this.loadedDuration = audio.duration;
          if (!this.turn.duration) { this.views = this.sectionViews(); this.paintBars(); this.renderChanges(); this.updateProgress(); }
        }
      });
      audio.addEventListener('play', () => { this.isPlaying = true; this.loop(); this.updateProgress(); });
      audio.addEventListener('pause', () => { this.isPlaying = false; this.updateProgress(); });
      audio.addEventListener('ended', () => { this.isPlaying = false; this.currentTime = 0; audio.currentTime = 0; this.updateProgress(); });
      audio.addEventListener('timeupdate', () => { if (!this.isPlaying) { this.currentTime = audio.currentTime; this.updateProgress(); } });
      audio.addEventListener('error', () => { this.isPlaying = false; this.updateProgress(); });
      this.audio = audio;
    }

    loop() {
      cancelAnimationFrame(this.raf);
      const step = () => {
        if (!this.isPlaying || !this.audio) return;
        this.currentTime = this.audio.currentTime;
        this.updateProgress();
        this.raf = requestAnimationFrame(step);
      };
      this.raf = requestAnimationFrame(step);
    }

    togglePlay() {
      if (!this.audio) return;
      if (this.isPlaying) { this.audio.pause(); return; }
      if (nowPlaying && nowPlaying !== this) nowPlaying.pause();
      if (this.hooks && typeof this.hooks.onPlayStart === 'function') this.hooks.onPlayStart();
      nowPlaying = this;
      const p = this.audio.play();
      if (p && p.catch) p.catch(() => { this.isPlaying = false; this.updateProgress(); });
    }

    pause() { if (this.audio && this.isPlaying) this.audio.pause(); }

    seek(seconds, andPlay) {
      if (!this.audio) return;
      const t = Math.max(0, Math.min(seconds, Math.max(0, this.duration - 0.05)));
      this.audio.currentTime = t;
      this.currentTime = t;
      this.updateProgress();
      if (andPlay && !this.isPlaying) this.togglePlay();
    }

    /** Cheap per-frame update: played bars, the time readout, and the current section and lyric line. */
    updateProgress() {
      if (this.turn.status !== 'done' || !this.playBtn) return;
      const duration = this.duration;
      const t = this.currentTime;
      const playedCount = duration ? Math.round((t / duration) * this.bars.length) : 0;
      if (playedCount !== this.lastPlayed || this.bars.length !== this.lastBars) {
        this.bars.forEach((el, i) => el.classList.toggle('played', i < playedCount));
        this.lastPlayed = playedCount; this.lastBars = this.bars.length;
      }
      const playIcon = this.isPlaying ? 'pause' : 'play_arrow';
      if (this.playBtn.firstChild.textContent !== playIcon) this.playBtn.firstChild.textContent = playIcon;
      this.playBtn.setAttribute('aria-label', this.isPlaying ? 'Pause' : 'Play');

      const showNow = this.isPlaying || t > 0;
      const readout = (showNow ? fmt(t) + ' / ' : '') + this.metaLine();
      if (readout !== this.lastReadout) {
        clear(this.metaEl);
        if (showNow) { this.metaEl.appendChild(h('span', { class: 'now', text: fmt(t) })); this.metaEl.appendChild(h('span', { class: 'sep', text: '/' })); }
        this.metaEl.appendChild(document.createTextNode(this.metaLine()));
        this.lastReadout = readout;
      }
      if (this.waveEl) {
        this.waveEl.setAttribute('aria-valuemax', String(Math.round(duration)));
        this.waveEl.setAttribute('aria-valuenow', String(Math.round(t)));
        this.waveEl.setAttribute('aria-valuetext', fmt(t));
      }
      const views = this.views || [];
      if (views.length && views[0].timed && this.sectionEls) {
        const current = showNow ? views.findIndex((v) => t >= v.start && t < v.end) : -1;
        if (current !== this.lastSection) {
          this.sectionEls.forEach((el, i) => el.classList.toggle('current', i === current));
          this.lastSection = current;
        }
      }
      this.el.classList.toggle('following', !!(showNow && this.lineEls && this.lineEls.length));
      if (this.lineEls && this.lineEls.length) {
        this.lineEls.forEach(({ el, line }, i) => {
          // Lines often come with a start time only, so a line stays current until the next one starts.
          const next = this.lineEls[i + 1];
          const end = line.endSec !== undefined ? line.endSec : next && next.line.startSec > line.startSec ? next.line.startSec : line.startSec + 6;
          el.classList.toggle('current', showNow && t >= line.startSec && t < end);
        });
      }
    }

    // ---------------------------------------------------------------- dropdown
    toggleLyrics() {
      this.lyricsOpen = !this.lyricsOpen;
      if (!this.lyricsOpen) this.selected = null; // Collapsing clears the section.
      this.lastSection = undefined;
      this.refreshPlan();
    }

    toggleSection(index) {
      if (this.selected === index) { this.selected = null; this.lyricsOpen = false; }
      else { this.selected = index; this.lyricsOpen = true; }
      this.lastSection = undefined;
      this.refreshPlan();
    }

    // ---------------------------------------------------------------- details and download
    showDetails(anchor) {
      const turn = this.turn;
      const rows = [];
      const add = (k, v) => { if (v) rows.push(h('dt', { text: k }), h('dd', { text: v })); };
      add('Model', turn.modelVersion || L4.api.cfg.model);
      add('Length', this.duration ? fmt(this.duration) : '');
      add('Format', turn.audio && turn.audio.format);
      add('Made in', turn.latencyMs ? Math.round(turn.latencyMs / 1000) + 's' : '');
      add('Tokens', turn.tokens ? turn.tokens.toLocaleString('en-US') : '');
      add('Watermark', 'SynthID');
      L4.ui.openPopover(anchor, h('dl', { class: 'details' }, rows), { prefer: 'end' });
    }

    download() {
      const audio = this.turn.audio;
      if (!audio) return;
      const name = slug(this.turn.title) + (this.turn.tag ? '-' + slug(this.turn.tag) : '') + '.' + audio.ext;
      const a = h('a', { href: audio.url, download: name, class: 'sr-only' });
      document.body.appendChild(a);
      a.click();
      a.remove();
    }

    // ---------------------------------------------------------------- lifecycle
    stopTick() { if (this.tick) { clearInterval(this.tick); this.tick = null; } }

    destroy() {
      this.stopTick();
      cancelAnimationFrame(this.raf);
      if (this.resizeObserver) this.resizeObserver.disconnect();
      if (this.audio) { this.audio.pause(); this.audio.removeAttribute('src'); this.audio.load(); this.audio = null; }
      if (nowPlaying === this) nowPlaying = null;
      if (this.turn.audio && this.turn.audio.revoke) URL.revokeObjectURL(this.turn.audio.url);
    }
  }

  function pauseActive() {
    if (nowPlaying) nowPlaying.pause();
  }

  L4.SongCard = SongCard;
  L4.songcard = { PEAK_BUCKETS, colorFor, spokenName, pauseActive };
})();
