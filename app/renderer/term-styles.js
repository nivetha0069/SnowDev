// xterm.js draws its theme and cell sizes by putting text into <style> elements it makes itself. The page's CSP
// (style-src 'self') blocks inline styles, so those rules would never apply. Rather than open the CSP to every inline
// style, a <style> element's text is put into a constructed stylesheet on the document instead: the CSP does not
// cover those, and nothing else in kiwistack makes <style> elements. The element xterm gets is an inert <template>
// (even an empty <style> is reported as a CSP violation); xterm only sets its textContent, inserts and removes it.
// Loaded before xterm.js.
'use strict';

(() => {
  const make = Document.prototype.createElement;
  Document.prototype.createElement = function createElement(tag, options) {
    if (String(tag).toLowerCase() !== 'style') return make.call(this, tag, options);
    const el = make.call(this, 'template');
    el.dataset.style = 'xterm';
    const doc = this;
    const sheet = new CSSStyleSheet();
    let text = '';
    let adopted = false;
    const adopt = () => { if (!adopted) { doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet]; adopted = true; } };
    const drop = () => { if (adopted) { doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter((s) => s !== sheet); adopted = false; } };
    Object.defineProperty(el, 'textContent', {
      configurable: true,
      get: () => text,
      set: (v) => { text = String(v ?? ''); sheet.replaceSync(text); adopt(); },
    });
    const remove = el.remove.bind(el);
    el.remove = () => { drop(); remove(); };
    return el;
  };
})();
