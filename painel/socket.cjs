'use strict';

const { createServer, connect } = require('node:net');
const { chmodSync, lstatSync, unlinkSync } = require('node:fs');

const limit = 512 * 1024;
const failure = message => Object.assign(new Error(message), { public: true });

function readPacket(socket, receive) {
  let text = '';
  socket.setEncoding('utf8');
  socket.on('data', chunk => {
    text += chunk;
    if (text.length > limit) return socket.destroy();
    const end = text.indexOf('\n');
    if (end < 0) return;
    socket.removeAllListeners('data');
    let value;
    try { value = JSON.parse(text.slice(0, end)); }
    catch { return socket.destroy(); }
    receive(value);
  });
}

function call(path, action, data = {}, timeout = 2500) {
  return new Promise((resolve, reject) => {
    const socket = connect(path);
    socket.setTimeout(timeout, () => socket.destroy(Object.assign(new Error('Tempo esgotado.'), {code:'ETIMEDOUT'})));
    socket.on('error', reject);
    socket.on('close', () => reject(Object.assign(new Error('Serviço local fechado.'), {code:'ECONNRESET'})));
    socket.on('connect', () => socket.write(JSON.stringify({action, data}) + '\n'));
    readPacket(socket, response => {
      if (response.ok) resolve(response.value);
      else reject(failure(response.error));
      socket.end();
    });
  });
}

// Each caller holds the lock for its own service before replacing a stale socket.
function listen(path, handle) {
  const stat = lstatSync(path, {throwIfNoEntry:false});
  if (stat?.isSocket()) unlinkSync(path);
  const clients = new Set();
  const server = createServer(socket => {
    clients.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => clients.delete(socket));
    socket.setTimeout(24000, () => socket.destroy());
    readPacket(socket, async packet => {
      try { socket.end(JSON.stringify({ok:true, value:await handle(packet.action, packet.data)}) + '\n'); }
      catch (error) {
        socket.end(JSON.stringify({ok:false, error:error.public ? error.message : 'Não consegui concluir. Confira o bot no Termux.'}) + '\n');
      }
    });
  });
  const ready = new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => {
      try { chmodSync(path,0o600); resolve(); }
      catch (error) { reject(error); server.close(); }
    });
  });
  return {ready, stop() {
    server.close();
    for (const socket of clients) socket.destroy();
  }};
}

module.exports = {call, listen, failure};
