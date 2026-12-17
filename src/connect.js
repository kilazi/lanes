'use strict';
// `lanes connect`: push this machine's sessions to a hub every few seconds and run the hub's commands here.
const http = require('http');
const https = require('https');
const config = require('./config');
const { Runner } = require('./runner');
const { hasTmux } = require('./discover');

function post(url, token, data) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const body = Buffer.from(JSON.stringify(data));
    const req = (u.protocol === 'https:' ? https : http).request(u, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length, Authorization: 'Bearer ' + token },
      timeout: 20000,
    }, (res) => {
      const parts = [];
      res.on('data', (d) => parts.push(d));
      res.on('end', () => {
        const text = Buffer.concat(parts).toString('utf8');
        if (res.statusCode !== 200) return reject(new Error('hub answered ' + res.statusCode + ': ' + text.slice(0, 200)));
        try { resolve(JSON.parse(text)); } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

async function loop({ hub, token, interval = 4000 }) {
  const cfg = config.load();
  const runner = new Runner(cfg);
  let results = [];
  let lastErr = '';
  console.log('lanes connect: sending sessions of "' + cfg.machine + '" to ' + hub);
  for (;;) {
    try {
      const sessions = runner.scan(true).map((r) => ({ ...r, screen: (r.screen || '').slice(-6000) }));
      const res = await post(hub + '/api/ingest', token, { machine: cfg.machine, platform: process.platform, agents: runner.agents(), tmux: hasTmux(), sessions, results });
      results = [];
      for (const c of (res.commands || [])) {
        try { results.push({ cid: c.cid, ok: true, ...(await runner.act(c)) }); } catch (e) { results.push({ cid: c.cid, ok: false, status: 'failed', detail: String(e.message || e) }); }
      }
      if (lastErr) { console.log('lanes connect: connected again'); lastErr = ''; }
      if (results.length) continue; // report results right away
    } catch (e) {
      const msg = String(e.message || e);
      if (msg !== lastErr) console.error('lanes connect: ' + msg);
      lastErr = msg;
    }
    await new Promise((r) => setTimeout(r, interval));
  }
}

module.exports = { loop };
