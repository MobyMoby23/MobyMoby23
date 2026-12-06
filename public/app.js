// MobyCode front end: plain JavaScript, no build step.
const $ = (id) => document.getElementById(id);
const api = async (url, opts = {}) => {
  const res = await fetch(url, {
    ...opts,
    headers: { 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
};

const state = {
  projects: [], current: null, working: false, preview: { status: 'stopped' },
  pendingImages: [], liveBubble: null, liveText: '', createJob: null, health: null,
};

// ---------- Rendering helpers ----------
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Tiny markdown: code blocks, inline code, bold, headings, lists, paragraphs.
function md(text) {
  const parts = String(text).split(/```[a-zA-Z0-9]*\n?/);
  return parts.map((part, i) => {
    if (i % 2) return `<pre><code>${esc(part.replace(/\n$/, ''))}</code></pre>`;
    return esc(part)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/^#{1,4} (.+)$/gm, '<b>$1</b>')
      .replace(/^\s*[-*] (.+)$/gm, '• $1')
      .split(/\n{2,}/).map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`).join('');
  }).join('');
}

function timeAgo(iso) {
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

function scrollChat() {
  const m = $('messages');
  m.scrollTop = m.scrollHeight;
}

function addMessage(entry) {
  const el = document.createElement('div');
  el.className = `msg ${entry.role}`;
  if (entry.role === 'assistant') el.innerHTML = md(entry.text);
  else if (entry.role === 'tool') el.textContent = '› ' + entry.text;
  else el.textContent = entry.text;
  if (entry.role === 'user' && entry.images && state.current) {
    for (const img of entry.images) {
      const i = document.createElement('img');
      i.src = `/api/projects/${state.current.id}/upload/${img.split('/').pop()}`;
      el.appendChild(i);
    }
  }
  $('messages').appendChild(el);
  scrollChat();
  return el;
}

const IDEAS = [
  'A habit tracker with streaks and a calendar heatmap',
  'A tip calculator with bill splitting',
  'A workout logger with sets, reps and progress charts',
  'A recipe box where I can save and search recipes',
];

function renderEmptyChat() {
  const m = $('messages');
  m.innerHTML = '';
  const div = document.createElement('div');
  div.className = 'empty-state';
  if (!state.current) {
    div.innerHTML = `<h1>Build iPhone apps by chatting</h1>
      <p>Create an app on the left, describe what you want, and watch it appear in the preview.
      Everything runs on your PC with your own Claude login.</p>`;
  } else {
    div.innerHTML = `<h1>What should ${esc(state.current.name)} do?</h1><p>Try one of these, or describe your own idea:</p>` +
      IDEAS.map((i) => `<span class="idea">${esc(i)}</span>`).join('');
    div.querySelectorAll('.idea').forEach((s) => s.addEventListener('click', () => { $('input').value = s.textContent; $('input').focus(); }));
  }
  m.appendChild(div);
}

function setWorking(on) {
  state.working = on;
  $('stopBtn').hidden = !on;
  $('sendBtn').disabled = on || !state.current;
  $('workStatus').innerHTML = on ? '<span class="spinner"></span>Claude is building…' : '';
}

// ---------- Projects ----------
async function loadProjects() {
  state.projects = await api('/api/projects');
  const list = $('projectList');
  list.innerHTML = '';
  for (const p of state.projects) {
    const li = document.createElement('li');
    li.className = state.current && state.current.id === p.id ? 'active' : '';
    li.innerHTML = `<span>${esc(p.name)}</span><span class="meta">${p.type === 'swiftui' ? 'SwiftUI' : 'Expo'} · ${timeAgo(p.updatedAt || p.createdAt)}</span>`;
    li.addEventListener('click', () => openProject(p.id));
    list.appendChild(li);
  }
}

async function openProject(id) {
  const data = await api(`/api/projects/${id}`);
  state.current = data.project;
  localStorage.setItem('mobycode.last', id);
  $('projectTitle').textContent = data.project.name;
  $('openFolderBtn').hidden = false;
  $('messages').innerHTML = '';
  state.liveBubble = null;
  if (!data.history.length) renderEmptyChat();
  data.history.forEach(addMessage);
  setWorking(data.working);
  renderCheckpoints(data.checkpoints);
  $('logs').textContent = data.logs.join('\n');
  const isExpo = data.project.type === 'expo';
  $('publishExpo').hidden = !isExpo;
  $('publishSwift').hidden = isExpo;
  loadAppConfig();
  await loadProjects();
  if (isExpo) {
    applyPreview(await api(`/api/projects/${id}/preview/start`, { method: 'POST' }));
  } else {
    applyPreview({ status: 'unsupported' });
  }
}

// ---------- Chat ----------
async function send(textOverride) {
  if (!state.current || state.working) return;
  const message = (textOverride ?? $('input').value).trim();
  if (!message && !state.pendingImages.length) return;
  const images = state.pendingImages.map((dataUrl) => ({ dataUrl }));
  try {
    setWorking(true);
    await api(`/api/projects/${state.current.id}/chat`, { method: 'POST', body: { message, images } });
    if (textOverride === undefined) $('input').value = '';
    state.pendingImages = [];
    renderAttachments();
  } catch (err) {
    setWorking(false);
    addMessage({ role: 'error', text: err.message });
  }
}

function handleChatEvent(ev) {
  const empty = document.querySelector('.empty-state');
  if (empty) empty.remove();
  switch (ev.kind) {
    case 'user': addMessage({ role: 'user', text: ev.text, images: ev.images }); break;
    case 'working': setWorking(true); break;
    case 'delta': case 'text':
      if (!state.liveBubble) { state.liveBubble = addMessage({ role: 'assistant', text: '' }); state.liveText = ''; }
      state.liveText += ev.text;
      state.liveBubble.innerHTML = md(state.liveText);
      scrollChat();
      break;
    case 'endText': state.liveBubble = null; break;
    case 'tool': state.liveBubble = null; addMessage({ role: 'tool', text: ev.text }); break;
    case 'error': state.liveBubble = null; addMessage({ role: 'error', text: ev.text }); break;
    case 'done':
      state.liveBubble = null;
      setWorking(false);
      loadProjects();
      break;
  }
}

// ---------- Images ----------
function renderAttachments() {
  const box = $('attachments');
  box.innerHTML = '';
  state.pendingImages.forEach((src, i) => {
    const img = document.createElement('img');
    img.src = src;
    img.title = 'Click to remove';
    img.addEventListener('click', () => { state.pendingImages.splice(i, 1); renderAttachments(); });
    box.appendChild(img);
  });
}

function addImageFile(file) {
  if (!file || !file.type.startsWith('image/')) return;
  if (file.size > 8 * 1024 * 1024) { alert('Image too large (max 8 MB)'); return; }
  const reader = new FileReader();
  reader.onload = () => { state.pendingImages.push(reader.result); renderAttachments(); };
  reader.readAsDataURL(file);
}

// ---------- Preview ----------
function applyPreview(p) {
  state.preview = p;
  const mine = state.current && p.projectId === state.current.id;
  const status = p.status === 'unsupported' ? 'unsupported' : mine ? p.status : 'stopped';
  $('previewDot').className = `dot ${status}`;
  $('previewStatus').textContent = {
    running: 'Live: updates as Claude edits', starting: 'Starting Expo… (first start can take a minute)',
    stopped: 'Stopped', unsupported: 'No live preview for SwiftUI on Windows',
  }[status] || status;
  $('previewToggle').textContent = status === 'stopped' ? 'Start' : 'Stop';
  $('previewToggle').disabled = status === 'unsupported';
  const frame = $('previewFrame');
  if (status === 'running') {
    if (frame.dataset.src !== p.webUrl) { frame.dataset.src = p.webUrl; frame.src = p.webUrl; }
    $('phoneEmpty').hidden = true;
  } else {
    frame.dataset.src = ''; frame.removeAttribute('src');
    $('phoneEmpty').hidden = false;
    $('phoneEmpty').textContent = status === 'starting' ? 'Starting…' : status === 'unsupported'
      ? 'SwiftUI apps can\'t be previewed on Windows. See the Publish tab.' : 'Preview not running';
  }
  if (mine && p.expUrl && status !== 'stopped') {
    $('expUrl').textContent = p.expUrl;
    fetch(`/api/qr?text=${encodeURIComponent(p.expUrl)}`).then((r) => r.text()).then((svg) => { $('qr').innerHTML = svg; });
  } else {
    $('expUrl').textContent = status === 'unsupported' ? 'Not available for SwiftUI projects' : 'Start the preview first';
    $('qr').innerHTML = '';
  }
}

function fitPhone() {
  const wrap = document.querySelector('.phone-wrap');
  const phone = document.querySelector('.phone');
  const scale = Math.min((wrap.clientWidth - 24) / 417, (wrap.clientHeight - 24) / 876, 1);
  phone.style.transform = `scale(${Math.max(scale, 0.3)})`;
}

// ---------- Checkpoints ----------
function renderCheckpoints(list) {
  const ul = $('checkpoints');
  ul.innerHTML = '';
  list.forEach((c, i) => {
    const li = document.createElement('li');
    li.innerHTML = `<div class="cp-text"><div class="cp-msg">${esc(c.message)}</div><div class="cp-date">${timeAgo(c.date)} · ${c.short}</div></div>`;
    if (i > 0) {
      const b = document.createElement('button');
      b.className = 'ghost small';
      b.textContent = 'Restore';
      b.addEventListener('click', async () => {
        if (!confirm(`Restore the app to "${c.message}"?\nYou can undo this from the checkpoint list.`)) return;
        try {
          const r = await api(`/api/projects/${state.current.id}/restore`, { method: 'POST', body: { sha: c.sha } });
          renderCheckpoints(r.checkpoints);
          addMessage({ role: 'system', text: `Restored to checkpoint: ${c.message}` });
        } catch (err) { alert(err.message); }
      });
      li.appendChild(b);
    }
    ul.appendChild(li);
  });
}

// ---------- Publish ----------
async function loadAppConfig() {
  if (!state.current || state.current.type !== 'expo') return;
  const cfg = await api(`/api/projects/${state.current.id}/appconfig`);
  $('cfgName').value = cfg.name || '';
  $('cfgBundle').value = cfg.bundleId || '';
  $('cfgVersion').value = cfg.version || '1.0.0';
}

// ---------- WebSocket ----------
function connect() {
  const ws = new WebSocket(`ws://${location.host}/ws`);
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === 'chat' && state.current && msg.projectId === state.current.id) handleChatEvent(msg.event);
    if (msg.type === 'checkpoints' && state.current && msg.projectId === state.current.id) renderCheckpoints(msg.checkpoints);
    if (msg.type === 'preview') {
      if (msg.line && state.current && msg.projectId === state.current.id) {
        const logs = $('logs');
        const atBottom = logs.scrollHeight - logs.scrollTop - logs.clientHeight < 40;
        logs.textContent += (logs.textContent ? '\n' : '') + msg.line;
        if (atBottom) logs.scrollTop = logs.scrollHeight;
      }
      if (msg.status !== state.preview.status || msg.expUrl !== state.preview.expUrl || msg.projectId !== state.preview.projectId) applyPreview(msg);
    }
    if (msg.jobId && msg.jobId === state.createJob) {
      if (msg.type === 'create-log') { $('createLog').textContent += msg.line + '\n'; $('createLog').scrollTop = 1e9; }
      if (msg.type === 'created') { state.createJob = null; $('newDialog').close(); openProject(msg.project.id); }
      if (msg.type === 'create-failed') {
        state.createJob = null;
        $('createLog').textContent += '\n✖ ' + msg.error;
        $('newCreate').disabled = false; $('newCancel').disabled = false;
      }
    }
  };
  ws.onclose = () => setTimeout(connect, 1500);
}

