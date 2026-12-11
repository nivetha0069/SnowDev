// The moving background behind every screen, for styles.css's wrapped section: ink in water across the whole window.
// It is a small fluid simulation on the graphics card (stable fluids with vorticity, so eddies curl up on their own):
// a plume of colour keeps pouring in at the top and winds down through the middle, a slow current keeps everything
// turning, and now and then a fresh drop of ink lands somewhere. The cursor pushes the water and pours ink into it,
// denser the faster it moves; a click drops a bright burst. The grain over the page gives it its speckle. The colours
// come from styles.css (--flow-*), so light and dark each have their own. It draws 60 times a second while the cursor
// is busy, 30 once it rests, 15 while another window has the focus, and nothing while the window is hidden; with
// reduced motion it settles one still picture. Without WebGL2 the page stays plain. Nothing here changes what a screen says.
'use strict';

(() => {
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const root = document.documentElement;
  const SIM = 128;              // the water's grid, on the window's short side
  const DYE = 720;              // the ink's grid
  const PRESSURE_STEPS = 10;
  const SPLAT_FORCE = 5200;

  const canvas = document.createElement('canvas');
  canvas.className = 'flow';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.prepend(canvas);
  const plain = () => { canvas.remove(); root.classList.add('no-flow'); };
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'low-power', preserveDrawingBuffer: false });
  if (!gl || !gl.getExtension('EXT_color_buffer_float')) { plain(); return; }

  // ---- shaders ----
  const VERT = `#version 300 es
in vec2 a;
uniform vec2 texel;
out vec2 vUv, vL, vR, vT, vB;
void main() {
  vUv = a * 0.5 + 0.5;
  vL = vUv - vec2(texel.x, 0.0); vR = vUv + vec2(texel.x, 0.0);
  vT = vUv + vec2(0.0, texel.y); vB = vUv - vec2(0.0, texel.y);
  gl_Position = vec4(a, 0.0, 1.0);
}`;
  const H = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 vUv, vL, vR, vT, vB;
out vec4 o;
`;
  const FRAG = {
    fade: `${H}uniform sampler2D u; uniform float value;
void main() { o = value * texture(u, vUv); }`,
    splat: `${H}uniform sampler2D u; uniform float aspect, radius; uniform vec3 color; uniform vec2 point;
void main() {
  vec2 p = vUv - point; p.x *= aspect;
  o = vec4(texture(u, vUv).xyz + exp(-dot(p, p) / radius) * color, 1.0);
}`,
    advect: `${H}uniform sampler2D vel, src; uniform vec2 velTexel; uniform float dt, dissipation;
void main() {
  vec2 c = vUv - dt * texture(vel, vUv).xy * velTexel;
  o = vec4(texture(src, c).xyz / (1.0 + dissipation * dt), 1.0);
}`,
    divergence: `${H}uniform sampler2D vel;
void main() {
  float L = texture(vel, vL).x, R = texture(vel, vR).x, T = texture(vel, vT).y, B = texture(vel, vB).y;
  vec2 C = texture(vel, vUv).xy;
  if (vL.x < 0.0) L = -C.x; if (vR.x > 1.0) R = -C.x; if (vT.y > 1.0) T = -C.y; if (vB.y < 0.0) B = -C.y;
  o = vec4(0.5 * (R - L + T - B), 0.0, 0.0, 1.0);
}`,
    curl: `${H}uniform sampler2D vel;
void main() {
  float L = texture(vel, vL).y, R = texture(vel, vR).y, T = texture(vel, vT).x, B = texture(vel, vB).x;
  o = vec4(0.5 * (R - L - T + B), 0.0, 0.0, 1.0);
}`,
    vorticity: `${H}uniform sampler2D vel, curl; uniform float strength, dt;
void main() {
  float L = texture(curl, vL).x, R = texture(curl, vR).x, T = texture(curl, vT).x, B = texture(curl, vB).x, C = texture(curl, vUv).x;
  vec2 f = 0.5 * vec2(abs(T) - abs(B), abs(R) - abs(L));
  f /= length(f) + 0.0001;
  f *= strength * C; f.y *= -1.0;
  o = vec4(clamp(texture(vel, vUv).xy + f * dt, -1000.0, 1000.0), 0.0, 1.0);
}`,
    pressure: `${H}uniform sampler2D p, div;
