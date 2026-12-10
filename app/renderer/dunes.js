// The dunes at the foot of the window, for styles.css's wrapped section: Barbie pink far back, flame orange, acid lime
// in front. Each crest is a row of points on springs, tied to their neighbours, so the sand behaves like a liquid: it
// swells up towards the cursor as it passes, wobbles back when the cursor leaves, and a click splashes it, sending
// ripples out along the crest. The physics only runs while something moves and stops once the surface settles, so a
// still window costs nothing. The slow drift of each layer is CSS (transforms). Nothing here changes what a screen says;
// with reduced motion the dunes are drawn once and stay still.
'use strict';

(() => {
  const NS = 'http://www.w3.org/2000/svg';
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const W = 1600, H = 1000, X0 = -200, X1 = 1800, STEP = 50;

  // each crest as cubic segments [x0 y0 c1x c1y c2x c2y x1 y1 ...] in a 1600 x 1000 box stretched over the window
  const LAYERS = [
    { name: 'pink', gain: 1, stops: [[0, '#ff8fd0'], [0.4, '#ff3fa4'], [1, '#a3105f']], fade: [650, 900, 0],
      crest: [-200, 760, 150, 700, 470, 790, 800, 740, 1060, 700, 1290, 650, 1800, 665], ripple: [980, 1640] },
    { name: 'orange', gain: 0.9, stops: [[0, '#ffb36b'], [0.4, '#ff5a1f'], [1, '#b33400']], fade: [770, 990, 0],
      crest: [-200, 860, 170, 800, 540, 890, 860, 845, 1110, 810, 1340, 770, 1800, 790], ripple: [-40, 820] },
    { name: 'lime', gain: 0.8, stops: [[0, '#ecff9a'], [0.4, '#c6f432'], [1, '#6f9a08']], fade: [850, 990, 0.35],
      crest: [-200, 915, 220, 870, 580, 940, 920, 900, 1170, 872, 1400, 850, 1800, 865], ripple: [1060, 1700] },
  ];

  // the resting height of a crest at each point of the grid, from its curve
  const restingHeights = (c) => {
    const pts = [];
    for (let s = 0; s + 7 < c.length; s += 6) {
      for (let k = 0; k <= 60; k++) {
        const t = k / 60, u = 1 - t;
        const a = u * u * u, b = 3 * u * u * t, d = 3 * u * t * t, e = t * t * t;
        pts.push([a * c[s] + b * c[s + 2] + d * c[s + 4] + e * c[s + 6], a * c[s + 1] + b * c[s + 3] + d * c[s + 5] + e * c[s + 7]]);
      }
    }
    const out = [];
    for (let x = X0; x <= X1; x += STEP) {
      let j = 1;
      while (j < pts.length - 1 && pts[j][0] < x) j++;
      const [xa, ya] = pts[j - 1], [xb, yb] = pts[j];
      out.push(ya + (yb - ya) * ((x - xa) / (xb - xa || 1)));
    }
    return out;
  };

  const el = (tag, attrs, parent) => {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (parent) parent.append(n);
    return n;
  };

  // a smooth line through the points (Catmull-Rom as cubic curves)
  const smooth = (xs, ys) => {
    let d = `M${xs[0]} ${ys[0].toFixed(1)}`;
    for (let i = 0; i < xs.length - 1; i++) {
      const i0 = Math.max(i - 1, 0), i3 = Math.min(i + 2, xs.length - 1);
      d += `C${(xs[i] + (xs[i + 1] - xs[i0]) / 6).toFixed(1)} ${(ys[i] + (ys[i + 1] - ys[i0]) / 6).toFixed(1)} `
        + `${(xs[i + 1] - (xs[i3] - xs[i]) / 6).toFixed(1)} ${(ys[i + 1] - (ys[i3] - ys[i]) / 6).toFixed(1)} `
        + `${xs[i + 1]} ${ys[i + 1].toFixed(1)}`;
    }
    return d;
  };

  const box = document.createElement('div');
  box.className = 'dunes';
  box.setAttribute('aria-hidden', 'true');
  document.body.prepend(box);

  const xs = [];
  for (let x = X0; x <= X1; x += STEP) xs.push(x);
  const n = xs.length;

  const layers = LAYERS.map((L) => {
    const svg = el('svg', { class: `dune dune-${L.name}`, viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', focusable: 'false' }, box);
    const defs = el('defs', {}, svg);
    const g = el('linearGradient', { id: `dune-${L.name}-fill`, x1: '0.15', y1: '0', x2: '0.55', y2: '1' }, defs);
    for (const [o, c] of L.stops) el('stop', { offset: o, 'stop-color': c }, g);
    const f = el('linearGradient', { id: `dune-${L.name}-fade`, gradientUnits: 'userSpaceOnUse', x1: 0, y1: L.fade[0], x2: 0, y2: L.fade[1] }, defs);
    el('stop', { offset: 0, 'stop-color': '#fff' }, f);
    el('stop', { offset: 1, 'stop-color': '#fff', 'stop-opacity': L.fade[2] }, f);
    const m = el('mask', { id: `dune-${L.name}-mask` }, defs);
    el('rect', { x: X0, y: 0, width: X1 - X0, height: 1100, fill: `url(#dune-${L.name}-fade)` }, m);
    const group = el('g', { mask: `url(#dune-${L.name}-mask)` }, svg);
    const body = el('path', { fill: `url(#dune-${L.name}-fill)` }, group);
    const ripple = el('path', { fill: 'none', stroke: '#fff', 'stroke-opacity': '0.3', 'stroke-width': '3', 'stroke-linecap': 'round' }, group);
    const rest = restingHeights(L.crest);
    const from = xs.findIndex((x) => x >= L.ripple[0]);
    const to = xs.findLastIndex((x) => x <= L.ripple[1]);
    return { L, svg, body, ripple, rest, from, to, d: new Float32Array(n), v: new Float32Array(n), awake: true };
  });

  const draw = (y) => {
    const ys = Array.from(y.d, (d, i) => y.rest[i] + d);
    y.body.setAttribute('d', `${smooth(xs, ys)}V1100H${X0}Z`);
    y.ripple.setAttribute('d', smooth(xs.slice(y.from, y.to + 1), ys.slice(y.from, y.to + 1).map((v) => v + 26)));
  };
  layers.forEach(draw);

  // the cursor in each layer's own box (the layers drift and lean, so each is measured as it stands)
  let pointer = null;
  let lastMove = 0;
  let frame = 0;
  let last = 0;
  const local = (y, e) => {
    const r = y.svg.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H];
  };

  const SPRING = 0.012, TIE = 0.09, DRAG = 0.045, PULL = 0.07, REACH = 170, NEAR = 280, LIFT = 140;

  const step = () => {
    for (const y of layers) {
      const { d, v, rest } = y;
      let at = null;
      if (pointer) at = local(y, pointer);
      for (let i = 0; i < n; i++) {
        let a = -SPRING * d[i] - DRAG * v[i];
        a += TIE * ((i > 0 ? d[i - 1] : 0) + (i < n - 1 ? d[i + 1] : 0) - 2 * d[i]);
        if (at) {
          const w = Math.exp(-(((xs[i] - at[0]) / REACH) ** 2));
          const gap = at[1] - rest[i];
          const near = Math.exp(-((gap / NEAR) ** 2));
          if (w * near > 0.01) {
            const want = Math.max(-LIFT, Math.min(LIFT * 0.35, gap * 0.55)) * y.L.gain;
            a += PULL * w * near * (want - d[i]);
          }
        }
        v[i] += a;
      }
      let moving = 0, lifted = 0;
      for (let i = 0; i < n; i++) { d[i] += v[i]; moving += Math.abs(v[i]); lifted += Math.abs(d[i]); }
      // asleep once it stops moving: held up under a resting cursor, or back at rest once the cursor has gone
      y.awake = moving > 0.02 * n || (!pointer && lifted > 0.05 * n);
    }
  };

  const tick = (now) => {
    frame = 0;
    const steps = Math.min(4, Math.max(1, Math.round((now - (last || now - 16.7)) / 16.7)));
    last = now;
    for (let s = 0; s < steps; s++) step();
    let any = false;
    for (const y of layers) {
      draw(y);
      if (y.awake) any = true;
    }
    if (any || now - lastMove < 400) frame = requestAnimationFrame(tick);
    else last = 0;
  };
  const wake = () => { if (!frame) frame = requestAnimationFrame(tick); };

  addEventListener('pointermove', (e) => {
    if (still.matches) return;
    pointer = e;
    lastMove = performance.now();
    wake();
  }, { passive: true });
  const leave = () => { pointer = null; wake(); };
  document.documentElement.addEventListener('pointerleave', leave, { passive: true });
  addEventListener('blur', leave);

  // a click splashes the sand under it
  addEventListener('pointerdown', (e) => {
    if (still.matches) return;
    for (const y of layers) {
      const [cx, cy] = local(y, e);
      for (let i = 0; i < n; i++) {
        const w = Math.exp(-(((xs[i] - cx) / 90) ** 2));
        const near = Math.exp(-(((cy - y.rest[i]) / NEAR) ** 2));
        y.v[i] += 7 * w * near * y.L.gain;
      }
    }
    lastMove = performance.now();
    wake();
  }, { passive: true });

  still.addEventListener('change', () => {
    if (!still.matches) return;
    pointer = null;
    for (const y of layers) { y.d.fill(0); y.v.fill(0); draw(y); }
  });
})();
