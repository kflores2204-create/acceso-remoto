'use strict';
const $ = (id) => document.getElementById(id);
const A = window.app;
let state = null;
let me = null;

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.add('hidden'), 4500);
}
const fmtId = (s) => String(s || '').replace(/\D/g, '').replace(/(\d{3})(?=\d)/g, '$1 ').trim();

async function render() {
  state = await A.state();
  $('serverUrl').value = state.serverUrl;
  const logged = !!state.user;
  $('loginView').classList.toggle('hidden', logged);
  $('appView').classList.toggle('hidden', !logged);
  $('hostWhileOut').textContent = state.host ? `Este equipo sigue aceptando conexiones. Su ID es ${state.host.deviceCode}.` : '';
  if (!logged) return;
  $('who').textContent = state.user.email;
  renderHost();
  await loadAccount();
}

function renderHost() {
  const h = state.host;
  $('hostOff').classList.toggle('hidden', !!h);
  $('hostOn').classList.toggle('hidden', !h);
  if (!h) { if (!$('hostName').value) $('hostName').value = state.hostname || ''; return; }
  $('myId').textContent = h.deviceCode;
  renderHostStatus(state.hostStatus || {});
}

function renderHostStatus(s) {
  $('myDot').classList.toggle('on', !!s.online);
  $('myState').textContent = s.online ? 'Listo para recibir conexiones' : 'Conectando con el servidor…';
  if (s.requireApproval !== undefined) $('approval').checked = !!s.requireApproval;
  $('sessionBox').classList.toggle('hidden', !s.inSession);
  $('sessionWho').textContent = s.from || '';
  $('hostSendBtn').classList.toggle('hidden', !s.fileTransfer);
}

async function loadAccount() {
  const r = await A.api('GET', '/me');
  if (!r.ok) { if (r.status === 401) return render(); return toast(r.error); }
  me = r.data;
  $('planInfo').textContent = `${me.company.name} · Plan ${me.plan.name} · ${me.usage.devices}/${me.plan.max_devices} equipos`;
  await loadDevices();
}

async function loadDevices() {
  const r = await A.api('GET', '/devices');
  const box = $('devices');
  if (!r.ok) { box.textContent = r.error; return; }
  box.replaceChildren();
  if (!r.data.length) { box.innerHTML = '<p class="muted">Aún no tienes equipos activados.</p>'; return; }
  for (const d of r.data) {
    const row = document.createElement('div');
    row.className = 'dev';
    const dot = document.createElement('span'); dot.className = 'dot' + (d.online ? ' on' : '');
    const name = document.createElement('span'); name.textContent = d.name + (state.host?.deviceId === d.id ? ' (este equipo)' : '');
    const sp = document.createElement('span'); sp.className = 'spacer';
    const code = document.createElement('span'); code.className = 'code'; code.textContent = d.device_code;
    row.append(dot, name, sp, code);
    row.title = d.online ? 'Clic para usar este ID' : 'Desconectado';
    row.onclick = () => { $('remoteId').value = d.device_code; $('remoteKey').focus(); };
    box.append(row);
  }
}

// ---------- Ingreso ----------
$('loginForm').onsubmit = async (e) => {
  e.preventDefault();
  $('loginError').textContent = '';
  $('loginBtn').disabled = true;
  $('loginBtn').textContent = 'Ingresando…';
  const r = await A.login($('email').value, $('password').value);
  $('loginBtn').disabled = false;
  $('loginBtn').textContent = 'Ingresar';
  if (!r.ok) {
    $('loginError').textContent = r.status ? r.error : 'No se pudo contactar al servidor. Si estaba en reposo, espera un minuto y reintenta.';
    return;
  }
  $('password').value = '';
  render();
};
$('registerLink').onclick = () => A.openConsole();
$('saveServer').onclick = async () => {
  const r = await A.setServer($('serverUrl').value);
  $('serverError').textContent = r.ok ? '' : r.error;
  if (r.ok) toast('Servidor guardado.');
};
$('logoutBtn').onclick = async () => { await A.logout(); render(); };
$('consoleBtn').onclick = () => A.openConsole();

// ---------- Este equipo ----------
$('activateForm').onsubmit = async (e) => {
  e.preventDefault();
  $('activateError').textContent = '';
  if ($('hostKey').value !== $('hostKey2').value) { $('activateError').textContent = 'Las claves no coinciden.'; return; }
  $('activateBtn').disabled = true;
  const r = await A.activateHost($('hostName').value.trim(), $('hostKey').value);
  $('activateBtn').disabled = false;
  if (!r.ok) { $('activateError').textContent = r.error; return; }
  $('hostKey').value = $('hostKey2').value = '';
  toast(`Equipo activado. Tu ID es ${r.data.deviceCode}`);
  render();
};

$('approval').onchange = async () => {
  if (!state.host) return;
  const r = await A.api('PATCH', `/devices/${state.host.deviceId}`, { requireApproval: $('approval').checked });
  if (!r.ok) { toast(r.error); $('approval').checked = !$('approval').checked; }
};

$('keyForm').onsubmit = async (e) => {
  e.preventDefault();
  $('keyError').textContent = ''; $('keyOk').textContent = '';
  const r = await A.changeKey($('newKey').value);
  if (r.ok) { $('keyOk').textContent = 'Clave actualizada.'; $('newKey').value = ''; } else $('keyError').textContent = r.error;
};

$('removeHostBtn').onclick = async () => {
  const r = await A.removeHost();
  if (!r.ok) return toast(r.error);
  if (r.data) { toast('Este equipo ya no acepta conexiones.'); render(); }
};
$('recvBtn').onclick = () => A.openReceived();
$('hostEndBtn').onclick = () => A.endSession();
$('hostSendBtn').onclick = async () => { const r = await A.hostSendFiles(); if (r.ok) toast(`Enviando ${r.count} archivo(s)…`); else if (r.error) toast(r.error); };

// ---------- Conectar ----------
$('remoteId').addEventListener('input', (e) => { e.target.value = fmtId(e.target.value).slice(0, 11); });
$('connectForm').onsubmit = async (e) => {
  e.preventDefault();
  $('connectError').textContent = '';
  const r = await A.openSession($('remoteId').value, $('remoteKey').value);
  if (!r.ok) { $('connectError').textContent = r.error; return; }
  $('remoteKey').value = '';
};
$('refreshBtn').onclick = () => loadAccount();

// ---------- Eventos del proceso principal ----------
A.on('host-status', (s) => { if (state) { state.hostStatus = s; if (state.host) renderHostStatus(s); } });
A.on('host-session', () => {});
A.on('notice', (msg) => { toast(msg); render(); });

render();
setInterval(() => { if (state?.user && !document.hidden) loadDevices(); }, 15000);
