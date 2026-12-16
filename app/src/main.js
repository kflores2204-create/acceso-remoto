// Acceso Remoto — app de escritorio (controlar y ser controlado), estilo AnyDesk.
const path = require('path');
const fs = require('fs');
const os = require('os');
const {
  app, BrowserWindow, ipcMain, desktopCapturer, screen, dialog, Tray, Menu, nativeImage,
  safeStorage, clipboard, shell
} = require('electron');
const input = require('./input');

const DEFAULT_SERVER = 'https://acceso-remoto-e193.onrender.com';

if (!app.requestSingleInstanceLock()) app.quit();

const ICON = path.join(__dirname, '..', 'assets', 'icon.png');
const PRELOAD = path.join(__dirname, 'preload.js');
const R = (f) => path.join(__dirname, 'renderer', f);
const CONFIG_FILE = () => path.join(app.getPath('userData'), 'config.json');
const RECEIVED_DIR = () => path.join(app.getPath('downloads'), 'Acceso Remoto');

let cfg = { serverUrl: DEFAULT_SERVER, user: null, host: null };
let mainWin = null, engineWin = null, bannerWin = null, tray = null;
let quitting = false, sessionActive = false;
let hostStatus = { online: false };
const viewerParams = new Map(); // webContents.id -> parámetros de la sesión

// ---------- Configuración local (los secretos se cifran con DPAPI en Windows) ----------
const enc = (s) => (safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(s).toString('base64') : 'plain:' + Buffer.from(s).toString('base64'));
const dec = (s) => (s.startsWith('plain:') ? Buffer.from(s.slice(6), 'base64').toString() : safeStorage.decryptString(Buffer.from(s, 'base64')));

function loadConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_FILE(), 'utf8'));
    cfg.serverUrl = raw.serverUrl || DEFAULT_SERVER;
    if (raw.user) cfg.user = { email: raw.user.email, token: dec(raw.user.tokenEnc) };
    if (raw.host) cfg.host = { ...raw.host, agentToken: dec(raw.host.tokenEnc) };
  } catch { /* primera vez */ }
}
function saveConfig() {
  const out = { serverUrl: cfg.serverUrl };
  if (cfg.user) out.user = { email: cfg.user.email, tokenEnc: enc(cfg.user.token) };
  if (cfg.host) {
    const { agentToken, ...rest } = cfg.host;
    out.host = { ...rest, tokenEnc: enc(agentToken) };
  }
  fs.mkdirSync(path.dirname(CONFIG_FILE()), { recursive: true });
  fs.writeFileSync(CONFIG_FILE(), JSON.stringify(out, null, 2), { mode: 0o600 });
}

async function api(method, p, body, token = cfg.user?.token) {
  const r = await fetch(cfg.serverUrl + '/api' + p, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && token && p !== '/auth/login') { cfg.user = null; saveConfig(); }
  if (!r.ok) throw Object.assign(new Error(data.error || `Error ${r.status}`), { status: r.status, code: data.code });
  return data;
}
const wrap = (fn) => async (...a) => { try { return { ok: true, data: await fn(...a) } } catch (e) { return { ok: false, error: e.message, code: e.code, status: e.status }; } };

// ---------- Ventanas ----------
const prefs = (extra = {}) => ({ preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: true, ...extra });

function showMain() {
  if (mainWin) { mainWin.show(); mainWin.focus(); return; }
  mainWin = new BrowserWindow({
    width: 980, height: 680, minWidth: 820, minHeight: 560, title: 'Acceso Remoto', icon: ICON,
    autoHideMenuBar: true, backgroundColor: '#f5f6f8', webPreferences: prefs()
  });
  mainWin.loadFile(R('main.html'));
  mainWin.on('close', (e) => {
    // Si este equipo acepta conexiones, la app sigue en la bandeja como AnyDesk.
    if (!quitting && cfg.host) { e.preventDefault(); mainWin.hide(); }
  });
  mainWin.on('closed', () => { mainWin = null; });
}
const toMain = (ch, data) => mainWin && !mainWin.isDestroyed() && mainWin.webContents.send(ch, data);