// ---------- Health ----------
async function checkHealth() {
  const h = state.health = await api('/api/health');
  const lines = [
    h.claude ? `<span class="ok">✔ Claude Code ${esc(h.claude)}</span>` :
      `<span class="bad">✖ Claude Code not found. Install it, then run <code>claude</code> once to log in.</span>`,
    h.git ? `<span class="ok">✔ ${esc(h.git)}</span>` : '<span class="bad">✖ Git not found. Install Git for Windows.</span>',
    `MobyCode v${esc(h.version)} · Node ${esc(h.node)} · PC address ${esc(h.lan)}`,
    `Projects saved in ${esc(h.home)}`,
  ];
  $('healthInfo').innerHTML = lines.join('<br>');
  $('healthFoot').innerHTML = (!h.claude || !h.git) ? lines.slice(0, 2).filter((l) => l.includes('bad')).join('<br>') : '';
}

// ---------- Wire up ----------
$('composer').addEventListener('submit', (e) => { e.preventDefault(); send(); });
$('input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
});
$('input').addEventListener('paste', (e) => {
  for (const item of e.clipboardData.items) if (item.type.startsWith('image/')) addImageFile(item.getAsFile());
});
$('fileInput').addEventListener('change', (e) => { [...e.target.files].forEach(addImageFile); e.target.value = ''; });
$('stopBtn').addEventListener('click', () => state.current && api(`/api/projects/${state.current.id}/stop`, { method: 'POST' }));

