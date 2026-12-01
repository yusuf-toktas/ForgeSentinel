/* global window, document */
// Runs before first paint so the saved theme never flashes (external file: the CSP allows no inline scripts).
(function () {
  try {
    var pref = localStorage.getItem('fs-theme') || 'system';
    var dark = pref === 'dark' || (pref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.classList.toggle('dark', dark);
  } catch (e) {
    document.documentElement.classList.add('dark');
  }
})();
