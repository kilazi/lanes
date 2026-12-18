'use strict';
(() => {
  const $ = (s) => document.querySelector(s);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const S = { state: null, tab: 'active', ideas: [], showArch: false, files: [], agent: '', machine: '', q: '', open: null, detail: null, cards: new Map(), pending: null };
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
  // Active: working, or touched in the last 2 hours. Everything else is Old. A session is never in both.
  const isActive = (r) => r.state === 'working' || (Date.now() / 1000 - (r.last || 0)) < 7200;

  function visible(r) {
    if (S.agent && r.agent !== S.agent) return false;
    if (S.machine && r.machine !== S.machine) return false;
    if ((S.tab === 'old') === isActive(r)) return false;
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
    $('#empty').hidden = rows.length > 0;
    setText($('#nActive'), String(st.sessions.filter(isActive).length));
    setText($('#nOld'), String(st.sessions.filter((r) => !isActive(r)).length));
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
    const m = ((S.state && S.state.machines) || []).find((x) => x.name === $('#nMachine').value) || {};
    for (const lab of $('#nAgent').querySelectorAll('label')) {
      const inp = lab.querySelector('input'); const ok = !m.agents || m.agents[inp.value] !== false;
      lab.classList.toggle('off', !ok); lab.title = ok ? '' : 'Not installed on ' + m.name;
    }
    const tm = $('#nMode').querySelector('input[value=tmux]');
    tm.disabled = !m.tmux; tm.parentElement.classList.toggle('off', !m.tmux);
    if (!m.tmux) $('#nMode').querySelector('input[value=headless]').checked = true;
  }
  function fillMachines() {
    const sel = $('#nMachine'); const cur = sel.value; sel.length = 0;
    for (const m of (S.state ? S.state.machines : []).filter((x) => x.online)) sel.add(new Option(m.name + (m.local ? ' (this machine)' : ''), m.name));
    if (cur) sel.value = cur;
    syncNewForm();
  }
  $('#newBtn').addEventListener('click', () => { showTab('new'); $('#nPrompt').focus(); });
  $('#nMachine').addEventListener('change', syncNewForm);
  const formChoice = () => ({
    machine: $('#nMachine').value,
    agent: $('#newForm').querySelector('input[name=agent]:checked').value,
    sessionMode: $('#newForm').querySelector('input[name=mode]:checked').value,
    cwd: $('#nCwd').value,
  });
  async function started(res) {
    showTab('active');
    await refresh();
    if (res.id) openDrawer(res.id); else if (res.cid) { openDrawer(null); $('#dStatus').textContent = res.status; watchResult(res.cid); }
  }
  $('#newForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const c = formChoice();
    const data = { machine: c.machine, agent: c.agent, mode: c.sessionMode, cwd: c.cwd, name: $('#nName').value, prompt: $('#nPrompt').value };
    $('#nErr').textContent = 'Starting...';
    try {
      const res = await api('/api/create', data);
      $('#nErr').textContent = ''; $('#nPrompt').value = ''; $('#nName').value = '';
      try { localStorage.setItem('lanes.cwd', data.cwd); } catch (_) { /* private mode */ }
      await started(res);
    } catch (err) { $('#nErr').textContent = err.message; }
  });
  try { $('#nCwd').value = localStorage.getItem('lanes.cwd') || ''; } catch (_) { /* private mode */ }

  // ---------- tabs ----------
  function showTab(t) {
    S.tab = t;
    for (const b of document.querySelectorAll('#tabs .tab')) b.classList.toggle('on', b.dataset.tab === t);
    $('#newTab').hidden = t !== 'new';
    $('#filters').hidden = t === 'new';
    $('#listMain').hidden = t === 'new';
    if (t === 'new') { fillMachines(); loadIdeas(); } else renderList();
    try { localStorage.setItem('lanes.tab', t); } catch (_) { /* private mode */ }
  }
  for (const b of document.querySelectorAll('#tabs .tab')) b.addEventListener('click', () => showTab(b.dataset.tab));

  // ---------- ideas ----------
  const when = (t) => { if (!t) return ''; const d = new Date(t * 1000); return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); };
  async function loadIdeas() {
    try { S.ideas = (await api('/api/ideas')).ideas; renderIdeas(); } catch (_) { /* next tick */ }
  }
  function renderIdeas() {
    const list = S.ideas.filter((x) => S.showArch || !x.archived);
    setText($('#nNew'), String(S.ideas.filter((x) => !x.archived).length || ''));
    const sig = JSON.stringify(list.map((x) => [x.id, x.archived, (x.sessions || []).length]));
    const box = $('#ideas');
    if (box.dataset.sig === sig) return;
    box.dataset.sig = sig; box.innerHTML = '';
    if (!list.length) box.append(el('p', 'muted', 'No ideas yet. Add one above; start it now or later.'));
    for (const it of list) {
      const c = el('article', 'idea' + (it.archived ? ' arch' : ''));
      const meta = el('div', 'i-meta');
      meta.append(el('span', null, when(it.ts)), el('span', 'i-src', it.source || 'added'));
      c.append(meta, el('div', 'i-title', it.title || 'Untitled'));
      const rest = it.text && it.text.startsWith(it.title || '\0') ? it.text.slice(it.title.length).trim() : it.text;
      if (rest && rest !== it.title) { const t = el('div', 'i-text', rest); t.addEventListener('click', () => c.classList.toggle('open')); c.append(t); }
      if ((it.files || []).length) {
        const fl = el('div', 'i-files');
        for (const f of it.files) {
          const url = '/api/files/' + it.id + '/' + encodeURIComponent(f.name);
          if (/^image\//.test(f.type)) { const im = el('img'); im.src = url; im.alt = f.name; fl.append(im); }
          else if (/^audio\//.test(f.type)) { const au = el('audio'); au.controls = true; au.src = url; au.preload = 'none'; fl.append(au); }
          else { const a = el('a', null, f.name); a.href = url; a.target = '_blank'; a.rel = 'noopener'; fl.append(a); }
        }
        c.append(fl);
      }
      const acts = el('div', 'i-acts');
      const go = (mode) => async () => {
        const ch = formChoice();
        if (!ch.cwd.trim()) { showTab('new'); $('#nErr').textContent = 'Pick a folder in "Start a session" first; ideas start there.'; $('#nCwd').focus(); return; }
        try { const res = await api('/api/ideas/start', { id: it.id, mode, ...ch }); await started(res); } catch (e) { alert(e.message); }
      };
      const b1 = el('button', 'btn primary', 'Start on it'); b1.type = 'button'; b1.addEventListener('click', go('build'));
      const b2 = el('button', 'btn ghost', 'Brainstorm it'); b2.type = 'button'; b2.addEventListener('click', go('brainstorm'));
      const b3 = el('button', 'btn ghost', it.archived ? 'Unarchive' : 'Archive'); b3.type = 'button';
      b3.addEventListener('click', async () => { await api('/api/ideas/archive', { id: it.id, archived: !it.archived }); loadIdeas(); });
      acts.append(b1, b2, b3);
      for (const se of (it.sessions || [])) {
        const chip = el('button', 'schip', (se.mode === 'brainstorm' ? 'brainstorm' : 'session') + ' · ' + se.agent + ' · ' + when(se.ts)); chip.type = 'button';
        if (se.id) chip.addEventListener('click', () => { showTab('active'); openDrawer(se.id); });
        acts.append(chip);
      }
      c.append(acts);
      box.append(c);
    }
  }
  $('#showArch').addEventListener('change', (e) => { S.showArch = e.target.checked; $('#ideas').dataset.sig = ''; renderIdeas(); });

  function renderFiles() {
    const box = $('#iFiles'); box.innerHTML = '';
    S.files.forEach((f, i) => {
      const chip = el('span', 'fchip', f.name + ' (' + Math.max(1, Math.round(f.size / 1024)) + ' KB)');
      const x = el('button', null, '\u00d7'); x.type = 'button'; x.setAttribute('aria-label', 'Remove');
      x.addEventListener('click', () => { S.files.splice(i, 1); renderFiles(); });
      chip.append(x); box.append(chip);
    });
  }
  const toB64 = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = rej; r.readAsDataURL(blob); });
  async function addBlob(blob, name) { S.files.push({ name, type: blob.type, size: blob.size, data: await toB64(blob) }); renderFiles(); }
  $('#iAttach').addEventListener('change', async (e) => { for (const f of e.target.files) await addBlob(f, f.name); e.target.value = ''; });

  let rec = null; let recT = 0; let recTimer = null;
  if (!(navigator.mediaDevices && window.MediaRecorder)) { $('#iRec').disabled = true; $('#iRec').title = 'Recording needs https or localhost'; }
  $('#iRec').addEventListener('click', async () => {
    if (rec) { rec.stop(); return; }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (e) { $('#iErr').textContent = 'Microphone: ' + e.message; return; }
    const chunks = [];
    rec = new MediaRecorder(stream);
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = async () => {
      clearInterval(recTimer); stream.getTracks().forEach((t) => t.stop());
      const type = rec.mimeType || 'audio/webm'; rec = null;
      $('#iRec').classList.remove('rec'); $('#iRec').textContent = 'Record voice'; $('#iRecState').textContent = '';
      const ext = /mp4/.test(type) ? 'm4a' : /ogg/.test(type) ? 'ogg' : 'webm';
      await addBlob(new Blob(chunks, { type: type.split(';')[0] }), 'voice-' + new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-') + '.' + ext);
    };
    rec.start(); recT = Date.now();
    $('#iRec').classList.add('rec'); $('#iRec').textContent = 'Stop recording';
    recTimer = setInterval(() => { $('#iRecState').textContent = 'recording ' + Math.round((Date.now() - recT) / 1000) + ' s'; }, 500);
  });
  $('#ideaForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#iErr').textContent = 'Saving...';
    try {
      await api('/api/ideas', { text: $('#iText').value, files: S.files });
      $('#iText').value = ''; S.files = []; renderFiles(); $('#iErr').textContent = '';
      loadIdeas();
    } catch (err) { $('#iErr').textContent = err.message; }
  });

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
    let ticks = 0;
    timer = setInterval(() => { if (!document.hidden) { refresh(); loadDetail(false); if (S.tab === 'new' && ++ticks % 4 === 0) loadIdeas(); } }, 2500);
    let t0 = 'active'; try { t0 = localStorage.getItem('lanes.tab') || 'active'; } catch (_) { /* private mode */ }
    showTab(t0);
    loadIdeas();
  }
  api('/api/me').then((me) => { if (me.needsPassword && !me.authed) showLogin(); else start(); }).catch(showLogin);
})();
