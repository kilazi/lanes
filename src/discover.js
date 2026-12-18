'use strict';
// Find coding-agent sessions on this machine: Claude Code, Codex CLI and Gemini CLI.
// Two sources: tmux panes (live, operable) and on-disk transcripts (any OS, any terminal).
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { IS_WIN, run, which, readEnds, jsonLines, walk, mtime, ts, scrub } = require('./util');

const AGENTS = ['claude', 'codex', 'gemini'];
const HIDDEN_USER = /^\s*(<|\[Request interrupted|Caveat:|This session is being continued)/;

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((x) => x && typeof x === 'object' && (x.type === 'text' || x.type === 'input_text' || x.type === 'output_text') && x.text)
    .map((x) => x.text)
    .join('\n');
}

function blank(agent, file) {
  return { agent, file, sessionId: '', cwd: '', title: '', started: 0, last: mtime(file), lastUser: '', lastReply: '', asks: [], tokens: null, todos: [] };
}

// ---------- Claude Code ----------
function claudeDirs(cfg) {
  const home = os.homedir();
  const dirs = new Set();
  if (process.env.CLAUDE_CONFIG_DIR) dirs.add(process.env.CLAUDE_CONFIG_DIR);
  for (const d of (cfg.agents.claude.dirs || [])) dirs.add(d.replace(/^~/, home));
  let ents = [];
  try { ents = fs.readdirSync(home); } catch (_) { /* none */ }
  for (const e of ents) {
    if (!e.startsWith('.claude')) continue;
    const p = path.join(home, e);
    dirs.add(p);
    try { for (const s of fs.readdirSync(p)) dirs.add(path.join(p, s)); } catch (_) { /* file */ }
  }
  return [...dirs].map((d) => path.join(d, 'projects')).filter((d) => { try { return fs.statSync(d).isDirectory(); } catch (_) { return false; } });
}

function parseClaude(file) {
  const s = blank('claude', file);
  s.sessionId = path.basename(file, '.jsonl');
  for (const e of jsonLines(readEnds(file))) {
    if (e.type === 'custom-title' && e.customTitle) { s.title = e.customTitle; continue; }
    if (e.type === 'ai-title' && e.aiTitle && !s.title) { s.title = e.aiTitle; continue; }
    if (e.type === 'summary' && e.summary && !s.title) { s.title = e.summary; continue; }
    if (e.cwd) s.cwd = e.cwd;
    const t = ts(e.timestamp);
    if (t && !s.started) s.started = t;
    if (e.type !== 'user' && e.type !== 'assistant') continue;
    if (e.isSidechain) continue;
    const m = e.message && typeof e.message === 'object' ? e.message : {};
    const text = textOf(m.content);
    if (e.type === 'user' && text && !HIDDEN_USER.test(text)) {
      s.lastUser = text; s.asks = s.asks.concat([text.slice(0, 300)]).slice(-3);
    }
    if (e.type === 'assistant') {
      if (text) s.lastReply = text;
      for (const x of (Array.isArray(m.content) ? m.content : [])) {
        if (x && x.name === 'TodoWrite' && x.input && Array.isArray(x.input.todos)) s.todos = x.input.todos;
      }
      if (m.usage) {
        const u = m.usage;
        s.tokens = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.output_tokens || 0);
      }
    }
  }
  return s;
}

function claudeFiles(cfg, since) {
  const out = [];
  for (const root of claudeDirs(cfg)) {
    let projects = [];
    try { projects = fs.readdirSync(root); } catch (_) { continue; }
    for (const p of projects) {
      let files = [];
      try { files = fs.readdirSync(path.join(root, p)); } catch (_) { continue; }
      for (const f of files) {
        if (!f.endsWith('.jsonl')) continue;
        const full = path.join(root, p, f);
        if (mtime(full) >= since) out.push(full);
      }
    }
  }
  return out;
}

