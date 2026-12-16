'use strict';
// Motor de conexión: mantiene el WebSocket con el servidor y la sesión WebRTC.
let cfg, secret, ws, pc, channel, stream, session = null, iceServers = [], requireApproval = false;
let retry = 1000;
let heartbeat = null;
// Cada 4 minutos manda un latido: mantiene viva la conexión y despierto el servidor gratuito (se duerme a los 15 min sin tráfico).
const HEARTBEAT_MS = 4 * 60 * 1000;

const send = (m) => ws && ws.readyState === 1 && ws.send(JSON.stringify(m));
const status = (extra = {}) => window.agent.status({
  online: ws && ws.readyState === 1 && !!cfg.deviceCode, deviceCode: cfg.deviceCode, name: cfg.name,
  companyName: cfg.companyName, inSession: !!session, from: session?.from, ...extra
});

async function boot() {
  cfg = await window.agent.getConfig();
  secret = await window.agent.getEngineSecret();
  if (!cfg || !secret) return;
  window.agent.onEndSession(() => endSession('ended_by_device', true));
  connect();
}

function connect() {
  const url = cfg.serverUrl.replace(/^http/, 'ws') + '/ws';
  ws = new WebSocket(url);
  ws.onopen = () => {
    retry = 1000;
    clearInterval(heartbeat);
    heartbeat = setInterval(() => send({ t: 'ping' }), HEARTBEAT_MS);
    send({ t: 'agent-hello', deviceId: cfg.deviceId, token: secret, os: navigator.userAgentData?.platform || navigator.platform });
  };
  ws.onclose = () => {
    clearInterval(heartbeat);
    endSession('agent_disconnected', false);
    status({ online: false });
    setTimeout(connect, retry);
    retry = Math.min(retry * 2, 30000); // reintento con espera creciente
  };
  ws.onerror = () => {};
  ws.onmessage = (ev) => onMessage(JSON.parse(ev.data)).catch((e) => console.error(e));
}

async function onMessage(m) {
  switch (m.t) {
    case 'hello-ok':
      iceServers = m.iceServers || [];
      requireApproval = !!m.requireApproval;
      cfg.name = m.name;
      cfg.deviceCode = m.deviceCode;
      status({ online: true });
      break;
    case 'config':
      requireApproval = !!m.requireApproval;
      cfg.name = m.name;
      status();
      break;
    case 'error':
      if (m.code === 'AUTH') window.agent.revoked(m.message);
      break;
    case 'revoked':
      window.agent.revoked(m.reason);
      break;
    case 'session-request':
      await onSessionRequest(m);
      break;
    case 'signal':
      if (session && m.sessionId === session.id) await onSignal(m.data);
      break;
    case 'session-ended':
      if (session && m.sessionId === session.id) endSession(m.reason, false);
      break;
  }
}

async function onSessionRequest(m) {
  if (session) return send({ t: 'session-reject', sessionId: m.sessionId, reason: 'busy' });
  if (requireApproval || m.requireApproval) {
    const ok = await window.agent.approve(m.from);
    if (!ok) return send({ t: 'session-reject', sessionId: m.sessionId, reason: 'rejected' });
  }
  session = { id: m.sessionId, from: m.from };
  try {
    await startCapture();
  } catch (err) {
    console.error('captura', err);
    send({ t: 'session-reject', sessionId: m.sessionId, reason: 'capture_failed' });
    session = null;
    return;
  }
  send({ t: 'session-accept', sessionId: session.id });
  window.agent.sessionState({ active: true, from: session.from });
  status();
  await startPeer();
}

async function startCapture() {
  const src = await window.agent.getScreenSource();
  if (!src) throw new Error('No se encontró la pantalla');
  stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      mandatory: {
        chromeMediaSource: 'desktop', chromeMediaSourceId: src.id,
        maxWidth: Math.min(src.width, 1920), maxHeight: Math.min(src.height, 1080), maxFrameRate: 30
      }
    }
  });
  const track = stream.getVideoTracks()[0];
  track.contentHint = 'detail'; // prioriza nitidez del texto
}

async function startPeer() {
  pc = new RTCPeerConnection({ iceServers });
  pc.onicecandidate = (e) => { if (e.candidate && session) send({ t: 'signal', sessionId: session.id, data: { candidate: e.candidate } }); };
  pc.onconnectionstatechange = () => {
    if (pc && ['failed', 'closed'].includes(pc.connectionState)) endSession('connection_failed', true);
  };
  for (const track of stream.getTracks()) {
    const sender = pc.addTrack(track, stream);
    const params = sender.getParameters();
    params.degradationPreference = 'maintain-resolution';
    params.encodings = [{ ...(params.encodings?.[0] || {}), maxBitrate: 4_000_000 }];
    sender.setParameters(params).catch(() => {});
  }
  channel = pc.createDataChannel('input', { ordered: true });
  channel.onmessage = (e) => {
    let msg;
    try { msg = JSON.parse(e.data); } catch { return; }
    if (session) window.agent.input(msg);
  };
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
  if (channel) { try { channel.close(); } catch {} channel = null; }
  if (pc) { pc.close(); pc = null; }
  if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
  window.agent.sessionState({ active: false });
  status();
}

boot();
