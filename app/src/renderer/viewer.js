'use strict';
// Ventana de control: ve y maneja un equipo remoto, envía y recibe archivos, comparte portapapeles.
const $ = (id) => document.getElementById(id);
const video = $('screen');
let P, ws, pc, sessionId, iceServers = [], features = {};
let ch = {}, sendFile = null, clip = null, heartbeat = null;

const send = (m) => ws && ws.readyState === 1 && ws.send(JSON.stringify(m));
const setStatus = (t) => { $('status').textContent = t; };
function showMsg(title, text) { $('msgLayer').classList.remove('hidden'); $('msgTitle').textContent = title; $('msgText').textContent = text; }

(async () => {
  P = await window.app.viewerParams();
  if (!P) return showMsg('Sin sesión', 'Abre la conexión desde la ventana principal.');
  const code = P.deviceCode.replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3');
  $('devName').textContent = code;
  window.app.setTitle(`Conectando a ${code}`);
  openSocket();
})();

function openSocket() {
  ws = new WebSocket(P.serverUrl.replace(/^http/, 'ws') + '/ws');
  ws.onopen = () => {
    send({ t: 'viewer-hello', token: P.token });
    heartbeat = setInterval(() => send({ t: 'ping' }), 4 * 60 * 1000);
  };
  ws.onerror = () => showMsg('Servidor no disponible', 'Si el servidor estaba en reposo, espera un minuto y vuelve a intentar.');
  ws.onclose = () => { clearInterval(heartbeat); if (sessionId) { cleanup(); showMsg('Conexión perdida', 'Se perdió la conexión con el servidor.'); } };
  ws.onmessage = async (ev) => {
    const m = JSON.parse(ev.data);
    switch (m.t) {
      case 'hello-ok':
        iceServers = m.iceServers;
        send({ t: 'connect', deviceCode: P.deviceCode, accessKey: P.accessKey });
        P.accessKey = null;
        showMsg('Conectando…', 'Verificando la clave de acceso.');
        break;
      case 'error':
      case 'connect-error':
        showMsg('No se pudo conectar', m.message);
        break;
      case 'session-pending':
        sessionId = m.sessionId;
        $('devName').textContent = m.deviceName;
        window.app.setTitle(`${m.deviceName} · Acceso Remoto`);
        showMsg('Conectando…', m.requireApproval ? 'Esperando que alguien acepte la conexión en el equipo.' : 'Estableciendo la conexión con el equipo.');
        break;
      case 'session-accepted':
        features = m.features || {};
        $('sendBtn').classList.toggle('hidden', !features.fileTransfer);
        setStatus('Negociando video…');
        createPeer();
        break;
      case 'signal':
        await onSignal(m.data);
        break;
      case 'session-ended':
        cleanup();
        showMsg('Sesión terminada', m.reason === 'rejected' ? 'La conexión fue rechazada en el equipo.'
          : m.reason === 'busy' ? 'El equipo ya tiene otra sesión activa.' : 'La sesión se cerró.');
        break;
    }
  };
}

function createPeer() {
  pc = new RTCPeerConnection({ iceServers });
  pc.onicecandidate = (e) => { if (e.candidate) send({ t: 'signal', sessionId, data: { candidate: e.candidate } }); };
  pc.ontrack = (e) => {
    video.srcObject = e.streams[0] || new MediaStream([e.track]);
    $('msgLayer').classList.add('hidden');
    setStatus('Conectado');
    video.focus();
  };
  pc.ondatachannel = (e) => {
    const c = e.channel;
    ch[c.label] = c;
    if (c.label === 'ctl') {
      const start = () => { if (features.clipboard) clip = Transfer.clipboardSync(c, () => window.app.clip.read(), (t) => window.app.clip.write(t)); };
      c.readyState === 'open' ? start() : (c.onopen = start);
      c.onmessage = (ev) => { let m; try { m = JSON.parse(ev.data); } catch { return; } clip?.onMessage(m); };
    }
    if (c.label === 'files') {
      sendFile = Transfer.createSender(c);
      Transfer.attachReceiver(c, window.app.files, progress, () => !!features.fileTransfer);
    }
  };
  pc.onconnectionstatechange = () => {
    if (pc?.connectionState === 'failed') showMsg('No se pudo conectar', 'La red no permite conexión directa. Se necesita un servidor TURN.');
  };
}

