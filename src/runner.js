'use strict';
// Create and operate sessions on THIS machine.
//  - tmux mode (macOS/Linux): the real interactive TUI in a detached tmux session.
//  - headless mode (any OS, Windows included): one process per turn, continued with the agent's own resume flag.
// tmux delivery is verified: after submitting we watch the input box and report "stuck" if the text is still there.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');
const { IS_WIN, run, which, lanesHome, readJSON, writeJSON, scrub } = require('./util');
const discover = require('./discover');

const KEYS = new Set(['Enter', 'Escape', 'Tab', 'BTab', 'Up', 'Down', 'Left', 'Right', 'Space', 'C-c', 'y', 'n', '1', '2', '3', '4', '5']);
const SID = /^[A-Za-z0-9._:-]{1,128}$/;
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const DIALOG = /[❯›>] *1\. *(Yes|Trust)|\(y\/n\)|Yes, proceed|Press enter to continue|trust (the files|this folder)|enter to confirm|enter continue/i;
const norm = (s) => String(s).replace(/\s+/g, '');

class Runner {
  constructor(cfg) {
    this.cfg = cfg;
    this.file = path.join(lanesHome(), 'runs.json');
    this.runs = new Map();
    this.procs = new Map();
    this.rows = [];
    this.scanned = 0;
    for (const r of readJSON(this.file, [])) {
      if (r.state === 'working') r.state = 'idle';
      r.queue = [];
      this.runs.set(r.id, r);
    }
  }

  save() {
    const list = [...this.runs.values()].map((r) => ({ ...r, queue: [] }));
    try { writeJSON(this.file, list, 0o600); } catch (_) { /* read-only home */ }
  }

  agents() {
    const out = {};
    for (const a of discover.AGENTS) out[a] = !!which(this.cfg.agents[a].bin);
    return out;
  }

  // ---------- listing ----------
  owned() { return new Set([...this.runs.values()].map((r) => r.sessionId).filter(Boolean)); }

  runRows() {
    const m = this.cfg.machine;
    const clean = (x, n) => (this.cfg.redact ? scrub(x, n) : String(x || '').slice(0, n));
    return [...this.runs.values()].map((r) => {
      const users = r.log.filter((x) => x.role === 'user');
      const replies = r.log.filter((x) => x.role === 'assistant');
      return {
        id: m + ':run:' + r.id, machine: m, agent: r.agent, source: 'headless', controllable: true,
        name: r.name, target: r.id, cwd: r.cwd, title: '', state: r.state,
        started: r.started, last: r.last,
        lastUser: users.length ? clean(users[users.length - 1].text, 600) : '',
        lastReply: replies.length ? clean(replies[replies.length - 1].text, 1500) : '',
        tokens: r.tokens || null, todos: [], sessionId: r.sessionId,
        screen: '', log: r.log.slice(-80).map((x) => ({ role: x.role, ts: x.ts, queued: !!x.queued, text: clean(x.text, 4000) })),
        queued: r.queue.length,
      };
    });
  }

  scan(force) {
    const now = Date.now();
    // On hosts with many panes a scan can take seconds; space scans out by three times their cost.
    if (force || now - this.scanned > Math.max(2000, (this.cost || 0) * 3)) {
      this.rows = discover.scan(this.cfg, this.owned()).concat(this.runRows());
      this.cost = Date.now() - now;
      this.scanned = Date.now();
    } else {
      // Background runs change between scans; keep them current without a full scan.
      const runs = this.runRows();
      this.rows = this.rows.filter((r) => r.source !== 'headless').concat(runs);
    }
    return this.rows;
  }

  find(id) { return this.scan(false).find((r) => r.id === id) || this.scan(true).find((r) => r.id === id); }

  // ---------- actions ----------
  act(cmd) {
    switch (cmd.op) {
      case 'create': return this.create(cmd);
      case 'input': return this.input(cmd.id, cmd.text);
      case 'keys': return this.keys(cmd.id, cmd.key);
      case 'stop': return this.stop(cmd.id);
      case 'close': return this.close(cmd.id);
      default: throw new Error('unknown op');
    }
  }

