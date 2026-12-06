// Checkpoints: every AI turn becomes a git commit inside the project folder.
const { execPlain } = require('./util');

const AUTHOR = ['-c', 'user.name=MobyCode', '-c', 'user.email=mobycode@localhost'];

async function init(dir) {
  await execPlain('git', ['init', '-q'], dir);
  return commitAll(dir, 'Project created');
}

// Commits every change; returns the new commit or null when nothing changed.
async function commitAll(dir, message) {
  await execPlain('git', ['add', '-A'], dir);
  const status = await execPlain('git', ['status', '--porcelain'], dir);
  if (!status.stdout.trim()) return null;
  const res = await execPlain('git', [...AUTHOR, 'commit', '-q', '-m', message.slice(0, 200)], dir);
  if (res.code !== 0) return null;
  const sha = await execPlain('git', ['rev-parse', 'HEAD'], dir);
  return sha.stdout.trim();
}

async function list(dir, limit = 100) {
  const res = await execPlain(
    'git', ['log', `-${limit}`, '--pretty=format:%H%x1f%s%x1f%cI%x1f%h'], dir);
  if (res.code !== 0) return [];
  return res.stdout.split('\n').filter(Boolean).map((line) => {
    const [sha, message, date, short] = line.split('\x1f');
    return { sha, short, message, date };
  });
}

// Returns the files that differ between HEAD and a checkpoint.
async function changedSince(dir, sha) {
  const res = await execPlain('git', ['diff', '--name-only', sha, 'HEAD'], dir);
  return res.stdout.split('\n').filter(Boolean);
}

// Puts the project back the way it was at `sha`, recorded as a new commit so
// that the restore itself can be undone.
async function restore(dir, sha, label) {
  if (!/^[0-9a-f]{7,40}$/i.test(sha)) throw new Error('Bad checkpoint id');
  const changed = await changedSince(dir, sha);
  await commitAll(dir, 'Unsaved changes before restore');
  const res = await execPlain('git', ['read-tree', '-u', '--reset', sha], dir);
  if (res.code !== 0) throw new Error(res.stderr || 'git read-tree failed');
  await commitAll(dir, `Restored: ${label}`);
  return changed;
}

async function available() {
  const res = await execPlain('git', ['--version']);
  return res.code === 0 ? res.stdout.trim() : null;
}

module.exports = { init, commitAll, list, restore, available };
