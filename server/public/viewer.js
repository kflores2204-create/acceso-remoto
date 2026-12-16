'use strict';
const $ = (id) => document.getElementById(id);
const token = localStorage.getItem('ar_token');
const deviceId = decodeURIComponent(location.hash.slice(1));
const video = $('screen');

let ws, pc, input, sessionId, iceServers = [];

function showMsg(title, text, askKey = false) {
  $('msgLayer').classList.remove('hidden');
  $('msgTitle').textContent = title;
  $('msgText').textContent = text;
  $('keyFields').classList.toggle('hidden', !askKey);
  if (askKey) setTimeout(() => $('accessKey').focus(), 50);
}
const setStatus = (t) => { $('status').textContent = t; };
const send = (m) => ws && ws.readyState === 1 && ws.send(JSON.stringify(m));

if (!token || !deviceId) {
  showMsg('Sin sesión', 'Abre esta ventana desde la consola.');
} else {
  openSocket();
}

function openSocket() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => {
    send({ t: 'viewer-hello', token });
    setInterval(() => send({ t: 'ping' }), 4 * 60 * 1000); // latido
  };
  ws.onclose = () => { if (sessionId) { cleanup(); showMsg('Conexión perdida', 'Se perdió la conexión con el servidor.'); } };
  ws.onmessage = async (ev) => {
    const m = JSON.parse(ev.data);
    switch (m.t) {
      case 'hello-ok':
        iceServers = m.iceServers;
        showMsg('Clave de acceso del equipo', 'Ingresa la clave que se configuró al instalar el agente.', true);
        break;
      case 'error':
        showMsg('No autorizado', m.message);
        break;
      case 'connect-error':
        showMsg('Clave de acceso del equipo', 'Ingresa la clave que se configuró al instalar el agente.', true);
        $('keyError').textContent = m.message;
        break;
      case 'session-pending':
        sessionId = m.sessionId;
        $('devName').textContent = m.deviceName;
        showMsg('Conectando…', m.requireApproval ? 'Esperando que alguien acepte la conexión en el equipo.' : 'Estableciendo conexión con el equipo.');
        break;
      case 'session-accepted':
        setStatus('Negociando video…');
        createPeer();
        break;
      case 'signal':
        await onSignal(m.data);
        break;
      case 'session-ended':
        cleanup();
        showMsg('Sesión terminada', m.reason === 'rejected' ? 'La conexión fue rechazada en el equipo.' : 'La sesión se cerró.');
        break;
    }
  };
}

$('keyForm').onsubmit = (e) => {
  e.preventDefault();
  $('keyError').textContent = '';
  send({ t: 'connect', deviceId, accessKey: $('accessKey').value });
  $('accessKey').value = '';
};

function createPeer() {
  pc = new RTCPeerConnection({ iceServers });
  pc.onicecandidate = (e) => { if (e.candidate) send({ t: 'signal', sessionId, data: { candidate: e.candidate } }); };
  pc.ontrack = (e) => {
    video.srcObject = e.streams[0] || new MediaStream([e.track]);
    $('msgLayer').classList.add('hidden');
    setStatus('Conectado');
    video.focus();
  };
  pc.ondatachannel = (e) => { input = e.channel; };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'failed') {
      showMsg('No se pudo conectar', 'La red no permite conexión directa. Se necesita configurar un servidor TURN.');
    }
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
    try { await pc.addIceCandidate(data.candidate); } catch { /* candidato tardío */ }
  }
}

function cleanup() {
  if (pc) { pc.close(); pc = null; }
  input = null;
  video.srcObject = null;
  sessionId = null;
  setStatus('');
}

$('endBtn').onclick = () => {
  if (sessionId) send({ t: 'end', sessionId });
  cleanup();
  window.close();
};
$('fullscreen').onclick = () => $('stage').requestFullscreen?.();
window.addEventListener('beforeunload', () => { if (sessionId) send({ t: 'end', sessionId }); });

// ---------- Envío de mouse y teclado ----------
const sendInput = (m) => { if (input && input.readyState === 'open') input.send(JSON.stringify(m)); };

// Convierte la posición del mouse a coordenadas 0..1 de la pantalla remota (respetando el letterbox).
function toRemote(e) {
  const r = video.getBoundingClientRect();
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return null;
  const scale = Math.min(r.width / vw, r.height / vh);
  const w = vw * scale, h = vh * scale;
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
video.addEventListener('mousedown', (e) => {
  video.focus();
  const p = toRemote(e);
  if (p) sendInput({ k: 'md', b: e.button, ...p });
  e.preventDefault();
});
video.addEventListener('mouseup', (e) => {
  const p = toRemote(e);
  sendInput({ k: 'mu', b: e.button, ...(p || {}) });
  e.preventDefault();
});
video.addEventListener('contextmenu', (e) => e.preventDefault());
video.addEventListener('wheel', (e) => {
  sendInput({ k: 'wh', dx: Math.sign(e.deltaX), dy: Math.sign(e.deltaY) });
  e.preventDefault();
}, { passive: false });

video.addEventListener('keydown', (e) => {
  if (!input) return;
  e.preventDefault();
  sendInput({ k: 'kd', code: e.code });
});
video.addEventListener('keyup', (e) => {
  if (!input) return;
  e.preventDefault();
  sendInput({ k: 'ku', code: e.code });
});
// Si se pierde el foco, suelta todas las teclas en el equipo remoto.
video.addEventListener('blur', () => sendInput({ k: 'release' }));
