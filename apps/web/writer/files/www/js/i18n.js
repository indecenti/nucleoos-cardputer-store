/* SPDX-License-Identifier: AGPL-3.0-or-later */
// i18n.js — Writer's interface in the OS language. The catalog keys are the English strings themselves
// (www/i18n.en.json), so the source stays readable and a missing translation shows English. The document's own
// text is never translated: the editor, its page header/footer and anything marked .nw-no-tr are skipped.
// Strings come from WriterHost.t (the shell's merged catalogs through /nucleo-app.js).
(function () {
  'use strict';
  const SKIP = '#editor,.pageheader,.pagefooter,script,style,textarea,.nw-no-tr';
  // Messages made of a fixed part and a name or path: "Saved to " + name.
  const PREFIX = ['Saved to ', "Couldn't open: ", 'Save failed: '];
  const orig = new WeakMap();
  const t = (s, v) => window.WriterHost.t(s, v);

  function tr(s, vars) {
    if (typeof s !== 'string' || !s) return s;
    const v = t(s, vars);
    if (v !== s || vars) return v;
    for (const k of PREFIX) if (s.length > k.length && s.startsWith(k)) { const p = t(k); if (p !== k) return p + s.slice(k.length); }
    return s;
  }
  // Leading symbols ("☰", "＋ ") and a trailing "▾" or "…" stay as they are around the translated words.
  const CORE = /^([^A-Za-zÀ-ɏ]*)([\s\S]*?)(\s*[▾…]?\s*)$/;
  function dom(root) {
    root = root || document.body;
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let n;
    while ((n = w.nextNode())) nodes.push(n);
    for (const node of nodes) {
      const p = node.parentElement;
      if (!p || p.closest(SKIP)) continue;
      const o = orig.has(node) ? orig.get(node) : node.nodeValue;
      if (!o || !o.trim()) continue;
      const tt = o.trim();
      let out = null;
      const v = tr(tt);
      if (v !== tt) out = o.replace(tt, v);
      else {
        const m = CORE.exec(tt);
        if (m && m[2] && m[2] !== tt) { const c = tr(m[2]); if (c !== m[2]) out = o.replace(tt, m[1] + c + m[3]); }
      }
      if (out !== null) { orig.set(node, o); node.nodeValue = out; }
      else if (orig.has(node)) node.nodeValue = o;
    }
    for (const el of root.querySelectorAll('[title],[placeholder],[aria-label]')) {
      if (el.closest(SKIP)) continue;
      for (const a of ['title', 'placeholder', 'aria-label']) {
        if (!el.hasAttribute(a)) continue;
        const k = 'nw' + a.replace('-', '');
        const o = el.dataset[k] !== undefined ? el.dataset[k] : el.getAttribute(a);
        const v = tr(o);
        if (v !== o) { el.dataset[k] = o; el.setAttribute(a, v); }
        else if (el.dataset[k] !== undefined) el.setAttribute(a, el.dataset[k]);
      }
    }
  }
  window.WriterI18n = { tr, dom };
})();