$('tabs').addEventListener('click', (e) => {
  const tab = e.target.dataset.tab;
  if (!tab) return;
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.tab-body').forEach((b) => { b.hidden = b.dataset.body !== tab; });
  if (tab === 'preview') fitPhone();
  if (tab === 'logs') $('logs').scrollTop = 1e9;
});

$('reloadBtn').addEventListener('click', () => {
  const f = $('previewFrame');
  // Even if MobyCode hasn't detected that Expo is up, try loading it.
  const url = f.dataset.src || state.preview.webUrl || 'http://localhost:8081';
  f.dataset.src = url;
  f.src = url;
  $('phoneEmpty').hidden = true;
});
$('previewToggle').addEventListener('click', async () => {
  if (!state.current) return;
  if ($('previewToggle').textContent === 'Stop') await api('/api/preview/stop', { method: 'POST' });
  else applyPreview(await api(`/api/projects/${state.current.id}/preview/start`, { method: 'POST' }));
});

$('fixBtn').addEventListener('click', () => {
  const tail = $('logs').textContent.split('\n').slice(-60).join('\n');
  send(`The app has an error. Here is the latest Expo dev server output. Please find and fix the problem:\n\n\`\`\`\n${tail}\n\`\`\``);
});

$('newProjectBtn').addEventListener('click', () => {
  $('newName').value = '';
  $('createLog').hidden = true; $('createLog').textContent = '';
  $('newCreate').disabled = false; $('newCancel').disabled = false;
  $('newDialog').showModal();
});
$('newForm').addEventListener('submit', async (e) => {
  if (e.submitter && e.submitter.value === 'cancel') return;
  e.preventDefault();
  const name = $('newName').value.trim();
  if (!name) return;
  const type = document.querySelector('input[name=type]:checked').value;
  $('newCreate').disabled = true; $('newCancel').disabled = true;
  $('createLog').hidden = false;
  const { jobId } = await api('/api/projects', { method: 'POST', body: { name, type } });
  state.createJob = jobId;
});
$('newDialog').addEventListener('cancel', (e) => { if (state.createJob) e.preventDefault(); });

