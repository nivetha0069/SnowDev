// The cursor, for styles.css's wrapped section. On the page: --px and --py, from -0.5 to 0.5, which slide the dunes
// at the foot of the window. On the story row under the cursor: --tx and --ty (-0.5 to 0.5), which lean it towards the
// cursor. One update per frame. Nothing here changes what a screen says; with reduced motion nothing is set.
'use strict';

(() => {
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const root = document.documentElement;
  let pending = null;
  let frame = 0;

  const paint = () => {
    frame = 0;
    const e = pending;
    if (!e || still.matches) return;
    root.style.setProperty('--px', (e.clientX / innerWidth - 0.5).toFixed(3));
    root.style.setProperty('--py', (e.clientY / innerHeight - 0.5).toFixed(3));
    const row = e.target instanceof Element ? e.target.closest('.run-row') : null;
    if (!row) return;
    const r = row.getBoundingClientRect();
    row.style.setProperty('--tx', ((e.clientX - r.left) / r.width - 0.5).toFixed(3));
    row.style.setProperty('--ty', ((e.clientY - r.top) / r.height - 0.5).toFixed(3));
  };

  addEventListener('pointermove', (e) => {
    pending = e;
    if (!frame) frame = requestAnimationFrame(paint);
  }, { passive: true });
})();