function startEngine() {
  stopEngine();
  if (!cfg.host) return;
  engineWin = new BrowserWindow({ show: false, webPreferences: prefs({ backgroundThrottling: false }) });
  engineWin.loadFile(R('engine.html'));
  engineWin.on('closed', () => { engineWin = null; });
}
function stopEngine() {
  if (engineWin) { engineWin.destroy(); engineWin = null; }
  setSession({ active: false });
  hostStatus = { online: false };
  toMain('host-status', hostStatus);
}

function setSession({ active, from }) {
  sessionActive = !!active;
  if (!active) {
    input.releaseAll();
    if (bannerWin) { bannerWin.destroy(); bannerWin = null; }
    return;
  }
  input.resetSize();
  if (!bannerWin) {
    const area = screen.getPrimaryDisplay().workArea;
    bannerWin = new BrowserWindow({
      width: 420, height: 64, x: area.x + area.width - 436, y: area.y + 16, frame: false, resizable: false,
      alwaysOnTop: true, skipTaskbar: true, webPreferences: prefs()
    });
    bannerWin.setAlwaysOnTop(true, 'screen-saver');
    bannerWin.loadFile(R('banner.html'), { query: { from: from || '' } });
    bannerWin.on('closed', () => { bannerWin = null; });
  }
}

function openViewer(params) {
  const win = new BrowserWindow({
    width: 1280, height: 800, title: 'Conectando…', icon: ICON, autoHideMenuBar: true,
    backgroundColor: '#0b0e12', webPreferences: prefs()
  });
  viewerParams.set(win.webContents.id, params);
  win.on('closed', () => viewerParams.delete(win.webContents.id));
  win.loadFile(R('viewer.html'));
}

function setupTray() {
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
  tray.setToolTip('Acceso Remoto');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Abrir Acceso Remoto', click: showMain },
    { label: 'Abrir carpeta de archivos recibidos', click: () => { fs.mkdirSync(RECEIVED_DIR(), { recursive: true }); shell.openPath(RECEIVED_DIR()); } },
    { type: 'separator' },
    { label: 'Salir (deja de aceptar conexiones)', click: () => { quitting = true; app.quit(); } }
  ]));
  tray.on('click', showMain);
}

// ---------- IPC: cuenta y equipos ----------
const isEngine = (e) => engineWin && e.sender === engineWin.webContents;

ipcMain.handle('app:state', () => ({
  serverUrl: cfg.serverUrl,
  user: cfg.user ? { email: cfg.user.email } : null,
  host: cfg.host ? { deviceId: cfg.host.deviceId, deviceCode: cfg.host.deviceCode, name: cfg.host.name, companyName: cfg.host.companyName } : null,
  hostStatus,
  version: app.getVersion(),
  hostname: os.hostname()
}));

ipcMain.handle('app:set-server', wrap(async (_e, url) => {
  const u = String(url || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s/]+/.test(u)) throw new Error('La dirección debe empezar con https://');
  if (u !== cfg.serverUrl) { cfg.serverUrl = u; cfg.user = null; saveConfig(); }
  return true;
}));

ipcMain.handle('auth:login', wrap(async (_e, { email, password }) => {
  const r = await api('POST', '/auth/login', { email, password }, null);
  cfg.user = { email: String(email).trim().toLowerCase(), token: r.token };
  saveConfig();
  return { email: cfg.user.email };
}));

ipcMain.handle('auth:logout', () => { cfg.user = null; saveConfig(); return { ok: true }; });

// Llamadas a la API con la sesión del usuario (solo rutas de la cuenta).
const ALLOWED = [/^GET \/me$/, /^GET \/devices$/, /^PATCH \/devices\/[\w-]+$/, /^DELETE \/devices\/[\w-]+$/, /^GET \/sessions$/];
ipcMain.handle('api:call', wrap(async (_e, { method, path: p, body }) => {
  if (!ALLOWED.some((rx) => rx.test(`${method} ${p}`))) throw new Error('Ruta no permitida');
  return api(method, p, body);
}));

ipcMain.handle('host:activate', wrap(async (_e, { name, accessKey }) => {
  const r = await api('POST', '/devices/self-enroll', { name, accessKey, os: `${os.type()} ${os.release()}` });
  cfg.host = { deviceId: r.deviceId, deviceCode: r.deviceCode, agentToken: r.agentToken, companyName: r.companyName, name };
  saveConfig();
  app.setLoginItemSettings({ openAtLogin: true, args: ['--hidden'] });
  startEngine();
  return { deviceCode: r.deviceCode };
}));

