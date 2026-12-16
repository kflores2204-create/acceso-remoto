'use strict';
// Aviso visible mientras alguien controla el equipo. Cualquier persona frente a la PC puede cortar la sesión.
document.getElementById('from').textContent = new URLSearchParams(location.search).get('from') || '';
document.getElementById('end').onclick = () => window.agent.endSession();
