// Runs one chat turn through the Claude Code CLI (your own Pro/Max login) and
// turns its stream-json output into simple UI events.
const readline = require('readline');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn, spawnSync } = require('child_process');
const { IS_WIN, killTree, readJson } = require('./util');

const running = new Map(); // projectId -> child process

const LOGIN_HINT = '\n\nYour Claude Code login has expired or is missing. Open PowerShell, run `claude`, '
  + 'type /login, sign in, then type /exit and send your message again.';
const withHint = (text) => (/oauth|authenticat|log ?in|unauthori[sz]ed|401/i.test(text) ? text + LOGIN_HINT : text);

// Finds a way to start Claude Code *without* a shell, so arguments such as
// "Bash(npx tsc:*)" reach it intact. On Windows, `claude` is either a native
// claude.exe or an npm .cmd shim that points at a .js file or an .exe.
let resolved = null;
function resolveClaude() {
  if (resolved) return resolved;
  if (process.env.MOBYCODE_CLAUDE) return (resolved = { cmd: process.env.MOBYCODE_CLAUDE, pre: [] });
  if (!IS_WIN) return (resolved = { cmd: 'claude', pre: [] });
  const found = (spawnSync('where', ['claude'], { encoding: 'utf8', windowsHide: true }).stdout || '')
    .split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const nativeDefault = path.join(os.homedir(), '.local', 'bin', 'claude.exe');
  if (fs.existsSync(nativeDefault)) found.push(nativeDefault);
  const exe = found.find((f) => /\.exe$/i.test(f));
  if (exe) return (resolved = { cmd: exe, pre: [] });
  for (const shim of found.filter((f) => /\.cmd$/i.test(f))) {
    const text = fs.readFileSync(shim, 'utf8');
    const m = /"%~?dp0%?\\([^"]+\.(?:js|exe))"/i.exec(text);
    if (!m) continue;
    const target = path.join(path.dirname(shim), m[1]);
    if (!fs.existsSync(target)) continue;
    return (resolved = /\.js$/i.test(target) ? { cmd: process.execPath, pre: [target] } : { cmd: target, pre: [] });
  }
  // Last resort: go through cmd.exe and quote every argument ourselves.
  return (resolved = { cmd: 'claude', pre: [], shell: true });
}

function startClaude(args, opts) {
  const r = resolveClaude();
  const all = [...r.pre, ...args];
  return spawn(r.cmd, r.shell ? all.map((a) => (/[\s()*&|<>^]/.test(a) ? `"${a}"` : a)) : all, {
    ...opts, shell: !!r.shell, windowsHide: true,
  });
}

// Permission rules come from the project's .claude/settings.json and are passed
// as flags, because Claude Code ignores a folder's own rules until that folder is trusted.
function permissionArgs(cwd) {
  const perms = (readJson(path.join(cwd, '.claude', 'settings.json'), {}) || {}).permissions || {};
  const ok = (r) => typeof r === 'string' && /^[\w.:*() \-/]+$/.test(r);
  const args = ['--permission-mode', 'acceptEdits'];
  const allow = (perms.allow || []).filter(ok);
  const deny = (perms.deny || []).filter(ok);
  if (allow.length) args.push('--allowedTools', ...allow);
  if (deny.length) args.push('--disallowedTools', ...deny);
  return args;
}

// Short, human description of a tool call for the chat transcript.
function describeTool(name, input = {}, cwd) {
  const rel = (p) => (p ? path.relative(cwd, p) || p : '');
  switch (name) {
    case 'Write': return `Created ${rel(input.file_path)}`;
    case 'Edit': case 'MultiEdit': return `Edited ${rel(input.file_path)}`;
    case 'Read': return `Read ${rel(input.file_path)}`;
    case 'Bash': return `Ran \`${String(input.command || '').slice(0, 120)}\``;
    case 'Glob': case 'Grep': return `Searched for ${input.pattern || ''}`;
    case 'WebSearch': return `Searched the web: ${input.query || ''}`;
    case 'WebFetch': return `Read ${input.url || 'a web page'}`;
    case 'TodoWrite': case 'TaskCreate': case 'TaskUpdate': return null;
    default: return `Used ${name}`;
  }
}