// ---------- Codex CLI ----------
function codexFiles(cfg, since) {
  const roots = [path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sessions')]
    .concat((cfg.agents.codex.dirs || []).map((d) => path.join(d.replace(/^~/, os.homedir()), 'sessions')));
  const out = [];
  for (const r of roots) walk(r, (p, n) => n.startsWith('rollout-') && n.endsWith('.jsonl') && mtime(p) >= since, 5, out);
  return out;
}

function parseCodex(file) {
  const s = blank('codex', file);
  for (const e of jsonLines(readEnds(file))) {
    const q = e.payload || {};
    if (e.type === 'session_meta') {
      s.sessionId = q.id || q.session_id || s.sessionId;
      s.cwd = q.cwd || s.cwd;
      s.started = ts(q.timestamp) || ts(e.timestamp);
      continue;
    }
    if (e.type === 'event_msg') {
      if (q.type === 'user_message' && q.message && !HIDDEN_USER.test(q.message)) {
        s.lastUser = q.message; s.asks = s.asks.concat([q.message.slice(0, 300)]).slice(-3);
      }
      if (q.type === 'agent_message' && q.message) s.lastReply = q.message;
      if (q.type === 'token_count' && q.info && q.info.total_token_usage) s.tokens = q.info.total_token_usage.total_tokens || s.tokens;
    }
    if (e.type === 'turn_context' && q.cwd) s.cwd = q.cwd;
    if (e.type === 'response_item' && q.type === 'message' && q.role === 'assistant') {
      const t = textOf(q.content); if (t) s.lastReply = t;
    }
  }
  if (!s.sessionId) {
    const m = path.basename(file).match(/([0-9a-f]{8}-[0-9a-f-]{27,})\.jsonl$/i);
    if (m) s.sessionId = m[1];
  }
  return s;
}

// ---------- Gemini CLI ----------
function geminiRoot(cfg) {
  return [path.join(os.homedir(), '.gemini', 'tmp')].concat((cfg.agents.gemini.dirs || []).map((d) => path.join(d.replace(/^~/, os.homedir()), 'tmp')));
}

function geminiFiles(cfg, since) {
  const out = [];
  for (const r of geminiRoot(cfg)) walk(r, (p, n) => /chats[\\/]/.test(p) && /^session-.*\.jsonl?$/.test(n) && mtime(p) >= since, 3, out);
  return out;
}

// Gemini CLI 0.7x writes chats as JSON lines: a metadata record, message records ({id, type, content})
// that may repeat when a message is updated, and {$set: {...}} metadata updates.
function geminiRecords(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (_) { return null; }
  const meta = {}; const msgs = new Map();
  for (const r of jsonLines(text.split('\n'))) {
    if (!r || typeof r !== 'object') continue;
    if (r.$set && typeof r.$set === 'object') {
      if (Array.isArray(r.$set.messages)) { msgs.clear(); for (const m of r.$set.messages) if (m && m.id) msgs.set(m.id, m); }
      const { messages, ...rest } = r.$set; Object.assign(meta, rest);
    } else if (r.id && typeof r.type === 'string') msgs.set(r.id, r);
    else if (r.sessionId) Object.assign(meta, r);
  }
  return { ...meta, messages: [...msgs.values()] };
}

function parseGemini(file) {
  const s = blank('gemini', file);
  let d;
  if (file.endsWith('.jsonl')) d = geminiRecords(file);
  else { try { d = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return s; } }
  if (!d) return s;
  s.sessionId = d.sessionId || path.basename(file).replace(/\.jsonl?$/, '');
  s.started = ts(d.startTime);
  s.last = ts(d.lastUpdated) || s.last;
  const projDir = path.dirname(path.dirname(file));
  try { s.cwd = fs.readFileSync(path.join(projDir, '.project_root'), 'utf8').trim(); } catch (_) { s.cwd = ''; }
  for (const m of (Array.isArray(d.messages) ? d.messages : [])) {
    const t = typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((x) => (x && x.text) || '').join('') : '';
    if (!t) continue;
    if (m.type === 'user') { s.lastUser = t; s.asks = s.asks.concat([t.slice(0, 300)]).slice(-3); }
    if (m.type === 'gemini' || m.type === 'model') s.lastReply = t;
    if (m.tokens && m.tokens.total) s.tokens = (s.tokens || 0) + m.tokens.total;
  }
  return s;
}

const CACHE = new Map(); // file -> {key, s}
function cached(file, parse) {
  let st;
  try { st = fs.statSync(file); } catch (_) { return null; }
  const key = st.mtimeMs + ':' + st.size;
  const hit = CACHE.get(file);
  if (hit && hit.key === key) return hit.s;
  const s = parse(file);
  CACHE.set(file, { key, s });
  return s;
}

function transcripts(cfg) {
  const since = Date.now() / 1000 - cfg.lookbackHours * 3600;
  const out = [];
  for (const f of claudeFiles(cfg, since)) { const s = cached(f, parseClaude); if (s && (s.lastUser || s.lastReply)) out.push(s); }
  for (const f of codexFiles(cfg, since)) { const s = cached(f, parseCodex); if (s && (s.lastUser || s.lastReply)) out.push(s); }
  for (const f of geminiFiles(cfg, since)) { const s = cached(f, parseGemini); if (s && (s.lastUser || s.lastReply)) out.push(s); }
  return out;
}

// ---------- tmux ----------
function hasTmux() { return !IS_WIN && !process.env.LANES_NO_TMUX && !!which('tmux'); }

function processTable() {
  const rows = new Map(); const kids = new Map();
  for (const l of run('ps', ['-axo', 'pid=,ppid=,args=']).split('\n')) {
    const m = l.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    if (!m) continue;
    rows.set(m[1], m[3]);
    if (!kids.has(m[2])) kids.set(m[2], []);
    kids.get(m[2]).push(m[1]);
  }
  return { rows, kids };
}

function agentOfArgs(args) {
  const toks = String(args).split(/\s+/).slice(0, 3);
  for (const t of toks) {
    const b = path.basename(t).replace(/\.(js|mjs|cjs|exe|cmd)$/i, '');
    if (AGENTS.includes(b)) return b;
  }
  return null;
}

function agentOfPane(pid, cmd, table) {
  if (AGENTS.includes(cmd)) return cmd;
  const stack = [String(pid)]; let n = 0;
  while (stack.length && n++ < 200) {
    const p = stack.pop();
    const a = agentOfArgs(table.rows.get(p) || '');
    if (a) return a;
    for (const k of (table.kids.get(p) || [])) stack.push(k);
  }
  return null;
}

function paneState(screen) {
  const tail = screen.split('\n').slice(-25).join('\n');
  // Questions first: dialogs also print "esc to cancel".
  if (/Do you want to|\(y\/n\)|\[y\/N\]|Allow .{0,80}\?|approve this|Yes, proceed|Press enter to continue|trust (the files|this folder)|enter to confirm|Waiting for (your )?(approval|confirmation)/i.test(tail)) return 'waiting';
  if (/esc to interrupt|Working \(|Thinking…|\bthinking\b.*\(\d+s/i.test(tail)) return 'working';
  return 'idle';
}

function tmuxPanes() {
  if (!hasTmux()) return [];
  const F = ['#{session_name}', '#{window_index}', '#{pane_id}', '#{pane_current_path}', '#{pane_current_command}', '#{pane_pid}', '#{window_activity}', '#{session_created}'].join('\t');
  const out = run('tmux', ['list-panes', '-a', '-F', F]);
  if (!out.trim()) return [];
  const table = processTable();
  const panes = [];
  for (const line of out.split('\n')) {
    const f = line.split('\t');
    if (f.length < 8) continue;
    const [session, win, pane, cwd, cmd, pid, activity, created] = f;
    const agent = agentOfPane(pid, cmd, table);
    if (!agent) continue;
    const screen = run('tmux', ['capture-pane', '-p', '-J', '-t', pane, '-S', '-80']).replace(/\s+$/, '');
    panes.push({ session, window: win, pane, cwd, agent, screen, state: paneState(screen), last: Number(activity) || Number(created) || 0, started: Number(created) || 0 });
  }
  return panes;
}

// ---------- merge into session rows ----------
function slug(s) { return String(s).replace(/[^A-Za-z0-9_.-]/g, '-'); }

function scan(cfg, owned = new Set()) {
  const machine = cfg.machine;
  const now = Date.now() / 1000;
  const T = transcripts(cfg);
  const panes = tmuxPanes();
  const used = new Set();
  const rows = [];
  const clean = (x, n) => (cfg.redact ? scrub(x, n) : String(x || '').slice(0, n || 1500));

  // Link a pane to a transcript only when the match is unambiguous (same agent + cwd, one pane).
  const paneCount = {};
  for (const p of panes) paneCount[p.agent + '\0' + p.cwd] = (paneCount[p.agent + '\0' + p.cwd] || 0) + 1;

  for (const p of panes) {
    let t = null;
    if (paneCount[p.agent + '\0' + p.cwd] === 1) {
      t = T.filter((x) => x.agent === p.agent && x.cwd === p.cwd && !used.has(x.file)).sort((a, b) => b.last - a.last)[0] || null;
      if (t) used.add(t.file);
    }
    rows.push({
      id: machine + ':tmux:' + slug(p.pane),
      machine, agent: p.agent, source: 'tmux', controllable: true,
      name: p.session + (p.window !== '0' ? ':' + p.window : ''),
      target: p.pane, cwd: p.cwd,
      title: t ? clean(t.title, 120) : '',
      state: p.state,
      started: (t && t.started) || p.started,
      last: Math.max(p.last, t ? t.last : 0),
      lastUser: t ? clean(t.lastUser, 600) : '',
      lastReply: t ? clean(t.lastReply, 1500) : '',
      tokens: t ? t.tokens : null,
      todos: t ? t.todos.map((x) => ({ content: clean(x.content, 200), status: x.status })) : [],
      sessionId: t ? t.sessionId : '',
      screen: clean(p.screen, 12000),
    });
  }
  for (const t of T) {
    if (used.has(t.file) || owned.has(t.sessionId)) continue;
    rows.push({
      id: machine + ':' + t.agent + ':' + slug(t.sessionId),
      machine, agent: t.agent, source: 'transcript', controllable: !!t.sessionId,
      name: t.agent + ' ' + String(t.sessionId).slice(0, 8),
      target: t.sessionId, cwd: t.cwd,
      title: clean(t.title, 120),
      state: now - t.last < 60 ? 'working' : 'idle',
      started: t.started || t.last, last: t.last,
      lastUser: clean(t.lastUser, 600), lastReply: clean(t.lastReply, 1500),
      tokens: t.tokens,
      todos: t.todos.map((x) => ({ content: clean(x.content, 200), status: x.status })),
      sessionId: t.sessionId, screen: '',
    });
  }
  return rows;
}

function geminiHash(cwd) { return crypto.createHash('sha256').update(cwd).digest('hex'); }

module.exports = { scan, hasTmux, paneState, parseClaude, parseCodex, parseGemini, agentOfArgs, AGENTS, geminiHash };
