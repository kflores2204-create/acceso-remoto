const express = require('express');
const config = require('./config');
const { all, get, run, audit } = require('./db');
const sec = require('./security');
const presence = require('./presence');

const router = express.Router();

// Envuelve rutas async para que un error de base de datos devuelva 500 en vez de colgar.
const h = (fn) => (req, res, next) => fn(req, res, next).catch((e) => {
  console.error(req.method, req.path, e.message);
  res.status(500).json({ error: 'Error interno. Intenta de nuevo.' });
});

const clientIp = (req) => (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();

// Límite simple de intentos de login por IP (en memoria).
const loginAttempts = new Map();
function tooManyLogins(ip) {
  const now = Date.now();
  const rec = loginAttempts.get(ip) || { count: 0, since: now };
  if (now - rec.since > 15 * 60 * 1000) { rec.count = 0; rec.since = now; }
  rec.count++;
  loginAttempts.set(ip, rec);
  return rec.count > 20;
}

const isEmail = (s) => typeof s === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= 200;
const cleanName = (s, max = 80) => (typeof s === 'string' ? s.trim().slice(0, max) : '');

const planOf = (companyId) =>
  get('SELECT p.* FROM plans p JOIN companies c ON c.plan_id = p.id WHERE c.id = ?', [companyId]);
const deviceCount = async (companyId) =>
  (await get('SELECT COUNT(*)::int AS n FROM devices WHERE company_id = ?', [companyId])).n;
const userCount = async (companyId) =>
  (await get('SELECT COUNT(*)::int AS n FROM users WHERE company_id = ?', [companyId])).n;

// ---------- Autenticación de la consola y de la app ----------

router.post('/auth/register', h(async (req, res) => {
  const { companyName, ruc, email, password } = req.body || {};
  const name = cleanName(companyName);
  if (!name) return res.status(400).json({ error: 'Ingresa el nombre del negocio.' });
  if (!isEmail(email)) return res.status(400).json({ error: 'Correo no válido.' });
  if (typeof password !== 'string' || password.length < 8) {
    return res.status(400).json({ error: 'La contraseña debe tener al menos 8 caracteres.' });
  }
  if (ruc && !/^\d{11}$/.test(String(ruc))) return res.status(400).json({ error: 'El RUC debe tener 11 dígitos.' });
  const mail = email.trim().toLowerCase();
  if (await get('SELECT 1 FROM users WHERE email = ?', [mail])) {
    return res.status(409).json({ error: 'Ese correo ya está registrado.' });
  }
  const companyId = sec.newId();
  const userId = sec.newId();
  await run('INSERT INTO companies (id, name, ruc, plan_id) VALUES (?, ?, ?, ?)', [companyId, name, ruc || null, 'basico']);
  await run('INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, ?, ?)',
    [userId, companyId, mail, sec.hashSecret(password), 'admin']);
  audit({ companyId, userId, action: 'company.register', ip: clientIp(req) });
  const user = await get('SELECT * FROM users WHERE id = ?', [userId]);
  res.status(201).json({ token: sec.signUser(user) });
}));

router.post('/auth/login', h(async (req, res) => {
  const ip = clientIp(req);
  if (tooManyLogins(ip)) return res.status(429).json({ error: 'Demasiados intentos. Espera unos minutos.' });
  const { email, password } = req.body || {};
  const user = isEmail(email) ? await get('SELECT * FROM users WHERE email = ?', [email.trim().toLowerCase()]) : null;
  if (!user || !sec.verifySecret(password || '', user.password_hash)) {
    audit({ companyId: user?.company_id, userId: user?.id, action: 'auth.login_failed', ip });
    return res.status(401).json({ error: 'Correo o contraseña incorrectos.' });
  }
  audit({ companyId: user.company_id, userId: user.id, action: 'auth.login', ip });
  res.json({ token: sec.signUser(user) });
}));

const requireUser = h(async (req, res, next) => {
  const auth = req.headers.authorization || '';
  const payload = auth.startsWith('Bearer ') ? sec.verifyUserToken(auth.slice(7)) : null;
  const user = payload && await get('SELECT * FROM users WHERE id = ? AND company_id = ?', [payload.sub, payload.cid]);
  if (!user) return res.status(401).json({ error: 'Sesión vencida. Vuelve a ingresar.' });
  req.user = user;
  next();
});
const requireAdmin = (req, res, next) =>
  req.user.role === 'admin' ? next() : res.status(403).json({ error: 'Solo un administrador puede hacer esto.' });

// ---------- Consola ----------

router.get('/me', requireUser, h(async (req, res) => {
  const company = await get('SELECT id, name, ruc, plan_id, created_at FROM companies WHERE id = ?', [req.user.company_id]);
  res.json({
    user: { id: req.user.id, email: req.user.email, role: req.user.role },
    company,
    plan: await planOf(company.id),
    usage: { devices: await deviceCount(company.id), users: await userCount(company.id) },
    plans: await all('SELECT * FROM plans ORDER BY max_devices'),
    demoPlanSwitch: config.demoPlanSwitch
  });
}));

router.get('/devices', requireUser, h(async (req, res) => {
  const rows = await all(`SELECT id, name, device_code, require_approval, os, last_seen, created_at
    FROM devices WHERE company_id = ? ORDER BY created_at`, [req.user.company_id]);
  res.json(rows.map((d) => ({ ...d, online: presence.isOnline(d.id) })));
}));

// Genera un código de un solo uso para instalar la app en un equipo nuevo.
router.post('/devices/enroll-code', requireUser, requireAdmin, h(async (req, res) => {
  const cid = req.user.company_id;
  const plan = await planOf(cid);
  if (await deviceCount(cid) >= plan.max_devices) {
    return res.status(402).json({
      error: `Tu plan ${plan.name} permite ${plan.max_devices} equipo(s). Mejora tu plan para agregar más.`,
      code: 'PLAN_LIMIT'
    });
  }
  await run('UPDATE enroll_codes SET used = true WHERE company_id = ? AND used = false', [cid]);
  const code = sec.newEnrollCode();
  const expires = Date.now() + config.enrollCodeMinutes * 60 * 1000;
  await run('INSERT INTO enroll_codes (code, company_id, created_by, expires_at) VALUES (?, ?, ?, ?)',
    [code, cid, req.user.id, expires]);
  audit({ companyId: cid, userId: req.user.id, action: 'device.enroll_code', ip: clientIp(req) });
  res.json({ code, expiresAt: expires });
}));

router.patch('/devices/:id', requireUser, requireAdmin, h(async (req, res) => {
  const dev = await get('SELECT * FROM devices WHERE id = ? AND company_id = ?', [req.params.id, req.user.company_id]);
  if (!dev) return res.status(404).json({ error: 'Equipo no encontrado.' });
  const name = req.body?.name !== undefined ? cleanName(req.body.name) : dev.name;
  if (!name) return res.status(400).json({ error: 'El nombre no puede estar vacío.' });
  const approval = req.body?.requireApproval !== undefined ? !!req.body.requireApproval : dev.require_approval;
  await run('UPDATE devices SET name = ?, require_approval = ? WHERE id = ?', [name, approval, dev.id]);
  presence.notifyAgent(dev.id, { t: 'config', name, requireApproval: approval });
  audit({ companyId: dev.company_id, userId: req.user.id, deviceId: dev.id, action: 'device.update', detail: { name, approval } });
  res.json({ ok: true });
}));

router.delete('/devices/:id', requireUser, requireAdmin, h(async (req, res) => {
  const dev = await get('SELECT * FROM devices WHERE id = ? AND company_id = ?', [req.params.id, req.user.company_id]);
  if (!dev) return res.status(404).json({ error: 'Equipo no encontrado.' });
  presence.disconnectDevice(dev.id, 'El equipo fue eliminado de la cuenta.');
  await run('DELETE FROM devices WHERE id = ?', [dev.id]);
  audit({ companyId: dev.company_id, userId: req.user.id, deviceId: dev.id, action: 'device.delete', ip: clientIp(req) });
  res.json({ ok: true });
}));

router.get('/sessions', requireUser, h(async (req, res) => {
  const plan = await planOf(req.user.company_id);
  if (!plan.session_history) {
    return res.status(402).json({ error: 'El historial de sesiones está disponible desde el plan Negocio.', code: 'PLAN_FEATURE' });
  }
  const rows = await all(`SELECT s.id, s.status, s.started_at, s.ended_at, s.ip, d.name AS device, u.email AS "user"
    FROM sessions s LEFT JOIN devices d ON d.id = s.device_id LEFT JOIN users u ON u.id = s.user_id
    WHERE s.company_id = ? ORDER BY s.started_at DESC LIMIT 100`, [req.user.company_id]);
  res.json(rows);
}));

// Cambio de plan SIN pasarela de pago: solo para pruebas. En producción, esto lo hace el webhook de la pasarela.
router.post('/plan', requireUser, requireAdmin, h(async (req, res) => {
  if (!config.demoPlanSwitch) return res.status(403).json({ error: 'El cambio de plan se hace desde la página de pago.' });
  const plan = await get('SELECT * FROM plans WHERE id = ?', [req.body?.planId]);
  if (!plan) return res.status(400).json({ error: 'Plan no válido.' });
  const cid = req.user.company_id;
  if (await deviceCount(cid) > plan.max_devices) {
    return res.status(409).json({ error: `Tienes más de ${plan.max_devices} equipo(s). Elimina equipos antes de bajar al plan ${plan.name}.` });
  }
  await run('UPDATE companies SET plan_id = ? WHERE id = ?', [plan.id, cid]);
  audit({ companyId: cid, userId: req.user.id, action: 'plan.change', detail: { plan: plan.id }, ip: clientIp(req) });
  res.json({ ok: true });
}));

// ---------- Agente / app ----------

async function createDevice(companyId, name, accessKey, os, ip, userId = null) {
  let deviceCode;
  do { deviceCode = sec.newDeviceCode(); }
  while (await get('SELECT 1 FROM devices WHERE device_code = ?', [deviceCode]));
  const deviceId = sec.newId();
  const agentToken = sec.newAgentToken();
  await run(`INSERT INTO devices (id, company_id, name, device_code, access_key_hash, agent_token_hash, os)
    VALUES (?, ?, ?, ?, ?, ?, ?)`, [deviceId, companyId, name, deviceCode,
    sec.hashSecret(accessKey), sec.sha256(agentToken), cleanName(os, 40) || null]);
  audit({ companyId, userId, deviceId, action: 'device.enrolled', detail: { name }, ip });
  const company = await get('SELECT name FROM companies WHERE id = ?', [companyId]);
  return { deviceId, deviceCode, agentToken, companyName: company.name };
}

router.post('/agent/enroll', h(async (req, res) => {
  const { code, name, accessKey, os } = req.body || {};
  const ip = clientIp(req);
  const enroll = typeof code === 'string'
    ? await get('SELECT * FROM enroll_codes WHERE code = ?', [code.trim().toUpperCase()])
    : null;
  if (!enroll || enroll.used || enroll.expires_at < Date.now()) {
    return res.status(400).json({ error: 'Código de instalación no válido o vencido. Genera uno nuevo en la consola.' });
  }
  const devName = cleanName(name);
  if (!devName) return res.status(400).json({ error: 'Ponle un nombre al equipo.' });
  if (typeof accessKey !== 'string' || accessKey.length < 8) {
    return res.status(400).json({ error: 'La clave de acceso debe tener al menos 8 caracteres.' });
  }
  const plan = await planOf(enroll.company_id);
  if (await deviceCount(enroll.company_id) >= plan.max_devices) {
    return res.status(402).json({ error: `El plan ${plan.name} ya llegó a su límite de equipos.`, code: 'PLAN_LIMIT' });
  }
  // Marca el código como usado de forma atómica (evita dos instalaciones con el mismo código).
  const claimed = await run('UPDATE enroll_codes SET used = true WHERE code = ? AND used = false', [enroll.code]);
  if (claimed.rowCount !== 1) return res.status(400).json({ error: 'Ese código ya fue usado.' });

  const created = await createDevice(enroll.company_id, devName, accessKey, os, ip);
  res.status(201).json(created);
}));

// La app de escritorio registra el equipo donde está instalada usando la sesión del usuario (sin código).
router.post('/devices/self-enroll', requireUser, h(async (req, res) => {
  const { name, accessKey, os } = req.body || {};
  const devName = cleanName(name);
  if (!devName) return res.status(400).json({ error: 'Ponle un nombre al equipo.' });
  if (typeof accessKey !== 'string' || accessKey.length < 8) {
    return res.status(400).json({ error: 'La clave de acceso debe tener al menos 8 caracteres.' });
  }
  const plan = await planOf(req.user.company_id);
  if (await deviceCount(req.user.company_id) >= plan.max_devices) {
    return res.status(402).json({
      error: `Tu plan ${plan.name} permite ${plan.max_devices} equipo(s). Quita uno o mejora tu plan.`, code: 'PLAN_LIMIT'
    });
  }
  res.status(201).json(await createDevice(req.user.company_id, devName, accessKey, os, clientIp(req), req.user.id));
}));

// El agente cambia su clave de acceso localmente (requiere su token).
router.post('/agent/access-key', h(async (req, res) => {
  const { deviceId, agentToken, accessKey } = req.body || {};
  const dev = typeof deviceId === 'string' ? await get('SELECT * FROM devices WHERE id = ?', [deviceId]) : null;
  if (!dev || typeof agentToken !== 'string' || !sec.safeEqualHex(sec.sha256(agentToken), dev.agent_token_hash)) {
    return res.status(401).json({ error: 'Equipo no autorizado.' });
  }
  if (typeof accessKey !== 'string' || accessKey.length < 8) {
    return res.status(400).json({ error: 'La clave de acceso debe tener al menos 8 caracteres.' });
  }
  await run('UPDATE devices SET access_key_hash = ?, key_failures = 0, locked_until = 0 WHERE id = ?',
    [sec.hashSecret(accessKey), dev.id]);
  audit({ companyId: dev.company_id, deviceId: dev.id, action: 'device.access_key_changed', ip: clientIp(req) });
  res.json({ ok: true });
}));

module.exports = router;