ipcMain.handle('host:change-key', wrap(async (_e, accessKey) => {
  if (!cfg.host) throw new Error('Este equipo no está activado.');
  return api('POST', '/agent/access-key', { deviceId: cfg.host.deviceId, agentToken: cfg.host.agentToken, accessKey }, null);
}));

ipcMain.handle('host:remove', wrap(async () => {
  if (!cfg.host) return true;
  const { response } = await dialog.showMessageBox(mainWin, {
    type: 'warning', buttons: ['Quitar', 'Cancelar'], defaultId: 1, cancelId: 1,
    message: '¿Dejar de aceptar conexiones en este equipo?', detail: 'Se quitará de tu cuenta y liberará un cupo de tu plan.'
  });
  if (response !== 0) return false;
  try { await api('DELETE', `/devices/${cfg.host.deviceId}`); } catch (e) { if (e.status !== 404) throw e; }
  stopEngine();
  cfg.host = null;
  saveConfig();
  app.setLoginItemSettings({ openAtLogin: false });
  return true;
}));

ipcMain.handle('open:console', () => shell.openExternal(cfg.serverUrl));
ipcMain.handle('open:received', () => { fs.mkdirSync(RECEIVED_DIR(), { recursive: true }); return shell.openPath(RECEIVED_DIR()); });

// ---------- IPC: sesiones como técnico (ventana de control) ----------
ipcMain.handle('session:open', wrap(async (_e, { deviceCode, accessKey }) => {
  if (!cfg.user) throw new Error('Inicia sesión para conectarte a otros equipos.');
  const digits = String(deviceCode || '').replace(/\D/g, '');
  if (digits.length !== 9) throw new Error('El ID tiene 9 dígitos.');
  if (cfg.host && digits === cfg.host.deviceCode.replace(/\D/g, '')) throw new Error('Ese es el ID de este mismo equipo.');
  openViewer({ deviceCode: digits, accessKey: String(accessKey || '') });
  return true;
}));

// La ventana de control pide sus parámetros una sola vez (la clave no queda guardada).
ipcMain.handle('viewer:params', (e) => {
  const p = viewerParams.get(e.sender.id);
  if (!p || !cfg.user) return null;
  const out = { serverUrl: cfg.serverUrl, token: cfg.user.token, deviceCode: p.deviceCode, accessKey: p.accessKey };
  p.accessKey = null;
  return out;
});
ipcMain.on('viewer:title', (e, title) => BrowserWindow.fromWebContents(e.sender)?.setTitle(String(title).slice(0, 80)));

// ---------- IPC: motor (este equipo siendo controlado) ----------
ipcMain.handle('engine:config', (e) => (isEngine(e) && cfg.host ? {
  serverUrl: cfg.serverUrl, deviceId: cfg.host.deviceId, agentToken: cfg.host.agentToken,
  deviceCode: cfg.host.deviceCode, name: cfg.host.name
} : null));

ipcMain.handle('engine:screen-source', async (e) => {
  if (!isEngine(e)) return null;
  const primary = screen.getPrimaryDisplay();
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
  const src = sources.find((s) => String(s.display_id) === String(primary.id)) || sources[0];
  return src ? { id: src.id, width: Math.round(primary.size.width * primary.scaleFactor), height: Math.round(primary.size.height * primary.scaleFactor) } : null;
});

ipcMain.handle('engine:approve', async (e, from) => {
  if (!isEngine(e)) return false;
  const ask = dialog.showMessageBox({
    type: 'question', buttons: ['Aceptar', 'Rechazar'], defaultId: 1, cancelId: 1, noLink: true,
    title: 'Solicitud de acceso remoto', message: `${from} quiere controlar este equipo.`,
    detail: 'Si no esperabas esta conexión, pulsa Rechazar. Se rechaza sola en 30 segundos.'
  }).then((r) => r.response === 0);
  return Promise.race([ask, new Promise((r) => setTimeout(() => r(false), 30000))]);
});

