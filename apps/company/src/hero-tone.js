// Header tone: night while a night section (.hero-night, .night) is under the header, cream otherwise (CSS reads data-hero-over on <html>). Without this file the header stays night.
(function () {
  var bands = document.querySelectorAll('.hero-night, .night');
  var bar = document.querySelector('.bar');
  if (!bands.length || !bar || !('IntersectionObserver' in window)) return;
  var under = new Set();
  var io;
  function watch() {
    if (io) io.disconnect();
    under.clear();
    var line = Math.round(bar.offsetHeight / 2);
    io = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (e) {
          if (e.isIntersecting) under.add(e.target);
          else under.delete(e.target);
        });
        document.documentElement.setAttribute('data-hero-over', under.size ? 'true' : 'false');
      },
      { rootMargin: '-' + line + 'px 0px -' + Math.max(0, innerHeight - line - 1) + 'px 0px' }
    );
    bands.forEach(function (b) {
      io.observe(b);
    });
  }
  watch();
  addEventListener('resize', watch, { passive: true });
})();
