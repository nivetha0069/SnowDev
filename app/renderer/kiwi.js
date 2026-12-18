// The kiwi's sounds and squish. Every sound is made here with Web Audio (no sound files, nothing fetched): filtered
// noise for the juicy, wet part and short sine blips for the seeds. Each animation is a class this file puts on for one
// run (styles.css, the kiwi feel section) and takes off again, so nothing moves or plays while you leave kiwistack alone.
//   press a button          squish: squashes, then wobbles back like jelly
//   change tab or screen    slosh
//   a role starts           slosh
//   a role finishes         juicy: a slosh and two seed pops
//   a role ends badly       squelch
//   good or bad note        juicy or squelch
// Sounds can be turned off in Settings, Appearance (saved on this computer). With reduced motion turned on in Windows
// nothing wobbles; the sounds follow their own switch.
import { state } from './state.js';

const SOUND_KEY = 'kiwistack.sounds';
export const soundsOn = () => localStorage.getItem(SOUND_KEY) !== 'off';
export function setSounds(on) { localStorage.setItem(SOUND_KEY, on ? 'on' : 'off'); if (on) play('juicy'); }

let ctx = null;
let master = null;
let noiseBuf = null;
function audio() {
  if (!ctx) {
    ctx = new AudioContext();
    master = ctx.createGain();
    master.gain.value = 0.35;
    master.connect(ctx.destination);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

/** A gain that swells in and dies away: the shape of every sound here. */
function envelope(c, t, peak, attack, length) {
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + length);
  g.connect(master);
  return g;
}

/** Wet noise: a burst of noise through a filter whose frequency slides (or wobbles) from `from` to `to`. */
function wet(c, t, { type = 'bandpass', from, to, q = 2, peak, length, wobble = 0, pan = 0 }) {
  const src = c.createBufferSource();
  src.buffer = noiseBuf;
  src.playbackRate.value = 0.8 + Math.random() * 0.4;
  const f = c.createBiquadFilter();
  f.type = type; f.Q.value = q;
  f.frequency.setValueAtTime(from, t);
  f.frequency.exponentialRampToValueAtTime(to, t + length);
  if (wobble) { // the slosh: the filter swings back and forth a few times as it slides
    const lfo = c.createOscillator(); const depth = c.createGain();
    lfo.frequency.value = wobble; depth.gain.value = from * 0.35;
    lfo.connect(depth).connect(f.frequency); lfo.start(t); lfo.stop(t + length);
  }
  const p = c.createStereoPanner(); p.pan.value = pan;
  src.connect(f).connect(p).connect(envelope(c, t, peak, 0.012, length));
  src.start(t, Math.random() * 0.5); src.stop(t + length + 0.02);
}

/** A blip that bends from one pitch to another: the bloop under a squish, a seed popping. */
function blip(c, t, { from, to, peak, length, type = 'sine' }) {
  const o = c.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(from, t);
  o.frequency.exponentialRampToValueAtTime(to, t + length);
  o.connect(envelope(c, t, peak, 0.006, length));
  o.start(t); o.stop(t + length + 0.02);
}

const SOUNDS = {
  squish(c, t) {
    wet(c, t, { from: 2200, to: 380, q: 3, peak: 0.5, length: 0.13 });
    blip(c, t, { from: 340, to: 150, peak: 0.22, length: 0.11 });
  },
  slosh(c, t) {
    wet(c, t, { type: 'lowpass', from: 1500, to: 500, q: 6, peak: 0.42, length: 0.34, wobble: 9, pan: -0.3 });
    wet(c, t + 0.07, { type: 'lowpass', from: 1100, to: 420, q: 5, peak: 0.25, length: 0.26, wobble: 7, pan: 0.3 });
  },
  pop(c, t) {
    blip(c, t, { from: 700, to: 1600, peak: 0.16, length: 0.05 });
  },
  juicy(c, t) {
    SOUNDS.slosh(c, t);
    SOUNDS.pop(c, t + 0.16);
    blip(c, t + 0.24, { from: 900, to: 2000, peak: 0.13, length: 0.05 });
  },
  squelch(c, t) {
    wet(c, t, { type: 'lowpass', from: 420, to: 110, q: 8, peak: 0.6, length: 0.3, wobble: 14 });
    blip(c, t, { from: 130, to: 62, peak: 0.25, length: 0.26, type: 'triangle' });
  },
};

let last = 0;
/** Plays one of the kiwi sounds, unless they are off or kiwistack is taking screenshots. */
export function play(name) {
  if (!soundsOn() || state.info?.screenshot || !SOUNDS[name]) return;
  const now = performance.now();
  if (now - last < 45) return; // two things at once (a click that also changes the screen) sound once
  last = now;
  try { const c = audio(); SOUNDS[name](c, c.currentTime + 0.005); } catch { /* no audio device: stay quiet */ }
}

/** Runs a one-off animation class on an element, and takes it off when it ends so it can run again. */
export function wobble(el, cls) {
  if (!el || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  el.classList.remove(cls);
  void el.offsetWidth; // restart it if it is still running
  el.classList.add(cls);
  el.addEventListener('animationend', () => el.classList.remove(cls), { once: true });
}

// ---- presses -------------------------------------------------------------------------------------------------------

const PRESSABLE = '.btn, .nav button, .tabs button, .choice, .filters button, .brand-mark';
document.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  const el = e.target.closest(PRESSABLE);
  if (el && !el.disabled) {
    play(el.closest('.nav, .tabs') ? 'slosh' : 'squish'); // held down, it stays squashed (styles.css :active)
    return;
  }
  // a story row: a splash of kiwi from where you pressed
  const row = e.target.closest('.run-row');
  if (row) {
    const r = row.getBoundingClientRect();
    row.style.setProperty('--sx', `${e.clientX - r.left}px`);
    row.style.setProperty('--sy', `${e.clientY - r.top}px`);
    play('squish');
    wobble(row, 'kiwi-splash');
  }
}, true);
// let go and it wobbles back
document.addEventListener('click', (e) => {
  const el = e.target.closest?.(PRESSABLE);
  if (el && !el.disabled) wobble(el, 'kiwi-jelly');
}, true);
// the keyboard presses buttons too
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const el = e.target.closest?.(PRESSABLE);
  if (el && !el.disabled) { play('squish'); wobble(el, 'kiwi-jelly'); }
}, true);

// ---- a role changing state: its lane flashes (views/board.js sets data-flash) --------------------------------------

new MutationObserver((changes) => {
  for (const m of changes) {
    const lane = m.target;
    if (!lane.hasAttribute('data-flash')) continue;
    if (lane.classList.contains('running')) play('slosh');
    else if (lane.classList.contains('done')) play('juicy');
    else play('squelch');
  }
}).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-flash'] });

// ---- notes in the corner (dom.js toast) -------------------------------------------------------------------------------

new MutationObserver((changes) => {
  for (const m of changes) for (const n of m.addedNodes) {
    if (n.classList?.contains('toast')) play(n.classList.contains('bad') ? 'squelch' : 'juicy');
  }
}).observe(document.body, { subtree: true, childList: true });
