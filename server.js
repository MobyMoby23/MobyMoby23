// MobyCode: a personal, local app builder for iPhone apps.
// Start with `npm start`, then open http://localhost:4545
const http = require('http');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const express = require('express');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');

const { IS_WIN, HOME, STATE_DIR, runTool, readJson, writeJson, lanAddress } = require('./lib/util');
const projects = require('./lib/projects');
const claude = require('./lib/claude');
const preview = require('./lib/preview');
const git = require('./lib/git');

const PORT = Number(process.env.MOBYCODE_PORT || 4545);
const SETTINGS_FILE = path.join(STATE_DIR, 'settings.json');
const DEFAULT_SETTINGS = { model: '', fullAuto: false, tunnel: false };
const settings = () => ({ ...DEFAULT_SETTINGS, ...readJson(SETTINGS_FILE, {}) });

const app = express();

// Only this PC's browser tab may drive MobyCode. Without these checks, any website you
// visit could post to localhost and have Claude run commands (CSRF / DNS rebinding).
const LOCAL_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
function trusted(req) {
  if (!LOCAL_HOSTS.has(req.headers.host)) return false;
  const origin = req.headers.origin;
  return !origin || LOCAL_HOSTS.has(origin.replace(/^https?:\/\//, ''));
}
app.use((req, res, next) => (trusted(req) ? next() : res.status(403).send('Forbidden')));
app.use(express.json({ limit: '25mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', verifyClient: ({ req }) => trusted(req) });
function broadcast(msg) {
  const data = JSON.stringify(msg);
  for (const c of wss.clients) if (c.readyState === 1) c.send(data);
}
preview.onChange((ev) => broadcast({ type: 'preview', ...ev }));

const wrap = (fn) => (req, res) =>
  Promise.resolve(fn(req, res)).catch((err) => res.status(400).json({ error: err.message }));

function need(req) {
  const p = projects.get(req.params.id);
  if (!p) throw new Error('Project not found');
  return p;
}

// ---------- Health & settings ----------
app.get('/api/health', wrap(async (req, res) => {
  const [claudeVersion, gitVersion] = await Promise.all([claude.version(), git.available()]);
  res.json({ version: require('./package.json').version, claude: claudeVersion, git: gitVersion, node: process.version, platform: process.platform,
    lan: lanAddress(), home: HOME });
}));
app.get('/api/settings', (req, res) => res.json(settings()));
app.post('/api/settings', (req, res) => {
  const next = { ...settings() };
  if (typeof req.body.model === 'string') next.model = req.body.model.trim();
  if (typeof req.body.fullAuto === 'boolean') next.fullAuto = req.body.fullAuto;
  if (typeof req.body.tunnel === 'boolean') next.tunnel = req.body.tunnel;
  writeJson(SETTINGS_FILE, next);
  res.json(next);
});

// ---------- Projects ----------
app.get('/api/projects', (req, res) => res.json(projects.all()));

app.post('/api/projects', wrap(async (req, res) => {
  const jobId = Date.now().toString(36);
  res.json({ jobId });
  const log = (line) => { console.log(`[create] ${line}`); broadcast({ type: 'create-log', jobId, line }); };
  try {
    const project = await projects.create(req.body, log);
    broadcast({ type: 'created', jobId, project });
  } catch (err) {
    console.error(`[create] FAILED: ${err.message}`);
    broadcast({ type: 'create-failed', jobId, error: err.message });
  }
}));

app.get('/api/projects/:id', wrap(async (req, res) => {
  const p = need(req);
  res.json({ project: p, history: projects.history(p.id), working: claude.isRunning(p.id),
    checkpoints: await git.list(p.dir), preview: preview.snapshot(), logs: preview.logs(p.id) });
}));

app.delete('/api/projects/:id', wrap(async (req, res) => {
  const p = need(req);
  claude.stop(p.id);
  if (preview.snapshot().projectId === p.id) preview.stop();
  projects.remove(p.id); // The folder stays on disk; we only forget it.
  res.json({ ok: true, dir: p.dir });
}));

// ---------- Chat ----------
function startTurn(project, prompt, label, retried = false) {
  const s = settings();
  let textBuf = '';
  const flush = () => {
    if (textBuf.trim()) projects.appendHistory(project.id, { role: 'assistant', text: textBuf.trim() });
    textBuf = '';
  };
  broadcast({ type: 'chat', projectId: project.id, event: { kind: 'working' } });

  claude.run({ projectId: project.id, cwd: project.dir, prompt, sessionId: project.sessionId, settings: s }, async (ev) => {
    // If the saved session is gone (e.g. Claude Code was reinstalled), start a fresh one once.
    if (ev.kind === 'error' && project.sessionId && !retried && /no conversation found|session.*not found/i.test(ev.text)) {
      project.sessionId = null;
      projects.save(project);
      retried = 'pending';
      return;
    }
    if (retried === 'pending') {
      if (ev.kind === 'done') {
        const again = () => (claude.isRunning(project.id) ? setTimeout(again, 200) : startTurn(project, prompt, label, true));
        again();
      }
      return;
    }
    if (ev.kind === 'delta' || ev.kind === 'text') textBuf += ev.text;
    if (ev.kind === 'endText') flush();
    if (ev.kind === 'tool') { flush(); projects.appendHistory(project.id, { role: 'tool', text: ev.text }); }
    if (ev.kind === 'error') { flush(); projects.appendHistory(project.id, { role: 'error', text: ev.text }); }
    if (ev.kind === 'session') { project.sessionId = ev.sessionId; projects.save(project); }
    if (ev.kind === 'done') {
      flush();
      if (ev.sessionId) { project.sessionId = ev.sessionId; projects.save(project); }
      const sha = await git.commitAll(project.dir, label);
      if (sha) broadcast({ type: 'checkpoints', projectId: project.id, checkpoints: await git.list(project.dir) });
    }
    broadcast({ type: 'chat', projectId: project.id, event: ev });
  });
}

app.post('/api/projects/:id/chat', wrap(async (req, res) => {
  const project = need(req);
  const message = String(req.body.message || '').trim();
  const images = Array.isArray(req.body.images) ? req.body.images.slice(0, 6) : [];
  if (!message && !images.length) throw new Error('Empty message');
  if (claude.isRunning(project.id)) throw new Error('Claude is still working. Wait, or press Stop.');

  const saved = images.map((img) => projects.saveUpload(project, img)).filter(Boolean);
  let prompt = message;
  if (saved.length) prompt += `\n\nAttached image(s), open them with the Read tool: ${saved.join(', ')}`;
  if (project.note) {
    prompt = `[Note from MobyCode: ${project.note} Re-read files before editing them.]\n\n${prompt}`;
    project.note = null;
    projects.save(project);
  }
  projects.appendHistory(project.id, { role: 'user', text: message, images: saved });
  broadcast({ type: 'chat', projectId: project.id, event: { kind: 'user', text: message, images: saved } });
  startTurn(project, prompt, message.split('\n')[0].slice(0, 80) || 'Image request');
  res.json({ ok: true });
}));

app.post('/api/projects/:id/stop', wrap(async (req, res) => {
  res.json({ stopped: claude.stop(need(req).id) });
}));

app.get('/api/projects/:id/upload/:file', wrap(async (req, res) => {
  const p = need(req);
  const file = path.basename(req.params.file);
  res.sendFile(path.join(p.dir, '.mobycode', 'uploads', file));
}));

// ---------- Checkpoints ----------
app.post('/api/projects/:id/restore', wrap(async (req, res) => {
  const p = need(req);
  if (claude.isRunning(p.id)) throw new Error('Wait for Claude to finish first.');
  const list = await git.list(p.dir, 500);
  const target = list.find((c) => c.sha === req.body.sha);
  if (!target) throw new Error('Checkpoint not found');
  const changed = await git.restore(p.dir, target.sha, target.message);
  p.note = `The user restored the project to the checkpoint "${target.message}". Files may differ from what you remember.`;
  projects.save(p);
  projects.appendHistory(p.id, { role: 'system', text: `Restored to checkpoint: ${target.message}` });
  if (p.type === 'expo' && changed.some((f) => f === 'package.json' || f === 'package-lock.json')) {
    await runTool('npm', ['install', '--no-audit', '--no-fund'], { cwd: p.dir });
  }
  res.json({ ok: true, checkpoints: await git.list(p.dir) });
}));

// ---------- Preview ----------
app.post('/api/projects/:id/preview/start', wrap(async (req, res) => {
  const p = need(req);
  const tunnel = settings().tunnel;
  // Tunnel mode needs @expo/ngrok, and Expo can't ask to install it without a terminal.
  if (tunnel && p.type === 'expo' && !fs.existsSync(path.join(p.dir, 'node_modules', '@expo', 'ngrok'))) {
    broadcast({ type: 'preview', projectId: p.id, status: 'starting', line: 'Installing @expo/ngrok for tunnel mode…' });
    await runTool('npm', ['install', '--save-dev', '--no-audit', '--no-fund', '@expo/ngrok'], { cwd: p.dir });
  }
  res.json(await preview.start(p, { tunnel }));
}));
app.post('/api/preview/stop', (req, res) => { preview.stop(); res.json({ ok: true }); });
app.get('/api/qr', wrap(async (req, res) => {
  const text = String(req.query.text || '');
  if (!/^exps?:\/\//.test(text)) throw new Error('Only Expo links');
  res.type('image/svg+xml').send(await QRCode.toString(text, { type: 'svg', margin: 1 }));
}));

// ---------- App settings & publishing ----------
app.get('/api/projects/:id/appconfig', wrap(async (req, res) => {
  const p = need(req);
  if (p.type !== 'expo') return res.json({});
  const cfg = readJson(path.join(p.dir, 'app.json'), { expo: {} }).expo;
  res.json({ name: cfg.name, bundleId: (cfg.ios || {}).bundleIdentifier, version: cfg.version,
    hasEas: fs.existsSync(path.join(p.dir, 'eas.json')) });
}));

app.post('/api/projects/:id/appconfig', wrap(async (req, res) => {
  const p = need(req);
  if (p.type !== 'expo') throw new Error('Only for Expo projects');
  const file = path.join(p.dir, 'app.json');
  const json = readJson(file, { expo: {} });
  const { name, bundleId, version } = req.body;
  if (name) json.expo.name = String(name).slice(0, 60);
  if (bundleId) {
    if (!/^[A-Za-z][A-Za-z0-9-]*(\.[A-Za-z0-9-]+)+$/.test(bundleId)) throw new Error('Bundle ID looks like com.yourname.appname');
    json.expo.ios = { ...(json.expo.ios || {}), bundleIdentifier: bundleId };
  }
  if (version) {
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Version looks like 1.0.0');
    json.expo.version = version;
  }
  writeJson(file, json);
  await git.commitAll(p.dir, 'Updated app settings');
  res.json({ ok: true });
}));

const PUBLISH_COMMANDS = {
  login: 'npx eas-cli@latest login',
  build: 'npx eas-cli@latest build --platform ios --profile production --auto-submit',
  submit: 'npx eas-cli@latest submit --platform ios --latest',
  update: 'npx eas-cli@latest update --auto',
};

function ensureEasJson(dir) {
  const file = path.join(dir, 'eas.json');
  if (fs.existsSync(file)) return;
  writeJson(file, {
    cli: { appVersionSource: 'remote' },
    build: {
      development: { developmentClient: true, distribution: 'internal' },
      preview: { distribution: 'internal' },
      production: { autoIncrement: true },
    },
    submit: { production: {} },
  });
}

app.post('/api/projects/:id/publish', wrap(async (req, res) => {
  const p = need(req);
  const cmd = PUBLISH_COMMANDS[req.body.action];
  if (!cmd || p.type !== 'expo') throw new Error('Unknown action');
  ensureEasJson(p.dir);
  await git.commitAll(p.dir, 'Prepared for publishing');
  // EAS asks for logins and Apple credentials, so it needs a real terminal window.
  if (IS_WIN) {
    spawn('cmd.exe', ['/c', `start "MobyCode - ${req.body.action}" cmd /k ${cmd}`],
      { cwd: p.dir, windowsVerbatimArguments: true, detached: true, stdio: 'ignore' }).unref();
    return res.json({ opened: true, command: cmd, dir: p.dir });
  }
  if (process.platform === 'darwin') {
    const script = `tell application "Terminal" to do script "cd '${p.dir.replace(/'/g, '')}' && ${cmd}"`;
    spawn('osascript', ['-e', script], { detached: true, stdio: 'ignore' }).unref();
    return res.json({ opened: true, command: cmd, dir: p.dir });
  }
  res.json({ opened: false, command: cmd, dir: p.dir });
}));

app.post('/api/projects/:id/open-folder', wrap(async (req, res) => {
  const p = need(req);
  const opener = IS_WIN ? 'explorer' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  spawn(opener, [p.dir], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
  res.json({ ok: true, dir: p.dir });
}));

// ---------- Start ----------
server.listen(PORT, '127.0.0.1', () => {
  console.log(`\n  MobyCode v${require('./package.json').version} is running →  http://localhost:${PORT}\n  Program folder:  ${__dirname}\n  Projects folder: ${HOME}\n`);
  if (IS_WIN && !process.env.MOBYCODE_NO_BROWSER) {
    spawn('cmd.exe', ['/c', 'start', '', `http://localhost:${PORT}`], { detached: true, stdio: 'ignore' }).unref();
  }
});

// A second copy (e.g. start.bat double-clicked twice): just open the one already running.
function onListenError(err) {
  if (err.code !== 'EADDRINUSE') throw err;
  if (onListenError.done) return;
  onListenError.done = true;
  console.log(`\n  MobyCode is already running. Opening it in your browser: http://localhost:${PORT}`);
  console.log('  (To restart it, close the other MobyCode window first.)\n');
  if (IS_WIN) spawn('cmd.exe', ['/c', 'start', '', `http://localhost:${PORT}`], { detached: true, stdio: 'ignore' }).unref();
  setTimeout(() => process.exit(0), 500);
}
server.on('error', onListenError);
wss.on('error', onListenError);

// Stop Expo with MobyCode, including when its window is closed (SIGHUP on Windows).
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(sig, () => { preview.stop(); process.exit(0); });
process.on('exit', () => preview.stop());
