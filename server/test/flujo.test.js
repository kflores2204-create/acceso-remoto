// Prueba de punta a punta del servidor: registro, límite de plan, enrolamiento y señalización.
const assert = require('assert');

// Usa TEST_DATABASE_URL (una base de pruebas que se borra y recrea en cada corrida).
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://postgres@127.0.0.1:5433/ar_test';
process.env.DATABASE_SSL = 'false';
process.env.JWT_SECRET = 'secreto-de-pruebas';
const WebSocket = require('ws');
const { server, start, db } = require('../src/index');

let base;
const call = async (method, url, body, token) => {
  const r = await fetch(base + url, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: r.status, body: await r.json() };
};

function openWs() {
  const ws = new WebSocket(base.replace('http', 'ws') + '/ws');
  ws.queue = [];
  ws.waiters = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    const i = ws.waiters.findIndex((w) => w.t === m.t);
    if (i >= 0) ws.waiters.splice(i, 1)[0].resolve(m); else ws.queue.push(m);
  });
  ws.next = (t) => new Promise((resolve, reject) => {
    const i = ws.queue.findIndex((m) => m.t === t);
    if (i >= 0) return resolve(ws.queue.splice(i, 1)[0]);
    const timer = setTimeout(() => reject(new Error('timeout esperando ' + t)), 3000);
    ws.waiters.push({ t, resolve: (m) => { clearTimeout(timer); resolve(m); } });
  });
  ws.sendJ = (m) => ws.send(JSON.stringify(m));
  return new Promise((res) => ws.on('open', () => res(ws)));
}

