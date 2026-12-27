/* Lyria 4 Playground — app.
 * Classic script, loaded last.
 *
 * A turn-based music playground: describe a song, listen, then edit it turn by turn. Every edit (extend, restyle,
 * lyrics, translate, stems, or one section or time range) is a prompt sent with the previous song. The edit chips
 * write that prompt into the prompt box, where it can be changed, and Run sends exactly what the box says.
 *
 * The app runs inside AI Studio and uses AI Studio's own API key picker. It never handles a key itself.
 */
(function () {
  const L4 = window.L4;
  const { h, icon, clear, openMenu, openSelect, openDialog, toast } = L4.ui;
  const A = L4.actions;
  const S = L4.settings;
  const fmt = (s) => L4.plan.formatTime(s);
  const $ = (id) => document.getElementById(id);

  const els = {
    feed: $('feed'), promptBox: $('promptBox'), dockNote: $('dockNote'), settings: $('settings'),
    newBtn: $('newBtn'), themeBtn: $('themeBtn'),
    settingsBtn: null, filePicker: $('filePicker'),
  };
  els.input = h('textarea', { id: 'promptInput', rows: '1', 'aria-label': 'Prompt', spellcheck: 'true' });

  const small = window.matchMedia('(max-width: 860px)');
  const state = {
    turns: [],
    running: null, // { controller, turn }
    pendingRun: false, // Run was pressed before a key was chosen; it starts once one is.
    // action: the edit chip that is on (null = a new song). template: the prompt that chip wrote, if any.
    composer: { action: null, variant: null, template: null, scope: null, reference: null, lyrics: '' },
    recording: null, // { take, startedAt, timer }
    micConsented: false,
    settings: S.initial(),
    settingsOpen: false,
    settingsTab: 'length',
  };
  let uid = 0;
  const nextId = () => 't' + ++uid;

  // ================================================================== helpers
  function latestSong() {
    for (let i = state.turns.length - 1; i >= 0; i--) {
      const t = state.turns[i];
      if (t.role === 'model' && t.status === 'done') return t;
    }
    return null;
  }
  const modelLabel = () => 'beatz';
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || '');

  function scrollToEnd() {
    requestAnimationFrame(() => { els.feed.scrollTop = els.feed.scrollHeight; });
  }

  function autosize() {
    const prev = els.input.offsetHeight;
    els.input.style.setProperty('transition', 'none');
    els.input.style.setProperty('height', 'auto');
    const next = Math.min(180, els.input.scrollHeight);
    if (prev && prev !== next) {
      els.input.style.setProperty('height', prev + 'px');
      void els.input.offsetHeight;
      els.input.style.removeProperty('transition');
    }
    els.input.style.setProperty('height', next + 'px');
  }

  let hadEditChips = false;
  function replayAnim(el, cls) {
    if (!el) return;
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
    el.addEventListener('animationend', () => el.classList.remove(cls), { once: true });
  }
  function pulsePrompt(opts) {
    const o = opts || {};
    replayAnim(els.promptBox, 'prompt-pulse');
    if (o.text) replayAnim(els.input, 'text-in');
    if (o.chip) {
      els.promptBox.querySelectorAll('.attachment').forEach((chip) => replayAnim(chip, 'chip-in'));
    }
  }

  // A single small player for reference clips, so two never play at once.
  const preview = { audio: new Audio(), button: null };
  preview.audio.addEventListener('ended', () => setPreviewButton(null));
  preview.audio.addEventListener('pause', () => { if (preview.audio.paused) setPreviewButton(null); });
  function setPreviewButton(button) {
    if (preview.button && preview.button.firstChild) preview.button.firstChild.textContent = 'play_arrow';
    preview.button = button;
    if (button && button.firstChild) button.firstChild.textContent = 'pause';
  }
  function togglePreview(button, url) {
    if (preview.button === button) { preview.audio.pause(); return; }
    if (L4.songcard && L4.songcard.pauseActive) L4.songcard.pauseActive();
    preview.audio.pause();
    preview.audio.src = url;
    const p = preview.audio.play();
    if (p && p.catch) p.catch(() => setPreviewButton(null));
    setPreviewButton(button);
  }

  function extLink(href, text) {
    return h('a', { href, target: '_blank', rel: 'noopener noreferrer', text });
  }

  /** Media-upload legal disclaimer. */
  function uploadDisclaimerEl(cls) {
    return h('div', { class: 'upload-disclaimer' + (cls ? ' ' + cls : '') },
      h('p', null,
        'By using this feature, you confirm that you have the necessary rights to any content that you upload. ',
        'Do not generate content that infringes on others\u2019 intellectual property or privacy rights. ',
        'Uploads are subject to our ',
        extLink('https://roasttid.com/policies/privacy-policy', 'Privacy Policy'),
        ' and ',
        extLink('https://roasttid.com/policies/terms-of-service', 'Terms of Service'),
        '.'));
  }

  function referenceChip(ref, onRemove) {
    const play = h('button', { class: 'mini', type: 'button', 'aria-label': 'Play ' + ref.name, onclick: (e) => togglePreview(e.currentTarget, ref.url) }, icon('play_arrow'));
    return h('span', { class: 'attachment' }, play,
      h('span', { class: 'name', text: ref.name }),
      ref.duration ? h('span', { class: 'dur', text: fmt(ref.duration) }) : null,
      onRemove ? h('button', { class: 'mini', type: 'button', 'aria-label': 'Remove ' + ref.name, onclick: onRemove }, icon('close')) : null);
  }

  function lyricLineCount(text) {
    return String(text || '').split(/\r?\n/).filter((l) => l.trim() && !/^\[[^\]]*\]$/.test(l.trim())).length;
  }

  // ================================================================== feed
  function renderZero() {
    const starters = L4.starters;
    const prompts = starters.PROMPTS.map((s) => h('button', { class: 'zero-prompt', type: 'button', onclick: () => applyStarter(s) },
      icon(s.icon || 'music_note'), h('span', { text: s.label })));
    const tiles = starters.TILES.map((s, i) => h('button', { class: 'tile' + (i === 0 ? ' featured' : ''), type: 'button', 'aria-label': s.label + ': ' + s.title, onclick: () => applyStarter(s) },
      h('span', { class: 'tile-art' }, h('img', { src: s.cover, alt: '', draggable: 'false' })),
      h('span', { class: 'tile-label', text: s.label })));
    return h('div', { class: 'zero' },
      h('div', { class: 'zero-inner' },
        h('div', { class: 'zero-copy' },
          h('h1', { class: 'zero-title zero-brand', 'aria-label': 'beatz' },
            h('img', { class: 'zero-wordmark', src: 'https://model.tattty.com/beatzl.png', alt: 'beatz', draggable: 'false' })),
          h('p', { class: 'zero-sub', text: 'Write full songs with vocals and lyrics, then extend, restyle, or translate them turn by turn.' }),
          h('div', { class: 'zero-prompts' }, prompts)),
        h('div', { class: 'zero-tiles' }, tiles)));
  }

  function applyStarter(starter) {
    const c = state.composer;
    c.action = null;
    c.variant = null;
    c.template = null;
    c.scope = null;
    c.lyrics = '';
    c.reference = null;
    els.input.value = starter.prompt;
    renderComposer();
    autosize();
    pulsePrompt({ text: true });
    if (!small.matches) { els.input.focus(); els.input.setSelectionRange(els.input.value.length, els.input.value.length); }
    if (starter.reference) useSampleMelody();
  }

  function buildUserNode(turn) {
    const bubble = h('div', { class: 'user-bubble' });
    if (turn.reference || turn.lyricLines) {
      const row = h('div', { class: 'attachments' });
      if (turn.reference) row.appendChild(referenceChip(turn.reference, null));
      if (turn.lyricLines) row.appendChild(h('span', { class: 'attachment plain' }, icon('lyrics'), 'Lyrics · ' + turn.lyricLines + (turn.lyricLines === 1 ? ' line' : ' lines')));
      bubble.appendChild(row);
    }
    bubble.appendChild(h('p', { class: 'user-prompt', text: turn.text }));
    if (turn.labels && turn.labels.length) bubble.appendChild(h('p', { class: 'user-meta', text: turn.labels.join(' · ') }));
    return h('div', { class: 'turn user-turn' }, bubble);
  }

  function roleText(turn) {
    return turn.status === 'done' && turn.latencyMs ? '· ' + Math.round(turn.latencyMs / 1000) + 's' : '';
  }

  const cardHooks = {
    isEditable: (turn) => turn === latestSong(),
    isRunning: () => !!state.running,
    getScope: (turn) => (turn === latestSong() ? state.composer.scope : null),
    // A time range dragged on the waveform. The edit in the prompt box is rewritten for just that part.
    onScope: (turn, range) => {
      const c = state.composer;
      const action = A.SCOPED.has(c.action) ? c.action : 'edit';
      let value = action === c.action ? A.valueIn(c.template, els.input.value) : null;
      // Words already typed for a whole-song edit become the change for this part.
      if (!value && c.action === 'edit' && !c.template) value = promptText().replace(/[.!?…]+$/, '') || null;
      setPrompt(action, { scope: range, value });
    },
    // Edit, Rewrite lyrics or Restyle on one section of the song plan.
    onSectionAction: (turn, action, section) => {
      const c = state.composer;
      const value = action === c.action ? A.valueIn(c.template, els.input.value) : null;
      setPrompt(action, { value, scope: { sectionName: section.spoken, sectionIndex: section.index, start: section.start, end: section.end,
        color: section.color, firstLine: section.firstLine } });
      els.input.focus();
    },
    onRetry: (turn) => retry(turn),
    onPlayStart: () => preview.audio.pause(),
    canChooseKey: () => L4.key.state.hosted,
    onChooseKey: () => L4.key.open(),
  };
  function ensureNode(turn) {
    if (turn.node) return turn.node;
    if (turn.role === 'user') {
      turn.node = buildUserNode(turn);
    } else {
      turn.card = new L4.SongCard(turn, cardHooks);
      turn.roleMetaEl = h('span', { class: 'turn-role-meta', text: roleText(turn) });
      turn.roleEl = h('div', { class: 'turn-role' },
        h('img', { class: 'turn-role-wordmark', src: 'https://model.tattty.com/beatzl.png', alt: 'beatz', draggable: 'false' }),
        turn.roleMetaEl);
      turn.node = h('div', { class: 'turn model-turn' }, turn.roleEl, turn.card.el);
    }
    return turn.node;
  }

  function syncFeed() {
    if (!state.turns.length) { clear(els.feed).appendChild(renderZero()); return; }
    let list = els.feed.querySelector('.turns');
    if (!list) { list = h('div', { class: 'turns' }); clear(els.feed).appendChild(list); }
    const nodes = state.turns.map(ensureNode);
    // Keep existing nodes in place (so audio keeps playing) and only add or remove what changed.
    Array.from(list.children).forEach((child) => { if (!nodes.includes(child)) child.remove(); });
    nodes.forEach((node, i) => { if (list.children[i] !== node) list.insertBefore(node, list.children[i] || null); });
  }

  function refreshCards() {
    state.turns.forEach((t) => { if (t.card) t.card.refreshEditable(); });
  }

  function removeTurn(turn) {
    const i = state.turns.indexOf(turn);
    if (i < 0) return;
    state.turns.splice(i, 1);
    if (turn.card) turn.card.destroy();
  }

  // ================================================================== composer
  /** The prompt box holds the whole prompt. Chips only write into it; Run sends exactly what it says. */
  function promptText() {
    return els.input.value.trim();
  }

  function isReady() {
    const c = state.composer;
    return !!(promptText() || (!c.action && c.lyrics));
  }

  /**
   * Turns on an edit (or a new song, when `action` is null) and writes its prompt into the prompt box in full.
   * opts: { variant, scope, value, keepText }. `value` replaces the template's example value; `keepText` leaves
   * the person's own words in place when the edit has no prompt of its own to write.
   */
  function setPrompt(action, opts) {
    const o = opts || {};
    const c = state.composer;
    c.action = action;
    c.variant = o.variant || null;
    c.scope = action && A.SCOPED.has(action) && o.scope ? o.scope : null;
    c.template = action ? A.template(action, c.scope, c.variant) : null;
    let select = null;
    if (c.template) {
      const value = o.value || c.template.value;
      els.input.value = c.template.before + value + c.template.after;
      select = [c.template.before.length, c.template.before.length + value.length];
    } else if (!o.keepText) {
      els.input.value = '';
    }
    renderComposer();
    refreshCards();
    if (c.template || c.scope) pulsePrompt({ text: !!c.template });
    if (small.matches) return; // Focusing would open the keyboard over the song on a phone.
    els.input.focus();
    // Select the part most worth changing, so typing replaces it.
    if (select) els.input.setSelectionRange(select[0], select[1]);
  }

  function onChip(a, anchor) {
    const c = state.composer;
    if (a.variants) {
      openMenu(anchor, a.variants.map((v) => ({ label: v.label, onSelect: () => setPrompt(a.id, { variant: v.id }) })), { prefer: 'above' });
      return;
    }
    // Words the person wrote themselves are kept; a prompt a chip wrote is replaced by the next chip's.
    const own = !!promptText() && A.valueIn(c.template, els.input.value) === null;
    // The chip that is already on switches back to a new song, or, with one part picked, back to the whole song.
    if (c.action === a.id && !c.scope) setPrompt(null, { keepText: own });
    else setPrompt(a.id, { keepText: own, value: c.action === a.id ? A.valueIn(c.template, els.input.value) : null });
  }

  function segmented(items, value, onSelect, keyPrefix, label) {
    return h('div', { class: 'seg', role: 'radiogroup', 'aria-label': label },
      items.map((item) => h('button', { type: 'button', role: 'radio', class: item.id === value ? 'on' : '', 'aria-checked': String(item.id === value),
        dataset: { key: keyPrefix + item.id }, onclick: () => onSelect(item.id) }, item.label)));
  }

  function updateRun() {
    const run = els.run;
    if (!run) return;
    const running = !!state.running;
    const ready = !running && !state.recording && isReady();
    run.disabled = !running && !ready;
    run.classList.toggle('ready', ready);
  }

  function renderComposer() {
    const c = state.composer;
    const latest = latestSong();
    const running = !!state.running;
    if (!latest) { c.action = null; c.variant = null; c.template = null; c.scope = null; }
    const focusedKey = document.activeElement && els.promptBox.contains(document.activeElement)
      ? (document.activeElement === els.input ? '#input' : document.activeElement.dataset.key) : null;

    clear(els.promptBox);
    const ownText = () => !!promptText() && A.valueIn(c.template, els.input.value) === null;
    const chips = latest ? h('div', { class: 'chip-row' + (!hadEditChips ? ' chips-in' : ''), role: 'group', 'aria-label': 'Mode and edits for ' + (latest.title || 'the song') },
      h('button', {
        class: 'chip' + (!c.action ? ' on' : ''), type: 'button', disabled: running, dataset: { key: 'action-new' },
        'aria-pressed': String(!c.action),
        onclick: () => { if (c.action) setPrompt(null, { keepText: ownText() }); },
      }, icon('music_note'), 'New song'),
      h('span', { class: 'chip-sep', 'aria-hidden': 'true' }),
      A.LIST.map((a) => h('button', {
        class: 'chip' + (c.action === a.id ? ' on' : ''), type: 'button', disabled: running, dataset: { key: 'action-' + a.id },
        'aria-pressed': a.variants ? null : String(c.action === a.id), 'aria-haspopup': a.variants ? 'menu' : null,
        onclick: (e) => onChip(a, e.currentTarget),
      }, icon(a.icon), a.label, a.variants ? icon('keyboard_arrow_down', 'more') : null))) : null;

    if (state.recording) {
      const time = h('span', { class: 'options-label', text: '0:00' });
      state.recording.onTick = (secs) => { time.textContent = fmt(secs); };
      els.promptBox.appendChild(h('div', { class: 'options-row' },
        h('span', { class: 'rec-dot' }), h('span', { text: 'Recording' }), time,
        h('span', { class: 'options-label rec-note', text: '· Browser only until you click Create' }),
        h('span', { class: 'grow' }),
        h('button', { class: 'btn sm borderless', type: 'button', onclick: () => stopRecording(false) }, 'Cancel'),
        h('button', { class: 'btn sm', type: 'button', dataset: { key: 'rec-stop' }, onclick: () => stopRecording(true) }, icon('stop', 'xs'), 'Use take')));
    }
    if (chips && small.matches) els.promptBox.appendChild(chips);

    if (!c.action && (c.reference || c.lyrics)) {
      const row = h('div', { class: 'attachments' });
      if (c.reference) row.appendChild(referenceChip(c.reference, () => { preview.audio.pause(); c.reference = null; renderComposer(); }));
      if (c.lyrics) {
        const n = lyricLineCount(c.lyrics);
        row.appendChild(h('span', { class: 'attachment plain' }, icon('lyrics'),
          h('button', { class: 'name', type: 'button', dataset: { key: 'lyrics-edit' }, onclick: openLyrics },
            'Lyrics · ' + n + (n === 1 ? ' line' : ' lines')),
          h('button', { class: 'mini', type: 'button', 'aria-label': 'Remove lyrics', onclick: () => { c.lyrics = ''; renderComposer(); } }, icon('close'))));
      }
      els.promptBox.appendChild(row);
    }

    els.input.placeholder = !latest ? 'Describe the song you want to create'
      : !c.action ? 'Describe a new song'
        : c.action === 'edit' ? 'Describe a change. Drag across the waveform to change just one part.'
          : 'Describe how to change ' + (latest.title || 'the song');
    els.promptBox.appendChild(els.input);

    const bar = h('div', { class: 'prompt-bar' });
    bar.appendChild(h('button', { class: 'btn-icon add-btn', type: 'button', 'aria-label': 'Add audio or lyrics', title: 'Add audio or lyrics', 'aria-haspopup': 'menu',
      disabled: running || !!state.recording, dataset: { key: 'add' }, onclick: (e) => openAddMenu(e.currentTarget) }, icon('add')));
    els.settingsBtn = h('button', {
      class: 'custom-pill' + (state.settingsOpen ? ' on' : '') + (!S.isDefault(state.settings) ? ' has-custom' : ''),
      id: 'settingsBtn',
      type: 'button',
      dataset: { key: 'settings-toggle' },
      'aria-controls': 'settings',
      'aria-expanded': String(state.settingsOpen),
      title: 'Track Settings',
      onclick: () => setSettingsOpen(!state.settingsOpen),
    }, icon('tune', 'sm'), h('span', { text: 'Custom' }), !S.isDefault(state.settings) ? h('span', { class: 'custom-dot', 'aria-hidden': 'true' }) : null);
    bar.appendChild(els.settingsBtn);
    if (chips && !small.matches) bar.appendChild(chips); else bar.appendChild(h('span', { class: 'grow' }));
    els.run = h('button', { class: 'run', type: 'button', dataset: { key: 'run' }, onclick: () => (state.running ? stop() : run()) },
      running ? [icon('stop', 'sm fill'), h('span', { text: 'Stop' })]
        : [h('span', { text: 'Create' })]);
    bar.appendChild(els.run);
    els.promptBox.appendChild(bar);
    els.promptBox.appendChild(h('div', { class: 'drop-overlay', 'aria-hidden': 'true' },
      h('div', { class: 'drop-title' }, icon('upload'), 'Drop an instrumental audio clip (WAV, MP3, M4A, OGG, FLAC)'),
      uploadDisclaimerEl('drop-disclaimer')));

    hadEditChips = !!chips;
    updateRun();
    autosize();
    if (focusedKey === '#input') els.input.focus();
    else if (focusedKey) {
      const again = Array.from(els.promptBox.querySelectorAll('[data-key]')).find((n) => n.dataset.key === focusedKey);
      if (again && !again.disabled) again.focus();
    }
    renderDockNote();
  }

  function renderDockNote() {
    const k = L4.key.state;
    clear(els.dockNote);
    if (!k.checked || k.selected) {
      els.dockNote.append('Craft original tracks with beatz. Avoid submitting personal or sensitive information.');
      if (state.composer.reference && !state.composer.reference.builtIn) {
        els.dockNote.append(' Uploads are subject to our ',
          extLink('https://roasttid.com/policies/privacy-policy', 'Privacy Policy'),
          ' and ', extLink('https://roasttid.com/policies/terms-of-service', 'Terms of Service'), '.');
      }
    } else if (k.hosted) {
      els.dockNote.append(h('button', { type: 'button', dataset: { key: 'choose-key' }, onclick: () => L4.key.open() }, 'Choose an API key'), ' to make songs. Do not submit personal or sensitive information.');
    } else {
      els.dockNote.append('Open this app in AI Studio to choose an API key. Do not submit personal or sensitive information.');
    }
  }

  // ---------------------------------------------------------------- add menu, uploads, recording, lyrics
  function openAddMenu(anchor) {
    const items = [{ label: 'Upload audio', sub: 'Instrumental melody, groove, or track (no vocals)', icon: 'upload', onSelect: () => els.filePicker.click() }];
    if (L4.audio.canRecord()) items.push({ label: 'Record audio', sub: 'Play an instrument or tap a rhythm (no vocals)', icon: 'mic', onSelect: confirmAndRecord });
    items.push({ label: 'Use a sample melody', sub: 'A short tune to try audio input', icon: 'graphic_eq', onSelect: useSampleMelody });
    items.push({ label: state.composer.lyrics ? 'Edit lyrics' : 'Write lyrics', sub: 'Set the exact words to sing', icon: 'lyrics', onSelect: openLyrics });
    const menuDisclaimer = h('div', { class: 'upload-disclaimer menu-disclaimer' },
      h('p', null,
        'Only upload audio you own or have rights to use. Uploads are subject to our ',
        extLink('https://roasttid.com/policies/privacy-policy', 'Privacy Policy'),
        ' and ',
        extLink('https://roasttid.com/policies/terms-of-service', 'Terms of Service'),
        '.'));
    openMenu(anchor, items, { prefer: 'above', class: 'add-menu', footer: menuDisclaimer });
  }

  function confirmAndRecord() {
    if (state.micConsented) { startRecording(); return; }
    const dlg = openDialog({
      title: 'Use your microphone',
      body: [
        h('p', { text: 'Audio is recorded in your browser and sent for processing only when you submit your prompt. This app does not store recordings on a server.' }),
        h('p', { text: 'Use instrumental or non-vocal sounds — audio references containing vocals aren\u2019t supported yet. Do not record sensitive or personal information.' }),
        uploadDisclaimerEl(),
      ],
      foot: [
        h('button', { class: 'btn borderless', type: 'button', onclick: () => dlg.close() }, 'Cancel'),
        h('button', { class: 'btn primary', type: 'button', 'data-autofocus': true, onclick: () => { state.micConsented = true; dlg.close(); startRecording(); } }, 'Allow microphone'),
      ],
    });
  }

  async function useSampleMelody() {
    try {
      const melody = await L4.starters.sampleMelody();
      const old = state.composer.reference;
      if (old && old.revoke) URL.revokeObjectURL(old.url);
      state.composer.reference = Object.assign({}, melody);
      Object.assign(state.composer, { action: null, variant: null, template: null, scope: null });
      renderComposer();
      refreshCards();
      pulsePrompt({ chip: true });
    } catch (e) {
      toast("Couldn't load the sample melody. Upload a clip instead.");
    }
  }

  async function attachFile(file, name) {
    try {
      const ref = await L4.audio.prepareReference(file, L4.songcard.PEAK_BUCKETS);
      const old = state.composer.reference;
      if (old && old.revoke) URL.revokeObjectURL(old.url);
      const blob = new Blob([ref.bytes], { type: ref.mime });
      // Only the base name is kept, and only for display. It is never used as a path.
      const display = String(name || file.name || 'Audio clip').split(/[\\/]/).pop().slice(0, 80);
      state.composer.reference = { name: display, mime: ref.mime, b64: L4.audio.bytesToB64(ref.bytes), duration: ref.duration, peaks: ref.peaks,
        url: URL.createObjectURL(blob), revoke: true };
      Object.assign(state.composer, { action: null, variant: null, template: null, scope: null });
      renderComposer();
      refreshCards();
      pulsePrompt({ chip: true });
    } catch (e) {
      toast(e && e.message ? e.message : "Couldn't read that file.");
    }
  }

  async function startRecording() {
    try {
      const take = await L4.audio.startRecording();
      const rec = { take, startedAt: Date.now(), onTick: null };
      rec.timer = setInterval(() => {
        const secs = Math.floor((Date.now() - rec.startedAt) / 1000);
        if (rec.onTick) rec.onTick(secs);
        if (secs >= 120) stopRecording(true);
      }, 500);
      state.recording = rec;
      renderComposer();
    } catch (e) {
      toast("Couldn't use the microphone. Upload a clip instead.");
    }
  }

  async function stopRecording(keep) {
    const rec = state.recording;
    if (!rec) return;
    state.recording = null;
    clearInterval(rec.timer);
    if (!keep) { rec.take.cancel(); renderComposer(); return; }
    const blob = await rec.take.stop();
    renderComposer();
    await attachFile(blob, 'Recording');
  }

  function openLyrics() {
    const area = h('textarea', { class: 'textarea', 'aria-label': 'Lyrics', spellcheck: 'true', maxlength: '6000',
      placeholder: '[Verse]\nLate night bassline shaking the floor\n\n[Chorus]\nTurn the lights up, give me some more' });
    area.value = state.composer.lyrics;
    const save = () => {
      state.composer.lyrics = area.value.trim();
      if (state.composer.lyrics && state.composer.action) {
        Object.assign(state.composer, { action: null, variant: null, template: null, scope: null });
      }
      dlg.close();
      renderComposer();
      refreshCards();
      if (state.composer.lyrics) pulsePrompt({ chip: true });
      els.input.focus();
    };
    const dlg = openDialog({
      title: 'Lyrics',
      body: [area, h('div', { class: 'field-help', text: 'Mark sections with [Verse], [Chorus] or [Bridge]. Add a time like [0:30] before a line to place it.' })],
      foot: [h('button', { class: 'btn borderless', type: 'button', onclick: () => dlg.close() }, 'Cancel'),
        h('button', { class: 'btn primary', type: 'button', onclick: save }, state.composer.lyrics ? 'Save' : 'Add lyrics')],
    });
  }

  // ================================================================== running
  function resetComposer() {
    const c = state.composer;
    preview.audio.pause();
    els.input.value = '';
    c.reference = null;
    c.lyrics = '';
    c.template = null;
    c.scope = null;
  }

  /**
   * Run button. Inside AI Studio a key has to be chosen first: if none is, this opens AI Studio's key picker and
   * starts the run by itself once a key is chosen.
   */
  async function run() {
    if (state.running || state.recording || state.pendingRun || checkingKey || !isReady()) return;
    if (L4.key.state.hosted && !L4.key.state.selected) {
      checkingKey = true;
      try { await L4.key.refresh(); } finally { checkingKey = false; }
      if (!L4.key.state.selected) {
        state.pendingRun = L4.key.open();
        return;
      }
    }
    startRun();
  }
  let checkingKey = false;

  function startRun() {
    if (state.running || state.recording) return;
    const c = state.composer;
    const latest = latestSong();
    const details = promptText();
    let request;
    if (latest && c.action) {
      // An edit sends the prompt box as it stands. The tag on the new song comes from the chip that wrote it.
      if (!details) return;
      request = { kind: 'edit', prompt: details, display: details, base: latest,
        tag: A.tag(c.action, c.variant, A.valueIn(c.template, details)), labels: [] };
    } else {
      if (!details && !c.lyrics) return;
      const suffix = S.toPrompt(state.settings);
      const head = [suffix ? A.sentence(details) : details, suffix].filter(Boolean).join(' ');
      request = { kind: 'new', prompt: [head, c.lyrics ? 'Lyrics:\n' + c.lyrics : ''].filter(Boolean).join('\n\n'),
        display: details || 'A song with these lyrics', labels: S.toLabels(state.settings), reference: c.reference, lyrics: c.lyrics, tag: '' };
    }
    resetComposer();
    execute(request);
  }

  function retry(turn) {
    if (state.running) return;
    const request = turn.request;
    const i = state.turns.indexOf(turn);
    const user = i > 0 && state.turns[i - 1].role === 'user' ? state.turns[i - 1] : null;
    removeTurn(turn);
    if (user) removeTurn(user);
    if (request.kind === 'edit' && request.base !== latestSong()) { syncFeed(); renderComposer(); return; }
    execute(request);
  }

  function stop() {
    if (state.running) state.running.controller.abort();
  }

  /** Reads the streamed song plan into the turn. Re-renders the card only when something visible changed. */
  function applyPlan(turn, text, base) {
    if (!text || text === turn.planText) return;
    turn.planText = text;
    const parsed = L4.plan.parse(text);
    const song = base ? L4.plan.carryForward(parsed, base.song) : parsed;
    const before = turn.song ? turn.song.sections.length + '|' + turn.song.title + '|' + turn.song.sections.reduce((n, s) => n + s.lines.length, 0) : '';
    turn.song = song;
    turn.title = song.title || (base && base.title) || '';
    const after = song.sections.length + '|' + song.title + '|' + song.sections.reduce((n, s) => n + s.lines.length, 0);
    if (turn.status === 'running' && before !== after && turn.card) turn.card.render();
  }

  async function execute(request) {
    const user = { id: nextId(), role: 'user', text: request.display, labels: request.labels,
      reference: request.reference ? { name: request.reference.name, url: request.reference.url, duration: request.reference.duration } : null,
      lyricLines: request.lyrics ? lyricLineCount(request.lyrics) : 0 };
    const turn = { id: nextId(), role: 'model', status: 'running', startedAt: Date.now(), request, tag: request.tag, song: null, title: '', planText: '' };
    state.turns.push(user, turn);
    const controller = new AbortController();
    state.running = { controller, turn };
    syncFeed();
    renderComposer();
    refreshCards();
    scrollToEnd();

    const base = request.kind === 'edit' ? request.base : null;
    try {
      const body = L4.api.buildBody({
        prompt: request.prompt,
        reference: request.reference ? { mime: request.reference.mime, b64: request.reference.b64 } : null,
        previous: base && base.parts ? { userText: base.userText, parts: base.parts } : null,
        format: state.settings.format,
      });
      const agg = await L4.api.generate(body, { signal: controller.signal, onUpdate: (a) => applyPlan(turn, a.text, base) });
      applyPlan(turn, agg.text, base);
      const bytes = L4.audio.b64ToBytes(agg.audio.b64);
      const info = await L4.audio.analyse(bytes, L4.songcard.PEAK_BUCKETS);
      const wav = L4.audio.readWav(bytes);
      const isMp3 = /mpeg|mp3/.test(agg.audio.mime);
      turn.audio = { url: URL.createObjectURL(new Blob([bytes], { type: agg.audio.mime })), revoke: true, ext: isMp3 ? 'mp3' : 'wav',
        format: isMp3 ? 'MP3 · 48 kHz stereo' : 'WAV' + (wav ? ' · ' + Math.round(wav.sampleRate / 1000) + ' kHz ' + (wav.channels === 2 ? 'stereo' : 'mono') : '') };
      turn.peaks = info.peaks;
      turn.duration = info.duration;
      turn.parts = agg.parts;
      turn.userText = request.prompt;
      turn.latencyMs = agg.latencyMs;
      turn.modelVersion = agg.modelVersion;
      turn.tokens = agg.usageMetadata && agg.usageMetadata.totalTokenCount;
      if (agg.formatFallback) toast("WAV output isn't available for this key yet, so this song is an MP3.", 5000);
      turn.status = 'done';
      // Only the latest song can be edited, so older songs don't need to keep their audio for passback.
      state.turns.forEach((t) => { if (t !== turn && t.parts) t.parts = null; });
      if (!turn.title) turn.title = (base && base.title) || 'Untitled song';
    } catch (e) {
      const known = e instanceof L4.api.ApiError;
      turn.status = 'error';
      if (!known) {
        turn.error = { kind: 'unknown', message: 'Something went wrong. Try again.' };
      } else if (e.kind === 'aborted') {
        turn.error = { kind: e.kind, message: 'Stopped.' };
      } else {
        // Outside AI Studio there is no key picker, so say where the app has to be opened instead.
        let message = e.keyProblem && !L4.key.state.hosted ? 'Open this app in AI Studio to choose an API key.' : e.message;
        if (e.kind === 'no_audio' && e.reason === 'PROHIBITED_CONTENT' && request.reference) {
          message = "This request was blocked. Audio references containing vocals aren\u2019t supported yet \u2014 try an instrumental clip or remove the audio attachment.";
        }
        turn.error = { kind: e.kind, message, keyProblem: !!e.keyProblem, detail: e.kind === 'bad_request' ? e.detail : '' };
      }
    } finally {
      state.running = null;
      // Back to a plain edit of the latest song. Anything typed while the song was being made stays in the box.
      Object.assign(state.composer, { action: latestSong() ? 'edit' : null, variant: null, template: null, scope: null });
      turn.card.render();
      turn.roleMetaEl.textContent = roleText(turn);
      renderComposer();
      refreshCards();
      requestAnimationFrame(() => turn.node.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
    }
  }

  // ================================================================== session, key, theme
  function resetSession() {
    if (state.running) state.running.controller.abort();
    state.turns.slice().forEach(removeTurn);
    state.turns = [];
    resetComposer();
    Object.assign(state.composer, { action: null, variant: null, template: null, scope: null });
    syncFeed();
    renderComposer();
  }

  function newSession() {
    if (!state.turns.some((t) => t.role === 'model' && t.status === 'done')) { resetSession(); return; }
    const dlg = openDialog({
      title: 'Start a new session?',
      body: h('p', { text: 'The songs in this session will be cleared. Download any you want to keep first.' }),
      foot: [h('button', { class: 'btn borderless', type: 'button', onclick: () => dlg.close() }, 'Cancel'),
        h('button', { class: 'btn primary', type: 'button', 'data-autofocus': true, onclick: () => { dlg.close(); resetSession(); } }, 'Start new')],
    });
  }

  function renderKey() {
    renderSettings();
    renderDockNote();
  }

  /** Runs whenever AI Studio's answer about the key changes, or the key picker closes. */
  function onKeyChange() {
    const k = L4.key.state;
    renderKey();
    if (!state.pendingRun) return;
    if (k.selected) { state.pendingRun = false; startRun(); }
    else if (!k.picking) state.pendingRun = false; // The picker was closed without a key.
  }

  function applyTheme(theme) {
    if (theme) document.documentElement.setAttribute('data-theme', theme); else document.documentElement.removeAttribute('data-theme');
    const dark = theme ? theme === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
    els.themeBtn.querySelector('.icon').textContent = dark ? 'light_mode' : 'dark_mode';
    els.themeBtn.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
    els.themeBtn.setAttribute('title', dark ? 'Light theme' : 'Dark theme');
    return dark;
  }

  // ================================================================== track settings tray
  function syncSettingsBtn() {
    if (!els.settingsBtn) return;
    const hasCustom = !S.isDefault(state.settings);
    els.settingsBtn.classList.toggle('on', state.settingsOpen);
    els.settingsBtn.classList.toggle('has-custom', hasCustom);
    els.settingsBtn.setAttribute('aria-expanded', String(state.settingsOpen));
    const dot = els.settingsBtn.querySelector('.custom-dot');
    if (hasCustom && !dot) els.settingsBtn.appendChild(h('span', { class: 'custom-dot', 'aria-hidden': 'true' }));
    else if (!hasCustom && dot) dot.remove();
  }

  function setSettingsOpen(open) {
    state.settingsOpen = open;
    els.settings.classList.toggle('closed', !open);
    els.promptBox.classList.toggle('tray-open', open);
    syncSettingsBtn();
    if (open) els.settings.removeAttribute('inert'); else els.settings.setAttribute('inert', '');
    if (open) renderSettings();
  }

  function renderSettings() {
    const s = state.settings;
    const update = (patch) => { Object.assign(s, patch); renderSettings(); syncSettingsBtn(); };
    const sliderRow = (cfg, value, format, onInput, label) => {
      const box = h('span', { class: 'value-box', text: format(value) });
      const pct = (v) => ((v - cfg.min) / (cfg.max - cfg.min)) * 100 + '%';
      const input = h('input', { class: 'slider', type: 'range', min: String(cfg.min), max: String(cfg.max), step: String(cfg.step), value: String(value), 'aria-label': label,
        style: { '--fill': pct(value) }, oninput: (e) => { const v = Number(e.target.value); e.target.style.setProperty('--fill', pct(v)); box.textContent = format(v); onInput(v); } });
      return h('div', { class: 'set-slider' }, input, box);
    };
    const mode = (value, onSelect, label, prefix) => segmented([{ id: 'auto', label: 'Auto' }, { id: 'custom', label: 'Custom' }], value === 'auto' ? 'auto' : 'custom', onSelect, prefix, label);
    const pillGroup = (id, label, options, value, onChange, prefix, extraClass) => h('div', {
      class: (extraClass || 'tray-pills') + ' tray-desktop-only',
      id,
      role: 'radiogroup',
      'aria-label': label,
      dataset: { value },
    }, options.map((opt) => h('button', {
      type: 'button',
      role: 'radio',
      class: 'tray-pill' + (opt.id === value ? ' on' : ''),
      'aria-checked': String(opt.id === value),
      dataset: { key: prefix + opt.id },
      onclick: () => onChange(opt.id),
    }, opt.label)));
    const mobileSelect = (id, label, options, value, onChange, key) => {
      const current = options.find((o) => o.id === value) || options[0];
      return h('div', { class: 'tray-mobile-select-wrap' },
        h('button', {
          class: 'select-btn tray-mobile-select',
          id,
          type: 'button',
          role: 'combobox',
          'aria-label': label,
          'aria-haspopup': 'listbox',
          'aria-expanded': 'false',
          dataset: { key, value },
          onclick: (e) => openSelect(e.currentTarget, options, value, onChange),
        }, h('span', { class: 'select-btn-label', text: current ? current.label : '' }), icon('expand_more', 'sm select-arrow')));
    };

    const auto = [{ id: 'auto', label: 'Auto' }];
    const tabs = [
      { id: 'length', label: 'Length', modified: s.length !== 'auto' },
      { id: 'vocals', label: 'Vocals', modified: s.vocals !== 'auto' },
      { id: 'language', label: 'Language', modified: s.language !== 'auto' },
      { id: 'tempo', label: 'Tempo', modified: s.tempo !== 'auto' },
      { id: 'key', label: 'Key', modified: s.key !== 'auto' },
      { id: 'output', label: 'Output', modified: s.format !== 'mp3' },
    ];
    const activeTab = tabs.some((t) => t.id === state.settingsTab) ? state.settingsTab : 'length';
    state.settingsTab = activeTab;

    const active = document.activeElement && els.settings.contains(document.activeElement) ? document.activeElement : null;
    const focusKey = active ? active.id || active.dataset.key : null;

    let panelContent;
    if (activeTab === 'length') {
      panelContent = h('div', { class: 'tray-inline' },
        mode(s.length, (id) => update({ length: id === 'auto' ? 'auto' : S.LENGTH.initial }), 'Song length', 'len-'),
        s.length !== 'auto' ? sliderRow(S.LENGTH, s.length, fmt, (v) => { s.length = v; }, 'Song length') : null);
    } else if (activeTab === 'vocals') {
      panelContent = [
        pillGroup('setVocals', 'Vocals', S.VOCALS, s.vocals, (v) => update({ vocals: v }), 'vocals-', 'tray-pills'),
        mobileSelect('setVocalsMobile', 'Vocals', S.VOCALS, s.vocals, (v) => update({ vocals: v }), 'vocals-select'),
      ];
    } else if (activeTab === 'language') {
      const langOptions = auto.concat(S.LYRIC_LANGUAGES.map((l) => ({ id: l, label: l })));
      panelContent = [
        pillGroup('setLanguage', 'Lyrics language', langOptions, s.language, (v) => update({ language: v }), 'lang-', 'tray-pills-scroll'),
        mobileSelect('setLanguageMobile', 'Lyrics language', langOptions, s.language, (v) => update({ language: v }), 'lang-select'),
        s.vocals === 'instrumental' ? h('p', { class: 'set-help', text: 'Vocals are set to Instrumental, so lyrics language is skipped.' }) : null,
      ];
    } else if (activeTab === 'tempo') {
      panelContent = h('div', { class: 'tray-inline' },
        mode(s.tempo, (id) => update({ tempo: id === 'auto' ? 'auto' : S.TEMPO.initial }), 'Tempo', 'tempo-'),
        s.tempo !== 'auto' ? sliderRow(S.TEMPO, s.tempo, (v) => v + ' BPM', (v) => { s.tempo = v; }, 'Tempo in BPM') : null);
    } else if (activeTab === 'key') {
      const keyOptions = auto.concat(S.KEYS.map((k) => ({ id: k, label: k })));
      panelContent = [
        pillGroup('setKey', 'Key', keyOptions, s.key, (v) => update({ key: v }), 'key-', 'tray-pills-grid'),
        mobileSelect('setKeyMobile', 'Key', keyOptions, s.key, (v) => update({ key: v }), 'key-select'),
      ];
    } else {
      panelContent = h('div', { class: 'tray-inline' },
        segmented(S.FORMATS, s.format, (id) => update({ format: id }), 'format-', 'Output format'),
        h('p', { class: 'set-help', text: 'MP3 is smaller. WAV is uncompressed, 48 kHz stereo.' }));
    }

    clear(els.settings);
    els.settings.append(
      h('div', { class: 'tray-top' },
        h('span', { class: 'tray-note', text: 'Applies to new songs.' }),
        h('div', { class: 'tray-tabs', role: 'tablist', 'aria-label': 'Track Settings' },
          tabs.map((t) => h('button', {
            class: 'tray-tab' + (t.id === activeTab ? ' on' : '') + (t.modified ? ' modified' : ''),
            type: 'button',
            role: 'tab',
            id: 'tab-' + t.id,
            'aria-selected': String(t.id === activeTab),
            'aria-controls': 'settingsPanel',
            dataset: { key: 'tab-' + t.id },
            onclick: () => { state.settingsTab = t.id; renderSettings(); },
          }, h('span', { text: t.label }), t.modified ? h('span', { class: 'tray-tab-dot', 'aria-hidden': 'true' }) : null))),
        !S.isDefault(s) ? h('button', {
          class: 'btn-icon tray-reset',
          type: 'button',
          dataset: { key: 'settings-reset' },
          'aria-label': 'Reset settings',
          title: 'Reset',
          onclick: () => { state.settings = S.initial(); renderSettings(); syncSettingsBtn(); },
        }, icon('restart_alt', 'sm')) : null),
      h('div', { class: 'tray-panel', id: 'settingsPanel', role: 'tabpanel', 'aria-labelledby': 'tab-' + activeTab }, panelContent));

    if (focusKey) {
      const again = document.getElementById(focusKey) || Array.from(els.settings.querySelectorAll('[data-key]')).find((n) => n.dataset.key === focusKey);
      if (again) again.focus();
    }
  }

  // ================================================================== wiring
  els.input.addEventListener('input', () => {
    autosize();
    updateRun();
    // Once the prompt no longer names the part that was picked, the edit is for the whole song again.
    const c = state.composer;
    if (c.scope && !els.input.value.includes(A.scopeLabel(c.scope))) { c.scope = null; refreshCards(); }
  });
  els.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); if (!state.running) run(); }
  });
  els.filePicker.addEventListener('change', () => {
    const file = els.filePicker.files && els.filePicker.files[0];
    els.filePicker.value = '';
    if (file) attachFile(file);
  });
  let dragDepth = 0;
  els.promptBox.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault();
    dragDepth++;
    els.promptBox.classList.add('dragging');
  });
  els.promptBox.addEventListener('dragover', (e) => {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault();
    els.promptBox.classList.add('dragging');
  });
  els.promptBox.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) els.promptBox.classList.remove('dragging');
  });
  els.promptBox.addEventListener('drop', (e) => {
    dragDepth = 0;
    els.promptBox.classList.remove('dragging');
    if (!e.dataTransfer || !e.dataTransfer.files.length) return;
    e.preventDefault();
    if (state.running) return;
    attachFile(e.dataTransfer.files[0]);
  });

  els.newBtn.addEventListener('click', newSession);
  let theme = null;
  els.themeBtn.addEventListener('click', () => { theme = applyTheme(theme) ? 'light' : 'dark'; applyTheme(theme); });
  small.addEventListener('change', () => { renderComposer(); renderKey(); });

  applyTheme(null);
  setSettingsOpen(false);
  renderSettings();
  renderKey();
  syncFeed();
  renderComposer();

  // Ask AI Studio about the API key straight away. With no key chosen, its key picker opens on load.
  L4.key.onChange(onKeyChange);
  L4.key.init();

  // Small surface for automated checks.
  L4.app = { state, run, applyStarter, resetSession };
})();
