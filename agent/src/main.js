const path = require('path');
const fs = require('fs');
const os = require('os');
const {
  app, BrowserWindow, ipcMain, desktopCapturer, screen, dialog, Tray, Menu, nativeImage, safeStorage
} = require('electron');
const input = require('./input');

if (!app.requestSingleInstanceLock()) app.quit();

const CONFIG_FILE = () => path.join(app.getPath('userData'), 'config.json');
const ICON = path.join(__dirname, '..', 'assets', 'icon.png');
const PRELOAD = path.join(__dirname, 'preload.js');

let config = null;
let mainWin = null;
let engineWin = null;
let bannerWin = null;
let tray = null;
let quitting = false;
let sessionActive = false;
let lastStatus = { online: false };

// ---------- Configuración local (el token se cifra con DPAPI en Windows) ----------
function loadConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_FILE(), 'utf8'));
    const tokenBuf = Buffer.from(raw.tokenEnc, 'base64');
    raw.agentToken = raw.encrypted ? safeStorage.decryptString(tokenBuf) : tokenBuf.toString('utf8');
    return raw;
  } catch {
    return null;
  }
}
function saveConfig(c) {
  const encrypted = safeStorage.isEncryptionAvailable();
  const tokenEnc = (encrypted ? safeStorage.encryptString(c.agentToken) : Buffer.from(c.agentToken)).toString('base64');
  const { agentToken, ...rest } = c;
  fs.writeFileSync(CONFIG_FILE(), JSON.stringify({ ...rest, tokenEnc, encrypted }, null, 2), { mode: 0o600 });
}
function clearConfig() {
  try { fs.unlinkSync(CONFIG_FILE()); } catch { /* no existía */ }
  config = null;
}

// ---------- Ventanas ----------
function webPrefs(extra = {}) {
  return { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: true, ...extra };
}

function showMain() {
  if (mainWin) { mainWin.show(); mainWin.focus(); return; }
  mainWin = new BrowserWindow({
    width: 440, height: 560, resizable: false, title: 'Acceso Remoto Agente', icon: ICON,
    autoHideMenuBar: true, webPreferences: webPrefs()
  });
  mainWin.loadFile(path.join(__dirname, 'renderer', 'main.html'));
  mainWin.webContents.on('did-finish-load', () => mainWin.webContents.send('status', lastStatus));
  mainWin.on('close', (e) => { if (!quitting && config) { e.preventDefault(); mainWin.hide(); } });
  mainWin.on('closed', () => { mainWin = null; });
}

function startEngine() {
  stopEngine();
  engineWin = new BrowserWindow({ show: false, webPreferences: webPrefs({ backgroundThrottling: false }) });
  engineWin.loadFile(path.join(__dirname, 'renderer', 'engine.html'));
  engineWin.on('closed', () => { engineWin = null; });
}
function stopEngine() {
  if (engineWin) { engineWin.destroy(); engineWin = null; }
  setSession({ active: false });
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
      width: 380, height: 64, x: area.x + area.width - 396, y: area.y + 16,
      frame: false, resizable: false, alwaysOnTop: true, skipTaskbar: true, movable: true,
      webPreferences: webPrefs()
    });
    bannerWin.setAlwaysOnTop(true, 'screen-saver');
    bannerWin.loadFile(path.join(__dirname, 'renderer', 'banner.html'), { query: { from: from || '' } });
    bannerWin.on('closed', () => { bannerWin = null; });
  }
}

function setupTray() {
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
  tray.setToolTip('Acceso Remoto Agente');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Abrir', click: showMain },
    { type: 'separator' },
    { label: 'Salir (deja de aceptar conexiones)', click: () => { quitting = true; app.quit(); } }
  ]));
  tray.on('click', showMain);
}

// ---------- IPC ----------
const fromEngine = (e) => engineWin && e.sender === engineWin.webContents;

ipcMain.handle('get-config', () => (config ? {
  serverUrl: config.serverUrl, deviceId: config.deviceId, deviceCode: config.deviceCode,
  name: config.name, companyName: config.companyName,
  // El token solo se entrega al motor de conexión.
  agentToken: undefined
} : null));
ipcMain.handle('get-engine-secret', (e) => (fromEngine(e) && config ? config.agentToken : null));