void main() {
  float L = texture(p, vL).x, R = texture(p, vR).x, T = texture(p, vT).x, B = texture(p, vB).x;
  o = vec4((L + R + B + T - texture(div, vUv).x) * 0.25, 0.0, 0.0, 1.0);
}`,
    gradient: `${H}uniform sampler2D p, vel;
void main() {
  float L = texture(p, vL).x, R = texture(p, vR).x, T = texture(p, vT).x, B = texture(p, vB).x;
  o = vec4(texture(vel, vUv).xy - vec2(R - L, T - B), 0.0, 1.0);
}`,
    // the slow current that keeps the water turning when nobody touches it: the curl of a drifting noise field
    stir: `${H}uniform sampler2D vel; uniform float t, dt, strength, aspect;
float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float field(vec2 p) { return noise(p) + 0.5 * noise(p * 2.03 + 7.1); }
void main() {
  vec2 p = vec2(vUv.x * aspect, vUv.y) * 1.8 + vec2(t * 0.021, -t * 0.013);
  float e = 0.02;
  float dx = field(p + vec2(e, 0.0)) - field(p - vec2(e, 0.0));
  float dy = field(p + vec2(0.0, e)) - field(p - vec2(0.0, e));
  o = vec4(texture(vel, vUv).xy + vec2(dy, -dx) / (2.0 * e) * strength * dt, 0.0, 1.0);
}`,
    show: `${H}uniform sampler2D dye; uniform vec3 ground; uniform float amount, light;
