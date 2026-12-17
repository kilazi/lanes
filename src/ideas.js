'use strict';
// Ideas: a small inbox of things to work on. Text, voice recordings and files, stored under ~/.lanes/.
// "Start on it" and "Brainstorm it" turn an idea into a new agent session.
// Extra read-only sources: any JSON file listed in config "ideaSources" (an array of {id?, title?, text, ts?, source?}).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { lanesHome, readJSON, writeJSON } = require('./util');

const MAX_FILES_BYTES = 25 * 1024 * 1024;

class Ideas {
  constructor(cfg) {
    this.cfg = cfg;
    this.file = path.join(lanesHome(), 'ideas.json');
    this.dir = path.join(lanesHome(), 'files');
  }

  own() { return readJSON(this.file, []); }
  save(list) { writeJSON(this.file, list, 0o600); }

  list() {
    const own = this.own();
    const meta = readJSON(path.join(lanesHome(), 'ideas-meta.json'), {}); // archive + sessions for external items
    let ext = [];
    for (const src of (this.cfg.ideaSources || [])) {
      const p = String(src).replace(/^~(?=$|[\\/])/, require('os').homedir());
      const items = readJSON(p, []);
      if (!Array.isArray(items)) continue;
      for (const it of items.slice(0, 500)) {
        if (!it || !it.text) continue;
        const id = 'x-' + (it.id || crypto.createHash('sha1').update(p + '\0' + it.text).digest('hex').slice(0, 12));
        ext.push({ id, title: String(it.title || ''), text: String(it.text), ts: Number(it.ts) || 0, source: String(it.source || path.basename(p, '.json')), files: [], sessions: [], archived: false, external: true, ...(meta[id] || {}) });
      }
    }
    return own.concat(ext).sort((a, b) => (b.ts || 0) - (a.ts || 0));
  }

  get(id) { return this.list().find((x) => x.id === id); }

  add({ text, title, files }) {
    text = String(text || '').trim();
    files = Array.isArray(files) ? files : [];
    if (!text && !files.length) throw new Error('write something or attach a file');
    if (text.length > 20000) throw new Error('idea too long');
    const id = crypto.randomBytes(6).toString('hex');
    const saved = [];
    let total = 0;
    for (const f of files.slice(0, 10)) {
      const name = String(f.name || 'file').replace(/[^A-Za-z0-9._ -]/g, '_').slice(0, 80) || 'file';
      const buf = Buffer.from(String(f.data || ''), 'base64');
      total += buf.length;
      if (total > MAX_FILES_BYTES) throw new Error('attachments are limited to 25 MB per idea');
      const d = path.join(this.dir, id);
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, name), buf, { mode: 0o600 });
      saved.push({ name, type: String(f.type || '').slice(0, 80), size: buf.length });
    }
    const idea = { id, title: String(title || '').trim().slice(0, 140) || text.split('\n')[0].slice(0, 100) || saved.map((x) => x.name).join(', '), text, ts: Date.now() / 1000, source: 'added', files: saved, sessions: [], archived: false };
    const list = this.own(); list.unshift(idea); this.save(list);
    return idea;
  }

  update(id, patch) {
    const list = this.own();
    const it = list.find((x) => x.id === id);
    if (it) { Object.assign(it, patch); this.save(list); return it; }
    const metaFile = path.join(lanesHome(), 'ideas-meta.json');
    const meta = readJSON(metaFile, {});
    meta[id] = { ...(meta[id] || {}), ...patch };
    writeJSON(metaFile, meta, 0o600);
    return this.get(id);
  }

  filePath(id, name) {
    if (!/^[a-f0-9]{12}$/.test(id) || name.includes('/') || name.includes('\\') || name.startsWith('.')) return null;
    const p = path.join(this.dir, id, name);
    return fs.existsSync(p) ? p : null;
  }

  // The first message for the new session.
  prompt(idea, mode) {
    const files = (idea.files || []).map((f) => '- ' + path.join(this.dir, idea.id, f.name) + (f.type ? ' (' + f.type + ')' : ''));
    const body = (idea.title && idea.title !== idea.text ? idea.title + '\n\n' : '') + (idea.text || '') + (files.length ? '\n\nAttached files:\n' + files.join('\n') : '');
    if (mode === 'brainstorm') {
      return 'Brainstorm this idea with me before anything gets built. Ask me the questions that matter, offer 2-3 concrete directions with trade-offs, and say which one you would pick. Do not write code yet.\n\nThe idea:\n' + body;
    }
    return 'Start working on this idea. First work out what is really wanted and say it back in one or two lines, then do it, and check that it works.\n\nThe idea:\n' + body;
  }
}

module.exports = { Ideas };
