// Header tone: night while it sits over the night hero, cream once the hero has scrolled under it (CSS reads data-hero-over on <html>). Without this file the header stays night on the home.
(function () {
  var hero = document.querySelector('.hero-night');
  var bar = document.querySelector('.bar');
  if (!hero || !bar || !('IntersectionObserver' in window)) return;
  var io = new IntersectionObserver(
    function (entries) {
      document.documentElement.setAttribute(
        'data-hero-over',
        entries[0].isIntersecting ? 'true' : 'false'
      );
    },
    { rootMargin: '-' + bar.offsetHeight + 'px 0px 0px 0px' }
  );
  io.observe(hero);
})();
