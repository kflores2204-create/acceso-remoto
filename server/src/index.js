const http = require('http');
const path = require('path');
const express = require('express');
const config = require('./config');
const db = require('./db');
const api = require('./api');
const signaling = require('./signaling');
const presence = require('./presence');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use(express.json({ limit: '32kb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});
app.use('/api', api);

// Chequeo de salud: lo usan Render y el monitor externo que mantiene despierto el servidor.
// Hace una consulta real para que la base de datos también registre actividad.
app.get('/health', async (req, res) => {
  try {
    await db.get('SELECT 1 AS ok');
    res.json({ ok: true, agents: presence.agents.size, uptime: Math.round(process.uptime()) });
  } catch (e) {
    res.status(503).json({ ok: false, error: 'db' });
  }
});
app.use(express.static(path.join(__dirname, '..', 'public')));

const server = http.createServer(app);
signaling.attach(server);

async function start(port = config.port) {
  await db.init();
  await new Promise((r) => server.listen(port, r));
  console.log(`Servidor de acceso remoto escuchando en el puerto ${server.address().port}`);
  return server;
}

if (require.main === module) {
  start().catch((e) => { console.error('No se pudo iniciar:', e.message); process.exit(1); });
}

module.exports = { app, server, start, db };
