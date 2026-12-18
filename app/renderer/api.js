// kiwistack screens. Plain DOM, no build step. Everything the harness says (file contents, agent output, error
// messages) goes in with textContent, never as HTML: the crawler reads untrusted pages.

/**
 * window.snowdev, with each { ok, value } / { ok: false, code, message } result turned into a value or a thrown
 * Error that keeps its code (PRIVATE_DETAIL, NOT_SIGNED_OFF, ...). Event hooks pass through as they are.
 */
export const api = Object.fromEntries(Object.entries(window.snowdev).map(([name, fn]) => [name,
  /^on|^screenshotReady$|^term(Write|Resize)$/.test(name) ? fn : async (...args) => {
    const r = await fn(...args);
    if (r && r.ok) return r.value;
    const e = new Error(r?.message || 'Something went wrong.');
    e.code = r?.code || 'ERROR';
    if (r?.command) e.command = r.command;
    throw e;
  }]));
export const $main = document.getElementById('main');
export const $nav = document.getElementById('nav');
export const $foot = document.getElementById('side-foot');
