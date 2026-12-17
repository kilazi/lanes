'use strict';
// Desktop app: runs the same server in-process on 127.0.0.1 and shows it in a window.
const { app, BrowserWindow, shell, Menu, session } = require('electron');
const path = require('path');
const { execFileSync } = require('child_process');

// Apps started from Finder/Dock get a bare PATH; borrow the login shell's so claude/codex/gemini/tmux are found.
function fixPath() {
  if (process.platform === 'win32') return;
  try {
    const sh = process.env.SHELL || '/bin/zsh';
    const out = execFileSync(sh, ['-ilc', 'printf "__LANES__%s" "$PATH"'], { encoding: 'utf8', timeout: 5000 });
    const p = out.split('__LANES__').pop().trim();
    if (p) process.env.PATH = p;
  } catch (_) {
    process.env.PATH = [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin', path.join(require('os').homedir(), '.local/bin')].join(':');
  }
}

let win = null;
let url = null;

async function boot() {
  fixPath();
  const server = require('../src/server').create({ host: '127.0.0.1', password: '' });
  const port = await server.listen(Number(process.env.LANES_PORT || 0));
  url = 'http://127.0.0.1:' + port + '/';
  // The microphone is only for voice ideas on our own page.
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(perm === 'media' && wc.getURL().startsWith(url)));
  app.setAboutPanelOptions({ applicationName: 'Lanes', applicationVersion: app.getVersion(), credits: 'One page to rule them all.\nhttps://github.com/kilazi/lanes', copyright: 'MIT License' });
  createWindow();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 860, minWidth: 380, minHeight: 500,
    title: 'Lanes: one page to rule them all', backgroundColor: '#0e0f12', autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadURL(url);
  // Links to other sites open in the normal browser.
  win.webContents.setWindowOpenHandler(({ url: u }) => { shell.openExternal(u); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, u) => { if (!u.startsWith(url)) { e.preventDefault(); shell.openExternal(u); } });
  win.on('closed', () => { win = null; });
}

const single = app.requestSingleInstanceLock();
if (!single) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    if (process.platform === 'darwin') {
      Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }]));
    }
    return boot();
  });
  app.on('activate', () => { if (!win && url) createWindow(); });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
}
