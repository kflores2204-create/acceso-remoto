'use strict';
// Transferencia de archivos por un DataChannel ("files"), en ambos sentidos.
// Protocolo: {t:'start', id, name, size} → trozos binarios → {t:'end', id}. Uno a la vez por sentido.
(function () {
  const CHUNK = 16 * 1024;
  const HIGH_WATER = 1024 * 1024;

  function waitDrain(channel) {
    if (channel.bufferedAmount < HIGH_WATER) return Promise.resolve();
    return new Promise((resolve) => {
      channel.bufferedAmountLowThreshold = HIGH_WATER / 4;
      const done = () => { channel.removeEventListener('bufferedamountlow', done); resolve(); };
      channel.addEventListener('bufferedamountlow', done);
    });
  }

  function createSender(channel) {
    let queue = Promise.resolve();
    // file: { name, size, read(offset, length) -> Promise<ArrayBuffer> }
    return function send(file, onProgress) {
      queue = queue.then(async () => {
        const id = Math.random().toString(36).slice(2);
        channel.send(JSON.stringify({ t: 'start', id, name: file.name, size: file.size }));
        let sent = 0;
        while (sent < file.size) {
          if (channel.readyState !== 'open') throw new Error('Se cerró la conexión');
          const buf = await file.read(sent, Math.min(CHUNK, file.size - sent));
          await waitDrain(channel);
          channel.send(buf);
          sent += buf.byteLength;
          onProgress && onProgress({ id, name: file.name, size: file.size, done: sent });
        }
        channel.send(JSON.stringify({ t: 'end', id }));
        onProgress && onProgress({ id, name: file.name, size: file.size, done: sent, finished: true });
      }).catch((e) => onProgress && onProgress({ name: file.name, error: e.message }));
      return queue;
    };
  }

  // sink: { begin({id,name,size}) , chunk(id, Uint8Array), end(id) } — puede devolver promesas.
  function attachReceiver(channel, sink, onProgress, allowed = () => true) {
    channel.binaryType = 'arraybuffer';
    let current = null;
    let chain = Promise.resolve();
    channel.addEventListener('message', (e) => {
      const data = e.data;
      chain = chain.then(async () => {
        if (typeof data === 'string') {
          let m; try { m = JSON.parse(data); } catch { return; }
          if (m.t === 'start') {
            if (!allowed()) { current = { skip: true }; return; }
            current = { id: m.id, name: String(m.name || 'archivo'), size: Number(m.size) || 0, done: 0 };
            await sink.begin(current);
          } else if (m.t === 'end' && current) {
            if (!current.skip) {
              await sink.end(current.id);
              onProgress && onProgress({ ...current, finished: true });
            }
            current = null;
          }
        } else if (current && !current.skip) {
          const bytes = new Uint8Array(data);
          current.done += bytes.byteLength;
          await sink.chunk(current.id, bytes);
          onProgress && onProgress({ ...current });
        }
      }).catch((err) => onProgress && onProgress({ name: current?.name, error: err.message }));
    });
  }

  // Archivo elegido con <input type="file"> (navegador).
  const fromBrowserFile = (f) => ({ name: f.name, size: f.size, read: (o, l) => f.slice(o, o + l).arrayBuffer() });

  // Portapapeles de texto compartido: revisa cambios cada segundo y evita el eco.
  function clipboardSync(channel, readFn, writeFn) {
    let last = null;
    const timer = setInterval(async () => {
      if (channel.readyState !== 'open') return;
      const text = await readFn();
      if (typeof text === 'string' && text && text !== last && text.length < 100000) {
        last = text;
        channel.send(JSON.stringify({ t: 'clip', text }));
      }
    }, 1000);
    readFn().then((t) => { last = t; });
    return {
      onMessage(m) { if (m.t === 'clip' && typeof m.text === 'string') { last = m.text; writeFn(m.text); } },
      stop() { clearInterval(timer); }
    };
  }

  const fmtSize = (n) => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;

  window.Transfer = { createSender, attachReceiver, fromBrowserFile, clipboardSync, fmtSize };
})();
