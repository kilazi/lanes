'use strict';
// Configuration: ~/.lanes/config.json merged over these defaults.
const os = require('os');
const path = require('path');
const { lanesHome, readJSON } = require('./util');

const DEFAULTS = {
  machine: os.hostname().split('.')[0],
  lookbackHours: 12,          // how far back to show sessions found only in transcripts
  redact: true,               // hide obvious secrets in text shown on the page
  agents: {
    claude: {
      bin: 'claude',
      interactiveArgs: [],     // tmux mode: `claude [args] <prompt>`
      headlessArgs: [],        // headless mode: extra flags, e.g. ["--permission-mode", "acceptEdits"]
      dirs: [],                // extra Claude config dirs to scan (each holding projects/)
    },
    codex: {
      bin: 'codex',
      interactiveArgs: [],
      headlessArgs: ['--skip-git-repo-check'],
      dirs: [],
    },
    gemini: {
      bin: 'gemini',
      interactiveArgs: [],
      headlessArgs: [],
      dirs: [],
    },
  },
};

function merge(a, b) {
  if (Array.isArray(a) || typeof a !== 'object' || a === null) return b === undefined ? a : b;
  const out = { ...a };
  for (const k of Object.keys(b || {})) out[k] = merge(a[k], b[k]);
  return out;
}

function load() {
  const file = path.join(lanesHome(), 'config.json');
  const cfg = merge(DEFAULTS, readJSON(file, {}));
  if (process.env.LANES_MACHINE) cfg.machine = process.env.LANES_MACHINE;
  return cfg;
}

module.exports = { load, DEFAULTS };
