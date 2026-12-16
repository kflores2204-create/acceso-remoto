const { WebSocketServer } = require('ws');
const config = require('./config');
const { get, run, audit } = require('./db');
const sec = require('./security');
const presence = require('./presence');
const { send } = presence;

// sessionId -> { id, deviceId, companyId, userId, viewer: ws, agent: ws, state }
const sessions = new Map();

function endSession(sessionId, reason, by) {
  const s = sessions.get(sessionId);
  if (!s) return;
  sessions.delete(sessionId);
  const status = s.state === 'active' ? 'ended' : (reason === 'rejected' ? 'rejected' : 'cancelled');
  run('UPDATE sessions SET status = ?, ended_at = now() WHERE id = ?', [status, sessionId]).catch(() => {});
  audit({ companyId: s.companyId, userId: s.userId, deviceId: s.deviceId, action: `session.${status}`, detail: { reason } });
  if (by !== 'viewer') send(s.viewer, { t: 'session-ended', sessionId, reason });
  if (by !== 'agent') send(s.agent, { t: 'session-ended', sessionId, reason });
}

async function findDevice(msg, companyId) {
  // Por id interno (consola web) o por el ID de 9 dígitos (app).
  if (typeof msg.deviceId === 'string') {
    return get('SELECT * FROM devices WHERE id = ? AND company_id = ?', [msg.deviceId, companyId]);
  }
  if (typeof msg.deviceCode === 'string') {
    const d = msg.deviceCode.replace(/\D/g, '');
    if (d.length !== 9) return null;
    return get('SELECT * FROM devices WHERE device_code = ? AND company_id = ?',
      [`${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}`, companyId]);
  }
  return null;
}

