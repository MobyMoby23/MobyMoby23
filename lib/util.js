// Small cross-platform helpers shared by the server modules.
const { spawn, execFile } = require('child_process');
const os = require('os');
const path = require('path');
const fs = require('fs');

const IS_WIN = process.platform === 'win32';

// Where MobyCode keeps its projects and state. Override with MOBYCODE_HOME.
const HOME = process.env.MOBYCODE_HOME || path.join(os.homedir(), 'MobyCode');
const PROJECTS_DIR = path.join(HOME, 'projects');
const STATE_DIR = path.join(HOME, '.state');
fs.mkdirSync(PROJECTS_DIR, { recursive: true });
fs.mkdirSync(STATE_DIR, { recursive: true });

// On Windows, npm/npx/claude are often .cmd shims, which Node can only start
// through a shell. Every argument we pass through here is a fixed token with no
// spaces or user text, so running them through the shell is safe.
function spawnTool(cmd, args, opts = {}) {
  return spawn(cmd, args, {
    ...opts,
    shell: IS_WIN,
    windowsHide: true,
    env: { ...process.env, ...(opts.env || {}) },
  });
}

// Runs a tool to completion, streaming output lines to onLine. Resolves with
// { code, output }.
function runTool(cmd, args, { cwd, onLine, env } = {}) {
  return new Promise((resolve) => {
    let output = '';
    let child;
    try {
      child = spawnTool(cmd, args, { cwd, env });
    } catch (err) {
      resolve({ code: -1, output: String(err) });
      return;
    }
    const handle = (buf) => {
      const text = buf.toString();
      output += text;
      if (onLine) text.split(/\r?\n/).filter(Boolean).forEach(onLine);
    };
    child.stdout.on('data', handle);
    child.stderr.on('data', handle);
    child.on('error', (err) => resolve({ code: -1, output: output + String(err) }));
    child.on('close', (code) => resolve({ code, output }));
  });
}

// execFile without a shell: safe for arguments containing user text (git commit messages).
function execPlain(cmd, args, cwd) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, maxBuffer: 20 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ code: err ? err.code || 1 : 0, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

// Kill a process and everything it started (Metro, npm, claude subprocesses).
function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (IS_WIN) {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
  } else {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* not a group leader */ }
    try { child.kill('SIGTERM'); } catch { /* already gone */ }
  }
}

// The PC's Wi-Fi/Ethernet address, which the iPhone uses to reach Metro.
function lanAddress() {
  const candidates = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (/vEthernet|VirtualBox|VMware|WSL|docker|Hyper-V/i.test(name)) continue;
      candidates.push(a.address);
    }
  }
  return (
    candidates.find((a) => a.startsWith('192.168.')) ||
    candidates.find((a) => a.startsWith('10.')) ||
    candidates[0] ||
    '127.0.0.1'
  );
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJson(file, value) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

module.exports = {
  IS_WIN, HOME, PROJECTS_DIR, STATE_DIR,
  spawnTool, runTool, execPlain, killTree, lanAddress, readJson, writeJson,
};
