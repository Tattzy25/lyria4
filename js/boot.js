/* Lyria 4 Playground — runs in <head> before first paint.
 * Keeps icon names ("play_arrow") from flashing as text while the Material Symbols font loads: icons stay as blank
 * fixed-size boxes until the font is ready.
 */
(function () {
  var root = document.documentElement;
  var FAMILY = 'Material Symbols Outlined';
  root.classList.add('icons-pending');
  if (!document.fonts) { root.classList.remove('icons-pending'); return; }
  function loaded() {
    var ok = false;
    try {
      document.fonts.forEach(function (f) { if (f.family.replace(/["']/g, '') === FAMILY && f.status === 'loaded') ok = true; });
    } catch (e) { /* ignore */ }
    return ok;
  }
  function check() {
    if (loaded()) { root.classList.remove('icons-pending'); document.fonts.removeEventListener('loadingdone', check); }
  }
  document.fonts.addEventListener('loadingdone', check);
  try { document.fonts.load('20px "' + FAMILY + '"', 'home').then(check, function () {}); } catch (e) { /* ignore */ }
  document.fonts.ready.then(check);
})();