  create({ agent, mode, cwd, name, prompt }) {
    if (!discover.AGENTS.includes(agent)) throw new Error('agent must be claude, codex or gemini');
    const a = this.cfg.agents[agent];
    const bin = which(a.bin);
    if (!bin) throw new Error(agent + ' CLI not found on PATH (' + a.bin + ')');
    cwd = String(cwd || '').trim() || os.homedir();
    cwd = cwd.replace(/^~(?=$|[\\/])/, os.homedir());
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) throw new Error('folder not found: ' + cwd);
    prompt = String(prompt || '');
    if (!mode) mode = discover.hasTmux() ? 'tmux' : 'headless';
    if (mode === 'tmux') {
      if (!discover.hasTmux()) throw new Error('tmux is not available here; use headless mode');
      const sname = 'lanes-' + (String(name || agent).replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 24) || agent) + '-' + crypto.randomBytes(2).toString('hex');
      const args = [...a.interactiveArgs];
      if (prompt) {
        if (agent === 'gemini') args.push('-i', prompt); else args.push(prompt);
      }
      const pane = execFileSync('tmux', ['new-session', '-d', '-P', '-F', '#{pane_id}', '-s', sname, '-x', '200', '-y', '50', '-c', cwd, '--', bin, ...args], { encoding: 'utf8' }).trim();
      this.scanned = 0;
      return { id: this.cfg.machine + ':tmux:' + pane.replace(/[^A-Za-z0-9_.-]/g, '-'), mode };
    }
    const id = crypto.randomBytes(6).toString('hex');
    const r = { id, agent, cwd, name: String(name || agent + ' ' + id.slice(0, 4)).slice(0, 60), sessionId: '', state: 'idle', started: Date.now() / 1000, last: Date.now() / 1000, log: [], queue: [], tokens: null };
    this.runs.set(id, r);
    if (prompt) this.turn(r, prompt); else this.save();
    this.scanned = 0;
    return { id: this.cfg.machine + ':run:' + id, mode: 'headless' };
  }

  input(id, text) {
    text = String(text || '');
    if (!text.trim()) throw new Error('empty message');
    if (text.length > 20000) throw new Error('message too long');
    const row = this.find(id);
    if (!row) throw new Error('session not found');
    if (row.source === 'tmux') return this.tmuxInput(row, text);
    if (row.source === 'headless') {
      const r = this.runs.get(row.target);
      if (r.state === 'working') { r.queue.push(text); r.log.push({ role: 'user', text, ts: Date.now() / 1000, queued: true }); this.save(); return { status: 'queued' }; }
      this.turn(r, text);
      return { status: 'sent' };
    }
    // A session found only in its transcript: continue it in the background with the agent's resume flag.
    if (!row.sessionId || !SID.test(row.sessionId)) throw new Error('this session cannot be resumed');
    const rid = crypto.randomBytes(6).toString('hex');
    const r = { id: rid, agent: row.agent, cwd: row.cwd || os.homedir(), name: row.title || row.name, sessionId: row.sessionId, state: 'idle', started: row.started, last: Date.now() / 1000, log: [], queue: [], tokens: row.tokens, adopted: true };
    if (row.lastUser) r.log.push({ role: 'user', text: row.lastUser, ts: row.started });
    if (row.lastReply) r.log.push({ role: 'assistant', text: row.lastReply, ts: row.last });
    this.runs.set(rid, r);
    this.turn(r, text);
    this.scanned = 0;
    return { status: 'sent', id: this.cfg.machine + ':run:' + rid };
  }

  keys(id, key) {
    if (!KEYS.has(key)) throw new Error('key not allowed');
    const row = this.find(id);
    if (!row || row.source !== 'tmux') throw new Error('keys work on tmux sessions only');
    run('tmux', ['send-keys', '-t', row.target, key], { throws: true });
    this.scanned = 0;
    return { status: 'sent' };
  }

  stop(id) {
    const row = this.find(id);
    if (!row) throw new Error('session not found');
    if (row.source === 'tmux') { run('tmux', ['send-keys', '-t', row.target, 'Escape']); this.scanned = 0; return { status: 'interrupted' }; }
    if (row.source === 'headless') {
      const r = this.runs.get(row.target);
      r.queue = [];
      const p = this.procs.get(r.id);
      r.state = 'stopped';
      if (p) kill(p);
      this.save(); this.scanned = 0;
      return { status: 'stopped' };
    }
    throw new Error('this session is not running from here');
  }

  close(id) {
    const row = this.find(id);
    if (!row) throw new Error('session not found');
    if (row.source === 'tmux') { run('tmux', ['kill-pane', '-t', row.target]); this.scanned = 0; return { status: 'closed' }; }
    if (row.source === 'headless') {
      const r = this.runs.get(row.target);
      r.state = 'stopped';
      const p = this.procs.get(row.target);
      if (p) kill(p);
      this.runs.delete(row.target); this.save(); this.scanned = 0;
      return { status: 'removed' };
    }
    throw new Error('nothing to close');
  }

  // ---------- tmux delivery (verified) ----------
  async tmuxInput(row, text) {
    const pane = row.target;
    const cap = () => run('tmux', ['capture-pane', '-p', '-t', pane]);
    const before = cap();
    if (!before) return { status: 'failed', detail: 'pane not found' };
    if (DIALOG.test(before.split('\n').slice(-15).join('\n'))) {
      return { status: 'dialog', detail: 'the session is showing a question; answer it with the keys first' };
    }
    // Paste as one block (bracketed paste keeps multi-line text in the input box), then submit.
    execFileSync('tmux', ['load-buffer', '-b', 'lanes-in', '-'], { input: text });
    run('tmux', ['paste-buffer', '-p', '-d', '-b', 'lanes-in', '-t', pane], { throws: true });
    await sleep(400);
    const typed = cap();
    // A busy Codex TUI takes a new message only with Tab (queues it); Enter would leave it unsent.
    const busyCodex = /tab to queue/i.test(typed);
    run('tmux', ['send-keys', '-t', pane, busyCodex ? 'Tab' : 'Enter']);
    const probe = norm(text).slice(-30);
    const boxOf = (scr) => {
      const lines = scr.replace(/\s+$/, '').split('\n');
      return norm(lines.slice(-8).join('\n'));
    };
    const wasInBox = boxOf(typed).includes(probe);
    for (let i = 0; i < 12; i++) {
      await sleep(500);
      const scr = cap();
      if (!scr) continue; // a busy host can miss one capture; the pane is checked again
      if (DIALOG.test(scr.split('\n').slice(-15).join('\n'))) {
        this.scanned = 0;
        return { status: 'dialog', detail: 'the session asked a question first; answer it with the keys, then send the message again' };
      }
      if (!wasInBox || !boxOf(scr).includes(probe) || /esc to interrupt/i.test(scr)) {
        this.scanned = 0;
        return { status: busyCodex ? 'queued' : 'delivered' };
      }
    }
    this.scanned = 0;
    return { status: 'stuck', detail: 'the text is still in the input box; press Enter from the keys row or check the session' };
  }

  // ---------- headless turns ----------
  argv(r) {
    const a = this.cfg.agents[r.agent];
    const sid = r.sessionId && SID.test(r.sessionId) ? r.sessionId : '';
    if (r.agent === 'claude') return [...a.headlessArgs, '-p', '--output-format', 'stream-json', '--verbose', ...(sid ? ['--resume', sid] : [])];
    if (r.agent === 'codex') return sid ? ['exec', 'resume', ...a.headlessArgs, '--json', sid, '-'] : ['exec', ...a.headlessArgs, '--json', '-'];
    if (!sid) r.sessionId = crypto.randomUUID();
    return [...a.headlessArgs, ...(sid ? ['--resume', sid] : ['--session-id', r.sessionId]), '--output-format', 'stream-json', '-p', ''];
  }

  turn(r, text) {
    const bin = which(this.cfg.agents[r.agent].bin);
    const last = r.log[r.log.length - 1];
    if (!last || last.role !== 'user' || last.text !== text) r.log.push({ role: 'user', text, ts: Date.now() / 1000 });
    for (const x of r.log) delete x.queued;
    if (!bin) { this.push(r, 'error', r.agent + ' CLI not found'); r.state = 'error'; this.save(); return; }
    r.state = 'working'; r.last = Date.now() / 1000;
    const args = this.argv(r);
    // Windows .cmd shims need a shell; no user text is ever placed in argv (the prompt goes through stdin).
    const p = spawn(bin, args, { cwd: r.cwd, shell: IS_WIN && /\.(cmd|bat)$/i.test(bin), windowsHide: true, env: process.env });
    this.procs.set(r.id, p);
    let buf = ''; let err = '';
    const onLine = (line) => { try { this.event(r, JSON.parse(line)); } catch (_) { if (line.trim()) this.push(r, 'event', line.trim()); } };
    p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); } r.last = Date.now() / 1000; });
    p.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    p.on('error', (e) => { this.push(r, 'error', String(e.message)); });
    p.on('close', (code) => {
      if (buf.trim()) onLine(buf);
      this.procs.delete(r.id);
      if (code && r.state !== 'stopped') this.push(r, 'error', 'exit ' + code + (err ? ': ' + err.trim().split('\n').slice(-6).join('\n') : ''));
      if (r.state !== 'stopped') r.state = code ? 'error' : 'idle';
      r.last = Date.now() / 1000;
      this.save(); this.scanned = 0;
      const next = r.queue.shift();
      if (next && r.state !== 'stopped') this.turn(r, next);
    });
    p.stdin.on('error', () => {});
    p.stdin.end(text);
    this.save();
  }

  push(r, role, text) {
    if (!text) return;
    r.log.push({ role, text: String(text).slice(0, 8000), ts: Date.now() / 1000 });
    if (r.log.length > 400) r.log = r.log.slice(-400);
  }

  event(r, e) {
    // Claude Code --output-format stream-json
    if (e.type === 'system' && e.session_id) { r.sessionId = e.session_id; return; }
    if (e.type === 'assistant' && e.message && Array.isArray(e.message.content)) {
      for (const c of e.message.content) {
        if (c.type === 'text' && c.text) this.push(r, 'assistant', c.text);
        if (c.type === 'tool_use') this.push(r, 'tool', c.name + ' ' + JSON.stringify(c.input || {}).slice(0, 300));
      }
      return;
    }
    if (e.type === 'result') {
      if (e.session_id) r.sessionId = e.session_id;
      if (e.is_error && e.result) this.push(r, 'error', e.result);
      if (e.usage) r.tokens = (r.tokens || 0) + (e.usage.input_tokens || 0) + (e.usage.output_tokens || 0);
      if (e.stats && e.stats.total_tokens) r.tokens = (r.tokens || 0) + e.stats.total_tokens;
      return;
    }
    // Codex exec --json
    if (e.type === 'thread.started' && e.thread_id) { r.sessionId = e.thread_id; return; }
    if (e.type === 'item.completed' && e.item) {
      const it = e.item;
      if (it.type === 'agent_message' && it.text) this.push(r, 'assistant', it.text);
      else if (it.type === 'command_execution') this.push(r, 'tool', '$ ' + (it.command || '') + (it.exit_code != null ? '  (exit ' + it.exit_code + ')' : ''));
      else if (it.type === 'file_change') this.push(r, 'tool', 'edited ' + (it.changes || []).map((c) => c.path).join(', '));
      else if (it.type === 'error' && it.message) this.push(r, 'error', it.message);
      return;
    }
    if (e.type === 'turn.completed' && e.usage) { r.tokens = (r.tokens || 0) + (e.usage.input_tokens || 0) + (e.usage.output_tokens || 0); return; }
    if ((e.type === 'error' || e.type === 'turn.failed') && (e.message || e.error)) { this.push(r, 'error', e.message || (e.error && e.error.message) || 'error'); return; }
    // Gemini CLI --output-format stream-json
    if (e.type === 'init' && e.session_id) { r.sessionId = e.session_id; return; }
    if (e.type === 'message' && e.role === 'assistant' && e.content) {
      const prev = r.log[r.log.length - 1];
      if (e.delta && prev && prev.role === 'assistant' && prev.streaming) prev.text += e.content;
      else { this.push(r, 'assistant', e.content); r.log[r.log.length - 1].streaming = !!e.delta; }
      return;
    }
    if (e.type === 'tool_use') this.push(r, 'tool', (e.tool_name || 'tool') + ' ' + JSON.stringify(e.parameters || {}).slice(0, 300));
  }
}

function kill(p) {
  if (IS_WIN) { try { execFileSync('taskkill', ['/pid', String(p.pid), '/t', '/f'], { stdio: 'ignore' }); } catch (_) { /* gone */ } return; }
  try { p.kill('SIGINT'); } catch (_) { /* gone */ }
  setTimeout(() => { try { p.kill('SIGKILL'); } catch (_) { /* gone */ } }, 3000).unref();
}

module.exports = { Runner, KEYS };
