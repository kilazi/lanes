#!/usr/bin/env node
'use strict';
const path = require('path');
const pkg = require('../package.json');

const HELP = `lanes ${pkg.version}: one page for all your Claude Code, Codex and Gemini CLI sessions

Usage
  lanes [serve] [--port 7777] [--host 127.0.0.1] [--open]
      Start the web page. With a non-local --host you must set LANES_PASSWORD.
  lanes connect --hub <url> --token <token> [--name <machine>]
      Send this machine's sessions to a hub and run the hub's commands here.
      The token is shown in the page under "Connect a machine".
  lanes scan
      Print the sessions found on this machine as JSON and exit.

Environment
  LANES_PASSWORD   password for the page (required when not on 127.0.0.1)
  LANES_MACHINE    name shown for this machine (default: hostname)
  LANES_HOME       settings folder (default: ~/.lanes)
`;

function flags(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
      out[k] = v;
    } else out._.push(a);
  }
  return out;
}

async function main() {
  const f = flags(process.argv.slice(2));
  const cmd = f._[0] || 'serve';
  if (f.help || f.h || cmd === 'help') { process.stdout.write(HELP); return; }
  if (f.version || cmd === 'version') { console.log(pkg.version); return; }

  if (cmd === 'scan') {
    const cfg = require('../src/config').load();
    const { Runner } = require('../src/runner');
    console.log(JSON.stringify(new Runner(cfg).scan(true), null, 1));
    return;
  }

  if (cmd === 'connect') {
    if (!f.hub || !f.token) { process.stderr.write('connect needs --hub and --token\n'); process.exit(2); }
    if (f.name) process.env.LANES_MACHINE = String(f.name);
    return require('../src/connect').loop({ hub: String(f.hub).replace(/\/+$/, ''), token: String(f.token) });
  }

  if (cmd === 'serve') {
    const host = f.host || process.env.LANES_HOST || '127.0.0.1';
    const port = Number(f.port || process.env.LANES_PORT || 7777);
    const app = require('../src/server').create({ host });
    const p = await app.listen(port);
    const url = 'http://' + (host.includes(':') ? '[' + host + ']' : host) + ':' + p;
    console.log('lanes ' + pkg.version + ' on ' + url + '  (machine: ' + app.cfg.machine + ')');
    if (f.open) {
      const { spawn } = require('child_process');
      const opener = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
      try { spawn(opener[0], opener[1], { stdio: 'ignore', detached: true }).unref(); } catch (_) { /* no browser */ }
    }
    return;
  }
  process.stderr.write('unknown command: ' + cmd + '\n\n' + HELP);
  process.exit(2);
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
