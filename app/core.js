// Iron Frontier — app de PC (miolo: pode ser atualizado pelo GitHub)
const { app, BrowserWindow, Menu, shell, session, ipcMain, Notification, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const https = require('https');
const http = require('http');

// ---------------- configuração ----------------
const APP_VERSION = '1.2.0';
const BASE = global.IF_BASE || __dirname;          // pasta do app instalado (ícone e jogo de fábrica)
const SHELL_DIR = global.IF_SHELL_DIR || __dirname; // pasta deste miolo (preload)
const REQ = global.IF_REQ || require;              // bibliotecas que vêm com o app
// Discord: ID do aplicativo criado em discord.com/developers (pode ser trocado em config.json)
const DISCORD_CLIENT_ID = '1579989639798980610';
// Atualização automática: endereço do version.json (pode ser trocado em config.json)
const UPDATE_URL = 'https://raw.githubusercontent.com/Ijs-X/iron-frontier/main/version.json';

// sem limitador de FPS e GPU dedicada
app.commandLine.appendSwitch('disable-frame-rate-limit');
app.commandLine.appendSwitch('disable-gpu-vsync');
app.commandLine.appendSwitch('force_high_performance_gpu');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.setAppUserModelId('com.italo.ironfrontier');
// protocolo das músicas da pasta (precisa ser registrado antes de o app ficar pronto)
require('electron').protocol.registerSchemesAsPrivileged([{ scheme: 'iffile', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true, corsEnabled: true } }]);

if (!app.requestSingleInstanceLock() && !process.env.IF_MULTI) { app.quit(); }

