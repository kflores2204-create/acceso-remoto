const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const config = require('./config');

// Hash de contraseñas y claves con scrypt (incluido en Node, sin dependencias nativas).
function hashSecret(secret) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(secret), salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifySecret(secret, stored) {
  if (!stored || typeof stored !== 'string') return false;
  const [algo, saltHex, hashHex] = stored.split('$');
  if (algo !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(String(secret), Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(expected, actual);
}

// Token del agente: aleatorio, se guarda solo su SHA-256 (es de alta entropía).
function newAgentToken() {
  return crypto.randomBytes(32).toString('base64url');
}
function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}
function safeEqualHex(a, b) {
  const ba = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

function newId() {
  return crypto.randomUUID();
}

// Código visible del equipo, estilo AnyDesk: 9 dígitos agrupados.
function newDeviceCode() {
  const n = crypto.randomInt(100000000, 999999999).toString();
  return `${n.slice(0, 3)} ${n.slice(3, 6)} ${n.slice(6)}`;
}

// Código de enrolamiento: 8 caracteres sin letras ambiguas.
function newEnrollCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 8; i++) s += alphabet[crypto.randomInt(alphabet.length)];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

function signUser(user) {
  return jwt.sign({ sub: user.id, cid: user.company_id, role: user.role }, config.jwtSecret, { expiresIn: '12h' });
}
function verifyUserToken(token) {
  try {
    return jwt.verify(token, config.jwtSecret);
  } catch {
    return null;
  }
}

module.exports = {
  hashSecret, verifySecret, newAgentToken, sha256, safeEqualHex,
  newId, newDeviceCode, newEnrollCode, signUser, verifyUserToken
};
