'use strict';
// The web server: one page + a small JSON API. Also a hub that other machines can connect to.
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { lanesHome, readJSON, writeJSON } = require('./util');
const { Runner } = require('./runner');
const { Ideas } = require('./ideas');
const config = require('./config');
const pkg = require('../package.json');

const WEB = path.join(__dirname, '..', 'web');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.webp': 'image/webp', '.gif': 'image/gif', '.webm': 'audio/webm', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8' };
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

function secretFile(name) {
  const p = path.join(lanesHome(), name);
  try { const v = fs.readFileSync(p, 'utf8').trim(); if (v) return v; } catch (_) { /* create */ }
  const v = crypto.randomBytes(24).toString('hex');
  fs.writeFileSync(p, v, { mode: 0o600 });
  return v;
}

function create(opts = {}) {
  const cfg = opts.cfg || config.load();
  const host = opts.host || '127.0.0.1';
  const password = opts.password != null ? opts.password : (process.env.LANES_PASSWORD || cfg.password || '');
  const loopbackOnly = LOOPBACK.has(host);
  if (!loopbackOnly && !password) throw new Error('Refusing to listen on ' + host + ' without a password. Set LANES_PASSWORD or bind to 127.0.0.1.');

  const runner = opts.runner || new Runner(cfg);
  const ideas = new Ideas(cfg);
  const cookieKey = secretFile('cookie-key');
  const agentToken = secretFile('agent-token');
  const remotes = new Map();   // machine -> {updated, sessions, agents, tmux, pending:[], results:{}}
  const results = new Map();   // command id -> result (for remote commands)
  const attempts = new Map();  // ip -> [timestamps]

  // ---------- helpers ----------
  const send = (res, code, body, type = 'application/json', extra = {}) => {
    const b = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    res.writeHead(code, { 'Content-Type': type, 'Content-Length': b.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', ...extra });
    res.end(b);
  };
  const body = (req, limit = 5e6) => new Promise((resolve, reject) => {
    let n = 0; const parts = [];
    req.on('data', (d) => { n += d.length; if (n > limit) { reject(new Error('too large')); req.destroy(); } else parts.push(d); });
    req.on('end', () => { try { resolve(parts.length ? JSON.parse(Buffer.concat(parts).toString('utf8')) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
  const sign = (exp) => crypto.createHmac('sha256', cookieKey).update(String(exp)).digest('hex');
  const authed = (req) => {
    if (!password) return true;
    const c = (req.headers.cookie || '').split(';').map((x) => x.trim()).find((x) => x.startsWith('lanes_auth='));
    if (!c) return false;
    const [exp, sig] = c.slice(11).split('.');
    if (!exp || !sig || Number(exp) < Date.now() / 1000) return false;
    const good = sign(exp);
    return sig.length === good.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good));
  };
  const hostOk = (req) => {
    if (password) return true;
    // No password means local use only: refuse other Host headers (blocks DNS-rebinding pages).
    const h = String(req.headers.host || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
    return LOOPBACK.has(h);
  };

  const allSessions = (withDetail) => {
    const local = runner.scan().map((r) => ({ ...r, local: true }));
    let rows = local;
    for (const [, m] of remotes) rows = rows.concat(m.sessions.map((r) => ({ ...r, local: false })));
    if (!withDetail) rows = rows.map(({ screen, log, ...r }) => ({ ...r, hasScreen: !!screen, logCount: log ? log.length : 0 }));
    return rows.sort((a, b) => (b.last || 0) - (a.last || 0));
  };

  const machines = () => {
    const now = Date.now() / 1000;
    const list = [{ name: cfg.machine, local: true, online: true, agents: runner.agents(), tmux: require('./discover').hasTmux(), platform: process.platform }];
    for (const [name, m] of remotes) list.push({ name, local: false, online: now - m.updated < 45, updated: m.updated, agents: m.agents || {}, tmux: !!m.tmux, platform: m.platform || '' });
    return list;
  };

  // Route an action to this machine or queue it for a connected one.
  const dispatch = async (cmd) => {
    const machine = cmd.op === 'create' ? (cmd.machine || cfg.machine) : String(cmd.id || '').split(':')[0];
    if (machine === cfg.machine) return { ok: true, local: true, ...(await runner.act(cmd)) };
    const m = remotes.get(machine);
    if (!m) throw new Error('machine not connected: ' + machine);
    const id = crypto.randomBytes(8).toString('hex');
    m.pending.push({ ...cmd, cid: id });
    results.set(id, { status: 'queued', machine, ts: Date.now() / 1000 });
    return { ok: true, local: false, cid: id, status: 'queued for ' + machine };
  };

  // ---------- request handler ----------
  const handler = async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    try {
      if (!hostOk(req)) return send(res, 421, { error: 'unexpected host' });

      // Machines that connect to this hub.
      if (p === '/api/ingest' && req.method === 'POST') {
        const auth = String(req.headers.authorization || '');
        const good = 'Bearer ' + agentToken;
        if (auth.length !== good.length || !crypto.timingSafeEqual(Buffer.from(auth), Buffer.from(good))) return send(res, 401, { error: 'bad token' });
        const d = await body(req);
        const name = String(d.machine || '').replace(/[^A-Za-z0-9_.-]/g, '-').slice(0, 40);
        if (!name || name === cfg.machine) return send(res, 400, { error: 'machine name missing or equal to the hub name' });
        const m = remotes.get(name) || { pending: [] };
        m.updated = Date.now() / 1000;
        m.agents = d.agents; m.tmux = d.tmux; m.platform = String(d.platform || '').slice(0, 20);
        m.sessions = (Array.isArray(d.sessions) ? d.sessions : []).slice(0, 500).filter((r) => String(r.id || '').startsWith(name + ':')).map((r) => ({ ...r, machine: name }));
        for (const a of (Array.isArray(d.results) ? d.results : [])) if (results.has(a.cid)) results.set(a.cid, { ...a, machine: name, ts: Date.now() / 1000 });
        remotes.set(name, m);
        return send(res, 200, { ok: true, commands: m.pending.splice(0) });
      }

      if (req.method === 'GET' && !p.startsWith('/api/')) {
        const f = p === '/' ? 'index.html' : p.slice(1);
        if (!/^(icons\/)?[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(f)) return send(res, 404, 'not found', 'text/plain');
        const full = path.join(WEB, f);
        if (!fs.existsSync(full)) return send(res, 404, 'not found', 'text/plain');
        return send(res, 200, fs.readFileSync(full), TYPES[path.extname(f)] || 'application/octet-stream', { 'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'" });
      }

      if (p === '/api/login' && req.method === 'POST') {
        const ip = req.socket.remoteAddress || '';
        const now = Date.now();
        const recent = (attempts.get(ip) || []).filter((t) => now - t < 600000);
        if (recent.length >= 10) return send(res, 429, { error: 'too many attempts, wait 10 minutes' });
        const d = await body(req);
        const given = String(d.password || '');
        const ok = password && given.length === password.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(password));
        if (!ok) { recent.push(now); attempts.set(ip, recent); return send(res, 401, { error: 'wrong password' }); }
        const exp = Math.floor(now / 1000) + 7 * 86400;
        const secure = req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted ? '; Secure' : '';
        return send(res, 200, { ok: true }, 'application/json', { 'Set-Cookie': 'lanes_auth=' + exp + '.' + sign(exp) + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + 7 * 86400 + secure });
      }

      if (p === '/api/me') return send(res, 200, { authed: authed(req), needsPassword: !!password, version: pkg.version });
      if (!authed(req)) return send(res, 401, { error: 'sign in required' });

      if (req.method === 'GET') {
        if (p === '/api/state') return send(res, 200, { version: pkg.version, hub: cfg.machine, home: require('os').homedir(), machines: machines(), sessions: allSessions(false), now: Date.now() / 1000 });
        if (p === '/api/session') {
          const id = url.searchParams.get('id');
          const row = allSessions(true).find((r) => r.id === id);
          return row ? send(res, 200, row) : send(res, 404, { error: 'not found' });
        }
        if (p === '/api/ideas') return send(res, 200, { ideas: ideas.list() });
        if (p.startsWith('/api/files/')) {
          const [id, name] = p.slice(11).split('/').map(decodeURIComponent);
          const fp = ideas.filePath(id || '', name || '');
          if (!fp) return send(res, 404, { error: 'not found' });
          const type = TYPES[path.extname(fp).toLowerCase()] || 'application/octet-stream';
          return send(res, 200, fs.readFileSync(fp), type, { 'Content-Disposition': (type.startsWith('image/') || type.startsWith('audio/') ? 'inline' : 'attachment') + '; filename="' + name.replace(/"/g, '') + '"', 'Content-Security-Policy': "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox" });
        }
        if (p === '/api/result') return send(res, 200, results.get(url.searchParams.get('cid')) || { status: 'unknown' });
        if (p === '/api/connect-info') {
          return send(res, 200, { token: agentToken, command: 'lanes connect --hub ' + (req.headers['x-forwarded-proto'] || 'http') + '://' + req.headers.host + ' --token ' + agentToken + ' --name <this-machine>' });
        }
        return send(res, 404, { error: 'not found' });
      }

      if (req.method === 'POST') {
        // Custom header: a cross-site form cannot set it, so drive-by pages cannot act.
        if (req.headers['x-lanes'] !== '1') return send(res, 403, { error: 'missing x-lanes header' });
        const d = await body(req, p === '/api/ideas' ? 36e6 : 5e6);
        if (p === '/api/ideas') return send(res, 200, ideas.add(d));
        if (p === '/api/ideas/archive') return send(res, 200, ideas.update(String(d.id || ''), { archived: !!d.archived }) || { error: 'not found' });
        if (p === '/api/ideas/start') {
          const idea = ideas.get(String(d.id || ''));
          if (!idea) return send(res, 404, { error: 'idea not found' });
          const mode = d.mode === 'brainstorm' ? 'brainstorm' : 'build';
          const out = await dispatch({ op: 'create', machine: d.machine, agent: d.agent || 'claude', mode: d.sessionMode, cwd: d.cwd, name: (mode === 'brainstorm' ? 'brainstorm ' : '') + (idea.title || '').slice(0, 20), prompt: ideas.prompt(idea, mode) });
          ideas.update(idea.id, { sessions: (idea.sessions || []).concat([{ id: out.id || null, cid: out.cid || null, mode, agent: d.agent || 'claude', ts: Date.now() / 1000 }]) });
          return send(res, 200, out);
        }
        const ops = { '/api/create': 'create', '/api/input': 'input', '/api/keys': 'keys', '/api/stop': 'stop', '/api/close': 'close' };
        if (ops[p]) return send(res, 200, await dispatch({ ...d, op: ops[p] }));
        return send(res, 404, { error: 'not found' });
      }
      return send(res, 405, { error: 'method not allowed' });
    } catch (e) {
      return send(res, 400, { error: String(e && e.message || e) });
    }
  };

  const server = http.createServer((req, res) => { handler(req, res); });
  return { server, runner, cfg, host, agentToken, listen: (port) => new Promise((resolve) => server.listen(port, host, () => resolve(server.address().port))) };
}

module.exports = { create };
