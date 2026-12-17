/* SPDX-License-Identifier: AGPL-3.0-or-later */
// docx.js — Word documents in and out, with no library: a ZIP reader/writer (deflate through the browser's own
// streams where it has them) and the WordprocessingML Writer needs.
//
// Writer's own format IS a .docx. Next to the Word parts it keeps "nucleo/writer.json": the document exactly as
// the editor holds it (styles, page setup, bookmarks...) plus the CRC-32 of word/document.xml it was written with.
// Opened again in Writer, a file whose document.xml still has that CRC comes back exactly as it was saved; one
// that Word or LibreOffice changed since is read from its Word parts, so their edits are never lost.
(function (root) {
  'use strict';
  const MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const EMBED = 'nucleo/writer.json';
  const EMBED_REL = 'urn:nucleoos:writer:document';
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  // ── ZIP ──────────────────────────────────────────────────────────────────────────────────────────────
  const CRCT = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(b) { let c = -1; for (let i = 0; i < b.length; i++) c = CRCT[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; }
  const u16 = (n) => [n & 255, (n >>> 8) & 255];
  const u32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
  const canStream = (kind) => typeof root[kind] === 'function';

  async function pipe(bytes, stream) {
    const out = await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer();
    return new Uint8Array(out);
  }
  // { name: string | Uint8Array } → Uint8Array. Text parts are deflated where the browser can; images are stored.
  async function zip(files) {
    const local = [], central = [];
    let offset = 0;
    for (const [name, content] of Object.entries(files)) {
      const nb = enc.encode(name);
      const data = typeof content === 'string' ? enc.encode(content) : content;
      const crc = crc32(data);
      let body = data, method = 0;
      if (!/\.(png|jpe?g|gif|webp)$/i.test(name) && data.length > 256 && canStream('CompressionStream')) {
        try { const z = await pipe(data, new root.CompressionStream('deflate-raw')); if (z.length < data.length) { body = z; method = 8; } } catch (e) { /* stored */ }
      }
      const lh = [0x50, 0x4b, 3, 4, ...u16(20), ...u16(0x0800), ...u16(method), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(body.length), ...u32(data.length), ...u16(nb.length), ...u16(0)];
      local.push(new Uint8Array(lh), nb, body);
      central.push(new Uint8Array([0x50, 0x4b, 1, 2, ...u16(20), ...u16(20), ...u16(0x0800), ...u16(method), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(body.length), ...u32(data.length), ...u16(nb.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset)]), nb);
      offset += lh.length + nb.length + body.length;
    }
    const csize = central.reduce((s, x) => s + x.length, 0), count = Object.keys(files).length;
    const end = new Uint8Array([0x50, 0x4b, 5, 6, 0, 0, 0, 0, ...u16(count), ...u16(count), ...u32(csize), ...u32(offset), 0, 0]);
    const parts = [...local, ...central, end];
    const out = new Uint8Array(parts.reduce((s, x) => s + x.length, 0));
    let p = 0;
    for (const x of parts) { out.set(x, p); p += x.length; }
    return out;
  }

  // Uint8Array → Map(name → { method, csize, size, crc, offset }). Throws 'not-zip' when it is not one.
  function entries(u) {
    const dv = new DataView(u.buffer, u.byteOffset, u.byteLength);
    let e = u.length - 22;
    const stop = Math.max(0, u.length - 22 - 65535);
    while (e >= stop && dv.getUint32(e, true) !== 0x06054b50) e--;
    if (e < stop) throw codeErr('not-zip');
    const n = dv.getUint16(e + 10, true);
    let p = dv.getUint32(e + 16, true);
    const out = new Map();
    for (let i = 0; i < n; i++) {
      if (p + 46 > u.length || dv.getUint32(p, true) !== 0x02014b50) throw codeErr('corrupt');
      const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
      const name = dec.decode(u.subarray(p + 46, p + 46 + nl));
      out.set(name, { method: dv.getUint16(p + 10, true), crc: dv.getUint32(p + 16, true), csize: dv.getUint32(p + 20, true),
        size: dv.getUint32(p + 24, true), offset: dv.getUint32(p + 42, true), flags: dv.getUint16(p + 8, true) });
      p += 46 + nl + el + cl;
    }
    return out;
  }
  async function read(u, ent) {
    const dv = new DataView(u.buffer, u.byteOffset, u.byteLength);
    if (ent.flags & 1) throw codeErr('encrypted');
    const s = ent.offset + 30 + dv.getUint16(ent.offset + 26, true) + dv.getUint16(ent.offset + 28, true);
    const data = u.subarray(s, s + ent.csize);
    if (ent.method === 0) return data;
    if (ent.method !== 8 || !canStream('DecompressionStream')) throw codeErr('unsupported');
    if (ent.size > 256 * 1024 * 1024 || ent.size > 1000 * Math.max(ent.csize, 1024)) throw codeErr('too-large');   // a bomb, not a letter
    return pipe(data, new root.DecompressionStream('deflate-raw'));
  }
  function codeErr(code) { const e = new Error(code); e.code = code; return e; }

  // ── reading a .docx ──────────────────────────────────────────────────────────────────────────────────
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  // Element children by local name, whatever prefix the producer used (Word says w:, others may not).
  const kids = (n, name) => Array.from(n ? n.childNodes : []).filter((c) => c.nodeType === 1 && (!name || c.localName === name));
  const kid = (n, name) => kids(n, name)[0] || null;
  const deep = (n, name) => (n ? Array.from(n.getElementsByTagNameNS('*', name)) : []);
  const att = (n, name) => (n ? (n.getAttributeNS(W, name) || n.getAttribute('w:' + name) || n.getAttribute(name) || '') : '');
  const on = (rpr, name) => { const e = kid(rpr, name); return !!e && !['0', 'false', 'off'].includes(att(e, 'val')); };
  const HL = { yellow: 'FFFF00', green: '00FF00', cyan: '00FFFF', magenta: 'FF00FF', blue: '0000FF', red: 'FF0000', darkBlue: '000080',
    darkCyan: '008080', darkGreen: '008000', darkMagenta: '800080', darkRed: '800000', darkYellow: '808000', darkGray: '808080', lightGray: 'C0C0C0', black: '000000' };
  const PAPER = { letter: [8.5, 11], legal: [8.5, 14], a3: [297 / 25.4, 420 / 25.4], a4: [210 / 25.4, 297 / 25.4], a5: [148 / 25.4, 210 / 25.4], b5: [176 / 25.4, 250 / 25.4] };
  const bookmarkId = (name) => (/^_/.test(name) ? 'h-' : 'bm-') + String(name).replace(/^_+/, '').replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 48);

  function b64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  const IMG_TYPES = { png: 'png', jpg: 'jpeg', jpeg: 'jpeg', gif: 'gif', bmp: 'bmp', webp: 'webp' };

  // buf → { html, page?, name?, styles?, exact } — exact: the document came back from Writer's own copy.
  // parseXml(text) defaults to DOMParser; tests pass their own.
  async function readDocx(buf, parseXml) {
    const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    const px = parseXml || ((t) => new DOMParser().parseFromString(t, 'application/xml'));
    const ents = entries(u);
    const text = async (name) => { const e = ents.get(name); return e ? dec.decode(await read(u, e)) : null; };
    const main = ents.get('word/document.xml');
    if (!main) throw codeErr('not-docx');

    // Writer's own copy, when Word has not changed the document since.
    const own = ents.get(EMBED);
    if (own) {
      try {
        const j = JSON.parse(dec.decode(await read(u, own)));
        if (j && j.crc === main.crc && j.doc && typeof j.doc.html === 'string') {
          const media = {};
          for (const m of j.doc.html.matchAll(/src="nw-media:([A-Za-z0-9_./-]{1,80})"/g)) {
            const e = ents.get('word/' + m[1]), ext = IMG_TYPES[(m[1].split('.').pop() || '').toLowerCase()];
            if (e && ext) media[m[1]] = 'data:image/' + ext + ';base64,' + b64(await read(u, e));
          }
          const html = j.doc.html.replace(/src="nw-media:([A-Za-z0-9_./-]{1,80})"/g, (all, n) => (media[n] ? 'src="' + media[n] + '"' : ''));
          return { ...j.doc, html, exact: true };
        }
      } catch (e) { /* fall back to the Word parts */ }
    }

    const doc = px(await text('word/document.xml'));
    const body = deep(doc, 'body')[0];
    if (!body) throw codeErr('not-docx');
    const relsDoc = await text('word/_rels/document.xml.rels');
    const rels = {};
    if (relsDoc) for (const r of deep(px(relsDoc), 'Relationship')) rels[r.getAttribute('Id')] = { target: r.getAttribute('Target') || '', external: r.getAttribute('TargetMode') === 'External' };

    // Lists: numId → per level { ordered, start }.
    const lists = {};
    const numXml = await text('word/numbering.xml');
    if (numXml) {
      const nd = px(numXml), abs = {};
      for (const a of deep(nd, 'abstractNum')) {
        abs[att(a, 'abstractNumId')] = Object.fromEntries(kids(a, 'lvl').map((l) => [att(l, 'ilvl'), { ordered: att(kid(l, 'numFmt'), 'val') !== 'bullet' && att(kid(l, 'numFmt'), 'val') !== 'none', start: +att(kid(l, 'start'), 'val') || 1 }]));
      }
      for (const n of deep(nd, 'num')) lists[att(n, 'numId')] = abs[att(kid(n, 'abstractNumId'), 'val')] || {};
    }

    const images = {};
    async function image(rid, cx, anchor) {
      const r = rels[rid];
      if (!r || r.external) return '';
      const name = r.target.replace(/^\.?\//, '').replace(/^word\//, '');
      const ext = IMG_TYPES[(name.split('.').pop() || '').toLowerCase()];
      const e = ents.get('word/' + name);
      if (!ext || !e) return '';
      if (!images[name]) images[name] = 'data:image/' + ext + ';base64,' + b64(await read(u, e));
      const w = cx ? Math.round(cx / 9525) : 0;
      const align = anchor ? ((deep(anchor, 'align')[0] || {}).textContent || '').trim() : '';
      const fl = align === 'right' ? 'float:right;margin:4px 0 8px 14px;' : anchor ? 'float:left;margin:4px 14px 8px 0;' : '';
      return '<img src="' + images[name] + '" alt="" style="' + fl + (w ? 'width:' + w + 'px;' : 'max-width:100%;') + 'height:auto">';
    }

    async function run(r) {
      let t = '';
      for (const c of kids(r)) {
        const k = c.localName;
        if (k === 't') t += esc(c.textContent);
        else if (k === 'tab') t += '&emsp;';
        else if (k === 'br') t += att(c, 'type') === 'page' ? '\u0000PB\u0000' : '<br>';
        else if (k === 'noBreakHyphen') t += '‑';
        else if (k === 'drawing') {
          const blip = deep(c, 'blip')[0], ext = deep(c, 'extent')[0];
          if (blip) t += await image(blip.getAttribute('r:embed') || blip.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'embed'), ext ? +ext.getAttribute('cx') : 0, deep(c, 'anchor')[0]);
        } else if (k === 'pict') {
          const im = deep(c, 'imagedata')[0];
          if (im) t += await image(im.getAttribute('r:id'), 0, null);
        }
      }
      if (!t) return '';
      const p = kid(r, 'rPr');
      if (p) {
        let st = '';
        const c = kid(p, 'color'), s = kid(p, 'sz'), f = kid(p, 'rFonts'), hl = kid(p, 'highlight'), shd = kid(p, 'shd'), va = kid(p, 'vertAlign');
        if (c && /^[0-9a-f]{6}$/i.test(att(c, 'val'))) st += 'color:#' + att(c, 'val') + ';';
        if (s && +att(s, 'val')) st += 'font-size:' + (+att(s, 'val') / 2) + 'pt;';
        const font = f && (att(f, 'ascii') || att(f, 'hAnsi'));
        if (font && /^[\w\s-]{1,60}$/.test(font)) st += "font-family:'" + font + "';";
        const bg = hl ? HL[att(hl, 'val')] : shd && /^[0-9a-f]{6}$/i.test(att(shd, 'fill')) ? att(shd, 'fill') : '';
        if (bg) st += 'background-color:#' + bg + ';';
        if (on(p, 'b')) t = '<b>' + t + '</b>';
        if (on(p, 'i')) t = '<i>' + t + '</i>';
        const ul = kid(p, 'u');
        if (ul && att(ul, 'val') !== 'none') t = '<u>' + t + '</u>';
        if (on(p, 'strike') || on(p, 'dstrike')) t = '<s>' + t + '</s>';
        if (va && att(va, 'val') === 'superscript') t = '<sup>' + t + '</sup>';
        if (va && att(va, 'val') === 'subscript') t = '<sub>' + t + '</sub>';
        if (st) t = '<span style="' + st + '">' + t + '</span>';
      }
      return t;
    }

    async function inline(p) {
      let out = '';
      for (const c of kids(p)) {
        const k = c.localName;
        if (k === 'r') out += await run(c);
        else if (k === 'hyperlink') {
          let inner = '';
          for (const r of kids(c, 'r')) inner += await run(r);
          const anchor = att(c, 'anchor'), rid = c.getAttribute('r:id');
          const href = anchor ? '#' + bookmarkId(anchor) : rels[rid] && rels[rid].external ? rels[rid].target : '';
          out += href ? '<a href="' + esc(href) + '">' + inner + '</a>' : inner;
        } else if (k === 'ins' || k === 'smartTag' || k === 'sdt' || k === 'fldSimple') {
          out += await inline(k === 'sdt' ? kid(c, 'sdtContent') || c : c);
        }
      }
      return out;
    }

    function paraInfo(p) {
      const ppr = kid(p, 'pPr');
      const sid = att(kid(ppr, 'pStyle'), 'val');
      const m = /^heading\s*([1-6])$/i.exec(sid);
      const tag = /^title$/i.test(sid) ? 'h1' : m ? 'h' + Math.min(+m[1] + 1, 3) : /quote/i.test(sid) ? 'blockquote' : 'p';
      const jc = { center: 'center', right: 'right', end: 'right', both: 'justify' }[att(kid(ppr, 'jc'), 'val')] || '';
      const num = kid(ppr, 'numPr');
      const bm = kids(p, 'bookmarkStart').map((b) => att(b, 'name')).find((n) => n && n !== '_GoBack');
      return { tag, jc, numId: num ? att(kid(num, 'numId'), 'val') : '', ilvl: num ? +att(kid(num, 'ilvl'), 'val') || 0 : 0, bm };
    }

    async function para(p, info) {
      const inner = await inline(p);
      const parts = inner.split('\u0000PB\u0000');
      const attrs = (info.jc ? ' style="text-align:' + info.jc + '"' : '') + (info.bm ? ' id="' + bookmarkId(info.bm) + '"' : '');
      return parts.map((h, i) => (i ? '<div class="pb" contenteditable="false"></div>' : '') + (h || i === 0 ? '<' + info.tag + attrs + '>' + (h || '<br>') + '</' + info.tag + '>' : '')).join('');
    }

    async function table(t) {
      let h = '<table style="width:100%"><tbody>';
      for (const tr of kids(t, 'tr')) {
        h += '<tr>';
        const head = !!kid(kid(tr, 'trPr'), 'tblHeader'), tag = head ? 'th' : 'td';
        for (const tc of kids(tr, 'tc')) {
          const pr = kid(tc, 'tcPr'), span = +att(kid(pr, 'gridSpan'), 'val') || 1, fill = att(kid(pr, 'shd'), 'fill');
          h += '<' + tag + (span > 1 ? ' colspan="' + span + '"' : '') + (/^[0-9a-f]{6}$/i.test(fill) && !/^(ffffff|auto)$/i.test(fill) ? ' style="background-color:#' + fill + '"' : '') + '>' + ((await blocks(tc)) || '<p><br></p>') + '</' + tag + '>';
        }
        h += '</tr>';
      }
      return h + '</tbody></table><p><br></p>';
    }

    // Consecutive list paragraphs become one <ul>/<ol>, nested by level.
    async function blocks(parent) {
      let out = '';
      const stack = [];
      const close = (to) => { while (stack.length > to) out += '</li></' + stack.pop() + '>'; };
      for (const n of kids(parent)) {
        if (n.localName === 'p') {
          const info = paraInfo(n);
          if (info.numId && info.numId !== '0') {
            const lv = Math.min(info.ilvl, 3), def = (lists[info.numId] || {})[String(info.ilvl)] || { ordered: false };
            const tag = def.ordered ? 'ol' : 'ul';
            if (stack.length > lv + 1) close(lv + 1);
            if (stack.length === lv + 1 && stack[lv] !== tag) close(lv);
            if (stack.length === lv + 1) out += '</li>';
            while (stack.length < lv + 1) { out += '<' + tag + '>'; stack.push(tag); }
            out += '<li' + (info.bm ? ' id="' + bookmarkId(info.bm) + '"' : '') + '>' + ((await inline(n)).split('\u0000PB\u0000').join('') || '<br>');
            continue;
          }
          close(0);
          out += await para(n, info);
        } else if (n.localName === 'tbl') { close(0); out += await table(n); }
        else if (n.localName === 'sdt') { close(0); out += await blocks(kid(n, 'sdtContent') || n); }
      }
      close(0);
      return out;
    }

    const html = await blocks(body);
    // Page setup from the last section.
    const sect = kid(body, 'sectPr');
    let page = null;
    if (sect) {
      const sz = kid(sect, 'pgSz'), mar = kid(sect, 'pgMar');
      const w = +att(sz, 'w') / 1440, h = +att(sz, 'h') / 1440;
      if (w && h) {
        const land = att(sz, 'orient') === 'landscape' || w > h, a = Math.min(w, h), b = Math.max(w, h);
        let size = 'letter', best = 1e9;
        for (const [k, [pw, ph]] of Object.entries(PAPER)) { const d = Math.abs(pw - a) + Math.abs(ph - b); if (d < best) { best = d; size = k; } }
        const m = (k) => { const v = +att(mar, k) / 1440; return v > 0 ? Math.min(3, Math.max(0.25, Math.round(v * 20) / 20)) : 1; };
        page = { size, orient: land ? 'landscape' : 'portrait', mt: m('top'), mr: m('right'), mb: m('bottom'), ml: m('left') };
      }
      const hf = async (type) => {
        const ref = kids(sect, type + 'Reference').find((r) => att(r, 'type') === 'default') || kid(sect, type + 'Reference');
        const r = ref && rels[ref.getAttribute('r:id')];
        if (!r) return '';
        const x = await text('word/' + r.target.replace(/^\.?\//, ''));
        return x ? deep(px(x), 't').map((t) => t.textContent).join('').trim().slice(0, 200) : '';
      };
      if (page) { page.header = await hf('header'); page.footer = await hf('footer'); }
    }
    return { html, page, exact: false };
  }

  // ── writing a .docx ──────────────────────────────────────────────────────────────────────────────────
  // build(editor, page, styles, sizes) walks the editor's live DOM (it measures tables and images) and returns
  // { files, names } — the package parts and, per <img>, the media part it became.
function hexOf(v){v=(v||"").trim();let m=v.match(/^#([0-9a-f]{6})$/i);if(m)return m[1].toUpperCase();m=v.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/i);if(m)return(m[1]+m[1]+m[2]+m[2]+m[3]+m[3]).toUpperCase();
  m=v.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/i);if(!m||(m[4]!==undefined&&+m[4]===0))return "";return m.slice(1,4).map(n=>(+n).toString(16).padStart(2,"0")).join("").toUpperCase()}
  function build(editor,pg,STY,SIZES){
function xml(s){return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;")}
const NS='xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
const RT="http://schemas.openxmlformats.org/officeDocument/2006/relationships",XH='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',PX=15,EMU=9525,
  // The page may be zoomed on screen (app.js applyZoom): a measured width is divided by the zoom to get CSS px.
  ZM=(()=>{const p=editor.closest(".page")||editor,w=p.offsetWidth;return w?p.getBoundingClientRect().width/w||1:1})(),bw=e=>e.getBoundingClientRect().width/ZM;
let DX=null;
const newNum=()=>{const id=DX.nums.length+2;DX.nums.push(id);return id};
function dataImg(src){const m=/^data:image\/(png|jpeg|jpg|gif);base64,(.*)$/i.exec(src||"");if(!m)return null;const bin=atob(m[2]),u=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)u[i]=bin.charCodeAt(i);return{ext:m[1].toLowerCase()==="jpg"?"jpeg":m[1].toLowerCase(),u}}
function imgXml(img){let d=dataImg(img.getAttribute("src"));
  if(!d){try{const c=document.createElement("canvas");c.width=img.naturalWidth;c.height=img.naturalHeight;c.getContext("2d").drawImage(img,0,0);d=dataImg(c.toDataURL("image/png"))}catch{}}
  if(!d)return runXml(document.createTextNode("[Image"+(img.alt?": "+img.alt:"")+"]"));
  const cw=img.clientWidth||bw(img)||100,ch=img.clientHeight||img.getBoundingClientRect().height/ZM||100,w=Math.round(cw*EMU),h=Math.round(ch*EMU),id=++DX.n,name="media/image"+id+"."+d.ext;
  DX.media[name]=d.u;DX.names.set(img,name);DX.ex.add(d.ext);DX.rels.push(`<Relationship Id="rIdImg${id}" Type="${RT}/image" Target="${name}"/>`);
  const bw=parseFloat(img.style.borderTopWidth)||0,ln=bw&&img.style.borderTopStyle!=="none"?`<a:ln w="${Math.round(bw*EMU)}"><a:solidFill><a:srgbClr val="${hexOf(img.style.borderTopColor)||"000000"}"/></a:solidFill></a:ln>`:"";
  const gr=`<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="image${id}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdImg${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${ln}</pic:spPr></pic:pic></a:graphicData></a:graphic>`,fl=img.style.cssFloat||img.style.float;
  const doc=`<wp:docPr id="${id}" name="Picture ${id}" descr="${xml(img.alt||"")}"/><wp:cNvGraphicFramePr/>`;
  return "<w:r><w:drawing>"+((fl==="left"||fl==="right")?`<wp:anchor distT="0" distB="76200" distL="133350" distR="133350" simplePos="0" relativeHeight="${id}" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:align>${fl}</wp:align></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="${w}" cy="${h}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapSquare wrapText="bothSides"/>${doc}${gr}</wp:anchor>`:`<wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${w}" cy="${h}"/>${doc}${gr}</wp:inline>`)+"</w:drawing></w:r>"}
const bmName=id=>{let n=String(id).replace(/[^A-Za-z0-9_]/g,"_");if(!/^[A-Za-z]/.test(n))n="b_"+n;return n.slice(0,40)};
function runXml(node,inh){inh=inh||{};
  if(node.nodeType===3){const t=node.nodeValue;if(!t)return "";const o=inh;let r="";if(o.font)r+='<w:rFonts w:ascii="'+xml(o.font)+'" w:hAnsi="'+xml(o.font)+'"/>';if(o.b)r+="<w:b/>";if(o.i)r+="<w:i/>";if(o.s)r+="<w:strike/>";if(o.color)r+='<w:color w:val="'+o.color+'"/>';if(o.sz)r+='<w:sz w:val="'+o.sz+'"/><w:szCs w:val="'+o.sz+'"/>';if(o.u)r+='<w:u w:val="single"/>';if(o.hl)r+='<w:shd w:val="clear" w:color="auto" w:fill="'+o.hl+'"/>';if(o.va)r+='<w:vertAlign w:val="'+o.va+'"/>';
    return "<w:r>"+(r?"<w:rPr>"+r+"</w:rPr>":"")+'<w:t xml:space="preserve">'+xml(t)+"</w:t></w:r>"}
  if(node.nodeType!==1)return "";const tag=node.tagName.toLowerCase();if(tag==="br")return "<w:r><w:br/></w:r>";if(tag==="img")return imgXml(node);
  const css=node.getAttribute("style")||"",o={...inh};
  if(tag==="b"||tag==="strong"||/font-weight:\s*(bold|[6-9]00)/i.test(css))o.b=1;if(tag==="i"||tag==="em"||/font-style:\s*italic/i.test(css))o.i=1;if(tag==="u"||/text-decoration[^;]*underline/i.test(css))o.u=1;if(tag==="s"||tag==="strike"||/line-through/i.test(css))o.s=1;
  if(tag==="sup")o.va="superscript";if(tag==="sub")o.va="subscript";if(tag==="mark")o.hl="FFFF00";if(tag==="code")o.font="Courier New";
  const ff=(css.match(/font-family:\s*([^;]+)/i)||[])[1]||node.getAttribute("face");if(ff){const fn=ff.split(",")[0].replace(/["']/g,"").trim();if(fn)o.font=fn}
  const col=hexOf((css.match(/(?:^|;)\s*color:\s*([^;]+)/i)||[])[1]||node.getAttribute("color"));if(col)o.color=col;
  const bg=hexOf((css.match(/background(?:-color)?:\s*([^;]+)/i)||[])[1]);if(bg)o.hl=bg;
  const fs=(css.match(/font-size:\s*(\d+(?:\.\d+)?)pt/i)||[])[1];if(fs)o.sz=Math.round(Number(fs)*2);
  if(tag==="a"&&node.getAttribute("href")){const href=node.getAttribute("href");if(!(node.closest&&node.closest(".toc"))){o.u=1;o.color=o.color||"0563C1"}const inner=()=>Array.from(node.childNodes).map(c=>runXml(c,o)).join("");
    if(href[0]==="#")return `<w:hyperlink w:anchor="${bmName(href.slice(1))}" w:history="1">`+inner()+"</w:hyperlink>";
    const id="rIdLnk"+(++DX.lnk);DX.rels.push(`<Relationship Id="${id}" Type="${RT}/hyperlink" Target="${xml(href)}" TargetMode="External"/>`);return `<w:hyperlink r:id="${id}" w:history="1">`+inner()+"</w:hyperlink>"}
  return Array.from(node.childNodes).map(c=>runXml(c,o)).join("")}
function paraXml(nodes,el,x){x=x||{};nodes=[...nodes];while(nodes.length&&nodes[nodes.length-1].nodeName==="BR")nodes.pop();
  const tag=el&&el.tagName?el.tagName.toLowerCase():"p",st=el&&el.style?el.style:{};let pp="";
  if(/^h[1-3]$/.test(tag))pp+='<w:pStyle w:val="Heading'+tag[1]+'"/>';
  if(x.num)pp+='<w:numPr><w:ilvl w:val="'+x.lvl+'"/><w:numId w:val="'+x.num+'"/></w:numPr>';
  if(tag==="blockquote")pp+='<w:pStyle w:val="Quote"/>';
  const lh=parseFloat(st.lineHeight),sp=(x.cell?' w:after="0"':x.toc?' w:before="0" w:after="60"':"")+(lh&&!/px|pt|%/.test(st.lineHeight||"")?' w:line="'+Math.round(lh*240)+'" w:lineRule="auto"':"");if(sp)pp+="<w:spacing"+sp+"/>";
  const left=(parseFloat(st.marginLeft)||0)*PX;if(left>0&&!x.num)pp+='<w:ind w:left="'+Math.round(left)+'"/>';
  const jc=x.jc||{center:"center",right:"right",justify:"both"}[st.textAlign];if(jc)pp+='<w:jc w:val="'+jc+'"/>';
  const bid=el&&el.id?++DX.bm:0;return "<w:p>"+(pp?"<w:pPr>"+pp+"</w:pPr>":"")+(bid?`<w:bookmarkStart w:id="${bid}" w:name="${bmName(el.id)}"/>`:"")+nodes.map(n=>runXml(n,x.inh)).join("")+(bid?`<w:bookmarkEnd w:id="${bid}"/>`:"")+"</w:p>"}
function listXml(l,lvl,num,ctx){let out="";for(const li of l.children){if(li.tagName!=="LI")continue;const nodes=[],subs=[];
  li.childNodes.forEach(c=>{if(c.nodeType===1&&/^(UL|OL)$/.test(c.tagName))subs.push(c);else if(c.nodeType===1&&/^(P|DIV)$/.test(c.tagName))nodes.push(...c.childNodes);else nodes.push(c)});
  out+=paraXml(nodes,li,{...ctx,num,lvl:Math.min(lvl,3)});subs.forEach(s=>out+=listXml(s,lvl+1,s.tagName==="OL"?newNum():1,ctx))}return out}
function tableXml(t){const rows=[...t.rows];if(!rows.length)return "";const tw=Math.round(bw(t)*PX),maxc=Math.max(...rows.map(r=>r.cells.length)),grid=[...rows[0].cells].map(c=>Math.round(bw(c)*PX));while(grid.length<maxc)grid.push(Math.round(tw/maxc));
  const s=t.style,fl=s.cssFloat||s.float,cp=parseFloat(s.getPropertyValue("--cp")),pad=Math.round((isNaN(cp)?7:cp)*PX),ml=s.marginLeft==="auto",mr=s.marginRight==="auto",bd=["top","left","bottom","right","insideH","insideV"].map(k=>`<w:${k} w:val="single" w:sz="4" w:space="0" w:color="8993A3"/>`).join("");
  let out=`<w:tbl><w:tblPr>${fl==="left"||fl==="right"?`<w:tblpPr w:leftFromText="180" w:rightFromText="180" w:vertAnchor="text" w:tblpXSpec="${fl}" w:tblpY="1"/>`:""}<w:tblW w:w="${tw}" w:type="dxa"/>${ml&&mr?'<w:jc w:val="center"/>':ml?'<w:jc w:val="right"/>':""}<w:tblBorders>${bd}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="${pad}" w:type="dxa"/><w:left w:w="${pad}" w:type="dxa"/><w:bottom w:w="${pad}" w:type="dxa"/><w:right w:w="${pad}" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${grid.map(w=>`<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>`;
  rows.forEach(r=>{const h=parseFloat(r.style.height)||0,compact=[...r.cells].some(c=>/px/.test(c.style.lineHeight));const hdr=[...r.cells].every(c=>c.tagName==="TH");out+="<w:tr>"+(h||hdr?`<w:trPr>${hdr?"<w:tblHeader/>":""}${h?`<w:trHeight w:val="${Math.round(h*PX)}" w:hRule="${compact?"exact":"atLeast"}"/>`:""}</w:trPr>`:"");
    [...r.cells].forEach(c=>{const fill=hexOf(c.style.backgroundColor);out+=`<w:tc><w:tcPr><w:tcW w:w="${Math.round(bw(c)*PX)}" w:type="dxa"/>${c.colSpan>1?`<w:gridSpan w:val="${c.colSpan}"/>`:""}${fill?`<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>`:""}${/px/.test(c.style.lineHeight)?'<w:tcMar><w:top w:w="0" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/></w:tcMar>':""}</w:tcPr>`+(blocksXml(c,{cell:1,inh:c.tagName==="TH"?{b:1}:undefined})||"<w:p/>")+"</w:tc>"});out+="</w:tr>"});
  return out+"</w:tbl>"}
function blockXml(n,ctx){const t=n.tagName.toLowerCase();
  if(t==="table")return tableXml(n);if(t==="ul"||t==="ol")return listXml(n,0,t==="ol"?newNum():1,ctx);
  if(t==="hr")return '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="8993A3"/></w:pBdr></w:pPr></w:p>';
  if(n.classList.contains("pb"))return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
  if(/^(script|style)$/.test(t))return "";
  if([...n.children].some(c=>/^(P|DIV|H[1-6]|UL|OL|TABLE|BLOCKQUOTE|HR)$/.test(c.tagName)))return blocksXml(n,n.classList.contains("toc")?{...ctx,toc:1}:ctx);
  return paraXml(n.childNodes,n,ctx)}
const INLINE=/^(B|I|U|S|STRIKE|STRONG|EM|SPAN|FONT|A|IMG|BR|SUB|SUP|CODE|MARK|SMALL)$/;
const SPACER='<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="180" w:lineRule="exact"/></w:pPr></w:p>',TINY='<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/><w:rPr><w:sz w:val="2"/></w:rPr></w:pPr></w:p>';
const emptyBlk=n=>n.nodeType===1&&/^(P|DIV)$/.test(n.tagName)&&!n.textContent.trim()&&!n.querySelector("img,table,hr");
function blocksXml(parent,ctx){ctx=ctx||{};let out="",grp=[],afterTbl=false;
  const flush=()=>{if(grp.some(n=>n.nodeType===1||n.nodeValue.trim())){const g=grp[0],jc=grp.length===1&&g.tagName==="IMG"&&g.style.marginLeft==="auto"?(g.style.marginRight==="auto"?"center":"right"):undefined;out+=paraXml(grp,null,{...ctx,jc});afterTbl=false}grp=[]};
  for(const n of parent.childNodes){if(n.nodeType===3||(n.nodeType===1&&INLINE.test(n.tagName))){grp.push(n);continue}if(n.nodeType!==1)continue;flush();
    const isT=n.tagName==="TABLE";
    if(afterTbl&&emptyBlk(n)){out+=SPACER;afterTbl=false;continue}
    if(afterTbl&&isT)out+=SPACER;
    out+=blockXml(n,ctx);afterTbl=isT}
  flush();return out}
function makeDocx(){DX={n:0,media:{},rels:[],ex:new Set(),nums:[],lnk:0,bm:0,names:new Map()};
  let body=blocksXml(editor,{});if(!body||body.endsWith("</w:tbl>"))body+=TINY;
  const [w0,h0]=SIZES[pg.size]||SIZES.letter,L=pg.orient==="landscape",PW=L?h0:w0,PH=L?w0:h0,T=n=>Math.round(n*1440),textW=T(PW-pg.ml-pg.mr);
  const hf='<w:rPr><w:color w:val="666666"/><w:sz w:val="18"/></w:rPr>',run=t=>t?"<w:r>"+hf+'<w:t xml:space="preserve">'+xml(t)+"</w:t></w:r>":"";
  const hdr=pg.header?XH+`<w:hdr ${NS}><w:p><w:pPr><w:jc w:val="center"/></w:pPr>${run(pg.header)}</w:p></w:hdr>`:null;
  const ftr=(pg.footer||pg.nums)?XH+`<w:ftr ${NS}><w:p><w:pPr><w:tabs><w:tab w:val="center" w:pos="${Math.round(textW/2)}"/><w:tab w:val="right" w:pos="${textW}"/></w:tabs></w:pPr><w:r><w:tab/></w:r>${run(pg.footer)}${pg.nums?"<w:r><w:tab/></w:r>"+run("Page ")+'<w:fldSimple w:instr=" PAGE "><w:r>'+hf+"<w:t>1</w:t></w:r></w:fldSimple>":""}</w:p></w:ftr>`:null;
  const sectPr=`<w:sectPr>${hdr?'<w:headerReference w:type="default" r:id="rIdHdr"/>':""}${ftr?'<w:footerReference w:type="default" r:id="rIdFtr"/>':""}<w:pgSz w:w="${T(PW)}" w:h="${T(PH)}"${L?' w:orient="landscape"':""}/><w:pgMar w:top="${T(pg.mt)}" w:right="${T(pg.mr)}" w:bottom="${T(pg.mb)}" w:left="${T(pg.ml)}" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr>`;
  const lv=(i,f,t)=>`<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${f}"/><w:lvlText w:val="${t}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720+360*i}" w:hanging="360"/></w:pPr></w:lvl>`;
  const numbering=XH+`<w:numbering ${NS}><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${["\u2022","\u25e6","\u25aa","\u2022"].map((c,i)=>lv(i,"bullet",c)).join("")}</w:abstractNum><w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${[["decimal","%1."],["lowerLetter","%2."],["lowerRoman","%3."],["decimal","%4."]].map(([f,t],i)=>lv(i,f,t)).join("")}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>${DX.nums.map(n=>`<w:num w:numId="${n}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>`).join("")}</w:numbering>`;
  const P=STY.P,tw=n=>Math.round(n*20),col=o=>hexOf(o.color)||"222222",
    rp=(o,full)=>`<w:rPr>${o.font||full?`<w:rFonts w:ascii="${xml(o.font||P.font)}" w:hAnsi="${xml(o.font||P.font)}" w:eastAsia="${xml(o.font||P.font)}" w:cs="${xml(o.font||P.font)}"/>`:""}${o.bold?"<w:b/>":'<w:b w:val="0"/>'}${o.italic?"<w:i/>":'<w:i w:val="0"/>'}<w:color w:val="${col(o)}"/><w:sz w:val="${Math.round(o.size*2)}"/><w:szCs w:val="${Math.round(o.size*2)}"/></w:rPr>`,
    sp=o=>`<w:spacing w:before="${tw(o.before)}" w:after="${tw(o.after)}"${o.lh?` w:line="${Math.round(o.lh*240)}" w:lineRule="auto"`:""}/>`,
    ps=(id,name,o,extra,post)=>`<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr>${extra||""}${sp(o)}${post||""}</w:pPr>${rp(o)}</w:style>`;
  const styles=XH+`<w:styles ${NS}><w:docDefaults><w:rPrDefault>${rp(P,1)}</w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:before="${tw(P.before)}" w:after="${tw(P.after)}" w:line="${Math.round((P.lh||1.45)*240)}" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${ps("Heading1","heading 1",STY.H1,"<w:keepNext/>")}${ps("Heading2","heading 2",STY.H2,"<w:keepNext/>")}${ps("Heading3","heading 3",STY.H3,"<w:keepNext/>")}${ps("Quote","Quote",STY.Q,'<w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="7896C7"/></w:pBdr>','<w:ind w:left="360"/>')}</w:styles>`;
  const OV=(p,t)=>`<Override PartName="/word/${p}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${t}+xml"/>`;
  const ct=XH+`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${[...DX.ex].map(e=>`<Default Extension="${e}" ContentType="image/${e}"/>`).join("")}${OV("document","document.main")}${OV("styles","styles")}${OV("numbering","numbering")}${hdr?OV("header1","header"):""}${ftr?OV("footer1","footer"):""}</Types>`;
  const RL=(id,t,tg)=>`<Relationship Id="${id}" Type="${RT}/${t}" Target="${tg}"/>`,RS='<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">';
  const files={"[Content_Types].xml":ct,"_rels/.rels":XH+RS+RL("rId1","officeDocument","word/document.xml")+"</Relationships>","word/document.xml":XH+`<w:document ${NS}><w:body>${body}${sectPr}</w:body></w:document>`,"word/styles.xml":styles,"word/numbering.xml":numbering,
    "word/_rels/document.xml.rels":XH+RS+RL("rId1","styles","styles.xml")+RL("rId2","numbering","numbering.xml")+(hdr?RL("rIdHdr","header","header1.xml"):"")+(ftr?RL("rIdFtr","footer","footer1.xml"):"")+DX.rels.join("")+"</Relationships>"};
  if(hdr)files["word/header1.xml"]=hdr;if(ftr)files["word/footer1.xml"]=ftr;for(const k in DX.media)files["word/"+k]=DX.media[k];
  return {files,names:DX.names}}
  return makeDocx()}

  // write({ editor, page, styles, sizes, doc }) → Uint8Array of the .docx, with Writer's own copy inside.
  async function writeDocx({ editor, page, styles, sizes, doc }) {
    const { files, names } = build(editor, page, styles, sizes);
    if (doc) {
      // Writer's copy: the editor's markup with each image pointing at its media part instead of a second copy.
      const clone = editor.cloneNode(true);
      const live = editor.querySelectorAll('img'), copies = clone.querySelectorAll('img');
      live.forEach((img, i) => { const n = names.get(img); if (n && copies[i]) copies[i].setAttribute('src', 'nw-media:' + n); });
      const main = enc.encode(files['word/document.xml']);
      files[EMBED] = JSON.stringify({ format: 3, app: 'writer', crc: crc32(main), doc: { ...doc, html: clone.innerHTML } });
      files['word/document.xml'] = main;
      files['[Content_Types].xml'] = files['[Content_Types].xml'].replace('</Types>', '<Default Extension="json" ContentType="application/json"/></Types>');
      files['_rels/.rels'] = files['_rels/.rels'].replace('</Relationships>', '<Relationship Id="rIdNucleo" Type="' + EMBED_REL + '" Target="' + EMBED + '"/></Relationships>');
    }
    return zip(files);
  }

  const api = { MIME, readDocx, writeDocx, zip, entries, read, crc32, hexOf };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WriterDocx = api;
})(typeof self !== 'undefined' ? self : this);
