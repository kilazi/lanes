'use strict';
// End-to-end tests with a fake HOME (transcripts for all three agents) and fake agent CLIs on PATH.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lanes-test-'));
const home = path.join(tmp, 'home');
const bin = path.join(tmp, 'bin');
const work = path.join(tmp, 'work');
for (const d of [home, bin, work]) fs.mkdirSync(d, { recursive: true });
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.LANES_HOME = path.join(home, '.lanes');
process.env.LANES_MACHINE = 'testbox';
process.env.LANES_NO_TMUX = '1';
// Never read the real sessions of the machine running the tests.
delete process.env.CLAUDE_CONFIG_DIR;
delete process.env.CODEX_HOME;
process.env.PATH = bin + path.delimiter + process.env.PATH;

// Fake agent CLIs.
const fake = path.join(__dirname, 'fixtures', 'fake-agent.js');
for (const name of ['claude', 'codex', 'gemini']) {
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(bin, name + '.cmd'), '@set FAKE_AGENT=' + name + '\r\n@node "' + fake + '" %*\r\n');
  } else {
    fs.writeFileSync(path.join(bin, name), '#!/bin/sh\nFAKE_AGENT=' + name + ' exec node "' + fake + '" "$@"\n', { mode: 0o755 });
  }
}

// Transcripts as the real CLIs write them.
const now = new Date().toISOString();
const cproj = path.join(home, '.claude', 'projects', '-work-app');
fs.mkdirSync(cproj, { recursive: true });
fs.writeFileSync(path.join(cproj, '0a0a0a0a-1111-2222-3333-444444444444.jsonl'), [
  { type: 'user', cwd: work, timestamp: now, sessionId: 'x', message: { role: 'user', content: 'fix the login bug' } },
  { type: 'assistant', cwd: work, timestamp: now, message: { role: 'assistant', content: [{ type: 'text', text: 'Fixed it. token=abcdef123456 was in the log.' }], usage: { input_tokens: 100, output_tokens: 20 } } },
  { type: 'custom-title', customTitle: 'Login bug' },
].map((x) => JSON.stringify(x)).join('\n') + '\n');
const cx = path.join(home, '.codex', 'sessions', '2026', '12', '17');
fs.mkdirSync(cx, { recursive: true });
fs.writeFileSync(path.join(cx, 'rollout-2026-12-17T10-00-00-bbbbbbbb-1111-2222-3333-444444444444.jsonl'), [
  { type: 'session_meta', timestamp: now, payload: { id: 'bbbbbbbb-1111-2222-3333-444444444444', cwd: work, timestamp: now } },
  { type: 'event_msg', timestamp: now, payload: { type: 'user_message', message: 'add tests' } },
  { type: 'event_msg', timestamp: now, payload: { type: 'agent_message', message: 'Added 4 tests.' } },
  { type: 'event_msg', timestamp: now, payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 4242 } } } },
].map((x) => JSON.stringify(x)).join('\n') + '\n');
const gm = path.join(home, '.gemini', 'tmp', 'abc123', 'chats');
fs.mkdirSync(gm, { recursive: true });
fs.writeFileSync(path.join(home, '.gemini', 'tmp', 'abc123', '.project_root'), work);
fs.writeFileSync(path.join(gm, 'session-2026-12-17.json'), JSON.stringify({ sessionId: 'cccccccc-1111', startTime: now, lastUpdated: now, messages: [{ type: 'user', content: 'explain the repo' }, { type: 'gemini', content: 'It is a dashboard.' }] }));
// Newer Gemini CLI: JSON lines, message records updated in place, $set metadata.
const gm2 = path.join(home, '.gemini', 'tmp', 'def456', 'chats');
fs.mkdirSync(gm2, { recursive: true });
fs.writeFileSync(path.join(home, '.gemini', 'tmp', 'def456', '.project_root'), work + '-two');
fs.writeFileSync(path.join(gm2, 'session-2026-12-18T10-00-dddddddd.jsonl'), [
  { sessionId: 'dddddddd-2222', projectHash: 'def456', startTime: now, lastUpdated: now, kind: 'main' },
  { id: 'm1', timestamp: now, type: 'user', content: [{ text: 'list the todos' }] },
  { id: 'm2', timestamp: now, type: 'gemini', content: 'Draft' },
  { id: 'm2', timestamp: now, type: 'gemini', content: 'There are 3 todos.', tokens: { total: 900 } },
  { $set: { lastUpdated: now } },
].map((x) => JSON.stringify(x)).join('\n') + '\n');

