// The moving background behind every screen, for styles.css's wrapped section: a desert of sand dunes across the
// whole window, ridge behind ridge from the top of the window to the bottom. The wind blows left to right: the dunes
// creep downwind, each with a long sunlit windward slope and a short shaded slip face, ripples drift over the sand and
// sand streams off the crests. The dunes are translucent, each showing the ones behind it, with a sand grain over everything. The cursor is a gust: where it moves the dunes swell up under it like liquid and the
// sand blows harder and faster, the more so the faster it moves; a click is a strong gust. It is one small shader on
// the graphics card. The colours come from styles.css (--flow-*), so light and dark each have their own. It draws 60
// times a second while the cursor is busy, 30 once it rests, 15 while another window has the focus, and nothing while
// the window is hidden; with reduced motion it draws one still picture. Without WebGL2 the page stays plain. Nothing
// here changes what a screen says.
'use strict';

(() => {
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const root = document.documentElement;

  const canvas = document.createElement('canvas');
  canvas.className = 'flow';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.prepend(canvas);
  const plain = () => { canvas.remove(); root.classList.add('no-flow'); };
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'low-power', preserveDrawingBuffer: false });
  if (!gl) { plain(); return; }

  const VERT = `#version 300 es
in vec2 a;
out vec2 uv;
void main() { uv = a * 0.5 + 0.5; gl_Position = vec4(a, 0.0, 1.0); }`;

  // Six ridges, far (top) to near (bottom). x runs in window-heights, so the dunes keep their shape at any width.
  const FRAG = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 o;
uniform float t, aspect, gust, amount, light;
uniform vec2 pointer;
uniform vec3 ground, pink, lime, flame, glow;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
// One dune across a wavelength: a long rise to the crest, then a short steep slip face downwind.
float dune(float u) {
  float s = fract(u);
  float r = s < 0.74 ? s / 0.74 : (1.0 - s) / 0.26;
  return r * r * (3.0 - 2.0 * r);
}
const float N = 6.0;
// The ridge line of layer i at x, and how close to a crest that is (0 in a trough, 1 on the crest).
float ridge(float i, float x, out float crest) {
  float k = i / (N - 1.0);                       // 0 far, 1 near
  float size = mix(0.55, 1.7, k);
  float base = 0.95 - i * 0.175;
  float amp = 0.075 * size;
  float w = 0.62 * size;                          // wavelength
  float u = (x - t * mix(0.006, 0.02, k)) / w + i * 0.37;
  u += 0.22 * sin(x * 1.1 / size + i * 2.1 + t * 0.015);   // crests meander
  float d = 0.82 * dune(u) + 0.18 * dune(u * 2.3 + 0.41);
  crest = d;
  // the gust: dunes near the cursor swell up under it, with a slow liquid wobble
  vec2 q = vec2((x - pointer.x) / 0.32, (base - pointer.y) / 0.2);
  float swell = gust * 0.07 * exp(-dot(q, q)) * (1.0 + 0.25 * sin(t * 5.0 + q.x * 3.0));
  return base + amp * d + swell;
}

