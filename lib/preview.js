// Runs the Expo dev server (Metro) for the open project. Metro serves the
// browser preview and Expo Go on the iPhone from the same port, and
// hot-reloads whenever Claude saves a file.
const net = require('net');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { IS_WIN, spawnTool, killTree, lanAddress } = require('./util');

const BASE_PORT = Number(process.env.MOBYCODE_EXPO_PORT || 8081);

// Leftover Expo processes (e.g. from a crashed run) can hold 8081, so use the first free port.
function portFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, '0.0.0.0');
  });
}
async function freePort() {
  for (let p = BASE_PORT; p < BASE_PORT + 20; p++) if (await portFree(p)) return p;
  return BASE_PORT;
}

let current = null; // { projectId, child, status, logs[], expUrl, webReady }
let listener = () => {};

function onChange(fn) { listener = fn; }

function snapshot() {
  if (!current) return { status: 'stopped' };
  return {
    projectId: current.projectId,
    status: current.status,
    webUrl: `http://localhost:${current.port}`,
    expUrl: current.expUrl || `exp://${lanAddress()}:${current.port}`,
    tunnel: current.tunnel,
  };
}

function pushLog(line) {
  if (!current) return;
  // Strip ANSI colours and the ASCII QR code Expo prints.
  const clean = line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  if (/^[\s█▀▄]+$/.test(clean)) return;
  current.logs.push(clean);
  if (current.logs.length > 400) current.logs.splice(0, current.logs.length - 400);
  const tunnelUrl = /(exp:\/\/[a-z0-9\-.]+\.exp\.direct[^\s]*)/i.exec(clean);
  if (tunnelUrl) current.expUrl = tunnelUrl[1];
  if (current.status === 'starting' && /Waiting on|Metro waiting|Web is waiting|Logs for your project|Logs will appear|Web Bundled|iOS Bundled/i.test(clean)) {
    current.status = 'running';
  }
  listener({ type: 'log', line: clean, ...snapshot() });
}

async function start(project, { tunnel = false } = {}) {
  if (current && current.projectId === project.id && current.child.exitCode === null && current.tunnel === tunnel) {
    return snapshot();
  }
  stop();
  if (project.type !== 'expo') return { status: 'unsupported' };

  const PORT = await freePort();
  if (PORT !== BASE_PORT) console.log(`[preview] Port ${BASE_PORT} is busy (an old Expo?), using ${PORT}.`);
  const args = ['expo', 'start', '--port', String(PORT)];
  if (tunnel) args.push('--tunnel');
  // No TTY means Expo runs non-interactively. Don't set CI=1: that turns off
  // file watching, and with it hot reload. The LAN address lets Expo Go find the PC.
  const env = { ...process.env, BROWSER: 'none', REACT_NATIVE_PACKAGER_HOSTNAME: lanAddress(), EXPO_NO_TELEMETRY: '1' };
  // Run the project's own Expo CLI with this Node directly. Going through npx and a
  // hidden cmd.exe failed silently on Windows.
  const cli = path.join(project.dir, 'node_modules', 'expo', 'bin', 'cli');
  const direct = fs.existsSync(cli);
  const child = direct
    ? spawn(process.execPath, [cli, ...args.slice(1)], {
      cwd: project.dir, env, windowsHide: true, detached: !IS_WIN, stdio: ['ignore', 'pipe', 'pipe'] })
    : spawnTool('npx', args, { cwd: project.dir, detached: !IS_WIN, env });
  current = { projectId: project.id, child, status: 'starting', logs: [], expUrl: null, tunnel, polls: 0, port: PORT };
  const mine = current;
  pushLog(`MobyCode: starting Expo on port ${PORT} (${direct ? 'node ' + path.relative(project.dir, cli) : 'npx expo'}, pid ${child.pid})…`);
  if (!direct) pushLog('MobyCode: node_modules/expo is missing. Ask Claude to run "npm install" in this project.');
  const handle = (b) => {
    if (current !== mine) return;
    b.toString().split(/\r?\n/).filter((l) => l.trim()).forEach(pushLog);
  };
  child.stdout.on('data', handle);
  child.stderr.on('data', handle);
  child.on('error', (err) => { if (current === mine) pushLog(`Failed to start Expo: ${err.message}`); });
  child.on('close', (code) => {
    if (current !== mine) return;
    mine.status = 'stopped';
    pushLog(`Expo dev server stopped (exit code ${code}).`);
  });

  // CI mode can stay quiet once it's ready, so also check the port.
  const poll = setInterval(async () => {
    if (current !== mine || mine.status !== 'starting') return clearInterval(poll);
    // Metro may listen on IPv4 or IPv6 only, depending on the machine, so try both.
    for (const host of ['127.0.0.1', '[::1]', 'localhost']) {
      try {
        const res = await fetch(`http://${host}:${PORT}/status`, { signal: AbortSignal.timeout(1000) });
        if (res.ok) { mine.status = 'running'; clearInterval(poll); listener({ type: 'status', ...snapshot() }); return; }
      } catch { /* not up yet */ }
    }
    if (++mine.polls === 60) pushLog('MobyCode: Expo still has not answered after 90 seconds. Read the lines above for errors, or click Reload in the Preview tab to try loading it anyway.');
  }, 1500);

  listener({ type: 'status', ...snapshot() });
  return snapshot();
}

function stop() {
  if (!current) return;
  const old = current;
  current = null;
  killTree(old.child);
  listener({ type: 'status', status: 'stopped' });
}

function logs(projectId) {
  return current && current.projectId === projectId ? current.logs.slice() : [];
}

module.exports = { start, stop, snapshot, logs, onChange };
