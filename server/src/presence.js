// Registro en memoria de agentes conectados. En producción con varios servidores,
// esto se mueve a Redis (pub/sub) para que cualquier nodo sepa dónde está cada agente.
const agents = new Map(); // deviceId -> ws

function send(ws, msg) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
}

module.exports = {
  agents,
  send,
  isOnline: (deviceId) => agents.has(deviceId),
  notifyAgent: (deviceId, msg) => send(agents.get(deviceId), msg),
  disconnectDevice(deviceId, reason) {
    const ws = agents.get(deviceId);
    if (ws) {
      send(ws, { t: 'revoked', reason });
      ws.close(4001, 'revoked');
      agents.delete(deviceId);
    }
  }
};