// ---------------- pastas ----------------
if (process.env.IF_UD) app.setPath('userData', process.env.IF_UD);
if (process.env.IF_PICS) app.setPath('pictures', process.env.IF_PICS);
const HOME = process.env.IF_HOME || path.join(app.getPath('documents'), 'Iron Frontier');
const DIRS = {
  home: HOME,
  backups: path.join(HOME, 'Backups'),
  music: path.join(HOME, 'Músicas'),
  photos: path.join(app.getPath('pictures'), 'Iron Frontier'),
  downloads: path.join(HOME, 'Downloads'),
  update: path.join(app.getPath('userData'), 'update')
};
const SAVE_FILE = path.join(HOME, 'save.json');
const CONFIG_FILE = path.join(HOME, 'config.json');
function ensureDirs() { Object.values(DIRS).forEach((d) => { try { fs.mkdirSync(d, { recursive: true }); } catch (_) {} }); }
function readJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return null; } }
function writeAtomic(f, text) { const tmp = f + '.tmp'; fs.writeFileSync(tmp, text); fs.renameSync(tmp, f); }
function config() {
  const c = readJson(CONFIG_FILE) || {};
  return { discordId: c.discordId || DISCORD_CLIENT_ID, updateUrl: c.updateUrl || UPDATE_URL, discord: c.discord !== false, notify: c.notify !== false };
}
function stamp() { const d = new Date(); const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}`; }

// ---------------- 1. save em arquivo + backups ----------------
let lastSaveText = null;
function makeBackup(reason) {
  try {
    if (!fs.existsSync(SAVE_FILE)) return null;
    const name = `save_${stamp()}${reason ? '_' + reason : ''}.json`;
    fs.copyFileSync(SAVE_FILE, path.join(DIRS.backups, name));
    // guarda os 20 mais recentes
    const all = fs.readdirSync(DIRS.backups).filter(f => /^save_.*\.json$/.test(f)).sort();
    all.slice(0, Math.max(0, all.length - 20)).forEach(f => { try { fs.unlinkSync(path.join(DIRS.backups, f)); } catch (_) {} });
    return name;
  } catch (e) { console.warn('backup', e); return null; }
}
ipcMain.on('save:load', (e) => { e.returnValue = readJson(SAVE_FILE); });
ipcMain.on('save:writeSync', (e, data) => { try { const t = JSON.stringify(data); if (t !== lastSaveText) { writeAtomic(SAVE_FILE, t); lastSaveText = t; } e.returnValue = true; } catch (err) { e.returnValue = false; } });
ipcMain.handle('save:write', (e, data) => { const t = JSON.stringify(data); if (t === lastSaveText) return true; writeAtomic(SAVE_FILE, t); lastSaveText = t; return true; });
ipcMain.handle('save:backup', () => makeBackup('manual'));
ipcMain.handle('save:listBackups', () => { try { return fs.readdirSync(DIRS.backups).filter(f => /^save_.*\.json$/.test(f)).sort().reverse().map(f => ({ name: f, size: fs.statSync(path.join(DIRS.backups, f)).size })); } catch (_) { return []; } });
ipcMain.handle('save:restore', (e, name) => {
  const f = path.join(DIRS.backups, path.basename(name));
  const data = readJson(f); if (!data) return false;
  makeBackup('antes-de-restaurar');
  writeAtomic(SAVE_FILE, JSON.stringify(data)); lastSaveText = null;
  return true;
});
ipcMain.handle('app:openFolder', (e, which) => { const d = DIRS[which] || HOME; fs.mkdirSync(d, { recursive: true }); return shell.openPath(d); });
ipcMain.handle('app:info', () => ({ version: APP_VERSION, shell: global.IF_SHELL_FROM || 'fábrica', dirs: DIRS, discord: Boolean(config().discordId), update: Boolean(config().updateUrl), gameVersion: currentGameVersion() }));

// ---------------- 2. pasta de músicas ----------------
const MUSIC_EXT = /\.(mp3|ogg|wav|m4a|aac|flac|opus|webm)$/i;
ipcMain.handle('music:list', () => {
  try {
    return fs.readdirSync(DIRS.music).filter(f => MUSIC_EXT.test(f)).sort((a, b) => a.localeCompare(b)).map((f) => ({ name: f.replace(MUSIC_EXT, ''), file: f, url: require('url').pathToFileURL(path.join(DIRS.music, f)).href }));
  } catch (_) { return []; }
});

// ---------------- 4. Discord ----------------
let rpc = null, rpcReady = false, rpcTried = 0, lastActivity = null;
function discordStart() {
  const c = config(); if (!c.discordId || !c.discord || rpc || Date.now() - rpcTried < 30000) return;
  rpcTried = Date.now();
  try {
    const DiscordRPC = REQ('discord-rpc');
    DiscordRPC.register(c.discordId);
    const client = new DiscordRPC.Client({ transport: 'ipc' });
    client.on('ready', () => { rpcReady = true; if (lastActivity) discordSet(lastActivity); });
    client.on('disconnected', () => { rpcReady = false; rpc = null; });
    client.login({ clientId: c.discordId }).catch(() => { rpc = null; rpcReady = false; });
    rpc = client;
  } catch (e) { rpc = null; }
}
function discordSet(a) {
  lastActivity = a;
  if (!rpc) { discordStart(); return; }
  if (!rpcReady) return;
  rpc.setActivity({
    details: String(a.details || 'No lobby').slice(0, 120), state: a.state ? String(a.state).slice(0, 120) : undefined,
    startTimestamp: a.start || undefined, largeImageKey: 'icone', largeImageText: 'Iron Frontier', instance: false,
    smallImageKey: a.small || undefined, smallImageText: a.smallText || undefined,
    partySize: a.party ? a.party[0] : undefined, partyMax: a.party ? a.party[1] : undefined
  }).catch(() => {});
}
ipcMain.on('discord:set', (e, a) => { try { discordSet(a); } catch (_) {} });

// ---------------- 7. notificações ----------------
ipcMain.on('notify', (e, n) => {
  try {
    if (!config().notify || !Notification.isSupported()) return;
    if (win && win.isFocused() && !win.isMinimized() && !n.always) return; // só avisa quando você não está olhando o jogo
    const note = new Notification({ title: n.title || 'Iron Frontier', body: n.body || '', icon: path.join(BASE, 'icon.png'), silent: false });
    note.on('click', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
    note.show();
    if (win && !win.isFocused()) win.flashFrame(true);
  } catch (_) {}
});

// ---------------- 5. atualização automática (só o jogo, ~8 MB) ----------------
const BUNDLED_GAME = path.join(BASE, 'game', 'index.html');
const BUNDLED_VERSION = (readJson(path.join(BASE, 'game', 'version.json')) || { version: '0' }).version;
function updatedGame() { const v = readJson(path.join(DIRS.update, 'version.json')); const f = path.join(DIRS.update, 'index.html'); return v && fs.existsSync(f) && cmpVer(v.version, BUNDLED_VERSION) > 0 ? { file: f, version: v.version } : null; }
function currentGameVersion() { const u = updatedGame(); return u ? u.version : BUNDLED_VERSION; }
function cmpVer(a, b) { const A = String(a).split(/[.\-]/).map(Number), B = String(b).split(/[.\-]/).map(Number); for (let i = 0; i < Math.max(A.length, B.length); i++) { const d = (A[i] || 0) - (B[i] || 0); if (d) return d > 0 ? 1 : -1; } return 0; }
function get(url, asBuffer, redirects = 0) {
  return new Promise((resolve, reject) => {
    (url.startsWith('http:') ? http : https).get(url, { headers: { 'User-Agent': 'IronFrontier/' + APP_VERSION, 'Cache-Control': 'no-cache' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects < 5) { res.resume(); resolve(get(new URL(res.headers.location, url).toString(), asBuffer, redirects + 1)); return; }
      if (res.statusCode !== 200) { res.resume(); reject(new Error('HTTP ' + res.statusCode)); return; }
      const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => { const b = Buffer.concat(chunks); resolve(asBuffer ? b : b.toString('utf8')); });
    }).on('error', reject).setTimeout(30000, function () { this.destroy(new Error('timeout')); });
  });
}
let updateState = { status: 'idle' };
async function checkUpdate() {
  const url = config().updateUrl; if (!url) { updateState = { status: 'off' }; return updateState; }
  try {
    updateState = { status: 'checking' };
    const v = JSON.parse(await get(url + (url.includes('?') ? '&' : '?') + 't=' + Date.now()));
    if (v && v.app) { const got = await updateShell(v, url).catch(() => false); if (got && cmpVer(v.version || '0', currentGameVersion()) <= 0) { updateState = { status: 'ready', version: currentGameVersion(), app: v.app.version, shellOnly: true }; if (win) win.webContents.send('update:ready', updateState); return updateState; } }
    if (!v || !v.version || cmpVer(v.version, currentGameVersion()) <= 0) { updateState = { status: 'latest', version: currentGameVersion() }; return updateState; }
    updateState = { status: 'downloading', version: v.version };
    const gameUrl = v.game || url.replace(/version\.json(\?.*)?$/, 'index.html');
    const html = await get(gameUrl + '?t=' + Date.now(), true);
    if (html.length < 100000 || !html.slice(0, 2000).toString('utf8').toLowerCase().includes('<!doctype html')) throw new Error('arquivo inválido');
    fs.mkdirSync(DIRS.update, { recursive: true });
    fs.writeFileSync(path.join(DIRS.update, 'index.html.tmp'), html);
    fs.renameSync(path.join(DIRS.update, 'index.html.tmp'), path.join(DIRS.update, 'index.html'));
    fs.writeFileSync(path.join(DIRS.update, 'version.json'), JSON.stringify({ version: v.version, notes: v.notes || '' }));
    await updateShell(v, url).catch(() => {});
    updateState = { status: 'ready', version: v.version, notes: v.notes || '' };
    if (win) win.webContents.send('update:ready', updateState);
  } catch (e) { updateState = { status: 'error', error: String(e.message || e) }; }
  return updateState;
}
ipcMain.handle('update:check', () => checkUpdate());
ipcMain.handle('update:state', () => updateState);
ipcMain.handle('update:apply', () => { makeBackup('antes-da-atualizacao'); if (shellPending) { app.relaunch(); app.exit(0); return true; } if (win) win.loadFile(gamePath()); return true; });
// ---------------- atualização do próprio app (miolo: core.js + preload.js) ----------------
const SHELL_UPD = path.join(app.getPath('userData'), 'shell');
async function updateShell(v, url) {
  const A = v && v.app; if (!A || !A.version || cmpVer(A.version, APP_VERSION) <= 0) return false;
  const have = readJson(path.join(SHELL_UPD, 'version.json'));
  if (have && cmpVer(have.version, A.version) >= 0) return true;
  const base = url.replace(/version\.json(\?.*)?$/, '');
  const core = (await get(A.core || base + 'app/core.js', true)).toString('utf8');
  const pre = (await get(A.preload || base + 'app/preload.js', true)).toString('utf8');
  if (!core.includes('Iron Frontier') || !core.includes('APP_VERSION') || !pre.includes('IFAPP')) throw new Error('arquivos do app inválidos');
  fs.mkdirSync(SHELL_UPD + '.tmp', { recursive: true });
  fs.writeFileSync(path.join(SHELL_UPD + '.tmp', 'core.js'), core);
  fs.writeFileSync(path.join(SHELL_UPD + '.tmp', 'preload.js'), pre);
  fs.writeFileSync(path.join(SHELL_UPD + '.tmp', 'version.json'), JSON.stringify({ version: A.version }));
  fs.rmSync(SHELL_UPD, { recursive: true, force: true });
  fs.renameSync(SHELL_UPD + '.tmp', SHELL_UPD);
  shellPending = A.version;
  return true;
}
let shellPending = null;
ipcMain.handle('update:relaunch', () => { makeBackup('antes-da-atualizacao'); app.relaunch(); app.exit(0); return true; });
function gamePath() { const u = updatedGame(); return u ? u.file : BUNDLED_GAME; }

// ---------------- 3. fotos e downloads direto na pasta ----------------
function setupDownloads() {
  session.defaultSession.on('will-download', (e, item) => {
    const name = item.getFilename() || ('arquivo_' + Date.now());
    const isImg = /\.(png|jpe?g|webp|gif)$/i.test(name);
    const dir = isImg ? DIRS.photos : DIRS.downloads;
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, name);
    item.setSavePath(dest);
    item.once('done', (ev, state) => { if (state === 'completed' && win) win.webContents.send('file:saved', { name, dir, isImg }); });
  });
}
ipcMain.handle('file:show', (e, info) => { try { shell.showItemInFolder(path.join(info.dir, info.name)); } catch (_) {} return true; });

// ---------------- print rápido (F12) ----------------
async function quickShot() {
  if (!win) return;
  try {
    const img = await win.webContents.capturePage();
    fs.mkdirSync(DIRS.photos, { recursive: true });
    const name = `print_${stamp().replace(/_/, '_')}_${String(Date.now() % 1000).padStart(3, '0')}.png`;
    fs.writeFileSync(path.join(DIRS.photos, name), img.toPNG());
    win.webContents.send('file:saved', { name, dir: DIRS.photos, isImg: true, quick: true });
  } catch (e) { console.warn('print', e); }
}
// ---------------- janela ----------------
let win = null;
function create() {
  win = new BrowserWindow({
    width: 1280, height: 720, minWidth: 800, minHeight: 450,
    title: 'Iron Frontier', icon: path.join(BASE, 'icon.png'),
    backgroundColor: '#1a0f08', show: false, autoHideMenuBar: true,
    webPreferences: { preload: path.join(SHELL_DIR, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false, spellcheck: false }
  });
  Menu.setApplicationMenu(null);
  win.once('ready-to-show', () => { if (!process.env.IF_NOMAX) win.maximize(); win.show(); });
  win.loadFile(gamePath());
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (/^https?:/.test(url)) { e.preventDefault(); shell.openExternal(url); } });
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11') { win.setFullScreen(!win.isFullScreen()); e.preventDefault(); }
    if (input.key === 'F12') { e.preventDefault(); quickShot(); }
    if (input.key === 'F5' || (input.control && input.key.toLowerCase() === 'r')) { win.webContents.reload(); e.preventDefault(); }
  });
  win.on('focus', () => win.flashFrame(false));
  win.on('closed', () => { win = null; });
}
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.whenReady().then(() => {
  ensureDirs();
  // músicas da pasta do jogador, servidas com segurança só de dentro da pasta
  const { protocol } = require('electron');
  protocol.registerFileProtocol('iffile', (req, cb) => {
    try {
      const u = new URL(req.url); const f = decodeURIComponent(u.pathname.replace(/^\/+/, ''));
      const base = u.host === 'music' ? DIRS.music : null;
      const full = base && path.join(base, path.basename(f));
      cb(full && fs.existsSync(full) ? { path: full } : { error: -6 });
    } catch (_) { cb({ error: -6 }); }
  });
  makeBackup('inicio');
  setupDownloads();
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(['fullscreen', 'pointerLock', 'clipboard-sanitized-write', 'clipboard-read', 'notifications', 'media'].includes(perm)));
  create();
  discordStart();
  setTimeout(() => checkUpdate(), 8000);
  setInterval(() => checkUpdate(), 60 * 60 * 1000);
  setInterval(() => makeBackup('auto'), 30 * 60 * 1000);
});
app.on('window-all-closed', () => { try { if (rpc) rpc.destroy(); } catch (_) {} app.quit(); });
