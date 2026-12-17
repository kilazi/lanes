#!/usr/bin/env node
'use strict';
// Leak gate: fails if the repo contains secrets, private data or files that must never ship.
// Generic rules live here. Private words (names, hosts, passwords) are NOT in this file:
// pass them with LEAK_WORDS (comma or newline separated) or LEAK_WORDS_FILE (one per line).
// CI reads them from a repository secret, so the list itself never becomes public.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
let files;
try {
  files = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
} catch (_) {
  files = [];
  const walk = (d) => { for (const e of fs.readdirSync(path.join(root, d), { withFileTypes: true })) { if (['node_modules', '.git', 'dist'].includes(e.name)) continue; const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else files.push(p); } };
  walk('');
}

const BAD_FILES = [
  /(^|\/)\.env(\..*)?$/, /\.bak/i, /(^|\/)__pycache__\//, /(^|\/)(cards|answers|lanes|notes|summaries|runs)(-cache)?\.json$/,
  /(^|\/)(push-token|cookie-key|agent-token)$/, /\.(pem|key|p12|pfx)$/i, /(^|\/)LEDGER\.jsonl$/i, /(^|\/)(STATUS|BRIEF)-/,
];

const RULES = [
  ['API key', /\b(sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{30,}|gho_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|xox[abprs]-[A-Za-z0-9-]{20,}|AIza[0-9A-Za-z_-]{30,}|AKIA[0-9A-Z]{16}|tgp_v1_[A-Za-z0-9_-]{20,}|r8_[A-Za-z0-9]{30,}|EAA[A-Za-z0-9]{60,}|figd_[A-Za-z0-9_-]{20,})\b/],
  ['private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['IP address', /\b(?!127\.0\.0\.1\b)(?!0\.0\.0\.0\b)(?:\d{1,3}\.){3}\d{1,3}\b/],
  ['phone number', /(?<![\w.])\+\d[\d ()-]{9,}\d\b/],
  ['email address', /\b[A-Za-z0-9._%+-]+@(?!example\.(?:com|org)\b)(?!users\.noreply\.github\.com\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/],
  ['home path with a user name', /(?:\/Users\/|\/home\/|C:\\Users\\)(?!<|\$|\*|you\b|me\b|runner\b|USER)[A-Za-z0-9._-]+/],
];

let words = [];
if (process.env.LEAK_WORDS) words = words.concat(process.env.LEAK_WORDS.split(/[\n,]/));
if (process.env.LEAK_WORDS_FILE) {
  try { words = words.concat(fs.readFileSync(process.env.LEAK_WORDS_FILE, 'utf8').split('\n')); } catch (e) { console.error('cannot read LEAK_WORDS_FILE: ' + e.message); process.exit(2); }
}
words = words.map((w) => w.trim()).filter((w) => w && !w.startsWith('#'));
const wordRes = words.map((w) => [w, new RegExp('(?<![A-Za-z0-9])' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![A-Za-z0-9])', 'i')]);

const SELF = path.relative(root, __filename);
const problems = [];
for (const f of files) {
  const norm = f.split(path.sep).join('/');
  for (const re of BAD_FILES) if (re.test(norm)) problems.push(norm + ': file must not be committed');
  let text;
  try {
    const buf = fs.readFileSync(path.join(root, f));
    if (buf.includes(0)) continue; // binary
    text = buf.toString('utf8');
  } catch (_) { continue; }
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    if (norm !== SELF) for (const [label, re] of RULES) if (re.test(line)) problems.push(norm + ':' + (i + 1) + ': ' + label);
    for (const [, re] of wordRes) if (re.test(line)) problems.push(norm + ':' + (i + 1) + ': private word');
  });
}

if (problems.length) {
  console.error('LEAK GATE FAILED (' + problems.length + '):\n  ' + problems.slice(0, 200).join('\n  '));
  process.exit(1);
}
console.log('leak gate passed: ' + files.length + ' files, ' + RULES.length + ' generic rules, ' + words.length + ' private words');