void main() {
  vec2 p = vec2(uv.x * aspect, uv.y);
  vec3 cols[3] = vec3[3](pink, flame, lime);
  // above the furthest ridge: a faint warm haze
  vec3 col = mix(ground, glow, 0.10 * smoothstep(0.85, 1.0, p.y) * (1.0 - light * 0.5));
  for (float i = 0.0; i < N; i += 1.0) {
    float k = i / (N - 1.0);
    float crest;
    float r = ridge(i, p.x, crest);
    if (p.y < r) {
      // the sand of this dune: sunlit on its windward rise, shaded on its slip face. The line between the two runs
      // down and back from each crest, as a slip face's shadow does, rather than straight down the window.
      vec3 sand = cols[int(mod(i, 3.0))];
      float depth = r - p.y;
      float xs = p.x + depth * 1.6, e = 0.004, c2;
      float slope = (ridge(i, xs + e, c2) - ridge(i, xs - e, c2)) / (2.0 * e);
      float lit = mix(0.38, 1.0, smoothstep(-0.18, 0.05, slope));
      vec3 c = mix(sand * 0.45, sand, lit);
      c = mix(c * 0.75, c, exp(-depth * 4.0));
      // wind ripples drifting over the sand, finer on the far dunes
      float f = mix(150.0, 70.0, k);
      float rip = sin(p.x * f + p.y * f * 0.45 + noise(p * vec2(6.0, 14.0)) * 4.0 - t * (0.5 + gust * 2.0));
      c *= 1.0 + 0.07 * rip * lit * exp(-depth * 3.0);
      // a bright edge along the crest line
      c += glow * smoothstep(0.007, 0.0, depth) * 0.55 * lit;
      // the far dunes fade into the haze
      c = mix(c, ground, 0.4 * (1.0 - k) * (1.0 - k));
      // translucent: each dune lets the ones behind it show through, thinning towards its foot
      col = mix(col, c, mix(0.1, 0.55, exp(-depth * 5.0)) * mix(0.8, 1.0, k));
    } else {
      // sand streaming downwind off the crests, harder in a gust
      float above = p.y - r;
      float wisp = noise(vec2(p.x * 16.0 - t * (0.9 + gust * 4.0) * (1.0 + k), above * 110.0 + i * 7.0));
      float spray = smoothstep(0.5, 1.0, wisp) * exp(-above / mix(0.012, 0.03, gust)) * smoothstep(0.55, 1.0, crest);
      col += glow * spray * (0.28 + 0.6 * gust);
    }
  }
  // grain: fine sand over everything, coarser and stronger on the dunes, shifting a little as the wind runs
  vec2 g = gl_FragCoord.xy;
  float grain = hash(g + floor(t * 12.0) * 17.0) - 0.5;
  float coarse = hash(floor(g / 2.0) + 3.1) - 0.5;
  col += (grain * 0.2 + coarse * 0.12) * (0.5 + 0.5 * length(col - ground));
  o = vec4(mix(ground, col, amount), 1.0);
}`;

  const shader = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader');
    return s;
  };
  let prog;
  try {
    prog = gl.createProgram();
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || 'link');
  } catch (e) {
    console.warn('flow:', e.message);
    plain();
    return;
  }
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const aLoc = gl.getAttribLocation(prog, 'a');
  gl.enableVertexAttribArray(aLoc);
  gl.vertexAttribPointer(aLoc, 2, gl.FLOAT, false, 0, 0);
  const U = {};
  for (const n of ['t', 'aspect', 'gust', 'amount', 'light', 'pointer', 'ground', 'pink', 'lime', 'flame', 'glow']) U[n] = gl.getUniformLocation(prog, n);

  // ---- colours, from styles.css ----
  const rgb = (v) => {
    const m = /#([0-9a-f]{6})/i.exec(v || '');
    if (!m) return [0, 0, 0];
    const n = parseInt(m[1], 16);
    return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  };
  const colours = () => {
    const cs = getComputedStyle(root);
    gl.uniform3fv(U.ground, rgb(cs.getPropertyValue('--flow-ground')));
    gl.uniform3fv(U.pink, rgb(cs.getPropertyValue('--flow-line-a')));
    gl.uniform3fv(U.lime, rgb(cs.getPropertyValue('--flow-line-b')));
    gl.uniform3fv(U.flame, rgb(cs.getPropertyValue('--flow-plume')));
    gl.uniform3fv(U.glow, rgb(cs.getPropertyValue('--flow-glow')));
    gl.uniform1f(U.amount, parseFloat(cs.getPropertyValue('--flow-amount')) || 1);
    gl.uniform1f(U.light, dark.matches ? 0 : 1);
  };

  // ---- the wind and the cursor ----
  let t = 40 + Math.random() * 200;   // where in the wind it starts
  let gust = 0;
  const target = [0.5, 0.5];
  const at = [0.5, 0.5];
  let lastPointer = null;
  let busyUntil = 0;
  let frame = 0;
  let last = 0;
  const wake = () => { if (!frame && !still.matches) { last = performance.now(); frame = requestAnimationFrame(tick); } };
  const aspect = () => innerWidth / Math.max(1, innerHeight);
  addEventListener('pointermove', (e) => {
    if (still.matches) return;
    const x = (e.clientX / innerWidth) * aspect(), y = 1 - e.clientY / innerHeight;
    if (lastPointer) gust = Math.min(1, gust + Math.hypot(x - lastPointer[0], y - lastPointer[1]) * 9);
    lastPointer = [x, y];
    target[0] = x; target[1] = y;
    busyUntil = performance.now() + 4000;
    wake();
  }, { passive: true });
  addEventListener('pointerdown', (e) => {
    if (still.matches) return;
    target[0] = (e.clientX / innerWidth) * aspect(); target[1] = 1 - e.clientY / innerHeight;
    gust = 1;
    busyUntil = performance.now() + 4000;
    wake();
  }, { passive: true });
  const leave = () => { lastPointer = null; };
  document.documentElement.addEventListener('pointerleave', leave, { passive: true });
  addEventListener('blur', leave);

  const size = () => {
    const w = Math.max(1, Math.round(innerWidth * devicePixelRatio * 0.6));
    const h = Math.max(1, Math.round(innerHeight * devicePixelRatio * 0.6));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.viewport(0, 0, canvas.width, canvas.height);
  };
  const draw = () => {
    size();
    gl.uniform1f(U.t, t);
    gl.uniform1f(U.aspect, canvas.width / Math.max(1, canvas.height));
    gl.uniform1f(U.gust, gust);
    gl.uniform2f(U.pointer, at[0], at[1]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  function tick(now) {
    frame = requestAnimationFrame(tick);
    const gap = now - last;
    // every frame while the cursor is busy, 30 a second at rest, 15 while another window has the focus
    const rate = now < busyUntil ? 0 : document.hasFocus() ? 1000 / 30 : 1000 / 15;
    if (gap < rate - 2) return;
    last = now;
    const dt = Math.min(Math.max(gap, 8) / 1000, 1 / 10);
    // the wind runs faster in a gust; the gust dies down over a few seconds; the swell follows the cursor softly
    t += dt * (1 + gust * 5);
    gust *= Math.exp(-dt * 0.9);
    const follow = 1 - Math.exp(-dt * 4);
    at[0] += (target[0] - at[0]) * follow;
    at[1] += (target[1] - at[1]) * follow;
    draw();
  }
  const run = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    if (still.matches) { gust = 0; requestAnimationFrame(draw); } else wake();
  };

  colours();
  draw();
  run();
  still.addEventListener('change', run);
  dark.addEventListener('change', () => { colours(); draw(); });
  addEventListener('resize', () => { if (still.matches || !frame) draw(); });
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); cancelAnimationFrame(frame); frame = 0; plain(); });
})();
