'use strict';
const $ = (id) => document.getElementById(id);
let token = localStorage.getItem('ar_token');
let registering = false;

async function api(method, url, body) {
  const r = await fetch('/api' + url, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && url !== '/auth/login') { logout(); }
  if (!r.ok) { const e = new Error(data.error || 'Error inesperado'); e.status = r.status; e.code = data.code; throw e; }
  return data;
}

function el(tag, props = {}, ...children) {
  const n = document.createElement(tag);
  Object.assign(n, props);
  for (const c of children) n.append(c);
  return n;
}

// ---------- Ingreso ----------
$('toggleAuth').onclick = () => {
  registering = !registering;
  $('regFields').classList.toggle('hidden', !registering);
  $('authTitle').textContent = registering ? 'Crea la cuenta de tu negocio' : 'Ingresa a tu consola';
  $('authBtn').textContent = registering ? 'Crear cuenta' : 'Ingresar';
  $('toggleAuth').textContent = registering ? 'Ya tengo cuenta' : 'Crear cuenta de negocio';
  $('authError').textContent = '';
};

$('authForm').onsubmit = async (e) => {
  e.preventDefault();
  $('authError').textContent = '';
  try {
    const body = { email: $('email').value, password: $('password').value };
    if (registering) Object.assign(body, { companyName: $('companyName').value, ruc: $('ruc').value || undefined });
    const res = await api('POST', registering ? '/auth/register' : '/auth/login', body);
    token = res.token;
    localStorage.setItem('ar_token', token);
    start();
  } catch (err) { $('authError').textContent = err.message; }
};

function logout() {
  token = null;
  localStorage.removeItem('ar_token');
  $('app').classList.add('hidden');
  $('auth').classList.remove('hidden');
}
$('logout').onclick = logout;

// ---------- Consola ----------
let me = null;
async function loadMe() {
  me = await api('GET', '/me');
  $('companyTitle').textContent = me.company.name;
  $('userEmail').textContent = me.user.email;
  $('planName').textContent = me.plan.name;
  $('usageDevices').textContent = `${me.usage.devices} / ${me.plan.max_devices}`;
  $('usageUsers').textContent = `${me.usage.users} / ${me.plan.max_users}`;
  $('demoNote').classList.toggle('hidden', !me.demoPlanSwitch);
  renderPlans();
}

function renderPlans() {
  const box = $('plans');
  box.replaceChildren();
  for (const p of me.plans) {
    const current = p.id === me.plan.id;
    const ul = el('ul', {},
      el('li', { textContent: `${p.max_devices} equipo(s)` }),
      el('li', { textContent: `${p.max_users} usuario(s)` }),
      el('li', { textContent: p.session_history ? 'Historial de sesiones' : 'Sin historial' }),
      el('li', { textContent: p.file_transfer ? 'Transferencia de archivos (próximamente)' : 'Solo control remoto' }));
    const btn = el('button', { textContent: current ? 'Plan actual' : 'Cambiar a este plan', disabled: current || !me.demoPlanSwitch });
    if (!current) btn.className = 'secondary';
    btn.onclick = async () => {
      try { await api('POST', '/plan', { planId: p.id }); await refresh(); }
      catch (err) { alertBox(err.message); }
    };
    box.append(el('div', { className: 'plan' + (current ? ' current' : '') }, el('h3', { textContent: p.name }), ul, btn));
  }
}

function alertBox(msg) { $('devError').textContent = msg; setTimeout(() => { $('devError').textContent = ''; }, 6000); }

async function loadDevices() {
  const list = await api('GET', '/devices');
  const tbody = $('devices');
  tbody.replaceChildren();
  $('noDevices').classList.toggle('hidden', list.length > 0);
  for (const d of list) {
    const approval = el('input', { type: 'checkbox', checked: d.require_approval, title: 'Pedir que alguien acepte en el equipo' });
    approval.style.width = 'auto';
    approval.onchange = () => api('PATCH', `/devices/${d.id}`, { requireApproval: approval.checked }).catch((e) => alertBox(e.message));
    const connect = el('button', { textContent: 'Conectar', disabled: !d.online });
    connect.onclick = () => window.open(`viewer.html#${encodeURIComponent(d.id)}`, '_blank');
    const del = el('button', { textContent: 'Eliminar', className: 'secondary' });
    del.onclick = async () => {
      if (!confirm(`¿Eliminar "${d.name}" de tu cuenta? El agente quedará desvinculado.`)) return;
      try { await api('DELETE', `/devices/${d.id}`); await refresh(); } catch (e) { alertBox(e.message); }
    };
    tbody.append(el('tr', {},
      el('td', {}, el('span', { className: 'dot' + (d.online ? ' on' : '') }), d.online ? 'En línea' : 'Desconectado'),
      el('td', { textContent: d.name }),
      el('td', { className: 'code', textContent: d.device_code }),
      el('td', {}, approval),
      el('td', {}, el('div', { className: 'row' }, connect, del))));
  }
}

async function loadHistory() {
  const body = $('historyBody');
  try {
    const rows = await api('GET', '/sessions');
    if (!rows.length) { body.textContent = 'Todavía no hay sesiones.'; return; }
    const tbody = el('tbody');
    for (const s of rows) {
      tbody.append(el('tr', {},
        el('td', { textContent: s.started_at + ' UTC' }), el('td', { textContent: s.device || '(eliminado)' }),
        el('td', { textContent: s.user || '' }), el('td', { textContent: s.status }), el('td', { textContent: s.ip || '' })));
    }
    body.replaceChildren(el('table', {}, el('thead', {}, el('tr', {},
      el('th', { textContent: 'Inicio' }), el('th', { textContent: 'Equipo' }), el('th', { textContent: 'Usuario' }),
      el('th', { textContent: 'Estado' }), el('th', { textContent: 'IP' }))), tbody));
  } catch (err) { body.textContent = err.message; }
}

$('addDevice').onclick = async () => {
  try {
    const r = await api('POST', '/devices/enroll-code');
    $('enrollCode').textContent = r.code;
    $('enrollBox').classList.remove('hidden');
  } catch (err) {
    $('enrollBox').classList.add('hidden');
    alertBox(err.message);
  }
};

async function refresh() { await loadMe(); await loadDevices(); await loadHistory(); }

let timer;
async function start() {
  $('auth').classList.add('hidden');
  $('app').classList.remove('hidden');
  try { await refresh(); } catch { return; }
  clearInterval(timer);
  timer = setInterval(() => { if (token) loadDevices().catch(() => {}); }, 5000);
}

if (token) start(); else logout();
