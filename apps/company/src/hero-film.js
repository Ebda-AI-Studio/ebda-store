// Pause / play for the hero film. Without this file the film still plays once and stops.
(function () {
  var v = document.querySelector('.film video');
  var b = document.querySelector('.film-btn');
  if (!v || !b || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  function label() {
    b.textContent = v.paused ? b.dataset.play : b.dataset.pause;
  }
  b.hidden = false;
  b.addEventListener('click', function () {
    if (v.paused) v.play();
    else v.pause();
  });
  ['play', 'pause', 'ended'].forEach(function (e) {
    v.addEventListener(e, label);
  });
  label();
})();
