'use strict';
(() => {
  const $ = (s) => document.querySelector(s);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const S = { state: null, agent: '', machine: '', q: '', showIdle: true, open: null, detail: null, cards: new Map(), pending: null };
  const KEYS = [['Enter', 'Enter'], ['Esc', 'Escape'], ['Up', 'Up'], ['Down', 'Down'], ['Tab', 'Tab'], ['Shift+Tab', 'BTab'], ['1', '1'], ['2', '2'], ['3', '3'], ['y', 'y'], ['n', 'n'], ['Ctrl+C', 'C-c']];

  async function api(path, data) {
    const opt = data ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-lanes': '1' }, body: JSON.stringify(data) } : {};
    const r = await fetch(path, opt);
    const j = await r.json().catch(() => ({}));
    if (r.status === 401 && path !== '/api/login') { showLogin(); throw new Error('sign in required'); }
    if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
    return j;
  }

  const ago = (t) => {
    if (!t) return '';
    const s = Math.max(0, Date.now() / 1000 - t);
    if (s < 60) return Math.round(s) + 's ago';
    if (s < 3600) return Math.round(s / 60) + 'm ago';
    if (s < 86400) return Math.round(s / 3600) + 'h ago';
    return Math.round(s / 86400) + 'd ago';
  };
  const shortPath = (p) => String(p || '').replace(S.state && S.state.home ? new RegExp('^' + S.state.home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) : /^\0/, '~').replace(/^\/(Users|home)\/[^/]+/, '~').replace(/^[A-Z]:\\Users\\[^\\]+/i, '~');
  const titleOf = (r) => r.title || (r.lastUser || '').split('\n').find((x) => x.trim()) || r.name;
  const tokens = (n) => (n == null ? '' : n > 1e6 ? (n / 1e6).toFixed(1) + 'M tok' : n > 1e3 ? Math.round(n / 1e3) + 'k tok' : n + ' tok');
  const SRC = { tmux: 'terminal', headless: 'background', transcript: 'transcript' };

  // ---------- login ----------
  function showLogin() { $('#login').hidden = false; $('#app').hidden = true; }
  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('/api/login', { password: $('#pw').value }); $('#login').hidden = true; start(); }
    catch (err) { $('#loginErr').textContent = err.message; }
  });

  // ---------- list ----------
  function visible(r) {
    if (S.agent && r.agent !== S.agent) return false;
    if (S.machine && r.machine !== S.machine) return false;
    if (!S.showIdle && (r.state === 'idle' || r.state === 'stopped')) return false;
    if (S.q) {
      const hay = [r.title, r.name, r.cwd, r.lastUser, r.lastReply, r.machine, r.agent].join(' ').toLowerCase();
      if (!hay.includes(S.q)) return false;
    }
    return true;
  }

  function setText(node, text) { if (node.textContent !== text) node.textContent = text; }

  function card(r) {
    let c = S.cards.get(r.id);
    if (!c) {
      c = el('article', 'card');
      c.tabIndex = 0;
      c.innerHTML = '<div class="c-top"><span class="pill"></span><span class="state"><span class="dot"></span><span class="st"></span></span><span class="mach"></span><span class="age"></span><span class="c-src"></span></div><div class="c-title"></div><div class="c-cwd"></div><div class="c-reply"></div>';
      c.addEventListener('click', () => openDrawer(r.id));
      c.addEventListener('keydown', (e) => { if (e.key === 'Enter') openDrawer(r.id); });
      S.cards.set(r.id, c);
    }
    const q = (s) => c.querySelector(s);
    const pill = q('.pill'); pill.className = 'pill ' + r.agent; setText(pill, r.agent);
    q('.dot').className = 'dot ' + r.state; setText(q('.st'), r.state);
    setText(q('.mach'), r.machine); setText(q('.age'), ago(r.last));
    setText(q('.c-src'), SRC[r.source] + (r.tokens ? ' · ' + tokens(r.tokens) : ''));
    setText(q('.c-title'), titleOf(r));
    setText(q('.c-cwd'), shortPath(r.cwd));
    setText(q('.c-reply'), r.lastReply || r.lastUser || '');
    c.classList.toggle('sel', S.open === r.id);
    return c;
  }

  function renderList() {
    const st = S.state; if (!st) return;
    const rows = st.sessions.filter(visible);
    const grid = $('#grid');
    const keep = new Set(rows.map((r) => r.id));
    for (const [id, c] of S.cards) if (!keep.has(id)) { c.remove(); S.cards.delete(id); }
    rows.forEach((r, i) => { const c = card(r); if (grid.children[i] !== c) grid.insertBefore(c, grid.children[i] || null); });
    $('#empty').hidden = st.sessions.length > 0;
    const n = (s) => st.sessions.filter((r) => r.state === s).length;
    $('#counts').innerHTML = '';
    for (const [label, v] of [['working', n('working')], ['waiting', n('waiting')], ['total', st.sessions.length], ['machines', st.machines.filter((m) => m.online).length]]) {
      const s = el('span'); s.append(el('b', null, String(v)), ' ' + label); $('#counts').append(s);
    }
    const sel = $('#machineSel');
    const names = st.machines.map((m) => m.name);
    if ([...sel.options].slice(1).map((o) => o.value).join() !== names.join()) {
      sel.length = 1; for (const m of names) sel.add(new Option(m, m));
      sel.value = S.machine;
    }
  }

  // ---------- drawer ----------
  function openDrawer(id) {
    S.open = id; S.detail = null;
    $('#drawer').hidden = false; $('#dStatus').textContent = ''; $('#dBody').innerHTML = ''; $('#dBody').dataset.sig = ''; $('#dKeys').innerHTML = ''; setText($('#dTitle'), id ? 'Loading...' : 'Starting on the other machine...'); setText($('#dMeta'), '');
    for (const c of S.cards.values()) c.classList.remove('sel');
    const c = S.cards.get(id); if (c) c.classList.add('sel');
    loadDetail(true);
  }
  function closeDrawer() { S.open = null; $('#drawer').hidden = true; for (const c of S.cards.values()) c.classList.remove('sel'); }
  $('#dHide').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#drawer').hidden && document.activeElement !== $('#msg')) closeDrawer(); });

  async function loadDetail(first) {
    if (!S.open) return;
    let r;
    try { r = await api('/api/session?id=' + encodeURIComponent(S.open)); } catch (e) { if (first) $('#dStatus').textContent = e.message; return; }
    if (r.id !== S.open) return;
    S.detail = r;
    setText($('#dTitle'), titleOf(r));
    setText($('#dMeta'), [r.agent, r.machine, SRC[r.source], shortPath(r.cwd), r.state, r.sessionId ? 'id ' + r.sessionId.slice(0, 8) : '', tokens(r.tokens)].filter(Boolean).join('  ·  '));
    const notes = {
      transcript: 'Found in its transcript (not running in tmux here). Sending a message continues it in the background with the agent\'s resume flag; do not also type in it elsewhere at the same time.',
      headless: 'Background session: each message runs as one turn. Tool approvals follow the agent\'s own settings.',
      tmux: '',
    };
    setText($('#dNote'), notes[r.source] || '');
    $('#dStop').hidden = r.source === 'transcript';
    $('#dClose').hidden = r.source === 'transcript';
    $('#dClose').textContent = r.source === 'tmux' ? 'End' : 'Remove';
    const body = $('#dBody');
    const atBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
    if (r.source === 'tmux') {
      let pre = body.querySelector('pre.screen');
      if (!pre) { body.innerHTML = ''; pre = el('pre', 'screen'); body.append(pre); }
      setText(pre, r.screen || '(empty screen)');
    } else {
      const log = r.log && r.log.length ? r.log : [r.lastUser && { role: 'user', text: r.lastUser }, r.lastReply && { role: 'assistant', text: r.lastReply }].filter(Boolean);
      const sig = log.length + ':' + (log.length ? log[log.length - 1].text.length : 0);
      if (body.dataset.sig !== sig) {
        body.dataset.sig = sig; body.innerHTML = '';
        for (const m of log) {
          const d = el('div', 'msg ' + m.role);
          d.append(el('div', 'who', m.role === 'assistant' ? r.agent : m.role + (m.queued ? ' (queued)' : '')), el('div', 'txt', m.text));
          body.append(d);
        }
        if (r.todos && r.todos.length) {
          const d = el('div', 'msg tool'); d.append(el('div', 'who', 'tasks'), el('div', 'txt', r.todos.map((t) => (t.status === 'completed' ? '[x] ' : '[ ] ') + t.content).join('\n'))); body.append(d);
        }
      }
    }
    if (first || atBottom) body.scrollTop = body.scrollHeight;
    const keys = $('#dKeys');
    if (r.source === 'tmux' && !keys.children.length) {
      for (const [label, key] of KEYS) {
        const b = el('button', null, label); b.type = 'button'; b.title = 'Send ' + label;
        b.addEventListener('click', () => act('/api/keys', { id: S.open, key }, label + ' sent'));
        keys.append(b);
      }
    } else if (r.source !== 'tmux') keys.innerHTML = '';
  }

  async function act(path, data, okText) {
    $('#dStatus').textContent = 'Sending...';
    try {
      const res = await api(path, data);
      if (res.cid) watchResult(res.cid);
      $('#dStatus').textContent = res.detail ? res.status + ': ' + res.detail : (okText || res.status || 'done');
      if (res.id && res.id !== S.open && path === '/api/input') { await refresh(); openDrawer(res.id); }
      setTimeout(() => loadDetail(false), 300);
      return res;
    } catch (e) { $('#dStatus').textContent = e.message; throw e; }
  }

  async function watchResult(cid) {
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      const r = await api('/api/result?cid=' + cid).catch(() => null);
      if (r && r.status !== 'queued') { await refresh(); if (r.id && r.id !== S.open) openDrawer(r.id); $('#dStatus').textContent = r.detail ? r.status + ': ' + r.detail : r.status; return; }
    }
  }

  $('#composer').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = $('#msg').value;
    if (!text.trim() || !S.open) return;
    try { await act('/api/input', { id: S.open, text }); $('#msg').value = ''; } catch (_) { /* shown */ }
  });
  $('#msg').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); $('#composer').requestSubmit(); } });
  $('#dStop').addEventListener('click', () => act('/api/stop', { id: S.open }));
  $('#dClose').addEventListener('click', async () => {
    if (!confirm('End this session? A terminal session is closed; a background one is removed from the list.')) return;
    await act('/api/close', { id: S.open }); closeDrawer(); refresh();
  });

  // ---------- new session ----------
  function syncNewForm() {
    const m = (S.state.machines || []).find((x) => x.name === $('#nMachine').value) || {};
    for (const lab of $('#nAgent').querySelectorAll('label')) {
      const inp = lab.querySelector('input'); const ok = !m.agents || m.agents[inp.value] !== false;
      lab.classList.toggle('off', !ok); lab.title = ok ? '' : 'Not installed on ' + m.name;
    }
    const tm = $('#nMode').querySelector('input[value=tmux]');
    tm.disabled = !m.tmux; tm.parentElement.classList.toggle('off', !m.tmux);
    if (!m.tmux) $('#nMode').querySelector('input[value=headless]').checked = true;
  }
  $('#newBtn').addEventListener('click', () => {
    const sel = $('#nMachine'); sel.length = 0;
    for (const m of S.state.machines.filter((x) => x.online)) sel.add(new Option(m.name + (m.local ? ' (this machine)' : ''), m.name));
    syncNewForm(); $('#nErr').textContent = '';
    $('#newDlg').showModal();
  });
  $('#nMachine').addEventListener('change', syncNewForm);
  $('#nCancel').addEventListener('click', () => $('#newDlg').close());
  $('#newForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = {
      machine: $('#nMachine').value,
      agent: $('#newForm').querySelector('input[name=agent]:checked').value,
      mode: $('#newForm').querySelector('input[name=mode]:checked').value,
      cwd: $('#nCwd').value, name: $('#nName').value, prompt: $('#nPrompt').value,
    };
    $('#nErr').textContent = 'Starting...';
    try {
      const res = await api('/api/create', data);
      $('#newDlg').close(); $('#nPrompt').value = ''; $('#nName').value = '';
      try { localStorage.setItem('lanes.cwd', data.cwd); } catch (_) { /* private mode */ }
      await refresh();
      if (res.id) openDrawer(res.id); else if (res.cid) { openDrawer(null); $('#dStatus').textContent = res.status; watchResult(res.cid); }
    } catch (err) { $('#nErr').textContent = err.message; }
  });
  try { $('#nCwd').value = localStorage.getItem('lanes.cwd') || ''; } catch (_) { /* private mode */ }

  // ---------- connect ----------
  $('#connectBtn').addEventListener('click', async () => {
    try { const j = await api('/api/connect-info'); $('#connCmd').textContent = j.command; } catch (e) { $('#connCmd').textContent = e.message; }
    $('#connDlg').showModal();
  });
  $('#connClose').addEventListener('click', () => $('#connDlg').close());

  // ---------- filters ----------
  for (const b of document.querySelectorAll('#agentChips .chip')) {
    b.addEventListener('click', () => { S.agent = b.dataset.agent; for (const x of document.querySelectorAll('#agentChips .chip')) x.classList.toggle('on', x === b); renderList(); });
  }
  $('#machineSel').addEventListener('change', (e) => { S.machine = e.target.value; renderList(); });
  $('#showIdle').addEventListener('change', (e) => { S.showIdle = e.target.checked; renderList(); });
  $('#search').addEventListener('input', (e) => { S.q = e.target.value.trim().toLowerCase(); renderList(); });

  // ---------- loop ----------
  async function refresh() {
    try { S.state = await api('/api/state'); renderList(); } catch (_) { /* retry next tick */ }
  }
  let timer = null;
  async function start() {
    $('#app').hidden = false;
    await refresh();
    if (timer) return;
    timer = setInterval(() => { if (!document.hidden) { refresh(); loadDetail(false); } }, 2500);
  }
  api('/api/me').then((me) => { if (me.needsPassword && !me.authed) showLogin(); else start(); }).catch(showLogin);
})();
