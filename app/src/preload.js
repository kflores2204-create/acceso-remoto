const { contextBridge, ipcRenderer } = require('electron');

// Puente seguro entre las ventanas y el proceso principal.
contextBridge.exposeInMainWorld('app', {
  // Cuenta y equipos
  state: () => ipcRenderer.invoke('app:state'),
  setServer: (url) => ipcRenderer.invoke('app:set-server', url),
  login: (email, password) => ipcRenderer.invoke('auth:login', { email, password }),
  logout: () => ipcRenderer.invoke('auth:logout'),
  api: (method, path, body) => ipcRenderer.invoke('api:call', { method, path, body }),
  activateHost: (name, accessKey) => ipcRenderer.invoke('host:activate', { name, accessKey }),
  changeKey: (accessKey) => ipcRenderer.invoke('host:change-key', accessKey),
  removeHost: () => ipcRenderer.invoke('host:remove'),
  openConsole: () => ipcRenderer.invoke('open:console'),
  openReceived: () => ipcRenderer.invoke('open:received'),
  openSession: (deviceCode, accessKey) => ipcRenderer.invoke('session:open', { deviceCode, accessKey }),
  hostSendFiles: () => ipcRenderer.invoke('host:send-files'),
  endSession: () => ipcRenderer.send('session:end-request'),
  on: (channel, cb) => {
    if (['host-status', 'host-session', 'notice'].includes(channel)) ipcRenderer.on(channel, (_e, d) => cb(d));
  },
  // Ventana de control
  viewerParams: () => ipcRenderer.invoke('viewer:params'),
  setTitle: (t) => ipcRenderer.send('viewer:title', t),
  // Motor (equipo controlado)
  engine: {
    config: () => ipcRenderer.invoke('engine:config'),
    screenSource: () => ipcRenderer.invoke('engine:screen-source'),
    approve: (from) => ipcRenderer.invoke('engine:approve', from),
    session: (s) => ipcRenderer.send('engine:session', s),
    input: (m) => ipcRenderer.send('engine:input', m),
    status: (s) => ipcRenderer.send('engine:status', s),
    revoked: (r) => ipcRenderer.send('engine:revoked', r),
    readFile: (token, offset, length) => ipcRenderer.invoke('file:read', token, offset, length),
    onEndSession: (cb) => ipcRenderer.on('engine:end-session', () => cb()),
    onSendFile: (cb) => ipcRenderer.on('engine:send-file', (_e, f) => cb(f))
  },
  // Archivos recibidos y portapapeles (ambos lados)
  files: {
    begin: (meta) => ipcRenderer.invoke('file:begin', meta),
    chunk: (id, bytes) => ipcRenderer.invoke('file:chunk', id, bytes),
    end: (id) => ipcRenderer.invoke('file:end', id)
  },
  clip: {
    read: () => ipcRenderer.invoke('clip:read'),
    write: (t) => ipcRenderer.send('clip:write', t)
  }
});
