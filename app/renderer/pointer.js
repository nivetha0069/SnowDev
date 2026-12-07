// The cursor, for styles.css's wrapped section. On the page: --px and --py, from -0.5 to 0.5, which move the shapes
// behind the pages. On the card, lane or story row under the cursor: data-lit, --mx and --my (where the cursor is in
// it, for the disc that follows it), and --tx and --ty (-0.5 to 0.5, for the lean of a story row). One update per
// frame. Nothing here changes what a screen says; with reduced motion the shapes and rows stay still.
'use strict';

(() => {
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const root = document.documentElement;
  const SURFACES = '.card, .lane, .run-row, .criterion';
  let pending = null;
  let frame = 0;
  let lit = null;

  const light = (el) => {
    if (lit === el) return;
    lit?.removeAttribute('data-lit');
    lit = el;
    lit?.setAttribute('data-lit', '');
  };

  const paint = () => {
    frame = 0;
    const e = pending;
    if (!e) return;
    if (!still.matches) {
      root.style.setProperty('--px', (e.clientX / innerWidth - 0.5).toFixed(3));
      root.style.setProperty('--py', (e.clientY / innerHeight - 0.5).toFixed(3));
    }
    const el = e.target instanceof Element ? e.target.closest(SURFACES) : null;
    light(el);
    if (!el) return;
    const r = el.getBoundingClientRect();
    el.style.setProperty('--mx', `${Math.round(e.clientX - r.left)}px`);
    el.style.setProperty('--my', `${Math.round(e.clientY - r.top)}px`);
    if (!still.matches) {
      el.style.setProperty('--tx', ((e.clientX - r.left) / r.width - 0.5).toFixed(3));
      el.style.setProperty('--ty', ((e.clientY - r.top) / r.height - 0.5).toFixed(3));
    }
  };

  addEventListener('pointermove', (e) => {
    pending = e;
    if (!frame) frame = requestAnimationFrame(paint);
  }, { passive: true });
  document.documentElement.addEventListener('pointerleave', () => { pending = null; light(null); });
  addEventListener('blur', () => light(null));
})();