async function handle(ws, msg, helloTimer) {
  // Latido de la app: mantiene viva la conexión (y despierto el servidor gratuito).
  if (msg.t === 'ping') return send(ws, { t: 'pong', at: Date.now() });

  // ----- Identificación -----
  if (msg.t === 'agent-hello' && !ws.role) {
    const dev = typeof msg.deviceId === 'string' ? await get('SELECT * FROM devices WHERE id = ?', [msg.deviceId]) : null;
    if (!dev || typeof msg.token !== 'string' || !sec.safeEqualHex(sec.sha256(msg.token), dev.agent_token_hash)) {
      send(ws, { t: 'error', code: 'AUTH', message: 'Equipo no autorizado. Vuelve a vincularlo con un código nuevo.' });
      return ws.close(4001, 'unauthorized');
    }
    clearTimeout(helloTimer);
    const prev = presence.agents.get(dev.id);
    if (prev && prev !== ws) prev.close(4002, 'replaced');
    ws.role = 'agent';
    ws.deviceId = dev.id;
    ws.companyId = dev.company_id;
    presence.agents.set(dev.id, ws);
    run('UPDATE devices SET last_seen = now(), os = COALESCE(?, os) WHERE id = ?',
      [typeof msg.os === 'string' ? msg.os.slice(0, 40) : null, dev.id]).catch(() => {});
    return send(ws, {
      t: 'hello-ok', role: 'agent', name: dev.name, deviceCode: dev.device_code,
      requireApproval: dev.require_approval, iceServers: config.iceServers()
    });
  }

  if (msg.t === 'viewer-hello' && !ws.role) {
    const p = typeof msg.token === 'string' ? sec.verifyUserToken(msg.token) : null;
    const user = p && await get('SELECT * FROM users WHERE id = ? AND company_id = ?', [p.sub, p.cid]);
    if (!user) {
      send(ws, { t: 'error', code: 'AUTH', message: 'Sesión vencida. Vuelve a ingresar.' });
      return ws.close(4001, 'unauthorized');
    }
    clearTimeout(helloTimer);
    ws.role = 'viewer';
    ws.userId = user.id;
    ws.userEmail = user.email;
    ws.companyId = user.company_id;
    return send(ws, { t: 'hello-ok', role: 'viewer', iceServers: config.iceServers() });
  }

  if (!ws.role) return;

  // ----- Visor pide conectarse a un equipo -----
  if (msg.t === 'connect' && ws.role === 'viewer') {
    const dev = await findDevice(msg, ws.companyId);
    if (!dev) return send(ws, { t: 'connect-error', message: 'Equipo no encontrado en tu cuenta.' });
    if (dev.locked_until > Date.now()) {
      const min = Math.ceil((dev.locked_until - Date.now()) / 60000);
      return send(ws, { t: 'connect-error', message: `Equipo bloqueado por intentos fallidos. Intenta en ${min} min.` });
    }
    if (!sec.verifySecret(msg.accessKey || '', dev.access_key_hash)) {
      const fails = dev.key_failures + 1;
      const lock = fails >= config.maxKeyFailures ? Date.now() + config.lockMinutes * 60000 : 0;
      await run('UPDATE devices SET key_failures = ?, locked_until = ? WHERE id = ?', [lock ? 0 : fails, lock, dev.id]);
      audit({ companyId: dev.company_id, userId: ws.userId, deviceId: dev.id, action: 'session.bad_key', ip: ws.ip });
      return send(ws, { t: 'connect-error', message: 'Clave de acceso incorrecta.' });
    }
    if (dev.key_failures) await run('UPDATE devices SET key_failures = 0 WHERE id = ?', [dev.id]);
    const agentWs = presence.agents.get(dev.id);
    if (!agentWs) return send(ws, { t: 'connect-error', message: 'El equipo está desconectado.' });

    const plan = await get('SELECT p.* FROM plans p JOIN companies c ON c.plan_id = p.id WHERE c.id = ?', [dev.company_id]);
    const features = { fileTransfer: !!plan?.file_transfer, clipboard: true };
    const sessionId = sec.newId();
    sessions.set(sessionId, {
      id: sessionId, deviceId: dev.id, companyId: dev.company_id, userId: ws.userId,
      viewer: ws, agent: agentWs, state: 'pending', features
    });
    run('INSERT INTO sessions (id, company_id, device_id, user_id, ip, status) VALUES (?, ?, ?, ?, ?, ?)',
      [sessionId, dev.company_id, dev.id, ws.userId, ws.ip, 'pending']).catch(() => {});
    audit({ companyId: dev.company_id, userId: ws.userId, deviceId: dev.id, action: 'session.requested', ip: ws.ip });
    send(agentWs, { t: 'session-request', sessionId, from: ws.userEmail, requireApproval: dev.require_approval, features });
    return send(ws, { t: 'session-pending', sessionId, deviceId: dev.id, deviceName: dev.name, requireApproval: dev.require_approval });
  }

  const s = typeof msg.sessionId === 'string' ? sessions.get(msg.sessionId) : null;
  if (!s || (s.viewer !== ws && s.agent !== ws)) return;

  // ----- Agente acepta o rechaza -----
  if (msg.t === 'session-accept' && ws === s.agent && s.state === 'pending') {
    s.state = 'active';
    run("UPDATE sessions SET status = 'active' WHERE id = ?", [s.id]).catch(() => {});
    audit({ companyId: s.companyId, userId: s.userId, deviceId: s.deviceId, action: 'session.started', ip: s.viewer.ip });
    return send(s.viewer, { t: 'session-accepted', sessionId: s.id, features: s.features });
  }
  if (msg.t === 'session-reject' && ws === s.agent) return endSession(s.id, 'rejected', 'agent');

  // ----- Intercambio WebRTC (SDP / ICE) solo en sesiones activas -----
  if (msg.t === 'signal' && s.state === 'active') {
    return send(ws === s.agent ? s.viewer : s.agent, { t: 'signal', sessionId: s.id, data: msg.data });
  }

  if (msg.t === 'end') return endSession(s.id, msg.reason || 'ended', ws === s.agent ? 'agent' : 'viewer');
}

function attach(server) {
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 256 * 1024 });

  wss.on('connection', (ws, req) => {
    ws.role = null;
    ws.isAlive = true;
    ws.ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    ws.on('pong', () => { ws.isAlive = true; });
    const helloTimer = setTimeout(() => { if (!ws.role) ws.close(4000, 'hello timeout'); }, 10000);

    // Los mensajes de cada conexión se procesan en orden aunque consulten la base de datos.
    let chain = Promise.resolve();
    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (!msg || typeof msg.t !== 'string') return;
      ws.isAlive = true;
      chain = chain.then(() => handle(ws, msg, helloTimer)).catch((e) => console.error('ws', msg.t, e.message));
    });

    ws.on('close', () => {
      clearTimeout(helloTimer);
      if (ws.role === 'agent' && presence.agents.get(ws.deviceId) === ws) {
        presence.agents.delete(ws.deviceId);
        run('UPDATE devices SET last_seen = now() WHERE id = ?', [ws.deviceId]).catch(() => {});
      }
      for (const s of [...sessions.values()]) {
        if (s.viewer === ws) endSession(s.id, 'viewer_disconnected', 'viewer');
        else if (s.agent === ws) endSession(s.id, 'agent_disconnected', 'agent');
      }
    });
  });

  // Latido para detectar conexiones muertas.
  const beat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      ws.ping();
    }
  }, 30000);
  wss.on('close', () => clearInterval(beat));
  return wss;
}

module.exports = { attach, sessions };
