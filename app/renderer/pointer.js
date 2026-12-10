// The cursor, for styles.css's wrapped section: on the story row under it, --tx and --ty (-0.5 to 0.5), which lean the
// row towards the cursor. One update per frame. Nothing here changes what a screen says; with reduced motion nothing is
// set. (The dunes behind the screens follow the cursor themselves, in flow.js.)
'use strict';

(() => {
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let pending = null;
  let frame = 0;

  const paint = () => {
    frame = 0;
    const e = pending;
    if (!e || still.matches) return;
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
