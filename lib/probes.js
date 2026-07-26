/* eslint-disable no-var */
/**
 * Installed with page.addInitScript, so it runs before any page script.
 *
 * The point is to observe whether the page's own JavaScript ever asks about the user's
 * motion preference. CSS-level checks cannot see script-driven animation, and a page that
 * spins a requestAnimationFrame loop forever without consulting
 * matchMedia('(prefers-reduced-motion: reduce)') is the case a CSS-only audit misses.
 *
 * Wrapping host functions is intrusive, so it stays minimal: count calls, record query
 * strings, always delegate to the original. Nothing here changes page behaviour.
 */
(function () {
  var probes = {
    rafCount: 0,
    intervalCount: 0,
    mediaQueries: [],
    startedAt: Date.now(),
  };
  Object.defineProperty(probes, 'windowMs', {
    enumerable: true,
    get: function () { return Date.now() - probes.startedAt; },
  });
  window.__a11yProbes = probes;

  var raf = window.requestAnimationFrame;
  if (typeof raf === 'function') {
    window.requestAnimationFrame = function (cb) {
      probes.rafCount += 1;
      return raf.call(window, cb);
    };
  }

  var si = window.setInterval;
  if (typeof si === 'function') {
    window.setInterval = function () {
      probes.intervalCount += 1;
      return si.apply(window, arguments);
    };
  }

  var mm = window.matchMedia;
  if (typeof mm === 'function') {
    window.matchMedia = function (q) {
      probes.mediaQueries.push(String(q));
      return mm.call(window, q);
    };
  }
}());
