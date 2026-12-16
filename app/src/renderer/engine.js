'use strict';
// Motor del equipo controlado: conexión con el servidor y sesión WebRTC (pantalla, control, archivos, portapapeles).
const E = window.app.engine;
const HEARTBEAT_MS = 4 * 60 * 1000; // latido: mantiene la conexión y despierto el servidor gratuito

let cfg, ws, pc, stream, session = null, iceServers = [], requireApproval = false;
let channels = {}, clip = null, sendFile = null;
let retry = 1000, heartbeat = null;

const send = (m) => ws && ws.readyState === 1 && ws.send(JSON.stringify(m));
const status = (extra = {}) => E.status({
  online: !!(ws && ws.readyState === 1), deviceCode: cfg.deviceCode, name: cfg.name,
  inSession: !!session, from: session?.from, fileTransfer: !!session?.features?.fileTransfer, ...extra
});

async function boot() {
  cfg = await E.config();
  if (!cfg) return;
  E.onEndSession(() => endSession('ended_by_device', true));
  E.onSendFile((f) => {
    if (!sendFile || !session?.features?.fileTransfer) return;
    sendFile({ name: f.name, size: f.size, read: async (o, l) => { const b = await E.readFile(f.token, o, l); return b ? b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) : new ArrayBuffer(0); } });
  });
  connect();
}

function connect() {
  ws = new WebSocket(cfg.serverUrl.replace(/^http/, 'ws') + '/ws');
  ws.onopen = () => {
    retry = 1000;
    clearInterval(heartbeat);
    heartbeat = setInterval(() => send({ t: 'ping' }), HEARTBEAT_MS);
    send({ t: 'agent-hello', deviceId: cfg.deviceId, token: cfg.agentToken, os: navigator.userAgentData?.platform || navigator.platform });
  };
  ws.onclose = () => {
    clearInterval(heartbeat);
    endSession('agent_disconnected', false);
    status({ online: false });
    setTimeout(connect, retry);
    retry = Math.min(retry * 2, 30000); // si el servidor gratuito estaba dormido, reintenta hasta que despierte
  };
  ws.onerror = () => {};
  ws.onmessage = (ev) => onMessage(JSON.parse(ev.data)).catch((e) => console.error(e));
}

async function onMessage(m) {
  switch (m.t) {
    case 'hello-ok':
      iceServers = m.iceServers || [];
      requireApproval = !!m.requireApproval;
      cfg.name = m.name; cfg.deviceCode = m.deviceCode;
      return status({ online: true, requireApproval });
    case 'config':
      requireApproval = !!m.requireApproval; cfg.name = m.name;
      return status({ requireApproval });
    case 'error':
      if (m.code === 'AUTH') E.revoked(m.message);
      return;
    case 'revoked':
      return E.revoked(m.reason);
    case 'session-request':
      return onSessionRequest(m);
    case 'signal':
      if (session && m.sessionId === session.id) await onSignal(m.data);
      return;
    case 'session-ended':
      if (session && m.sessionId === session.id) endSession(m.reason, false);
  }
}

async function onSessionRequest(m) {
  if (session) return send({ t: 'session-reject', sessionId: m.sessionId, reason: 'busy' });
  if (requireApproval || m.requireApproval) {
    if (!(await E.approve(m.from))) return send({ t: 'session-reject', sessionId: m.sessionId, reason: 'rejected' });
  }
  session = { id: m.sessionId, from: m.from, features: m.features || {} };
  try {
    await startCapture();
  } catch (err) {
    console.error('captura', err);
    send({ t: 'session-reject', sessionId: m.sessionId, reason: 'capture_failed' });
    session = null;
    return;
  }
  send({ t: 'session-accept', sessionId: session.id });
  E.session({ active: true, from: session.from });
  status();
  await startPeer();
}

async function startCapture() {
  const src = await E.screenSource();
  if (!src) throw new Error('No se encontró la pantalla');
  stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: src.id,
      maxWidth: Math.min(src.width, 1920), maxHeight: Math.min(src.height, 1080), maxFrameRate: 30 } }
  });
  stream.getVideoTracks()[0].contentHint = 'detail'; // prioriza nitidez del texto
}

async function startPeer() {
  pc = new RTCPeerConnection({ iceServers });
  pc.onicecandidate = (e) => { if (e.candidate && session) send({ t: 'signal', sessionId: session.id, data: { candidate: e.candidate } }); };
  pc.onconnectionstatechange = () => { if (pc && ['failed', 'closed'].includes(pc.connectionState)) endSession('connection_failed', true); };
  for (const track of stream.getTracks()) {
    const sender = pc.addTrack(track, stream);
    const params = sender.getParameters();
    params.degradationPreference = 'maintain-resolution';
    params.encodings = [{ ...(params.encodings?.[0] || {}), maxBitrate: 4_000_000 }];
    sender.setParameters(params).catch(() => {});
  }

  // Control de mouse y teclado.
  channels.input = pc.createDataChannel('input', { ordered: true });
  channels.input.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } if (session) E.input(m); };

  // Mensajes de control y portapapeles.
  channels.ctl = pc.createDataChannel('ctl', { ordered: true });
  channels.ctl.onopen = () => {
    channels.ctl.send(JSON.stringify({ t: 'info', name: cfg.name, features: session?.features }));
    if (session?.features?.clipboard) clip = Transfer.clipboardSync(channels.ctl, () => window.app.clip.read(), (t) => window.app.clip.write(t));
  };
  channels.ctl.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } clip?.onMessage(m); };

  // Archivos en ambos sentidos (solo si el plan lo permite).
  channels.files = pc.createDataChannel('files', { ordered: true });
  sendFile = Transfer.createSender(channels.files);
  Transfer.attachReceiver(channels.files, window.app.files, null, () => !!session?.features?.fileTransfer);

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  send({ t: 'signal', sessionId: session.id, data: { type: offer.type, sdp: offer.sdp } });
}

async function onSignal(data) {
  if (!pc) return;
  if (data.type === 'answer') await pc.setRemoteDescription(data);
  else if (data.candidate) { try { await pc.addIceCandidate(data.candidate); } catch { /* tardío */ } }
}

function endSession(reason, notify) {
  if (!session) return;
  if (notify) send({ t: 'end', sessionId: session.id, reason });
  session = null;
  clip?.stop(); clip = null; sendFile = null;
  for (const ch of Object.values(channels)) { try { ch.close(); } catch {} }
  channels = {};
  if (pc) { pc.close(); pc = null; }
  if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
  E.session({ active: false });
  status();
}

boot();