ipcMain.handle('enroll', async (_e, data) => {
  const serverUrl = String(data.serverUrl || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s/]+/.test(serverUrl)) return { error: 'La dirección del servidor debe empezar con http:// o https://' };
  try {
    const r = await fetch(serverUrl + '/api/agent/enroll', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: data.code, name: data.name, accessKey: data.accessKey, os: `${os.type()} ${os.release()}` })
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) return { error: body.error || `El servidor respondió ${r.status}` };
    config = { serverUrl, deviceId: body.deviceId, deviceCode: body.deviceCode, agentToken: body.agentToken,
      companyName: body.companyName, name: data.name };
    saveConfig(config);
    app.setLoginItemSettings({ openAtLogin: true, args: ['--hidden'] });
    startEngine();
    return { ok: true };
  } catch (err) {
    return { error: 'No se pudo contactar al servidor: ' + err.message };
  }
});

ipcMain.handle('change-key', async (_e, accessKey) => {
  if (!config) return { error: 'El equipo no está vinculado.' };
  try {
    const r = await fetch(config.serverUrl + '/api/agent/access-key', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId: config.deviceId, agentToken: config.agentToken, accessKey })
    });
    const body = await r.json().catch(() => ({}));
    return r.ok ? { ok: true } : { error: body.error || 'No se pudo cambiar la clave.' };
  } catch (err) { return { error: err.message }; }
});

ipcMain.handle('unlink', async () => {
  const { response } = await dialog.showMessageBox(mainWin, {
    type: 'warning', buttons: ['Desvincular', 'Cancelar'], defaultId: 1, cancelId: 1,
    message: '¿Desvincular este equipo?', detail: 'Dejará de aceptar conexiones hasta que lo vuelvas a instalar con un código nuevo.'
  });
  if (response !== 0) return { ok: false };
  stopEngine();
  clearConfig();
  app.setLoginItemSettings({ openAtLogin: false });
  lastStatus = { online: false };
  return { ok: true };
});

ipcMain.handle('get-screen-source', async (e) => {
  if (!fromEngine(e)) return null;
  const primary = screen.getPrimaryDisplay();
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
  const src = sources.find((s) => String(s.display_id) === String(primary.id)) || sources[0];
  return src ? { id: src.id, width: Math.round(primary.size.width * primary.scaleFactor), height: Math.round(primary.size.height * primary.scaleFactor) } : null;
});

ipcMain.handle('approve', async (e, from) => {
  if (!fromEngine(e)) return false;
  const ask = dialog.showMessageBox({
    type: 'question', buttons: ['Aceptar', 'Rechazar'], defaultId: 1, cancelId: 1, noLink: true,
    title: 'Solicitud de acceso remoto',
    message: `${from} quiere controlar este equipo.`,
    detail: 'Si no esperabas esta conexión, pulsa Rechazar. Se rechaza sola en 30 segundos.'
  }).then((r) => r.response === 0);
  const timeout = new Promise((res) => setTimeout(() => res(false), 30000));
  return Promise.race([ask, timeout]);
});

ipcMain.on('session-state', (e, state) => { if (fromEngine(e)) setSession(state || {}); });
ipcMain.on('input', (e, msg) => {
  if (fromEngine(e) && sessionActive && msg && typeof msg.k === 'string') input.enqueue(msg);
});
ipcMain.on('status', (e, s) => {
  if (!fromEngine(e)) return;
  lastStatus = s;
  tray?.setToolTip(s.online ? `Acceso Remoto · En línea · ID ${s.deviceCode}` : 'Acceso Remoto · Sin conexión');
  mainWin?.webContents.send('status', s);
});
ipcMain.on('revoked', (e, reason) => {
  if (!fromEngine(e)) return;
  stopEngine();
  clearConfig();
  lastStatus = { online: false, revoked: reason };
  showMain();
  mainWin?.webContents.reload();
});
ipcMain.on('end-session-request', () => engineWin?.webContents.send('end-session'));

// ---------- Ciclo de vida ----------
app.on('second-instance', showMain);
// Con este listener la app sigue viva en la bandeja aunque no haya ventanas abiertas.
app.on('window-all-closed', () => {});
app.on('before-quit', () => { quitting = true; input.releaseAll(); });

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  setupTray();
  config = loadConfig();
  if (config) startEngine();
  const startHidden = process.argv.includes('--hidden') && config;
  if (!startHidden) showMain();
});
