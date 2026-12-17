/* SPDX-License-Identifier: AGPL-3.0-or-later */
// sanitize.js — what a document may contain once it is in the editor. Every way in goes through here: a file
// opened from the device or the computer (.docx, .nwriter, .html, .txt), a draft, the clipboard.
//
// An allow-list, not a deny-list: only the tags, attributes, CSS properties and URL schemes a word processor
// needs survive; everything else is unwrapped (its text kept) or dropped with its content. A deny-list ("remove
// on* and javascript:") always misses one: xlink:href, formaction, srcdoc, <svg><animate>, CSS url(). The page
// also has a CSP without 'unsafe-inline' (index.html): a handler that slipped through would still not run.
//
// Plain functions over a DOM document, so node tests can drive them with any DOM (tests/suite/writer.test.mjs).
(function (root) {
  'use strict';

  // Kept, with their content.
  const TAGS = new Set(['p', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del', 'ins', 'sub', 'sup', 'span',
    'font', 'a', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'ul', 'ol', 'li', 'table', 'thead', 'tbody',
    'tfoot', 'tr', 'td', 'th', 'caption', 'colgroup', 'col', 'img', 'hr', 'div', 'pre', 'code', 'mark', 'small']);
  // Dropped WITH their content: code, other documents, forms, media, foreign markup (svg/math parse differently).
  const DROP = new Set(['script', 'style', 'template', 'noscript', 'iframe', 'frame', 'frameset', 'object', 'embed',
    'applet', 'link', 'meta', 'base', 'title', 'head', 'form', 'input', 'button', 'textarea', 'select', 'option',
    'video', 'audio', 'source', 'track', 'canvas', 'svg', 'math', 'portal', 'xml', 'dialog']);
  // Attributes per tag ('*' = any kept tag). Values are checked again below.
  const ATTRS = {
    '*': ['style', 'title', 'dir', 'lang', 'align'],
    a: ['href', 'id'], img: ['src', 'alt', 'width', 'height'], td: ['colspan', 'rowspan', 'width'], th: ['colspan', 'rowspan', 'width'],
    col: ['span', 'width'], font: ['face', 'color', 'size'], ol: ['start', 'type'],
    p: ['id'], h1: ['id'], h2: ['id'], h3: ['id'], h4: ['id'], h5: ['id'], h6: ['id'], li: ['id'], blockquote: ['id'],
    div: ['class', 'contenteditable', 'data-levels', 'data-title'],
  };
  // The few classes the editor itself gives meaning to.
  const CLASSES = new Set(['pb', 'toc', 'toc1', 'toc2', 'toc-title']);
  // Link targets and bookmarks only: an id like "toast" or "editor" would shadow the app's own elements.
  const ID = /^(h|bm)-[A-Za-z0-9_-]{1,48}$/;
  const PROPS = new Set(['color', 'background-color', 'background', 'font-family', 'font-size', 'font-weight', 'font-style',
    'text-decoration', 'text-decoration-line', 'text-align', 'text-indent', 'line-height', 'letter-spacing', 'vertical-align',
    'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'padding', 'padding-top', 'padding-right',
    'padding-bottom', 'padding-left', 'width', 'height', 'max-width', 'min-width', 'float', 'display', 'border',
    'border-top', 'border-right', 'border-bottom', 'border-left', 'border-width', 'border-style', 'border-color',
    'border-top-width', 'border-top-style', 'border-top-color', 'border-collapse', 'white-space', '--cp']);
  const DISPLAY = /^(block|inline|inline-block|table)$/;
  const BAD_VALUE = /url\s*\(|expression|javascript:|image-set|@import|[<>\\]|\/\*/i;
  const IMG_SRC = /^data:image\/(png|jpe?g|gif|webp|bmp);base64,[A-Za-z0-9+/=\s]+$/i;

  function safeHref(v) {
    const u = String(v || '').trim();
    if (!u) return '';
    if (u[0] === '#') return /^#(h|bm)-[A-Za-z0-9_-]{1,48}$/.test(u) ? u : '';
    return /^(https?:|mailto:|tel:)/i.test(u) && !/[\s<>"]/.test(u) ? u : '';
  }

  function cleanStyle(v) {
    const out = [];
    for (const decl of String(v || '').split(';')) {
      const i = decl.indexOf(':');
      if (i < 1) continue;
      const prop = decl.slice(0, i).trim().toLowerCase();
      const val = decl.slice(i + 1).trim();
      if (!PROPS.has(prop) || !val || val.length > 200 || BAD_VALUE.test(val)) continue;
      if (prop === 'display' && !DISPLAY.test(val)) continue;
      if ((prop === 'background') && !/^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\)|[a-z]+)$/i.test(val)) continue;
      out.push(prop + ':' + val);
    }
    return out.join(';');
  }

  function cleanAttrs(el, tag) {
    const allowed = new Set((ATTRS['*']).concat(ATTRS[tag] || []));
    for (const a of Array.from(el.attributes)) {
      const name = a.name.toLowerCase();
      let v = a.value;
      let keep = allowed.has(name);
      if (keep) {
        if (name === 'style') { v = cleanStyle(v); keep = !!v; }
        else if (name === 'href') { v = safeHref(v); keep = !!v; }
        else if (name === 'src') keep = IMG_SRC.test(v) && v.length < 24 * 1024 * 1024;
        else if (name === 'id') keep = ID.test(v);
        else if (name === 'class') { v = v.split(/\s+/).filter((c) => CLASSES.has(c)).join(' '); keep = !!v; }
        else if (name === 'contenteditable') keep = v === 'false';
        else if (/^(width|height|colspan|rowspan|span|start|size)$/.test(name)) keep = /^\d{1,5}(%|px)?$/.test(v.trim());
        else if (name === 'align') keep = /^(left|right|center|justify)$/i.test(v.trim());
        else if (name === 'type') keep = /^[1aAiI]$/.test(v.trim());
        else if (name === 'color') keep = /^(#[0-9a-f]{3,8}|[a-z]{3,20})$/i.test(v.trim());
        else if (name === 'face') keep = /^[\w\s,'"-]{1,80}$/.test(v);
        else if (name === 'data-levels') keep = /^[12]$/.test(v);
        else if (name === 'dir') keep = /^(ltr|rtl|auto)$/i.test(v);
        else if (name === 'lang') keep = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(v);
        else keep = v.length <= 300;              // title, alt, data-title: text only, attributes are never markup
      }
      if (!keep) el.removeAttribute(a.name);
      else if (v !== a.value) el.setAttribute(a.name, v);
    }
  }

  function walk(node) {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3) continue;                                   // text
      if (child.nodeType !== 1) { child.remove(); continue; }               // comments, processing instructions
      const tag = child.localName ? child.localName.toLowerCase() : '';
      if (DROP.has(tag) || child.namespaceURI && child.namespaceURI !== 'http://www.w3.org/1999/xhtml') { child.remove(); continue; }
      walk(child);
      if (!TAGS.has(tag)) {                                                  // unknown wrapper: keep its text
        while (child.firstChild) node.insertBefore(child.firstChild, child);
        child.remove();
        continue;
      }
      cleanAttrs(child, tag);
      if (tag === 'img' && !child.getAttribute('src')) child.remove();     // a broken or foreign image is not kept
    }
  }

  // html → safe html. parse(html) returns a document whose body holds it; the default is the browser's DOMParser.
  function clean(html, parse) {
    const p = parse || ((h) => new DOMParser().parseFromString(h, 'text/html'));
    const doc = p('<!doctype html><html><body>' + String(html == null ? '' : html) + '</body></html>');
    walk(doc.body);
    return doc.body.innerHTML;
  }

  const api = { clean, safeHref, cleanStyle, TAGS, DROP };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WriterSanitize = api;
})(typeof self !== 'undefined' ? self : this);
