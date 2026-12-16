const { contextBridge, ipcRenderer } = require('electron');

// Puente seguro entre las ventanas del agente y el proceso principal.
contextBridge.exposeInMainWorld('agent', {
  // Configuración y enrolamiento
  getConfig: () => ipcRenderer.invoke('get-config'),
  enroll: (data) => ipcRenderer.invoke('enroll', data),
  changeKey: (accessKey) => ipcRenderer.invoke('change-key', accessKey),
  unlink: () => ipcRenderer.invoke('unlink'),
  // Motor de conexión (ventana oculta)
  getEngineSecret: () => ipcRenderer.invoke('get-engine-secret'),
  getScreenSource: () => ipcRenderer.invoke('get-screen-source'),
  approve: (from) => ipcRenderer.invoke('approve', from),
  sessionState: (state) => ipcRenderer.send('session-state', state),
  input: (msg) => ipcRenderer.send('input', msg),
  status: (s) => ipcRenderer.send('status', s),
  revoked: (reason) => ipcRenderer.send('revoked', reason),
  onEndSession: (cb) => ipcRenderer.on('end-session', () => cb()),
  // Ventanas visibles
  onStatus: (cb) => ipcRenderer.on('status', (_e, s) => cb(s)),
  endSession: () => ipcRenderer.send('end-session-request')
});
