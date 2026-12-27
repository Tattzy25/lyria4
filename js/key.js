/* Lyria 4 Playground — API key.
 * Classic script. Exposes window.L4.key.
 *
 * This app never sees, stores or sends an API key. AI Studio owns the key: its key picker lets the person choose
 * one, and AI Studio then adds that key to the app's Gemini API requests on the way out. All this file does is ask
 * AI Studio whether a key is chosen, and open the picker when it isn't.
 */
(function () {
  const L4 = (window.L4 = window.L4 || {});

  const HOST_WAIT_MS = 10000;   // How long to wait for AI Studio to answer the first check.
  const POLL_MS = 1500;         // While the picker is open, how often to ask whether a key has been chosen.
  const POLL_LIMIT_MS = 5 * 60 * 1000;

  const listeners = new Set();
  // hosted: running inside AI Studio. selected: a key is chosen. checked: the first answer has arrived.
  const state = { hosted: false, selected: false, checked: false, picking: false };
  let pollTimer = 0;
  let pollStarted = 0;

  /** AI Studio's bridge, or null when the page is opened on its own. */
  function bridge() {
    const a = window.aistudio;
    return a && typeof a.hasSelectedApiKey === 'function' && typeof a.openSelectKey === 'function' ? a : null;
  }

  function emit() {
    listeners.forEach((fn) => { try { fn(state); } catch (e) { /* a listener must not break the others */ } });
  }

  function withTimeout(promise, ms) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('timeout')), ms);
      promise.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
    });
  }

  /** Asks AI Studio whether a key is chosen. Resolves the new state; never rejects. */
  async function refresh() {
    const a = bridge();
    if (!a) {
      state.hosted = false; state.selected = false; state.checked = true;
      emit();
      return state;
    }
    try {
      const selected = !!(await withTimeout(Promise.resolve(a.hasSelectedApiKey()), HOST_WAIT_MS));
      const changed = !state.checked || !state.hosted || state.selected !== selected;
      state.hosted = true; state.selected = selected; state.checked = true;
      if (selected) stopPolling();
      if (changed) emit();
    } catch (e) {
      // No answer: the page is framed by something other than AI Studio. Treat it like a page opened on its own.
      if (!state.checked) { state.hosted = false; state.selected = false; state.checked = true; emit(); }
    }
    return state;
  }

  function stopPolling() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = 0; }
    if (state.picking) { state.picking = false; }
  }

  function startPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollStarted = Date.now();
    state.picking = true;
    pollTimer = setInterval(() => {
      if (Date.now() - pollStarted > POLL_LIMIT_MS) { stopPolling(); emit(); return; }
      refresh();
    }, POLL_MS);
  }

  /** Opens AI Studio's key picker. Returns false when the page isn't running inside AI Studio. */
  function open() {
    const a = bridge();
    if (!a) return false;
    try { Promise.resolve(a.openSelectKey()).catch(() => {}); } catch (e) { return false; }
    // The picker doesn't report back when it closes, so watch for the answer to change.
    startPolling();
    emit();
    return true;
  }

  /**
   * First check on load. When the app runs inside AI Studio and no key is chosen yet, opens the picker right
   * away so the first thing a new visitor does is choose a key.
   */
  async function init() {
    await refresh();
    if (state.hosted && !state.selected) open();
    return state;
  }

  // AI Studio hands focus back to the app when the picker closes, so that is the moment to ask again.
  window.addEventListener('focus', () => {
    if (!bridge()) return;
    refresh().then(() => {
      if (state.picking && !state.selected) {
        // Closed without a key. Ask a couple more times in case the choice is still being saved, then stop.
        pollStarted = Date.now() - POLL_LIMIT_MS + 4000;
      }
    });
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && bridge()) refresh(); });

  L4.key = { state, init, refresh, open, onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); } };
})();
