/* The phone menu is a <details>, which works without script but never closes by itself. */
(function () {
  var menu = document.querySelector('details.menu');
  if (!menu) return;
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' || !menu.open) return;
    menu.open = false;
    menu.querySelector('summary').focus();
  });
  // pointerdown, not click: iOS Safari sends no click to the document for a tap on plain content
  document.addEventListener('pointerdown', function (e) {
    if (menu.open && !menu.contains(e.target)) menu.open = false;
  });
})();
