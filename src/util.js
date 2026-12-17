'use strict';
// Small shared helpers. Node standard library only.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const IS_WIN = process.platform === 'win32';

function run(cmd, args, opts = {}) {
  try {
    return execFileSync(cmd, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: opts.timeout || 4000,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    });
  } catch (e) {
    return opts.throws ? (() => { throw e; })() : '';
  }
}

function which(bin) {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const exts = IS_WIN ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';').concat(['']) : [''];
  for (const d of dirs) {
    for (const e of exts) {
      const p = path.join(d, bin + e.toLowerCase());
      const P = path.join(d, bin + e);
      for (const c of [p, P]) {
        try { if (fs.statSync(c).isFile()) return c; } catch (_) { /* next */ }
      }
    }
  }
  return null;
}

// Read the first `head` bytes and the last `tail` bytes of a file, split into lines.
function readEnds(file, head = 65536, tail = 400000) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    if (size <= head + tail) {
      return fs.readFileSync(file, 'utf8').split('\n');
    }
    const a = Buffer.alloc(head); fs.readSync(fd, a, 0, head, 0);
    const b = Buffer.alloc(tail); fs.readSync(fd, b, 0, tail, size - tail);
    const first = a.toString('utf8').split('\n').slice(0, -1);
    const last = b.toString('utf8').split('\n').slice(1);
    return first.concat(last);
  } catch (_) {
    return [];
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch (_) { /* ignore */ }
  }
}

function jsonLines(lines) {
  const out = [];
  for (const l of lines) {
    if (!l || l[0] !== '{') continue;
    try { out.push(JSON.parse(l)); } catch (_) { /* partial line */ }
  }
  return out;
}

function walk(dir, test, maxDepth = 6, out = []) {
  if (maxDepth < 0) return out;
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, test, maxDepth - 1, out);
    else if (test(p, e.name)) out.push(p);
  }
  return out;
}

function mtime(p) {
  try { return fs.statSync(p).mtimeMs / 1000; } catch (_) { return 0; }
}

function ts(s) {
  if (!s) return 0;
  if (typeof s === 'number') return s > 1e12 ? s / 1000 : s;
  const t = Date.parse(s);
  return isNaN(t) ? 0 : t / 1000;
}

// Hide obvious secrets before text leaves the machine or reaches the page.
function scrub(t, max = 1500) {
  let s = String(t == null ? '' : t);
  s = s.replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|sk-ant-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|gho_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|xox[abp]-[A-Za-z0-9-]{8,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{12,})\b/g, '[redacted]');
  s = s.replace(/(bearer\s+)[A-Za-z0-9._~+\/-]{12,}=*/gi, '$1[redacted]');
  s = s.replace(/((?:api[_-]?key|password|passwd|secret|token)\s*[:=]\s*)\S+/gi, '$1[redacted]');
  return s.length > max ? s.slice(0, max) + '…' : s;
}

function lanesHome() {
  const d = process.env.LANES_HOME || path.join(os.homedir(), '.lanes');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function readJSON(file, def) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return def; }
}

function writeJSON(file, data, mode) {
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
  if (mode) try { fs.chmodSync(tmp, mode); } catch (_) { /* windows */ }
  fs.renameSync(tmp, file);
}

module.exports = { IS_WIN, run, which, readEnds, jsonLines, walk, mtime, ts, scrub, lanesHome, readJSON, writeJSON };