const { create } = require('../src/server');
let app; let base;

function req(method, p, data, headers = {}) {
  return new Promise((resolve, reject) => {
    const body = data ? JSON.stringify(data) : null;
    const r = http.request(base + p, { method, headers: { ...(body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'x-lanes': '1' } : {}), ...headers } }, (res) => {
      let s = ''; res.on('data', (d) => { s += d; }); res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (_) { /* html */ } resolve({ status: res.statusCode, json: j, text: s, headers: res.headers }); });
    });
    r.on('error', reject); if (body) r.write(body); r.end();
  });
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timeout'); await wait(150); } }

test.before(async () => { app = create({ host: '127.0.0.1', password: '' }); const port = await app.listen(0); base = 'http://127.0.0.1:' + port; });
test.after(() => { app.server.close(); });

test('serves the page', async () => {
  const r = await req('GET', '/');
  assert.equal(r.status, 200);
  assert.match(r.text, /<title>Lanes<\/title>/);
});

test('finds Claude, Codex and Gemini sessions from transcripts', async () => {
  const r = await req('GET', '/api/state');
  assert.equal(r.status, 200);
  const by = Object.fromEntries(r.json.sessions.map((s) => [s.agent, s]));
  assert.equal(by.claude.title, 'Login bug');
  assert.equal(by.claude.cwd, work);
  assert.match(by.claude.lastReply, /\[redacted\]/, 'secrets are hidden');
  assert.equal(by.codex.tokens, 4242);
  assert.equal(by.codex.lastReply, 'Added 4 tests.');
  const gem = r.json.sessions.filter((s) => s.agent === 'gemini');
  const g1 = gem.find((s) => s.cwd === work); const g2 = gem.find((s) => s.cwd === work + '-two');
  assert.equal(g1.lastReply, 'It is a dashboard.');
  assert.ok(g2, 'reads the JSON-lines chat format');
  assert.equal(g2.lastReply, 'There are 3 todos.');
  assert.equal(g2.tokens, 900);
  assert.deepEqual(r.json.machines[0].agents, { claude: true, codex: true, gemini: true });
});

for (const agent of ['claude', 'codex', 'gemini']) {
  test('creates and operates a background ' + agent + ' session', async () => {
    const c = await req('POST', '/api/create', { agent, mode: 'headless', cwd: work, prompt: 'hello ' + agent });
    assert.equal(c.status, 200, c.text);
    const id = c.json.id;
    const done = await until(async () => { const s = (await req('GET', '/api/session?id=' + encodeURIComponent(id))).json; return s && s.state === 'idle' && s; });
    assert.ok(done.log.some((m) => m.role === 'assistant' && m.text === 'echo: hello ' + agent), JSON.stringify(done.log));
    const i = await req('POST', '/api/input', { id, text: 'again' });
    assert.equal(i.status, 200, i.text);
    const two = await until(async () => { const s = (await req('GET', '/api/session?id=' + encodeURIComponent(id))).json; return s && s.state === 'idle' && s.log.some((m) => m.text === 'echo: again (resumed)') && s; });
    assert.ok(two.sessionId);
    const x = await req('POST', '/api/close', { id });
    assert.equal(x.json.status, 'removed');
  });
}

test('continues a transcript-only session in the background', async () => {
  const st = (await req('GET', '/api/state')).json;
  const codex = st.sessions.find((s) => s.agent === 'codex' && s.source === 'transcript');
  const r = await req('POST', '/api/input', { id: codex.id, text: 'continue' });
  assert.equal(r.status, 200, r.text);
  assert.match(r.json.id, /^testbox:run:/);
  await until(async () => { const s = (await req('GET', '/api/session?id=' + encodeURIComponent(r.json.id))).json; return s && s.log.some((m) => m.text === 'echo: continue (resumed)'); });
});

