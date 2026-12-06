// Project registry, creation from templates, and per-project chat history.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { PROJECTS_DIR, STATE_DIR, runTool, readJson, writeJson } = require('./util');
const git = require('./git');

const REGISTRY = path.join(STATE_DIR, 'projects.json');
const CHATS = path.join(STATE_DIR, 'chats');
const TEMPLATES = path.join(__dirname, '..', 'templates');
fs.mkdirSync(CHATS, { recursive: true });

function all() {
  return readJson(REGISTRY, []);
}

function get(id) {
  return all().find((p) => p.id === id) || null;
}

function save(project) {
  const list = all().filter((p) => p.id !== project.id);
  list.unshift({ ...project, updatedAt: new Date().toISOString() });
  writeJson(REGISTRY, list);
  return project;
}

function remove(id) {
  writeJson(REGISTRY, all().filter((p) => p.id !== id));
}

function slugify(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'app';
}

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(from, to);
    else fs.copyFileSync(from, to);
  }
}

function replaceInFiles(dir, replacements) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) { replaceInFiles(p, replacements); continue; }
    let text = fs.readFileSync(p, 'utf8');
    for (const [from, to] of Object.entries(replacements)) text = text.split(from).join(to);
    fs.writeFileSync(p, text);
  }
}

// Creates a project. `log` receives progress lines for the UI.
async function create({ name, type }, log) {
  name = String(name || '').trim().slice(0, 60) || 'My App';
  type = type === 'swiftui' ? 'swiftui' : 'expo';
  const slug = slugify(name);
  let folder = slug;
  for (let i = 2; fs.existsSync(path.join(PROJECTS_DIR, folder)); i++) folder = `${slug}-${i}`;
  const dir = path.join(PROJECTS_DIR, folder);

  if (type === 'expo') {
    log(`Creating Expo app in ${dir} (this takes a minute or two)…`);
    const res = await runTool(
      'npx', ['--yes', 'create-expo-app@latest', folder, '--template', 'blank-typescript', '--no-install'],
      { cwd: PROJECTS_DIR, onLine: log });
    if (res.code !== 0 || !fs.existsSync(path.join(dir, 'package.json'))) {
      throw new Error('create-expo-app failed. Check your internet connection and the log above.');
    }
    log('Installing packages…');
    let r = await runTool('npm', ['install', '--no-audit', '--no-fund'], { cwd: dir, onLine: log });
    if (r.code !== 0) throw new Error('npm install failed.');
    log('Adding web preview support…');
    const webDeps = ['expo', 'install', 'react-dom', 'react-native-web', '@expo/metro-runtime',
      'react-native-safe-area-context'];
    r = await runTool('npx', webDeps, { cwd: dir, onLine: log });
    if (r.code !== 0) {
      // Expo's version API can be unreachable; offline mode uses the versions bundled with the SDK.
      log('Retrying in offline mode…');
      r = await runTool('npx', webDeps, { cwd: dir, onLine: log, env: { EXPO_OFFLINE: '1' } });
      if (r.code !== 0) throw new Error('Adding web support failed.');
    }
    // Keep the template's own Claude settings (e.g. the Expo plugin), adding our permissions.
    const tplSettings = readJson(path.join(dir, '.claude', 'settings.json'), {});
    copyDir(path.join(TEMPLATES, 'expo'), dir);
    const ours = readJson(path.join(dir, '.claude', 'settings.json'), {});
    writeJson(path.join(dir, '.claude', 'settings.json'), { ...tplSettings, ...ours });
    // Give the app its human-readable name.
    const appJsonPath = path.join(dir, 'app.json');
    const appJson = readJson(appJsonPath, { expo: {} });
    appJson.expo.name = name;
    appJson.expo.slug = folder;
    appJson.expo.ios = { ...(appJson.expo.ios || {}), bundleIdentifier: `com.mobycode.${folder.replace(/-/g, '')}` };
    writeJson(appJsonPath, appJson);
    fs.appendFileSync(path.join(dir, '.gitignore'), '\n# MobyCode\n.mobycode/\n');
  } else {
    log(`Creating SwiftUI project in ${dir}…`);
    copyDir(path.join(TEMPLATES, 'swiftui'), dir);
    fs.renameSync(path.join(dir, 'gitignore'), path.join(dir, '.gitignore'));
    const target = name.replace(/[^A-Za-z0-9]/g, '') || 'MyApp';
    replaceInFiles(dir, {
      __APP_NAME__: /^[A-Za-z]/.test(target) ? target : `App${target}`,
      __APP_SLUG__: folder.replace(/-/g, ''),
      __APP_DISPLAY__: name.replace(/["\\]/g, ''),
    });
  }

  log('Saving the first checkpoint…');
  await git.init(dir);
  const project = {
    id: crypto.randomUUID(),
    name, type, dir,
    sessionId: null,
    createdAt: new Date().toISOString(),
  };
  save(project);
  log('Ready!');
  return project;
}

// Chat history is what the UI shows. Claude keeps its own memory via its session.
function chatFile(id) { return path.join(CHATS, `${id}.json`); }
function history(id) { return readJson(chatFile(id), []); }
function appendHistory(id, entry) {
  const h = history(id);
  h.push({ ts: new Date().toISOString(), ...entry });
  writeJson(chatFile(id), h.slice(-500));
}

function saveUpload(project, upload) {
  const m = /^data:image\/(png|jpe?g|gif|webp);base64,(.+)$/.exec(upload.dataUrl || '');
  if (!m) return null;
  const folder = path.join(project.dir, '.mobycode', 'uploads');
  fs.mkdirSync(folder, { recursive: true });
  const file = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}.${m[1].replace('jpeg', 'jpg')}`;
  fs.writeFileSync(path.join(folder, file), Buffer.from(m[2], 'base64'));
  return `.mobycode/uploads/${file}`;
}

module.exports = { all, get, save, remove, create, history, appendHistory, saveUpload };