$('settingsBtn').addEventListener('click', async () => {
  const s = await api('/api/settings');
  $('setModel').value = s.model; $('setTunnel').checked = s.tunnel; $('setFullAuto').checked = s.fullAuto;
  checkHealth();
  $('settingsDialog').showModal();
});
for (const id of ['setModel', 'setTunnel', 'setFullAuto']) {
  $(id).addEventListener('change', async () => {
    await api('/api/settings', { method: 'POST', body: {
      model: $('setModel').value, tunnel: $('setTunnel').checked, fullAuto: $('setFullAuto').checked } });
    if (id === 'setTunnel' && state.current && state.current.type === 'expo') {
      await api('/api/preview/stop', { method: 'POST' });
      applyPreview(await api(`/api/projects/${state.current.id}/preview/start`, { method: 'POST' }));
    }
  });
}

$('openFolderBtn').addEventListener('click', () => state.current && api(`/api/projects/${state.current.id}/open-folder`, { method: 'POST' }));

$('cfgSave').addEventListener('click', async () => {
  try {
    await api(`/api/projects/${state.current.id}/appconfig`, { method: 'POST', body: {
      name: $('cfgName').value, bundleId: $('cfgBundle').value, version: $('cfgVersion').value } });
    $('cfgSave').textContent = 'Saved ✓';
    setTimeout(() => { $('cfgSave').textContent = 'Save'; }, 1500);
  } catch (err) { alert(err.message); }
});
document.querySelectorAll('[data-publish]').forEach((b) => b.addEventListener('click', async () => {
  try {
    const r = await api(`/api/projects/${state.current.id}/publish`, { method: 'POST', body: { action: b.dataset.publish } });
    const out = $('publishOut');
    out.hidden = false;
    out.textContent = r.opened
      ? `Opened a terminal window running:\n${r.command}\n\nFollow the prompts there.`
      : `Run this in a terminal:\ncd "${r.dir}"\n${r.command}`;
  } catch (err) { alert(err.message); }
}));

window.addEventListener('resize', fitPhone);

(async function boot() {
  connect();
  fitPhone();
  renderEmptyChat();
  setWorking(false);
  checkHealth();
  await loadProjects();
  const last = localStorage.getItem('mobycode.last');
  if (last && state.projects.some((p) => p.id === last)) openProject(last);
})();
