// =====================================================================
//  mqtt-broker.js - Broker MQTT lokal (Aedes). Tetap jalan walau internet mati.
//  TCP 1883 (ESP32, aplikasi) dan WebSocket 8083 (opsional).
// =====================================================================
const net = require('net');
const http = require('http');
const aedes = require('aedes')();

module.exports = function startBroker({ port, wsPort, user, pass }) {
  aedes.authenticate = (client, username, password, cb) => {
    const ok = username === user && Buffer.from(password || '').toString() === pass;
    if (!ok) {
      const err = new Error('Auth gagal');
      err.returnCode = 4;
      console.warn('[MQTT] Login ditolak: ' + (client && client.id));
      return cb(err, false);
    }
    cb(null, true);
  };

  aedes.on('client', (c) => console.log('[MQTT] Terhubung : ' + c.id));
  aedes.on('clientDisconnect', (c) => console.log('[MQTT] Terputus  : ' + c.id));

  const tcpServer = net.createServer(aedes.handle);
  tcpServer.on('error', (err) => console.warn('[MQTT] Gagal bind TCP :' + port + ' -> ' + err.message));
  tcpServer.listen(port, () => console.log('[MQTT] Broker TCP  :' + port));

  if (wsPort) {
    const ws = require('websocket-stream');
    const httpServer = http.createServer();
    ws.createServer({ server: httpServer }, aedes.handle);
    httpServer.on('error', (err) => console.warn('[MQTT] Gagal bind WS  :' + wsPort + ' -> ' + err.message));
    httpServer.listen(wsPort, () => console.log('[MQTT] Broker WS   :' + wsPort));
  }
  return aedes;
};