/**
 * Starts a turn. Calls `emit(event)` with:
 *   {kind:'session', sessionId} {kind:'delta', text} {kind:'text', text}
 *   {kind:'tool', text} {kind:'error', text} {kind:'done', ok, sessionId, cost}
 */
function run({ projectId, cwd, prompt, sessionId, settings }, emit) {
  if (running.has(projectId)) throw new Error('Claude is already working on this project.');

  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages'];
  if (sessionId) args.push('--resume', sessionId);
  if (settings.model && /^[a-z0-9.\-[\]]+$/i.test(settings.model)) args.push('--model', settings.model);
  if (settings.fullAuto) args.push('--dangerously-skip-permissions');
  else args.push(...permissionArgs(cwd));

  const child = startClaude(args, { cwd, detached: !IS_WIN });
  running.set(projectId, child);

  // The prompt goes in on stdin, so user text never passes through a shell.
  child.stdin.on('error', () => {});
  child.stdin.end(prompt);

  let newSession = sessionId;
  let gotResult = false;
  const streamed = new Set(); // API message ids whose text already arrived as deltas
  let stderr = '';

  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    let ev;
    try { ev = JSON.parse(line); } catch { return; }
    if (ev.session_id && ev.session_id !== newSession && ev.type === 'system' && ev.subtype === 'init') {
      newSession = ev.session_id;
      emit({ kind: 'session', sessionId: newSession });
    }
    if (ev.type === 'stream_event' && ev.parent_tool_use_id == null) {
      const d = ev.event && ev.event.delta;
      if (d && d.type === 'text_delta') {
        if (ev.api_message_id) streamed.add(ev.api_message_id);
        emit({ kind: 'delta', text: d.text });
      }
    } else if (ev.type === 'assistant' && ev.parent_tool_use_id == null) {
      const msg = ev.message || {};
      for (const block of msg.content || []) {
        // A failed login arrives as a fake assistant message; the 'result' error below reports it instead.
        if (block.type === 'text' && msg.model === '<synthetic>') continue;
        if (block.type === 'text' && block.text && !streamed.has(msg.id)) emit({ kind: 'text', text: block.text });
        if (block.type === 'text') emit({ kind: 'endText' });
        if (block.type === 'tool_use') {
          const text = describeTool(block.name, block.input, cwd);
          if (text) emit({ kind: 'tool', text });
        }
      }
    } else if (ev.type === 'result' || (ev.stop_reason && ev.total_cost_usd !== undefined)) {
      gotResult = true;
      const ok = !ev.is_error && (!ev.subtype || ev.subtype === 'success');
      if (!ok) emit({ kind: 'error', text: withHint(ev.result || `Claude stopped (${ev.subtype || 'error'}).`) });
      emit({ kind: 'done', ok, sessionId: ev.session_id || newSession, cost: ev.total_cost_usd });
    }
  });

  child.stderr.on('data', (b) => { stderr += b.toString(); });
  child.on('error', (err) => {
    running.delete(projectId);
    emit({ kind: 'error', text: `Could not start Claude Code (${err.message}). Is it installed and on your PATH?` });
    emit({ kind: 'done', ok: false, sessionId: newSession });
  });
  child.on('close', (code) => {
    running.delete(projectId);
    if (!gotResult) {
      emit({ kind: 'error', text: withHint(`Claude exited (code ${code}). ${stderr.trim().slice(-800)}`) });
      emit({ kind: 'done', ok: false, sessionId: newSession });
    }
  });
}

function stop(projectId) {
  const child = running.get(projectId);
  if (child) killTree(child);
  return !!child;
}

function isRunning(projectId) { return running.has(projectId); }

function version() {
  return new Promise((resolve) => {
    let out = '';
    let child;
    try { child = startClaude(['--version'], {}); } catch { return resolve(null); }
    child.stdout.on('data', (b) => { out += b; });
    child.on('error', () => resolve(null));
    child.on('close', (code) => resolve(code === 0 ? out.trim() : null));
  });
}

module.exports = { run, stop, isRunning, version };