async function onSignal(data) {
  if (!pc) return;
  if (data.type === 'offer') {
    await pc.setRemoteDescription(data);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    send({ t: 'signal', sessionId, data: { type: answer.type, sdp: answer.sdp } });
  } else if (data.candidate) {
    try { await pc.addIceCandidate(data.candidate); } catch { /* tardío */ }
  }
}

function cleanup() {
  clip?.stop(); clip = null; sendFile = null;
  if (pc) { pc.close(); pc = null; }
  ch = {};
  video.srcObject = null;
  sessionId = null;
  setStatus('');
  $('sendBtn').classList.add('hidden');
}

// ---------- Barra ----------
$('endBtn').onclick = () => { if (sessionId) send({ t: 'end', sessionId }); cleanup(); window.close(); };
$('fullBtn').onclick = () => $('stage').requestFullscreen?.();
$('recvBtn').onclick = () => window.app.openReceived();
$('sendBtn').onclick = () => $('filePick').click();
$('filePick').onchange = (e) => { queueFiles(e.target.files); e.target.value = ''; };
window.addEventListener('beforeunload', () => { if (sessionId) send({ t: 'end', sessionId }); });

// Arrastrar archivos sobre la pantalla remota también los envía.
video.addEventListener('dragover', (e) => e.preventDefault());
video.addEventListener('drop', (e) => { e.preventDefault(); queueFiles(e.dataTransfer.files); });

function queueFiles(list) {
  if (!sendFile || !features.fileTransfer) return;
  for (const f of list) sendFile(Transfer.fromBrowserFile(f), progress);
}

// Indicadores de transferencia (envío y recepción).
const bars = new Map();
function progress(p) {
  const key = p.id || p.name;
  let el = bars.get(key);
  if (!el) {
    el = document.createElement('div');
    el.innerHTML = '<span></span><div class="bar"><i></i></div>';
    $('xfer').append(el);
    bars.set(key, el);
  }
  if (p.error) { el.firstChild.textContent = `${p.name}: ${p.error}`; setTimeout(() => el.remove(), 6000); return; }
  const pct = p.size ? Math.round((p.done / p.size) * 100) : 100;
  el.firstChild.textContent = `${p.name} · ${Transfer.fmtSize(p.done || 0)} / ${Transfer.fmtSize(p.size || 0)}`;
  el.querySelector('i').style.width = pct + '%';
  if (p.finished) { el.firstChild.textContent = `✓ ${p.name}`; setTimeout(() => { el.remove(); bars.delete(key); }, 4000); }
}

// ---------- Mouse y teclado ----------
const sendInput = (m) => { if (ch.input && ch.input.readyState === 'open') ch.input.send(JSON.stringify(m)); };

function toRemote(e) {
  const r = video.getBoundingClientRect();
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return null;
  const s = Math.min(r.width / vw, r.height / vh), w = vw * s, h = vh * s;
  const x = (e.clientX - r.left - (r.width - w) / 2) / w;
  const y = (e.clientY - r.top - (r.height - h) / 2) / h;
  if (x < 0 || y < 0 || x > 1 || y > 1) return null;
  return { x: +x.toFixed(5), y: +y.toFixed(5) };
}

let pendingMove = null;
video.addEventListener('mousemove', (e) => {
  const p = toRemote(e);
  if (!p) return;
  if (!pendingMove) requestAnimationFrame(() => { sendInput({ k: 'mm', ...pendingMove }); pendingMove = null; });
  pendingMove = p;
});
video.addEventListener('mousedown', (e) => { video.focus(); const p = toRemote(e); if (p) sendInput({ k: 'md', b: e.button, ...p }); e.preventDefault(); });
video.addEventListener('mouseup', (e) => { const p = toRemote(e); sendInput({ k: 'mu', b: e.button, ...(p || {}) }); e.preventDefault(); });
video.addEventListener('contextmenu', (e) => e.preventDefault());
video.addEventListener('wheel', (e) => { sendInput({ k: 'wh', dx: Math.sign(e.deltaX), dy: Math.sign(e.deltaY) }); e.preventDefault(); }, { passive: false });
video.addEventListener('keydown', (e) => { if (!ch.input) return; e.preventDefault(); sendInput({ k: 'kd', code: e.code }); });
video.addEventListener('keyup', (e) => { if (!ch.input) return; e.preventDefault(); sendInput({ k: 'ku', code: e.code }); });
video.addEventListener('blur', () => sendInput({ k: 'release' }));