ipcMain.on('engine:session', (e, s) => { if (isEngine(e)) { setSession(s || {}); toMain('host-session', s || {}); } });
ipcMain.on('engine:input', (e, m) => { if (isEngine(e) && sessionActive && m && typeof m.k === 'string') input.enqueue(m); });
ipcMain.on('engine:status', (e, s) => {
  if (!isEngine(e)) return;
  hostStatus = s;
  tray?.setToolTip(s.online ? `Acceso Remoto · ID ${cfg.host?.deviceCode}` : 'Acceso Remoto · Sin conexión');
  toMain('host-status', s);
});
ipcMain.on('engine:revoked', (e, reason) => {
  if (!isEngine(e)) return;
  stopEngine();
  cfg.host = null;
  saveConfig();
  showMain();
  toMain('notice', reason || 'Este equipo fue quitado de la cuenta.');
});
ipcMain.on('session:end-request', () => engineWin?.webContents.send('engine:end-session'));

// El usuario frente al equipo controlado envía archivos al técnico.
const outgoing = new Map(); // token -> { path, size }
ipcMain.handle('host:send-files', async () => {
  if (!engineWin || !sessionActive) return { ok: false, error: 'No hay una sesión activa.' };
  const r = await dialog.showOpenDialog(mainWin, { properties: ['openFile', 'multiSelections'], title: 'Enviar archivos al técnico' });
  if (r.canceled) return { ok: false };
  for (const p of r.filePaths) {
    const token = Math.random().toString(36).slice(2);
    const size = fs.statSync(p).size;
    outgoing.set(token, { path: p, size });
    engineWin.webContents.send('engine:send-file', { token, name: path.basename(p), size });
  }
  return { ok: true, count: r.filePaths.length };
});
ipcMain.handle('file:read', async (e, token, offset, length) => {
  const f = outgoing.get(token);
  if (!isEngine(e) || !f) return null;
  const fh = await fs.promises.open(f.path, 'r');
  try {
    const buf = Buffer.alloc(Math.min(length, 64 * 1024));
    const { bytesRead } = await fh.read(buf, 0, buf.length, offset);
    if (offset + bytesRead >= f.size) outgoing.delete(token);
    return buf.subarray(0, bytesRead);
  } finally { await fh.close(); }
});

// ---------- IPC: recepción de archivos (en ambos lados) y portapapeles ----------
const incoming = new Map(); // `${wcId}:${id}` -> { stream, path }
function uniquePath(dir, name) {
  const safe = name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '').slice(0, 150) || 'archivo';
  const ext = path.extname(safe), base = safe.slice(0, safe.length - ext.length);
  let p = path.join(dir, safe), i = 1;
  while (fs.existsSync(p)) p = path.join(dir, `${base} (${i++})${ext}`);
  return p;
}
const fromAllowed = (e) => isEngine(e) || viewerParams.has(e.sender.id);

ipcMain.handle('file:begin', (e, { id, name }) => {
  if (!fromAllowed(e)) return false;
  fs.mkdirSync(RECEIVED_DIR(), { recursive: true });
  const p = uniquePath(RECEIVED_DIR(), String(name));
  incoming.set(`${e.sender.id}:${id}`, { stream: fs.createWriteStream(p), path: p });
  return true;
});
ipcMain.handle('file:chunk', (e, id, bytes) => {
  const f = incoming.get(`${e.sender.id}:${id}`);
  if (!f) return false;
  return new Promise((res) => { if (f.stream.write(Buffer.from(bytes))) res(true); else f.stream.once('drain', () => res(true)); });
});
ipcMain.handle('file:end', (e, id) => {
  const key = `${e.sender.id}:${id}`;
  const f = incoming.get(key);
  if (!f) return null;
  incoming.delete(key);
  return new Promise((res) => f.stream.end(() => {
    toMain('notice', `Archivo recibido: ${path.basename(f.path)}`);
    res(path.basename(f.path));
  }));
});

ipcMain.handle('clip:read', (e) => (fromAllowed(e) ? clipboard.readText() : ''));
ipcMain.on('clip:write', (e, text) => { if (fromAllowed(e) && typeof text === 'string') clipboard.writeText(text); });

// ---------- Ciclo de vida ----------
app.on('second-instance', showMain);
app.on('window-all-closed', () => { if (!cfg.host) { quitting = true; app.quit(); } });
app.on('before-quit', () => { quitting = true; input.releaseAll(); });

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  loadConfig();
  setupTray();
  if (cfg.host) startEngine();
  if (!(process.argv.includes('--hidden') && cfg.host)) showMain();
});
