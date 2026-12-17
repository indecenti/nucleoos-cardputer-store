/* SPDX-License-Identifier: AGPL-3.0-or-later */
// formats.js — the other document formats Writer opens and writes, next to Word (docx.js):
//   readOdt   OpenDocument text (.odt, LibreOffice and others): paragraphs, headings, lists, tables, links,
//             bookmarks, images, character formatting, alignment, page breaks and the page size and margins;
//   readRtf   Rich Text Format (.rtf, WordPad, TextEdit, old word processors): text, character formatting,
//             alignment, colours, links, tables and PNG/JPEG pictures;
//   readCsv   a spreadsheet saved as .csv/.tsv: one table (separator found from the first lines);
//   toMarkdown the document as Markdown (.md), for notes, wikis and code repositories.
// Every reader returns HTML that the app still passes through sanitize.js: nothing here has to be safe on its own,
// but it escapes text anyway so a reader bug never becomes markup.
(function (root) {
  'use strict';
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const dec = new TextDecoder();
  function b64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  // "2.54cm" / "1in" / "12pt" / "20mm" → CSS px (96 per inch); NaN when it is not a length.
  function px(v) {
    const m = /^(-?[\d.]+)(cm|mm|in|pt|pc|px)?$/.exec(String(v || '').trim());
    if (!m) return NaN;
    const n = parseFloat(m[1]);
    return n * ({ cm: 96 / 2.54, mm: 96 / 25.4, in: 96, pt: 4 / 3, pc: 16, px: 1 }[m[2] || 'px']);
  }
  const PAPER = { letter: [8.5, 11], legal: [8.5, 14], a3: [297 / 25.4, 420 / 25.4], a4: [210 / 25.4, 297 / 25.4], a5: [148 / 25.4, 210 / 25.4], b5: [176 / 25.4, 250 / 25.4] };
  function nearestPaper(wIn, hIn) {
    const land = wIn > hIn, a = Math.min(wIn, hIn), b = Math.max(wIn, hIn);
    let best = 'letter', d = Infinity;
    for (const [k, [w, h]] of Object.entries(PAPER)) { const e = Math.abs(w - a) + Math.abs(h - b); if (e < d) { d = e; best = k; } }
    return { size: best, orient: land ? 'landscape' : 'portrait' };
  }
  const IMG = { png: 'png', jpg: 'jpeg', jpeg: 'jpeg', gif: 'gif', bmp: 'bmp', webp: 'webp' };

  // ── OpenDocument text ──────────────────────────────────────────────────────────────────────────────
  const NS = {
    text: 'urn:oasis:names:tc:opendocument:xmlns:text:1.0', table: 'urn:oasis:names:tc:opendocument:xmlns:table:1.0',
    style: 'urn:oasis:names:tc:opendocument:xmlns:style:1.0', fo: 'urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0',
    draw: 'urn:oasis:names:tc:opendocument:xmlns:drawing:1.0', xlink: 'http://www.w3.org/1999/xlink',
    svg: 'urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0', office: 'urn:oasis:names:tc:opendocument:xmlns:office:1.0',
  };
  const A = (n, ns, name) => (n && n.getAttributeNS ? n.getAttributeNS(NS[ns], name) || n.getAttribute(ns + ':' + name) || '' : '');
  const kids = (n) => Array.from(n ? n.childNodes : []);
  const byName = (doc, ns, name) => Array.from(doc.getElementsByTagNameNS(NS[ns], name));

  // buf → { html, page } (throws { code } like docx.js: not-zip / not-odt / corrupt / encrypted / unsupported).
  async function readOdt(buf, parseXml) {
    const D = root.WriterDocx;
    const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    const px_ = parseXml || ((t) => new DOMParser().parseFromString(t, 'application/xml'));
    const ents = D.entries(u);
    const text = async (name) => { const e = ents.get(name); return e ? dec.decode(await D.read(u, e)) : null; };
    const mt = await text('mimetype');
    const content = await text('content.xml');
    if (!content || (mt && !/opendocument\.text/.test(mt))) { const e = new Error('not-odt'); e.code = 'not-doc'; throw e; }
    if (ents.has('META-INF/manifest.xml') && /encryption-data/.test(await text('META-INF/manifest.xml') || '')) { const e = new Error('encrypted'); e.code = 'encrypted'; throw e; }
    const doc = px_(content), sdoc = ents.has('styles.xml') ? px_(await text('styles.xml')) : null;

    // Styles: automatic ones in content.xml, named ones in styles.xml; a style inherits from its parent.
    const styles = new Map();
    const lists = new Map();
    const collect = (d) => {
      if (!d) return;
      for (const s of byName(d, 'style', 'style')) {
        const name = A(s, 'style', 'name'); if (!name) continue;
        const t = s.getElementsByTagNameNS(NS.style, 'text-properties')[0], p = s.getElementsByTagNameNS(NS.style, 'paragraph-properties')[0];
        styles.set(name, { parent: A(s, 'style', 'parent-style-name'), display: A(s, 'style', 'display-name') || name, t, p,
          level: A(s, 'style', 'default-outline-level') });
      }
      for (const l of byName(d, 'text', 'list-style')) {
        const lv = kids(l).filter((c) => c.nodeType === 1);
        lists.set(A(l, 'style', 'name'), lv.map((c) => c.localName === 'list-level-style-number' ? 'ol' : 'ul'));
      }
    };
    collect(sdoc); collect(doc);
    const chain = (name) => { const out = []; let n = name, guard = 0; while (n && styles.has(n) && guard++ < 20) { out.push(styles.get(n)); n = styles.get(n).parent; } return out; };
    const prop = (name, kind, ns, attr) => { for (const s of chain(name)) { const v = A(s[kind], ns, attr); if (v) return v; } return ''; };
    const headingOf = (name) => {
      for (const s of chain(name)) {
        const d = s.display.replace(/_20_/g, ' ');
        if (/^title$/i.test(d)) return 'h1';
        const m = /^heading\s*(\d)/i.exec(d); if (m) return 'h' + Math.min(3, +m[1] + 1);
      }
      return '';
    };
    function spanCss(name) {
      const css = [];
      const w = prop(name, 't', 'fo', 'font-weight'); if (w === 'bold' || +w >= 600) css.push('font-weight:bold');
      if (prop(name, 't', 'fo', 'font-style') === 'italic') css.push('font-style:italic');
      const ul = prop(name, 't', 'style', 'text-underline-style'), st = prop(name, 't', 'style', 'text-line-through-style');
      const deco = [ul && ul !== 'none' ? 'underline' : '', st && st !== 'none' ? 'line-through' : ''].filter(Boolean).join(' ');
      if (deco) css.push('text-decoration:' + deco);
      const c = prop(name, 't', 'fo', 'color'); if (/^#[0-9a-f]{6}$/i.test(c) && c.toLowerCase() !== '#000000') css.push('color:' + c);
      const bg = prop(name, 't', 'fo', 'background-color'); if (/^#[0-9a-f]{6}$/i.test(bg)) css.push('background-color:' + bg);
      const fs = prop(name, 't', 'fo', 'font-size'); if (/^[\d.]+pt$/.test(fs)) css.push('font-size:' + fs);
      const fn = prop(name, 't', 'style', 'font-name') || prop(name, 't', 'fo', 'font-family');
      if (fn && /^[\w .,'-]{1,60}$/.test(fn)) css.push("font-family:'" + fn.replace(/'/g, '') + "'");
      const pos = prop(name, 't', 'style', 'text-position');
      if (/^super/.test(pos) || /^[1-9]/.test(pos)) css.push('vertical-align:super'); else if (/^sub/.test(pos) || /^-/.test(pos)) css.push('vertical-align:sub');
      return css.join(';');
    }
    function paraCss(name) {
      const css = [];
      const al = prop(name, 'p', 'fo', 'text-align');
      const map = { center: 'center', end: 'right', right: 'right', justify: 'justify' };
      if (map[al]) css.push('text-align:' + map[al]);
      const ml = px(prop(name, 'p', 'fo', 'margin-left')); if (ml > 2) css.push('margin-left:' + Math.round(ml) + 'px');
      const ti = px(prop(name, 'p', 'fo', 'text-indent')); if (Math.abs(ti) > 2) css.push('text-indent:' + Math.round(ti) + 'px');
      return css.join(';');
    }
    const breakBefore = (name) => prop(name, 'p', 'fo', 'break-before') === 'page';
    const breakAfter = (name) => prop(name, 'p', 'fo', 'break-after') === 'page';

    async function image(frame) {
      const im = frame.getElementsByTagNameNS(NS.draw, 'image')[0];
      const href = A(im, 'xlink', 'href'), ext = IMG[(href.split('.').pop() || '').toLowerCase()];
      const e = href && ents.get(href.replace(/^\.\//, ''));
      if (!e || !ext) return '';
      const w = px(A(frame, 'svg', 'width'));
      return '<img src="data:image/' + ext + ';base64,' + b64(await D.read(u, e)) + '"' + (w > 0 ? ' style="width:' + Math.round(w) + 'px"' : '') + '>';
    }
    async function inline(n) {
      let out = '';
      for (const c of kids(n)) {
        if (c.nodeType === 3) { out += esc(c.nodeValue); continue; }
        if (c.nodeType !== 1) continue;
        const ln = c.localName;
        if (ln === 's') out += ' ' + '\u00a0'.repeat(Math.max(0, (+A(c, 'text', 'c') || 1) - 1));
        else if (ln === 'tab') out += '\u00a0\u00a0\u00a0\u00a0';
        else if (ln === 'line-break') out += '<br>';
        else if (ln === 'span') { const css = spanCss(A(c, 'text', 'style-name')), inner = await inline(c); out += css ? '<span style="' + esc(css) + '">' + inner + '</span>' : inner; }
        else if (ln === 'a') out += '<a href="' + esc(A(c, 'xlink', 'href')) + '">' + await inline(c) + '</a>';
        else if (ln === 'frame') out += await image(c);
        else if (ln === 'bookmark' || ln === 'bookmark-start') {
          const id = 'bm-' + A(c, 'text', 'name').replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 48);
          out += '\u0000' + id + '\u0000';
        }
        else if (ln === 'note') { /* footnotes: their text follows in brackets */
          const body = c.getElementsByTagNameNS(NS.text, 'note-body')[0];
          if (body) out += ' [' + (await blocks(body)).replace(/<[^>]+>/g, ' ').trim() + ']';
        }
        else if (['soft-page-break', 'bookmark-end', 'annotation', 'annotation-end', 'sequence-decls', 'tracked-changes'].includes(ln)) { /* nothing to show */ }
        else out += await inline(c);
      }
      return out;
    }
    // A bookmark inside a paragraph becomes the paragraph's id (an id on an inline span would not survive the filter).
    function withBookmark(tag, css, inner) {
      let id = '';
      inner = inner.replace(/\u0000([^\u0000]*)\u0000/g, (all, b) => { if (!id) id = b; return ''; });
      return '<' + tag + (id ? ' id="' + esc(id) + '"' : '') + (css ? ' style="' + esc(css) + '"' : '') + '>' + (inner || '<br>') + '</' + tag + '>';
    }
    async function para(p, tagHint) {
      const sn = A(p, 'text', 'style-name');
      let tag = tagHint || headingOf(sn) || 'p';
      if (p.localName === 'h' && !tagHint) { const lv = +A(p, 'text', 'outline-level') || 1; tag = headingOf(sn) || 'h' + Math.min(3, lv + 1); }
      const html = withBookmark(tag, paraCss(sn), await inline(p));
      return (breakBefore(sn) ? '<div class="pb"></div>' : '') + html + (breakAfter(sn) ? '<div class="pb"></div>' : '');
    }
    async function list(l, depth, styleName) {
      const sn = A(l, 'text', 'style-name') || styleName;
      const kinds = lists.get(sn) || [];
      const tag = kinds[depth] || 'ul';
      let out = '<' + tag + '>';
      for (const it of kids(l).filter((c) => c.nodeType === 1 && (c.localName === 'list-item' || c.localName === 'list-header'))) {
        let li = '';
        for (const c of kids(it).filter((x) => x.nodeType === 1)) {
          if (c.localName === 'list') li += await list(c, depth + 1, sn);
          else if (c.localName === 'p' || c.localName === 'h') li += li && !/<\/[uo]l>$/.test(li) ? '<br>' + await inline(c) : await inline(c);
        }
        out += '<li>' + li.replace(/\u0000[^\u0000]*\u0000/g, '') + '</li>';
      }
      return out + '</' + tag + '>';
    }
    async function table(t) {
      let out = '<table>';
      const rows = [];
      const walk = (n) => { for (const c of kids(n).filter((x) => x.nodeType === 1)) { if (c.localName === 'table-row') rows.push(c); else if (/^table-(header-rows|rows|row-group)$/.test(c.localName)) walk(c); } };
      walk(t);
      for (const r of rows) {
        out += '<tr>';
        for (const c of kids(r).filter((x) => x.nodeType === 1 && x.localName === 'table-cell')) {
          const span = +A(c, 'table', 'number-columns-spanned') || 1;
          out += '<td' + (span > 1 ? ' colspan="' + span + '"' : '') + '>' + (await blocks(c) || '<br>') + '</td>';
        }
        out += '</tr>';
      }
      return out + '</table>';
    }
    async function blocks(parent) {
      let out = '';
      for (const c of kids(parent).filter((x) => x.nodeType === 1)) {
        const ln = c.localName;
        if (ln === 'p' || ln === 'h') out += await para(c);
        else if (ln === 'list') out += await list(c, 0, '');
        else if (ln === 'table') out += await table(c);
        else if (ln === 'section' || ln === 'table-of-content' || ln === 'index-body' || ln === 'alphabetical-index' || ln === 'illustration-index') out += await blocks(c);
        else if (ln === 'soft-page-break') { /* layout only */ }
      }
      return out;
    }
    const body = byName(doc, 'office', 'text')[0];
    if (!body) { const e = new Error('not-odt'); e.code = 'not-doc'; throw e; }
    const html = (await blocks(body)).replace(/\u0000[^\u0000]*\u0000/g, '');

    // Page size and margins: the first page layout of styles.xml.
    let page;
    const pl = sdoc && sdoc.getElementsByTagNameNS(NS.style, 'page-layout-properties')[0];
    if (pl) {
      const w = px(A(pl, 'fo', 'page-width')) / 96, h = px(A(pl, 'fo', 'page-height')) / 96;
      const m = (k) => { const v = px(A(pl, 'fo', 'margin-' + k)) / 96; return v >= 0 && v < 10 ? Math.round(v * 100) / 100 : 1; };
      if (w > 0 && h > 0) page = { ...nearestPaper(w, h), mt: m('top'), mr: m('right'), mb: m('bottom'), ml: m('left') };
    }
    return { html, page };
  }

  // ── Rich Text Format ───────────────────────────────────────────────────────────────────────────────
  const CP1252 = '\u20ac\ufffd\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\ufffd\u017d\ufffd\ufffd\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\ufffd\u017e\u0178';
  const byte = (n) => (n >= 0x80 && n < 0xa0 ? CP1252[n - 0x80] : String.fromCharCode(n));
  const SKIP = new Set(['fonttbl', 'stylesheet', 'info', 'header', 'footer', 'headerl', 'headerr', 'headerf', 'footerl', 'footerr', 'footerf',
    'listtable', 'listoverridetable', 'revtbl', 'rsidtbl', 'generator', 'xmlnstbl', 'themedata', 'colorschememapping', 'datastore',
    'latentstyles', 'filetbl', 'pgdsctbl', 'operator', 'author', 'title', 'company', 'footnote', 'annotation', 'object', 'nonshppict', 'bkmkend']);
  // text (latin1/cp1252 bytes as a string, or already Unicode) → { html }
  function readRtf(src) {
    if (!/^\s*\{\\rtf/.test(src)) { const e = new Error('not-rtf'); e.code = 'not-doc'; throw e; }
    const colors = [];
    let out = '', para = '', inTable = false, row = '', cell = '';
    const st = { b: 0, i: 0, u: 0, s: 0, sup: 0, sub: 0, fs: 0, cf: 0, al: '', skip: 0, uc: 1, skipU: 0, field: 0, pict: null, intbl: 0, colors: 0 };
    const stack = [];
    let run = '', runCss = '';
    const css = () => [st.b ? 'font-weight:bold' : '', st.i ? 'font-style:italic' : '', st.u || st.s ? 'text-decoration:' + [st.u ? 'underline' : '', st.s ? 'line-through' : ''].filter(Boolean).join(' ') : '',
      st.sup ? 'vertical-align:super' : st.sub ? 'vertical-align:sub' : '', st.fs && st.fs !== 24 ? 'font-size:' + st.fs / 2 + 'pt' : '',
      st.cf && colors[st.cf] ? 'color:' + colors[st.cf] : ''].filter(Boolean).join(';');
    const flushRun = () => { if (run) { const t = esc(run); para += runCss ? '<span style="' + runCss + '">' + t + '</span>' : t; } run = ''; };
    const emit = (t) => { if (st.skip) return; const c = css(); if (c !== runCss) { flushRun(); runCss = c; } run += t; };
    const endPara = () => {
      flushRun();
      const p = '<p' + (st.al ? ' style="text-align:' + st.al + '"' : '') + '>' + (para || '<br>') + '</p>';
      if (inTable && st.intbl) cell += p;
      else { if (inTable) { out += '</table>'; inTable = false; } out += p; }
      para = '';
    };
    let colorDraft = null, fieldInst = '', fieldHref = '';
    let i = 0;
    const n = src.length;
    while (i < n) {
      const ch = src[i];
      if (ch === '{') { stack.push({ ...st, colorDraft: !!colorDraft }); i++; continue; }
      if (ch === '}') {
        const prev = stack.pop() || st;
        if (st.pict && !prev.pict) {
          const p = st.pict, hex = p.hex.replace(/[^0-9a-f]/gi, '');
          if (p.type && hex.length > 16 && hex.length < 48e6) {
            const bytes = new Uint8Array(hex.length >> 1);
            for (let k = 0; k < bytes.length; k++) bytes[k] = parseInt(hex.substr(k * 2, 2), 16);
            flushRun(); para += '<img src="data:image/' + p.type + ';base64,' + b64(bytes) + '"' + (p.w ? ' style="width:' + Math.round(p.w) + 'px"' : '') + '>';
          }
        }
        if (st.field && !prev.field) {
          flushRun();
          const at = para.lastIndexOf('\u0001');
          if (at >= 0) para = fieldHref ? para.slice(0, at) + '<a href="' + esc(fieldHref) + '">' + para.slice(at + 1) + '</a>' : para.slice(0, at) + para.slice(at + 1);
          fieldHref = '';
        }
        if (colorDraft && !prev.colorDraft) colorDraft = null;
        Object.assign(st, prev); delete st.colorDraft;
        i++; continue;
      }
      if (ch === '\\') {
        const nx = src[i + 1];
        if (nx === '\\' || nx === '{' || nx === '}') { emit(nx); i += 2; continue; }
        if (nx === "'") { const h = parseInt(src.substr(i + 2, 2), 16); if (st.skipU > 0) st.skipU--; else if (!isNaN(h)) emit(byte(h)); i += 4; continue; }
        if (nx === '*') { st.skip = 1; i += 2; continue; }
        if (nx === '~') { emit('\u00a0'); i += 2; continue; }
        if (nx === '-' || nx === '_') { if (nx === '_') emit('-'); i += 2; continue; }
        if (nx === '\n' || nx === '\r') { endPara(); i += 2; continue; }
        const m = /^([a-zA-Z]{1,32})(-?\d{1,10})? ?/.exec(src.slice(i + 1, i + 48));
        if (!m) { i += 2; continue; }
        i += 1 + m[0].length;
        const w = m[1], arg = m[2] == null ? null : +m[2];
        if (st.pict) {
          if (w === 'pngblip') st.pict.type = 'png'; else if (w === 'jpegblip') st.pict.type = 'jpeg';
          else if (w === 'picwgoal' && arg) st.pict.w = arg / 15; else if (w === 'bin') { i += arg || 0; }
          continue;
        }
        if (SKIP.has(w)) { st.skip = 1; continue; }
        if (w === 'colortbl') { colorDraft = { r: 0, g: 0, b: 0, any: false }; st.skip = 1; st.colors = 1; continue; }
        if (st.colors) {
          if (w === 'red') { colorDraft.r = arg; colorDraft.any = true; } else if (w === 'green') { colorDraft.g = arg; colorDraft.any = true; } else if (w === 'blue') { colorDraft.b = arg; colorDraft.any = true; }
          continue;
        }
        if (w === 'pict') { st.pict = { hex: '', type: '', w: 0 }; continue; }
        if (w === 'field') { st.field = 1; fieldHref = ''; fieldInst = ''; continue; }
        if (w === 'fldinst') { st.field = 3; continue; }
        if (w === 'fldrslt') { st.field = 2; const mm = /HYPERLINK\s+"([^"]+)"/.exec(fieldInst); fieldHref = mm ? mm[1] : ''; flushRun(); para += '\u0001'; continue; }
        if (w === 'bkmkstart') { st.skip = 1; continue; }
        if (st.skip) continue;
        switch (w) {
          case 'par': case 'sect': endPara(); break;
          case 'line': flushRun(); para += '<br>'; break;
          case 'page': endPara(); (inTable ? null : (out += '<div class="pb"></div>')); break;
          case 'tab': emit('\u00a0\u00a0\u00a0\u00a0'); break;
          case 'emdash': emit('\u2014'); break; case 'endash': emit('\u2013'); break;
          case 'lquote': emit('\u2018'); break; case 'rquote': emit('\u2019'); break;
          case 'ldblquote': emit('\u201c'); break; case 'rdblquote': emit('\u201d'); break; case 'bullet': emit('\u2022'); break;
          case 'b': st.b = arg !== 0; break; case 'i': st.i = arg !== 0; break;
          case 'ul': st.u = arg !== 0; break; case 'ulnone': st.u = 0; break; case 'strike': st.s = arg !== 0; break;
          case 'super': st.sup = 1; st.sub = 0; break; case 'sub': st.sub = 1; st.sup = 0; break; case 'nosupersub': st.sup = st.sub = 0; break;
          case 'fs': st.fs = arg || 0; break; case 'cf': st.cf = arg || 0; break;
          case 'plain': st.b = st.i = st.u = st.s = st.sup = st.sub = 0; st.fs = 0; st.cf = 0; break;
          case 'pard': st.al = ''; st.intbl = 0; break;
          case 'qc': st.al = 'center'; break; case 'qr': st.al = 'right'; break; case 'qj': st.al = 'justify'; break; case 'ql': st.al = ''; break;
          case 'uc': st.uc = arg == null ? 1 : arg; break;
          case 'u': { let c = arg; if (c < 0) c += 65536; emit(String.fromCharCode(c)); st.skipU = st.uc; break; }
          case 'trowd': if (!inTable) { inTable = true; row = ''; out += '<table>'; } row = ''; break;
          case 'cell': endPara(); row += '<td>' + cell + '</td>'; cell = ''; break;
          case 'row': out += '<tr>' + row + '</tr>'; row = ''; break;
          case 'intbl': st.intbl = 1; break;
          default: break;
        }
        continue;
      }
      if (ch === '\r' || ch === '\n') { i++; continue; }
      if (st.pict) { st.pict.hex += ch; i++; continue; }
      if (st.colors) {
        if (ch === ';') { colors.push(colorDraft.any ? '#' + [colorDraft.r, colorDraft.g, colorDraft.b].map((v) => (v & 255).toString(16).padStart(2, '0')).join('') : ''); colorDraft = { r: 0, g: 0, b: 0, any: false }; }
        i++; continue;
      }
      if (st.field === 3) { fieldInst += ch; i++; continue; }
      if (st.skip) { i++; continue; }
      if (st.skipU > 0) { st.skipU--; i++; continue; }
      // Plain text up to the next control character, in one step.
      let j = i;
      while (j < n && !'\\{}\r\n'.includes(src[j])) j++;
      emit(src.slice(i, j));
      i = j;
    }
    flushRun();
    if (para) endPara();
    // RTF marks cells and rows, not where a table ends: it ends at the first paragraph outside it (endPara) or here.
    if (inTable) out += (row ? '<tr>' + row + '</tr>' : '') + '</table>';
    return { html: out.replace(/\u0001/g, '') };
  }

  // ── CSV / TSV ──────────────────────────────────────────────────────────────────────────────────────
  function readCsv(text, sepHint) {
    text = String(text).replace(/^\ufeff/, '');
    const head = text.split(/\r?\n/).slice(0, 5).join('\n');
    const sep = sepHint || ['\t', ';', ','].map((s) => [s, head.split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
    const rows = [];
    let row = [], f = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; continue; }
      if (c === '"' && f === '') q = true;
      else if (c === sep) { row.push(f); f = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); f = ''; rows.push(row); row = []; if (rows.length >= 2000) break; }
      else f += c;
    }
    if (f || row.length) { row.push(f); rows.push(row); }
    const width = Math.min(64, Math.max(0, ...rows.map((r) => r.length)));
    if (!rows.length || !width) return { html: '<p><br></p>' };
    const cells = (r, tag) => Array.from({ length: width }, (_, k) => '<' + tag + '>' + (esc(r[k] || '') || '<br>') + '</' + tag + '>').join('');
    return { html: '<table><tr>' + cells(rows[0], 'th') + '</tr>' + rows.slice(1).map((r) => '<tr>' + cells(r, 'td') + '</tr>').join('') + '</table><p><br></p>' };
  }

  // ── Markdown out ───────────────────────────────────────────────────────────────────────────────────
  // node (the editor) → Markdown text. Images are kept as data: URIs (Markdown viewers show them), page breaks
  // become a horizontal rule, alignment and colours are dropped (Markdown has none).
  function toMarkdown(rootEl) {
    const mdEsc = (s) => s.replace(/([\\`*_[\]#<>|])/g, '\\$1');
    function inl(n) {
      let o = '';
      for (const c of n.childNodes) {
        if (c.nodeType === 3) { o += mdEsc(c.nodeValue.replace(/\s+/g, ' ')); continue; }
        if (c.nodeType !== 1) continue;
        const t = c.tagName.toLowerCase(), st = c.getAttribute('style') || '', inner = inl(c);
        if (t === 'br') o += '  \n';
        else if (t === 'b' || t === 'strong' || /font-weight:\s*(bold|[6-9]00)/.test(st)) o += inner.trim() ? '**' + inner + '**' : inner;
        else if (t === 'i' || t === 'em' || /font-style:\s*italic/.test(st)) o += inner.trim() ? '*' + inner + '*' : inner;
        else if (t === 's' || t === 'strike' || t === 'del' || /line-through/.test(st)) o += inner.trim() ? '~~' + inner + '~~' : inner;
        else if (t === 'code') o += '`' + c.textContent.replace(/`/g, '') + '`';
        else if (t === 'a') { const h = c.getAttribute('href') || ''; o += /^#/.test(h) ? inner : '[' + inner + '](' + h.replace(/\)/g, '%29') + ')'; }
        else if (t === 'img') o += '![' + mdEsc(c.getAttribute('alt') || '') + '](' + (c.getAttribute('src') || '') + ')';
        else o += inner;
      }
      return o;
    }
    function list(el, depth) {
      let o = '', k = +(el.getAttribute('start') || 1);
      for (const li of el.children) {
        if (li.tagName !== 'LI') continue;
        const sub = [...li.children].filter((x) => x.tagName === 'UL' || x.tagName === 'OL');
        const clone = li.cloneNode(true); clone.querySelectorAll('ul,ol').forEach((x) => x.remove());
        o += '  '.repeat(depth) + (el.tagName === 'OL' ? k++ + '. ' : '- ') + inl(clone).trim() + '\n';
        for (const s of sub) o += list(s, depth + 1);
      }
      return o;
    }
    function table(t) {
      const rows = [...t.rows].map((r) => [...r.cells].map((c) => inl(c).replace(/\n+/g, ' ').trim() || ' '));
      if (!rows.length) return '';
      const w = Math.max(...rows.map((r) => r.length));
      const line = (r) => '| ' + Array.from({ length: w }, (_, k) => r[k] || ' ').join(' | ') + ' |';
      return [line(rows[0]), '|' + ' --- |'.repeat(w), ...rows.slice(1).map(line)].join('\n') + '\n';
    }
    const out = [];
    for (const el of rootEl.children) {
      const t = el.tagName.toLowerCase();
      if (/^h[1-6]$/.test(t)) out.push('#'.repeat(+t[1]) + ' ' + inl(el).trim());
      else if (t === 'ul' || t === 'ol') out.push(list(el, 0).trimEnd());
      else if (t === 'blockquote') out.push(inl(el).trim().split('\n').map((l) => '> ' + l).join('\n'));
      else if (t === 'table') out.push(table(el).trimEnd());
      else if (t === 'hr' || el.classList.contains('pb')) out.push('---');
      else if (t === 'pre') out.push('```\n' + el.textContent + '\n```');
      else if (el.classList.contains('toc')) continue;
      else { const s = inl(el).trim(); if (s) out.push(s); }
    }
    return out.join('\n\n') + '\n';
  }

  const api = { readOdt, readRtf, readCsv, toMarkdown, px };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WriterFormats = api;
})(typeof self !== 'undefined' ? self : this);
