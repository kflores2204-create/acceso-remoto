// Capa de datos sobre PostgreSQL (Supabase, Neon o cualquier Postgres).
const { Pool, types } = require('pg');
const config = require('./config');

// BIGINT (COUNT, marcas de tiempo en ms) y NUMERIC como números de JavaScript.
types.setTypeParser(20, Number);
types.setTypeParser(1700, Number);

if (!config.databaseUrl) {
  throw new Error('Falta la variable DATABASE_URL (cadena de conexión de Postgres).');
}

const pool = new Pool({
  connectionString: config.databaseUrl,
  max: 5,
  idleTimeoutMillis: 30000,
  // Los Postgres en la nube exigen SSL. En local se puede desactivar con DATABASE_SSL=false.
  ssl: config.databaseSsl ? { rejectUnauthorized: false } : false
});
pool.on('error', (e) => console.error('postgres', e.message));

// Permite escribir los parámetros como ? y los convierte a $1, $2...
const toPg = (sql) => { let i = 0; return sql.replace(/\?/g, () => `$${++i}`); };

async function all(sql, params = []) { return (await pool.query(toPg(sql), params)).rows; }
async function get(sql, params = []) { return (await all(sql, params))[0]; }
async function run(sql, params = []) { return pool.query(toPg(sql), params); }

async function init() {
  await pool.query(`
CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  max_devices INTEGER NOT NULL,
  max_users INTEGER NOT NULL,
  price_pen NUMERIC NOT NULL DEFAULT 0,
  file_transfer BOOLEAN NOT NULL DEFAULT false,
  session_history BOOLEAN NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS companies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  ruc TEXT,
  plan_id TEXT NOT NULL REFERENCES plans(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'admin',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS enroll_codes (
  code TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  created_by TEXT NOT NULL,
  expires_at BIGINT NOT NULL,
  used BOOLEAN NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  device_code TEXT NOT NULL UNIQUE,
  access_key_hash TEXT NOT NULL,
  agent_token_hash TEXT NOT NULL,
  require_approval BOOLEAN NOT NULL DEFAULT false,
  os TEXT,
  last_seen TIMESTAMPTZ,
  key_failures INTEGER NOT NULL DEFAULT 0,
  locked_until BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  ip TEXT,
  status TEXT NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS audit_log (
  id BIGSERIAL PRIMARY KEY,
  company_id TEXT,
  user_id TEXT,
  device_id TEXT,
  action TEXT NOT NULL,
  detail JSONB,
  ip TEXT,
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS devices_company_idx ON devices(company_id);
CREATE INDEX IF NOT EXISTS sessions_company_idx ON sessions(company_id, started_at DESC);
`);

  // Planes comerciales. Los precios son referenciales: se validan con clientes antes de lanzar.
  const plans = [
    ['basico', 'Básico', 1, 1, false, false],
    ['negocio', 'Negocio', 5, 3, true, true],
    ['multisede', 'Multisede', 20, 10, true, true]
  ];
  for (const p of plans) {
    await run(`INSERT INTO plans (id, name, max_devices, max_users, file_transfer, session_history)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, max_devices = EXCLUDED.max_devices,
        max_users = EXCLUDED.max_users, file_transfer = EXCLUDED.file_transfer, session_history = EXCLUDED.session_history`, p);
  }
}

// La auditoría nunca debe tumbar una petición.
function audit({ companyId = null, userId = null, deviceId = null, action, detail = null, ip = null }) {
  run('INSERT INTO audit_log (company_id, user_id, device_id, action, detail, ip) VALUES (?, ?, ?, ?, ?, ?)',
    [companyId, userId, deviceId, action, detail ? JSON.stringify(detail) : null, ip])
    .catch((e) => console.error('audit', e.message));
}

module.exports = { pool, all, get, run, init, audit };
