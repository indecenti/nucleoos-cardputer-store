/* SPDX-License-Identifier: AGPL-3.0-or-later */
// host.js — everything Writer needs from the OS, in one place: strings, theme, settings, drafts, the personal
// dictionary, fonts and the Open/Save sheets. In NucleoOS that is the shell, through /nucleo-app.js (the app runs
// WITHOUT an origin: no browser storage, no /api, no downloads of its own). js/runtime-fallback.js stands in on a
// device whose web OS has no /nucleo-app.js; opened on its own, nucleo-app.js uses this browser.
//
// Where things live (docs/files.md):
//   kv            settings, the drafts index, the font index (small JSON, 64 KB for the whole app)
//   files.app     drafts (draft-<id>.json), the personal dictionary (words-user.txt), added word lists
//                 (words-<n>.txt), fonts (font-<n>.<ext>) — /data/apps/writer/files/ on the device
//   files.open/save  the user's documents: the OS sheet, device storage or this computer; a handle for "Save"
(function () {
  'use strict';
  const N = window.NucleoApp;
  const FILES = !!(N.files && N.files.app);          // shells before NucleoApp.files: own input, kv-only drafts
  const KV_DRAFT_MAX = 40 * 1024;                     // without the app's folder a draft must fit in kv
  const enc = new TextEncoder(), dec = new TextDecoder();
  const DRAFT_ID = /^d[0-9a-z]{6,24}$/;
  const fileOf = (id) => 'draft-' + id + '.json';

  async function readText(name) {
    const b = await N.files.app.read(name);
    return b == null ? null : dec.decode(b);
  }
  async function draftIndex() {
    const idx = await N.kv.get('drafts', []);
    return Array.isArray(idx) ? idx.filter((d) => d && DRAFT_ID.test(d.id)) : [];
  }

  const drafts = {
    // [{ id, name, updated, saved }] newest first. `saved`: the draft matches the file the user last saved.
    list: async () => (await draftIndex()).sort((a, b) => String(b.updated).localeCompare(String(a.updated))),
    async get(id) {
      if (!DRAFT_ID.test(id)) return null;
      try {
        const raw = FILES ? await readText(fileOf(id)) : JSON.stringify(await N.kv.get('draft.' + id, null));
        const d = raw ? JSON.parse(raw) : null;
        return d && typeof d.html === 'string' ? d : null;
      } catch (e) { return null; }
    },
    // Keeps the newest 20. Throws err.code 'full' when the device has no room or (no app folder) it is too big.
    async put(doc, meta) {
      if (!DRAFT_ID.test(doc.id)) throw new Error('bad id');
      const json = JSON.stringify(doc);
      if (FILES) {
        try { await N.files.app.write(fileOf(doc.id), enc.encode(json)); }
        catch (e) { const err = new Error('full'); err.code = /space|too-many|too-large/.test(String(e && e.message)) ? 'full' : 'storage'; throw err; }
      } else {
        if (json.length > KV_DRAFT_MAX) { const err = new Error('full'); err.code = 'full'; throw err; }
        await N.kv.set('draft.' + doc.id, doc);
      }
      const idx = (await draftIndex()).filter((d) => d.id !== doc.id);
      idx.unshift({ id: doc.id, name: String(doc.name || '').slice(0, 80), updated: doc.updated, saved: !!(meta && meta.saved), file: meta && meta.file || '' });
      const keep = idx.slice(0, 20), drop = idx.slice(20);
      await N.kv.set('drafts', keep);
      for (const d of drop) await drafts.remove(d.id, true);
    },
    async mark(id, meta) {
      const idx = await draftIndex();
      const d = idx.find((x) => x.id === id);
      if (!d) return;
      Object.assign(d, meta);
      await N.kv.set('drafts', idx);
    },
    async remove(id, indexDone) {
      if (!DRAFT_ID.test(id)) return;
      try { if (FILES) await N.files.app.remove(fileOf(id)); else await N.kv.remove('draft.' + id); } catch (e) { /* already gone */ }
      if (!indexDone) await N.kv.set('drafts', (await draftIndex()).filter((d) => d.id !== id));
    },
  };

  // Words the user taught the spell checker, and word lists they added (one word per line, Hunspell .dic too).
  const words = {
    async user() {
      if (FILES) { try { const t = await readText('words-user.txt'); return t ? t.split('\n').filter(Boolean) : []; } catch (e) { return []; } }
      const l = await N.kv.get('words', []);
      return Array.isArray(l) ? l : [];
    },
    async saveUser(list) {
      const clean = [...new Set(list.map((w) => String(w).trim().toLowerCase()).filter((w) => w && w.length < 64))].sort();
      if (FILES) await N.files.app.write('words-user.txt', enc.encode(clean.join('\n')));
      else await N.kv.set('words', clean.slice(0, 3000));
    },
    async lists() {
      if (!FILES) return [];
      const out = [];
      try {
        for (const e of await N.files.app.list()) if (/^words-\d+\.txt$/.test(e.name)) { const t = await readText(e.name); if (t) out.push(t); }
      } catch (e) { /* none */ }
      return out;
    },
    async addList(text) {
      if (!FILES) return false;
      const names = (await N.files.app.list()).map((e) => e.name);
      let n = 1;
      while (names.includes('words-' + n + '.txt')) n++;
      await N.files.app.write('words-' + n + '.txt', enc.encode(text));
      return true;
    },
  };

  const FONT_EXT = /\.(ttf|otf|woff2?)$/i;
  const fonts = {
    async list() {
      if (!FILES) return [];
      const idx = await N.kv.get('fonts', []);
      const out = [];
      for (const f of Array.isArray(idx) ? idx : []) {
        try { const b = await N.files.app.read(f.file); if (b) out.push({ name: f.name, data: b }); } catch (e) { /* skipped */ }
      }
      return out;
    },
    async add(name, fileName, bytes) {
      if (!FILES) return false;
      const ext = (FONT_EXT.exec(fileName) || [])[1];
      if (!ext) return false;
      const idx = (await N.kv.get('fonts', [])).filter((f) => f.name !== name);
      let n = 1;
      while (idx.some((f) => f.file === 'font-' + n + '.' + ext.toLowerCase())) n++;
      const file = 'font-' + n + '.' + ext.toLowerCase();
      await N.files.app.write(file, bytes);
      idx.push({ name, file });
      await N.kv.set('fonts', idx);
      return true;
    },
    async remove(name) {
      const idx = await N.kv.get('fonts', []);
      const f = idx.find((x) => x.name === name);
      if (f) { try { await N.files.app.remove(f.file); } catch (e) { /* gone */ } }
      await N.kv.set('fonts', idx.filter((x) => x.name !== name));
    },
  };

  // A file input for shells without NucleoApp.files (they open store apps in a frame that may still use one).
  function pickHere(types) {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = types.map((x) => '.' + x).join(',');
      input.style.display = 'none';
      input.addEventListener('change', async () => {
        const f = input.files && input.files[0];
        input.remove();
        resolve(f ? [{ name: f.name, data: await f.arrayBuffer(), where: 'local' }] : null);
      });
      input.addEventListener('cancel', () => { input.remove(); resolve(null); });
      document.body.appendChild(input);
      input.click();
    });
  }

  const files = {
    // → [{ name, data, where, handle? }] | null (cancelled)
    open: (types) => (N.files ? N.files.open({ types, multiple: false }) : pickHere(types)),
    // → { name, where, handle? } | null. Throws err.code 'unsupported' when this shell cannot save that type.
    async save(name, bytes, handle) {
      if (N.files) {
        try { return await N.files.save(name, bytes, handle ? { handle } : undefined); }
        catch (e) {
          if (/bad name|unsupported|denied/.test(String(e && e.message))) { const err = new Error('unsupported'); err.code = 'unsupported'; throw err; }
          throw e;
        }
      }
      const r = await N.call('file.save', { name, data: bytes });
      if (r && r.ok) return { name, where: r.where || 'download' };
      const err = new Error((r && r.error) || 'unsupported'); err.code = /bad name|unsupported|denied/.test(err.message) ? 'unsupported' : 'failed'; throw err;
    },
    launched: () => (N.files && N.files.launched ? N.files.launched().catch(() => null) : Promise.resolve(null)),
    // Files dropped on the window from File Commander (core 5): fn([{ name, data, where, handle }]). false when the
    // OS cannot (older, or opened on its own); files from the computer still arrive as a plain drop event.
    onDrop: (types, fn) => (N.files && N.files.onDrop ? N.files.onDrop(types, fn).catch(() => false) : Promise.resolve(false)),
  };
  // The NucleoOS clipboard history (core 5): the shell shows it, only the entry the person picks comes here.
  // → { kind: 'text', text } | { kind: 'image'|'files', files } | null. err.code 'unsupported' on an older OS.
  const clipboard = {
    async pick(types) {
      if (!N.clipboard || !N.clipboard.pick || !N.call) throw Object.assign(new Error('unsupported'), { code: 'unsupported' });
      try { return await N.clipboard.pick({ types }); }
      catch (e) {
        const m = String((e && e.message) || e);
        throw Object.assign(new Error(m), { code: /denied|unknown|unsupported/.test(m) ? 'unsupported' : 'failed' });
      }
    },
  };
  // What this OS offers beyond the first Store runtime: core 5 brings the clipboard chooser, File Commander drops
  // and ANIMA answers up to 1024 tokens. Asked once; false on its own or on an older OS.
  const core5 = N.caps && N.caps.has ? N.caps.has('core.5').catch(() => false) : Promise.resolve(false);

  window.WriterHost = {
    ready: N.ready,
    t: (k, v) => N.t(k, v),
    onLang: (fn) => N.onLang(fn),
    onTheme: (fn) => N.onTheme(fn),
    get lang() { return N.lang; },
    get theme() { return N.theme || null; },
    hasAppFolder: FILES,
    settings: {
      load: async () => { const s = await N.kv.get('settings', {}); return s && typeof s === 'object' ? s : {}; },
      save: (s) => N.kv.set('settings', s),
    },
    drafts, words, fonts, files, clipboard,
    core5: () => core5,
    // ANIMA: the person's own model, asked BY THE SHELL (ai.complete, permission ai.cloud): the key never comes
    // here, only the text back (256 tokens on an older OS, up to maxTokens from core 5). Errors keep a code the app turns into a sentence:
    // unavailable (opened on its own), unsupported (an OS from before ai.complete), no-ai (no model set up),
    // busy (one question at a time, a short pause between two), failed.
    ai: {
      async complete(prompt, maxTokens) {
        if (!N.call) throw Object.assign(new Error('unavailable'), { code: 'unavailable' });
        const r = await N.call('ai.complete', { prompt: String(prompt), maxTokens: maxTokens || 256 }, 90000);
        if (r && r.ok && typeof r.text === 'string') return r.text;
        const m = String((r && r.error) || 'failed');
        const code = m === 'no shell' ? 'unavailable' : m === 'no-ai' ? 'no-ai' : /busy|rate-limited/.test(m) ? 'busy'
          : /denied|unknown|not allowed|method/.test(m) ? 'unsupported' : 'failed';
        throw Object.assign(new Error(m), { code });
      },
    },
    newId: () => 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
  };
})();