(async () => {
  await db.pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await start(0);
  base = `http://127.0.0.1:${server.address().port}`;
  let ok = 0;
  const check = (cond, label) => { assert.ok(cond, label); ok++; console.log('  ✓', label); };

  const reg = await call('POST', '/api/auth/register', { companyName: 'Café Demo', email: 'admin@demo.pe', password: 'secreto123' });
  check(reg.status === 201 && reg.body.token, 'registro de empresa');
  const dup = await call('POST', '/api/auth/register', { companyName: 'X', email: 'admin@demo.pe', password: 'secreto123' });
  check(dup.status === 409, 'correo duplicado rechazado');
  const bad = await call('POST', '/api/auth/login', { email: 'admin@demo.pe', password: 'mala' });
  check(bad.status === 401, 'login con contraseña errada rechazado');
  const login = await call('POST', '/api/auth/login', { email: 'admin@demo.pe', password: 'secreto123' });
  const T = login.body.token;
  check(login.status === 200 && T, 'login correcto');

  const me = await call('GET', '/api/me', null, T);
  check(me.body.plan.id === 'basico' && me.body.plan.max_devices === 1, 'empieza en plan Básico (1 equipo)');

  const code1 = await call('POST', '/api/devices/enroll-code', null, T);
  check(code1.status === 200 && /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(code1.body.code), 'genera código de instalación');
  const shortKey = await call('POST', '/api/agent/enroll', { code: code1.body.code, name: 'Caja 1', accessKey: '123' });
  check(shortKey.status === 400, 'clave de acceso corta rechazada');
  const enr = await call('POST', '/api/agent/enroll', { code: code1.body.code, name: 'Caja 1', accessKey: 'clave-caja-1', os: 'Windows' });
  check(enr.status === 201 && enr.body.agentToken && /^\d{3} \d{3} \d{3}$/.test(enr.body.deviceCode), 'agente enrolado con ID de 9 dígitos');
  const reuse = await call('POST', '/api/agent/enroll', { code: code1.body.code, name: 'Caja X', accessKey: 'clave-caja-x' });
  check(reuse.status === 400, 'código de instalación no se puede reutilizar');

  const limit = await call('POST', '/api/devices/enroll-code', null, T);
  check(limit.status === 402 && limit.body.code === 'PLAN_LIMIT', 'plan Básico bloquea el segundo equipo');
  const hist0 = await call('GET', '/api/sessions', null, T);
  check(hist0.status === 402, 'historial bloqueado en plan Básico');

  const self1 = await call('POST', '/api/devices/self-enroll', { name: 'Laptop', accessKey: 'clave-laptop' }, T);
  check(self1.status === 402, 'auto-registro respeta el límite del plan');
  const up = await call('POST', '/api/plan', { planId: 'negocio' }, T);
  check(up.status === 200, 'cambio a plan Negocio');
  const code2 = await call('POST', '/api/devices/enroll-code', null, T);
  check(code2.status === 200, 'plan Negocio permite agregar otro equipo');
  const enr2 = await call('POST', '/api/agent/enroll', { code: code2.body.code, name: 'Caja 2', accessKey: 'clave-caja-2' });
  const self2 = await call('POST', '/api/devices/self-enroll', { name: 'Laptop', accessKey: 'clave-laptop', os: 'Windows' }, T);
  check(self2.status === 201 && /^\d{3} \d{3} \d{3}$/.test(self2.body.deviceCode), 'la app registra su equipo con la sesión del usuario');
  const down = await call('POST', '/api/plan', { planId: 'basico' }, T);
  check(down.status === 409, 'no deja bajar de plan con más equipos que el límite');

  // Aislamiento entre empresas
  const reg2 = await call('POST', '/api/auth/register', { companyName: 'Otra', email: 'otro@x.pe', password: 'secreto123' });
  const other = await call('GET', '/api/devices', null, reg2.body.token);
  check(other.body.length === 0, 'otra empresa no ve los equipos ajenos');

  // ---- Señalización ----
  const pinger = await openWs();
  pinger.sendJ({ t: 'ping' });
  check((await pinger.next('pong')).at > 0, 'latido ping/pong responde');
  pinger.terminate();
  const agent = await openWs();
  agent.sendJ({ t: 'agent-hello', deviceId: enr.body.deviceId, token: 'token-falso' });
  check((await agent.next('error')).code === 'AUTH', 'agente con token falso rechazado');

  const agentOk = await openWs();
  agentOk.sendJ({ t: 'agent-hello', deviceId: enr.body.deviceId, token: enr.body.agentToken, os: 'Windows' });
  const hello = await agentOk.next('hello-ok');
  check(hello.deviceCode === enr.body.deviceCode && hello.iceServers.length > 0, 'agente conectado y recibe ICE');

  const devs = await call('GET', '/api/devices', null, T);
  check(devs.body.find((d) => d.id === enr.body.deviceId).online === true, 'consola ve el equipo en línea');

  const intruder = await openWs();
  intruder.sendJ({ t: 'viewer-hello', token: reg2.body.token });
  await intruder.next('hello-ok');
  intruder.sendJ({ t: 'connect', deviceId: enr.body.deviceId, accessKey: 'clave-caja-1' });
  check((await intruder.next('connect-error')).message.includes('no encontrado'), 'otra empresa no puede conectarse aunque tenga la clave');

  const viewer = await openWs();
  viewer.sendJ({ t: 'viewer-hello', token: T });
  await viewer.next('hello-ok');
  viewer.sendJ({ t: 'connect', deviceId: enr.body.deviceId, accessKey: 'equivocada' });
  check((await viewer.next('connect-error')).message.includes('incorrecta'), 'clave de acceso equivocada rechazada');
  viewer.sendJ({ t: 'connect', deviceId: enr2.body.deviceId, accessKey: 'clave-caja-2' });
  check((await viewer.next('connect-error')).message.includes('desconectado'), 'equipo apagado reporta desconectado');

  viewer.sendJ({ t: 'connect', deviceId: enr.body.deviceId, accessKey: 'clave-caja-1' });
  const pend = await viewer.next('session-pending');
  const req = await agentOk.next('session-request');
  check(req.sessionId === pend.sessionId && req.from === 'admin@demo.pe', 'agente recibe solicitud con el usuario');
  check(req.features && req.features.fileTransfer === true, 'plan Negocio habilita archivos en la sesión');

  viewer.sendJ({ t: 'signal', sessionId: pend.sessionId, data: { early: true } });
  agentOk.sendJ({ t: 'session-accept', sessionId: req.sessionId });
  await viewer.next('session-accepted');
  check(!agentOk.queue.some((m) => m.t === 'signal'), 'no se reenvían señales antes de aceptar');
  agentOk.sendJ({ t: 'signal', sessionId: req.sessionId, data: { type: 'offer', sdp: 'x' } });
  check((await viewer.next('signal')).data.type === 'offer', 'oferta WebRTC llega al visor');
  viewer.sendJ({ t: 'signal', sessionId: pend.sessionId, data: { type: 'answer', sdp: 'y' } });
  check((await agentOk.next('signal')).data.type === 'answer', 'respuesta WebRTC llega al agente');
  intruder.sendJ({ t: 'signal', sessionId: pend.sessionId, data: { type: 'answer', sdp: 'hack' } });
  await new Promise((r) => setTimeout(r, 150));
  check(!agentOk.queue.some((m) => m.t === 'signal'), 'un tercero no puede inyectar señales en la sesión');

  viewer.sendJ({ t: 'end', sessionId: pend.sessionId });
  check((await agentOk.next('session-ended')).sessionId === pend.sessionId, 'fin de sesión notificado al agente');

  viewer.sendJ({ t: 'connect', deviceCode: enr.body.deviceCode.replace(/ /g, ''), accessKey: 'clave-caja-1' });
  const byCode = await viewer.next('session-pending');
  check((await agentOk.next('session-request')).sessionId === byCode.sessionId, 'conexión por ID de 9 dígitos');
  viewer.sendJ({ t: 'end', sessionId: byCode.sessionId });
  await agentOk.next('session-ended');
  intruder.sendJ({ t: 'connect', deviceCode: enr.body.deviceCode, accessKey: 'clave-caja-1' });
  check((await intruder.next('connect-error')).message.includes('no encontrado'), 'el ID de otra empresa no es accesible');

  for (let i = 0; i < 5; i++) {
    viewer.sendJ({ t: 'connect', deviceId: enr.body.deviceId, accessKey: 'mala' + i });
    await viewer.next('connect-error');
  }
  viewer.sendJ({ t: 'connect', deviceId: enr.body.deviceId, accessKey: 'clave-caja-1' });
  check((await viewer.next('connect-error')).message.includes('bloqueado'), 'equipo se bloquea tras 5 claves erradas');

  const hist = await call('GET', '/api/sessions', null, T);
  check(hist.status === 200 && hist.body.some((s) => s.status === 'ended'), 'historial registra la sesión');

  await call('DELETE', `/api/devices/${enr.body.deviceId}`, null, T);
  check((await agentOk.next('revoked')).t === 'revoked', 'eliminar equipo desconecta al agente');

  console.log(`\n${ok} comprobaciones OK`);
  for (const w of [agent, agentOk, viewer, intruder]) w.terminate();
  server.close();
  await db.pool.end();
  process.exit(0);
})().catch((e) => { console.error('FALLÓ:', e.message); process.exit(1); });