test('rejects POST without the x-lanes header and foreign Host headers', async () => {
  const r1 = await req('POST', '/api/create', null, { 'Content-Type': 'application/json' });
  assert.equal(r1.status, 403);
  const r2 = await req('GET', '/api/state', null, { Host: 'evil.example.com' });
  assert.equal(r2.status, 421);
});

test('a connected machine shows up and runs commands from the hub', async () => {
  const token = app.agentToken;
  const ingest = (body) => req('POST', '/api/ingest', body, { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' });
  const bad = await req('POST', '/api/ingest', { machine: 'other' }, { Authorization: 'Bearer nope' });
  assert.equal(bad.status, 401);
  const first = await ingest({ machine: 'other', agents: { claude: true }, tmux: false, sessions: [{ id: 'other:codex:zz', agent: 'codex', machine: 'other', state: 'idle', last: Date.now() / 1000 }] });
  assert.equal(first.status, 200);
  const st = (await req('GET', '/api/state')).json;
  assert.ok(st.sessions.some((s) => s.id === 'other:codex:zz'));
  assert.ok(st.machines.some((m) => m.name === 'other' && m.online));
  const q = await req('POST', '/api/input', { id: 'other:codex:zz', text: 'hi' });
  assert.ok(q.json.cid);
  const next = await ingest({ machine: 'other', sessions: [] });
  assert.equal(next.json.commands[0].op, 'input');
  assert.equal(next.json.commands[0].text, 'hi');
  await ingest({ machine: 'other', sessions: [], results: [{ cid: q.json.cid, ok: true, status: 'delivered' }] });
  const res = (await req('GET', '/api/result?cid=' + q.json.cid)).json;
  assert.equal(res.status, 'delivered');
});

test('password mode requires sign-in', async () => {
  const locked = create({ host: '127.0.0.1', password: 'test-pass' });
  const port = await locked.listen(0);
  const b = 'http://127.0.0.1:' + port;
  const get = (p, h = {}) => new Promise((resolve) => http.get(b + p, { headers: h }, (res) => { let s = ''; res.on('data', (d) => { s += d; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers })); }));
  assert.equal((await get('/api/state')).status, 401);
  const login = await new Promise((resolve) => { const r = http.request(b + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' } }, (res) => { res.resume(); res.on('end', () => resolve(res)); }); r.end(JSON.stringify({ password: 'test-pass' })); });
  assert.equal(login.statusCode, 200);
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  assert.equal((await get('/api/state', { Cookie: cookie })).status, 200);
  locked.server.close();
  assert.throws(() => create({ host: '0.0.0.0', password: '' }), /without a password/);
});

test('ideas: add with a file, list, start a brainstorm session, archive', async () => {
  const add = await req('POST', '/api/ideas', { text: 'Make the export faster', files: [{ name: 'note.txt', type: 'text/plain', data: Buffer.from('hello').toString('base64') }] });
  assert.equal(add.status, 200, add.text);
  const id = add.json.id;
  const f = await req('GET', '/api/files/' + id + '/note.txt');
  assert.equal(f.text, 'hello');
  assert.equal((await req('GET', '/api/files/' + id + '/..%2Fideas.json')).status, 404);
  const start = await req('POST', '/api/ideas/start', { id, mode: 'brainstorm', agent: 'claude', sessionMode: 'headless', cwd: work });
  assert.equal(start.status, 200, start.text);
  const s = await until(async () => { const x = (await req('GET', '/api/session?id=' + encodeURIComponent(start.json.id))).json; return x && x.state === 'idle' && x; });
  assert.match(s.log[0].text, /^Brainstorm this idea/);
  assert.match(s.log[0].text, /note\.txt/);
  const list = (await req('GET', '/api/ideas')).json.ideas;
  assert.equal(list.find((x) => x.id === id).sessions.length, 1);
  await req('POST', '/api/ideas/archive', { id, archived: true });
  assert.equal((await req('GET', '/api/ideas')).json.ideas.find((x) => x.id === id).archived, true);
});
