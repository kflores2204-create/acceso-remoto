'use strict';
const $ = (id) => document.getElementById(id);

async function init() {
  const cfg = await window.agent.getConfig();
  $('setup').classList.toggle('hidden', !!cfg);
  $('ready').classList.toggle('hidden', !cfg);
  if (cfg) {
    $('companyName').textContent = cfg.companyName || 'Acceso Remoto';
    $('deviceName').textContent = cfg.name || '';
    $('deviceCode').textContent = cfg.deviceCode || '— — —';
  }
}

window.agent.onStatus((s) => {
  if (s.revoked) $('revokedMsg').textContent = s.revoked;
  if (s.deviceCode) $('deviceCode').textContent = s.deviceCode;
  if (s.name) $('deviceName').textContent = s.name;
  $('dot').classList.toggle('on', !!s.online);
  $('stateText').textContent = s.inSession
    ? `Sesión remota activa: ${s.from}`
    : (s.online ? 'En línea, listo para recibir conexiones' : 'Sin conexión con el servidor, reintentando…');
  $('endBtn').classList.toggle('hidden', !s.inSession);
});

$('setupForm').onsubmit = async (e) => {
  e.preventDefault();
  $('setupError').textContent = '';
  if ($('accessKey').value !== $('accessKey2').value) { $('setupError').textContent = 'Las claves no coinciden.'; return; }
  $('setupBtn').disabled = true;
  const r = await window.agent.enroll({
    serverUrl: $('serverUrl').value, code: $('code').value.trim().toUpperCase(),
    name: $('name').value, accessKey: $('accessKey').value
  });
  $('setupBtn').disabled = false;
  if (r.error) { $('setupError').textContent = r.error; return; }
  init();
};

$('keyForm').onsubmit = async (e) => {
  e.preventDefault();
  $('keyError').textContent = ''; $('keyOk').textContent = '';
  const r = await window.agent.changeKey($('newKey').value);
  if (r.error) $('keyError').textContent = r.error;
  else { $('keyOk').textContent = 'Clave actualizada.'; $('newKey').value = ''; }
};

$('endBtn').onclick = () => window.agent.endSession();
$('unlinkBtn').onclick = async () => { const r = await window.agent.unlink(); if (r.ok) init(); };

init();
