// ---- small helpers -------------------------------------------------------------------------------------------------
import { state } from './state.js';

/** h('div.card', { onclick }, child, 'text', ...): an element, with text children as text nodes only. */
export function h(spec, attrs, ...children) {
  if (attrs === null || typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs)) {
    children.unshift(attrs);
    attrs = {};
  }
  const [tag, ...classes] = spec.split('.');
  const el = document.createElement(tag || 'div');
  if (classes.length) el.className = classes.join(' ');
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className += ` ${v}`;
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled') el[k] = Boolean(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c === undefined || c === null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function waitFor(fn, ms = 30_000) {
  const start = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - start > ms) throw new Error('timed out waiting for the screen');
    await sleep(60);
  }
}

export function when(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function size(bytes) {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function msg(kind, title, text, ...extra) {
  return h(`div.msg.${kind}`, { role: kind === 'bad' ? 'alert' : 'status' }, title ? h('h3', title) : null, text ? h('p', text) : null, ...extra);
}

/** A button that shows a busy label while its action runs. */
export function actionButton(label, busyLabel, cls, action, attrs = {}) {
  const b = h(`button.btn${cls ? `.${cls}` : ''}`, { type: 'button', ...attrs }, label);
  b.addEventListener('click', async () => {
    if (b.disabled) return;
    b.disabled = true;
    b.textContent = busyLabel;
    try { await action(); } finally {
      if (b.isConnected) { b.disabled = Boolean(attrs.disabled); b.textContent = label; }
    }
  });
  return b;
}

/** A page heading: a small pill above it, and an optional second line in purple. */
export const title = (kicker, text, accent) => h('header.title', kicker ? h('span.kicker', kicker) : null,
  h('h1', text, accent ? h('span.accent', accent) : null));

/** A short note in the corner that goes away on its own. Not in screenshots: it would cover the screen. */
export function toast(text, kind = 'good') {
  if (state.info?.screenshot) return;
  let box = document.querySelector('.toasts');
  if (!box) { box = h('div.toasts', { role: 'status', 'aria-live': 'polite' }); document.body.append(box); }
  const t = h(`div.toast.${kind}`, text);
  box.append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 250); }, 3800);
}
