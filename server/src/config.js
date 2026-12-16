const crypto = require('crypto');

const production = process.env.NODE_ENV === 'production' || !!process.env.RENDER;

// En producción el secreto de sesiones debe venir de una variable de entorno,
// porque el disco del servidor gratuito se borra en cada reinicio.
function loadSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  if (production) throw new Error('Falta la variable JWT_SECRET.');
  console.warn('JWT_SECRET no definido: se usa uno temporal (las sesiones se pierden al reiniciar).');
  return crypto.randomBytes(48).toString('hex');
}

// Servidores ICE que se entregan al visor y al agente.
// TURN es opcional; se configura para redes con CGNAT o firewall estricto.
function iceServers() {
  const list = [{ urls: (process.env.STUN_URLS || 'stun:stun.l.google.com:19302,stun:stun.cloudflare.com:3478').split(',') }];
  if (process.env.TURN_URL) {
    list.push({
      urls: process.env.TURN_URL.split(','),
      username: process.env.TURN_USER || '',
      credential: process.env.TURN_PASS || ''
    });
  }
  return list;
}

module.exports = {
  port: Number(process.env.PORT || 3000),
  production,
  databaseUrl: process.env.DATABASE_URL,
  databaseSsl: process.env.DATABASE_SSL !== 'false',
  jwtSecret: loadSecret(),
  iceServers,
  // Habilita el cambio de plan desde la consola sin pasarela de pago (solo para pruebas).
  demoPlanSwitch: process.env.DEMO_PLAN_SWITCH !== 'false',
  enrollCodeMinutes: 30,
  maxKeyFailures: 5,
  lockMinutes: 5
};