void main() {
  vec3 d = max(texture(dye, vUv).rgb, 0.0);
  float a = clamp(max(d.r, max(d.g, d.b)), 0.0, 1.0);
  vec3 ink = d / max(a, 0.001);
  // the ink never gets brighter than text can stand on: deep in the dark, pale in the light
  vec3 col = mix(ground, light < 0.5 ? ink * 0.72 : mix(ink, vec3(1.0), 0.35), pow(a, 1.35) * amount);
  if (light < 0.5) col += max(d - 1.0, 0.0) * 0.16 * amount;   // the densest ink burns a little hotter, as in the plume
  o = vec4(col, 1.0);
}`,
  };

  const compile = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader');
    return s;
  };
  let P;
  try {
    const vert = compile(gl.VERTEX_SHADER, VERT);
    P = Object.fromEntries(Object.entries(FRAG).map(([name, src]) => {
      const prog = gl.createProgram();
      gl.attachShader(prog, vert);
      gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, src));
      gl.bindAttribLocation(prog, 0, 'a');
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || 'link');
      const u = { texel: gl.getUniformLocation(prog, 'texel') };
      for (let i = 0; i < gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS); i++) {
        const n = gl.getActiveUniform(prog, i).name;
        u[n] = gl.getUniformLocation(prog, n);
      }
      return [name, { prog, u }];
    }));
  } catch (err) {
    console.warn('flow: no WebGL2 background', err);
    plain();
    return;
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  // ---- textures the simulation draws into ----
  const target = (w, h) => {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    return { tex, fb, w, h, tx: 1 / w, ty: 1 / h, free: () => { gl.deleteTexture(tex); gl.deleteFramebuffer(fb); } };
  };
  const pair = (w, h) => {
    const p = { read: target(w, h), write: target(w, h) };
    p.swap = () => { [p.read, p.write] = [p.write, p.read]; };
    p.free = () => { p.read.free(); p.write.free(); };
    return p;
  };
  const grid = (n) => {
    const aspect = innerWidth / Math.max(1, innerHeight);
    return aspect >= 1 ? [Math.round(n * aspect), n] : [n, Math.round(n / aspect)];
  };
  let vel, dye, pressure, div, curl;
  const build = () => {
    for (const t of [vel, dye, pressure, div, curl]) t?.free();
    const [sw, sh] = grid(SIM), [dw, dh] = grid(DYE);
    vel = pair(sw, sh); dye = pair(dw, dh); pressure = pair(sw, sh);
    div = target(sw, sh); curl = target(sw, sh);
  };

  // run one program into a target (null: the window), with the neighbour spacing of the given grid
  let unit = 0;
  let current = null;
  const use = (p) => { gl.useProgram(p.prog); current = p; unit = 0; return p.u; };
  const tex = (loc, t) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t.tex); gl.uniform1i(loc, unit); unit++; };
  const blit = (out, spacing = out) => {
    if (current.u.texel && spacing) gl.uniform2f(current.u.texel, spacing.tx, spacing.ty);
    if (out) { gl.bindFramebuffer(gl.FRAMEBUFFER, out.fb); gl.viewport(0, 0, out.w, out.h); }
    else { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, canvas.width, canvas.height); }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  // ---- the colours, from styles.css ----
  const rgb = (v) => { const h = String(v).trim().replace('#', ''); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255 || 0); };
  let C = {};
  const colours = () => {
    const cs = getComputedStyle(root);
    C = {
      ground: rgb(cs.getPropertyValue('--flow-ground')), a: rgb(cs.getPropertyValue('--flow-line-a')), b: rgb(cs.getPropertyValue('--flow-line-b')),
      plume: rgb(cs.getPropertyValue('--flow-plume')), glow: rgb(cs.getPropertyValue('--flow-glow')),
      amount: parseFloat(cs.getPropertyValue('--flow-amount')) || 1, light: dark.matches ? 0 : 1,
    };
  };
  const scale = (c, k) => c.map((v) => v * k);

  // ---- the water ----
  const splat = (x, y, dx, dy, color, radius) => {
    const aspect = canvas.width / Math.max(1, canvas.height);
    const r = radius * Math.max(aspect, 1);
    let u = use(P.splat);
    tex(u.u, vel.read); gl.uniform1f(u.aspect, aspect); gl.uniform2f(u.point, x, y); gl.uniform3f(u.color, dx, dy, 0); gl.uniform1f(u.radius, r);
    blit(vel.write); vel.swap();
    u = use(P.splat);
    tex(u.u, dye.read); gl.uniform1f(u.aspect, aspect); gl.uniform2f(u.point, x, y); gl.uniform3f(u.color, color[0], color[1], color[2]); gl.uniform1f(u.radius, r);
    blit(dye.write); dye.swap();
  };

  let t = Math.random() * 1000;
  let nextDrop = 0;
  const ambient = (dt) => {
    const k = dt * 30;
    // the plume, wandering slowly across the top and pouring down
    const x = 0.58 + 0.13 * Math.sin(t * 0.13) + 0.05 * Math.sin(t * 0.41);
    splat(x, 0.99, 30 * Math.sin(t * 0.37) * k, -55 * k, scale(C.plume, 0.05 * k), 0.0014);
    splat(x, 0.99, 0, 0, scale(C.glow, 0.035 * k), 0.0005);
    // and now and then a fresh drop of ink somewhere
    if (t > nextDrop) {
      nextDrop = t + 2.6 + Math.random() * 2.4;
      const ang = Math.random() * Math.PI * 2;
      splat(Math.random(), Math.random() * 0.9, Math.cos(ang) * 220, Math.sin(ang) * 220, scale(Math.random() < 0.55 ? C.a : C.b, 0.32), 0.0016);
    }
  };

  const step = (dt) => {
    t += dt;
    let u = use(P.curl); tex(u.vel, vel.read); blit(curl, vel.read);
    u = use(P.vorticity); tex(u.vel, vel.read); tex(u.curl, curl); gl.uniform1f(u.strength, 12); gl.uniform1f(u.dt, dt); blit(vel.write, vel.read); vel.swap();
    u = use(P.stir); tex(u.vel, vel.read); gl.uniform1f(u.t, t); gl.uniform1f(u.dt, dt); gl.uniform1f(u.strength, 6); gl.uniform1f(u.aspect, vel.read.w / vel.read.h); blit(vel.write, vel.read); vel.swap();
    u = use(P.divergence); tex(u.vel, vel.read); blit(div, vel.read);
    u = use(P.fade); tex(u.u, pressure.read); gl.uniform1f(u.value, 0.8); blit(pressure.write, vel.read); pressure.swap();
    for (let i = 0; i < PRESSURE_STEPS; i++) {
      u = use(P.pressure); tex(u.p, pressure.read); tex(u.div, div); blit(pressure.write, vel.read); pressure.swap();
    }
    u = use(P.gradient); tex(u.p, pressure.read); tex(u.vel, vel.read); blit(vel.write, vel.read); vel.swap();
    u = use(P.advect); tex(u.vel, vel.read); tex(u.src, vel.read); gl.uniform2f(u.velTexel, vel.read.tx, vel.read.ty); gl.uniform1f(u.dt, dt); gl.uniform1f(u.dissipation, 0.18); blit(vel.write, vel.read); vel.swap();
    u = use(P.advect); tex(u.vel, vel.read); tex(u.src, dye.read); gl.uniform2f(u.velTexel, vel.read.tx, vel.read.ty); gl.uniform1f(u.dt, dt); gl.uniform1f(u.dissipation, 0.75); blit(dye.write, vel.read); dye.swap();
    ambient(dt);
  };

  const size = () => {
    const w = Math.max(1, Math.round(innerWidth * devicePixelRatio * 0.75));
    const h = Math.max(1, Math.round(innerHeight * devicePixelRatio * 0.75));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  };
  const show = () => {
    size();
    const u = use(P.show);
    tex(u.dye, dye.read); gl.uniform3f(u.ground, C.ground[0], C.ground[1], C.ground[2]); gl.uniform1f(u.amount, C.amount); gl.uniform1f(u.light, C.light);
    blit(null, null);
  };

  // ---- the cursor ----
  const pending = [];
  let lastPointer = null;
  let busyUntil = 0;
  let turn = 0;
  let frame = 0;
  let last = 0;
  const wake = () => { if (!frame && !still.matches) { last = performance.now(); frame = requestAnimationFrame(tick); } };
  addEventListener('pointermove', (e) => {
    if (still.matches) return;
    const x = e.clientX / innerWidth, y = 1 - e.clientY / innerHeight;
    if (lastPointer) {
      const dx = x - lastPointer[0], dy = y - lastPointer[1];
      const speed = Math.hypot(dx, dy);
      if (speed > 0.0004) {
        const ink = Math.min(0.9, 0.12 + speed * 14);   // denser ink the faster the cursor moves
        turn = (turn + 1) % 90;
        pending.push([x, y, dx * SPLAT_FORCE * (innerWidth / Math.max(1, innerHeight)), dy * SPLAT_FORCE, scale(turn < 60 ? C.a : C.b, ink), 0.0022]);
      }
    }
    lastPointer = [x, y];
    busyUntil = performance.now() + 4000;
    wake();
  }, { passive: true });
  addEventListener('pointerdown', (e) => {
    if (still.matches) return;
    const x = e.clientX / innerWidth, y = 1 - e.clientY / innerHeight;
    pending.push([x, y, 0, 0, scale(C.glow, 1.4), 0.004]);
    pending.push([x, y, 0, 0, scale(C.plume, 1.1), 0.012]);
    busyUntil = performance.now() + 4000;
    wake();
  }, { passive: true });
  const leave = () => { lastPointer = null; };
  document.documentElement.addEventListener('pointerleave', leave, { passive: true });
  addEventListener('blur', leave);

  // ---- running ----
  function tick(now) {
    frame = requestAnimationFrame(tick);
    const gap = now - last;
    // every frame while the cursor is busy, 30 a second at rest, 15 while another window has the focus
    const rate = now < busyUntil ? 0 : document.hasFocus() ? 1000 / 30 : 1000 / 15;
    if (gap < rate - 2) return;
    last = now;
    const dt = Math.min(Math.max(gap, 8) / 1000, 1 / 20);
    while (pending.length) splat(...pending.shift());
    step(dt);
    show();
  }
  const settle = () => { for (let i = 0; i < 240; i++) step(1 / 30); show(); };
  const run = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    if (still.matches) requestAnimationFrame(settle);
    else wake();
  };

  colours();
  size();
  build();
  for (let i = 0; i < 150; i++) step(1 / 30);   // start with the water already moving, not an empty window
  show();
  run();
  still.addEventListener('change', run);
  dark.addEventListener('change', () => { colours(); show(); });
  let resized = 0;
  addEventListener('resize', () => {
    clearTimeout(resized);
    resized = setTimeout(() => { build(); for (let i = 0; i < 90; i++) step(1 / 30); show(); }, 200);
  });
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); cancelAnimationFrame(frame); frame = 0; plain(); });
})();
