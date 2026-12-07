// =====================================================================
//  ws-hub.js - Hub WebSocket Dua Arah Real-Time + Heartbeat Ping 15 Detik
//  & Watchdog Deteksi Putus Fisik / Kabel ESP32 Warga (Timeout 15 Detik)
//
//  Melayani:
//    - /ws   : Website Dashboard, Aplikasi HP Warga, Aplikasi HP Satpam
//    - /node : ESP32 Warga & ESP32 Pos Satpam
//
//  Mekanisme Ping 15 Detik & Watchdog Fisik:
//    1. Setiap 15 detik server mengirim JSON { type:"ping", ts, seq }
//       sekaligus frame protokol WS ping ke seluruh klien (Warga, Satpam,
//       Dashboard, ESP32 Pos, dan ESP32 Warga) untuk memastikan jaringan
//       lokal antara Warga <-> Server <-> Satpam tetap terhubung.
//    2. Khusus untuk perangkat ESP32 Warga: jika dalam 15 detik sejak ping
//       dikirim (atau sejak koneksi terputus) ESP32 Warga TIDAK mengirimkan
//       kembali balasan ping/pong, sistem otomatis memicu ALERT ke Satpam
//       agar segera mengecek kondisi fisik perangkat, catu daya, atau kabel.
// =====================================================================
const { WebSocketServer, WebSocket } = require('ws');

const PING_INTERVAL_MS = 15000; // Kirim ping setiap 15 detik
const PONG_TIMEOUT_MS = 15000;  // Batas tunggu balasan ping ESP32 Warga: 15 detik

function isEsp32WargaMeta(meta) {
  if (!meta) return false;
  const role = String(meta.role || '').toLowerCase();
  const id = String(meta.id || '').toLowerCase();
  if (role === 'esp32-warga' || role === 'warga-node' || role === 'node-warga') return true;
  if (role === 'pos' || role === 'esp32-pos' || role === 'satpam' || role === 'dashboard' || role === 'warga' || role === 'warga-login' || role === 'web') {
    return false;
  }
  if (meta.endpoint === '/node' && !id.includes('pos')) return true;
  return false;
}

function createWsHub({ server, engine, getCombinedActiveAlarms, onSecurityMode, getSyncEngine, port = 12212 }) {
  const wss = new WebSocketServer({ noServer: true });
  const clients = new Map();             // ws -> meta
  const monitoredWargaNodes = new Map(); // nodeKey ("key/id") -> watchdog record
  let pingSeq = 0;
  let lastPingCycleAt = null;
  let totalPingCycles = 0;

  server.on('upgrade', (req, socket, head) => {
    let pathname = '/';
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch (e) { /* abaikan */ }

    if (pathname === '/ws' || pathname === '/node') {
      wss.handleUpgrade(req, socket, head, (ws) => {
        ws._endpoint = pathname;
        wss.emit('connection', ws, req);
      });
    } else {
      socket.destroy();
    }
  });

  function sendJson(ws, obj) {
    if (ws && ws.readyState === 1) {
      try { ws.send(JSON.stringify(obj)); } catch (e) { /* abaikan */ }
    }
  }

  function broadcast(obj, filterFn = null) {
    const raw = JSON.stringify(obj);
    for (const [ws, meta] of clients.entries()) {
      if (ws.readyState !== 1) continue;
      if (filterFn && !filterFn(meta, ws)) continue;
      try { ws.send(raw); } catch (e) { /* abaikan */ }
    }
  }

  function getHeartbeatSummary() {
    let wargaAppCount = 0;
    let satpamAppCount = 0;
    let dashboardCount = 0;
    let esp32WargaOnline = 0;
    let esp32PosOnline = 0;

    for (const meta of clients.values()) {
      const r = String(meta.role || '').toLowerCase();
      if (isEsp32WargaMeta(meta)) esp32WargaOnline++;
      else if (r === 'pos' || r === 'esp32-pos' || (meta.endpoint === '/node' && String(meta.id).toLowerCase().includes('pos'))) esp32PosOnline++;
      else if (r.startsWith('warga')) wargaAppCount++;
      else if (r === 'satpam') satpamAppCount++;
      else if (r === 'dashboard') dashboardCount++;
    }

    const wargaSideTotal = wargaAppCount + esp32WargaOnline;
    const satpamSideTotal = satpamAppCount + dashboardCount + esp32PosOnline;

    const trackedNodes = Array.from(monitoredWargaNodes.values()).map((n) => ({
      nodeKey: n.nodeKey,
      id: n.id,
      key: n.key,
      house: n.house,
      name: n.name,
      status: n.status,
      rttMs: n.rttMs,
      lastPingSentAt: n.lastPingSentAt,
      lastPongAt: n.lastPongAt,
      alertedOffline: n.alertedOffline,
      awaitingPongMs: n.awaitingPongSince ? Math.max(0, Date.now() - n.awaitingPongSince) : 0,
    }));

    return {
      pingIntervalMs: PING_INTERVAL_MS,
      pongTimeoutMs: PONG_TIMEOUT_MS,
      lastPingCycleAt,
      totalPingCycles,
      wsClients: clients.size,
      wargaAppCount,
      satpamAppCount,
      dashboardCount,
      esp32WargaOnline,
      esp32PosOnline,
      wargaSideTotal,
      satpamSideTotal,
      localLinkActive: clients.size > 0,
      wargaSatpamBridged: wargaSideTotal > 0 && satpamSideTotal > 0,
      trackedWargaNodes: trackedNodes,
    };
  }

  function broadcastHeartbeatUpdate() {
    const summary = getHeartbeatSummary();
    broadcast(
      { type: 'heartbeat', ...summary },
      (m) => m.role === 'dashboard' || m.role === 'satpam'
    );
  }

  // ---------- Watchdog Alert 15 Detik untuk ESP32 Warga ----------
  async function fireEsp32WargaOfflineAlert(node, reason) {
    if (!node || node.alertedOffline) return;
    if (!engine.isWebsocketLineEnabled()) return;

    node.alertedOffline = true;
    node.status = 'offline-alert';
    if (node.pongTimer) { clearTimeout(node.pongTimer); node.pongTimer = null; }
    if (node.disconnectTimer) { clearTimeout(node.disconnectTimer); node.disconnectTimer = null; }

    const targetKey = node.key && node.key !== 'ALL' ? node.key : 'malang';
    const houseLabel = node.house || node.id || '?';

    engine.setDeviceStatus(targetKey, node.id, 'offline', {
      role: 'esp32-warga',
      house: houseLabel,
      rttMs: null,
      watchdogAlerted: true,
      offlineReason: reason,
    });

    console.warn(
      `[WATCHDOG-15S] ALERT FISIK/KABEL! ESP32 Warga "${node.id}" (Perumahan=${targetKey}, Rumah=${houseLabel}) ${reason}. Mengirim peringatan ke Satpam!`
    );

    await engine.trigger(targetKey, {
      via: 'websocket-watchdog',
      source: 'watchdog-ping-15s',
      priority: 'darurat',
      name: `${node.name || 'Perangkat ESP32 Warga'} (${node.id})`,
      houseNumber: houseLabel,
      message: `PERINGATAN PERANGKAT / KABEL OFFLINE: ESP32 Warga Rumah ${houseLabel} tidak mengirimkan kembali ping dalam 15 detik (${reason}). Satpam harap segera mengecek kondisi fisik perangkat, catu daya, atau kabel sensor!`,
    });

    broadcastHeartbeatUpdate();
  }

  function registerOrRefreshWargaNode(ws, meta) {
    if (!isEsp32WargaMeta(meta)) return null;
    const key = meta.key && meta.key !== 'ALL' ? meta.key : 'malang';
    const nodeKey = `${key}/${meta.id}`;
    let node = monitoredWargaNodes.get(nodeKey);
    const now = Date.now();

    if (!node) {
      node = {
        nodeKey,
        key,
        id: meta.id,
        house: meta.house || meta.id,
        name: meta.name || 'Warga',
        ws,
        status: 'online',
        rttMs: meta.rttMs || 0,
        lastPingSentAt: 0,
        lastPongAt: now,
        awaitingPongSince: 0,
        alertedOffline: false,
        pongTimer: null,
        disconnectTimer: null,
      };
      monitoredWargaNodes.set(nodeKey, node);
    } else {
      node.ws = ws;
      node.key = key;
      node.house = meta.house || node.house || meta.id;
      if (meta.name) node.name = meta.name;
      node.status = 'online';
      node.lastPongAt = now;
      node.awaitingPongSince = 0;
      node.alertedOffline = false;
      if (node.pongTimer) { clearTimeout(node.pongTimer); node.pongTimer = null; }
      if (node.disconnectTimer) { clearTimeout(node.disconnectTimer); node.disconnectTimer = null; }
    }

    meta._wargaNodeKey = nodeKey;
    engine.setDeviceStatus(key, meta.id, 'online', {
      role: 'esp32-warga',
      house: node.house,
      rttMs: node.rttMs,
      lastPongAt: now,
      watchdogAlerted: false,
    });
    return node;
  }

  function markClientAlive(ws, meta, clientSentTs = null) {
    const now = Date.now();
    ws.isAlive = true;
    if (!meta) return;
    const refTs = clientSentTs && Number.isFinite(Number(clientSentTs)) ? Number(clientSentTs) : meta.lastPingSentAt;
    if (refTs > 0 && now >= refTs) {
      meta.rttMs = now - refTs;
    }
    meta.lastPongAt = now;
    meta.missedPings = 0;

    if (meta._wargaNodeKey && monitoredWargaNodes.has(meta._wargaNodeKey)) {
      const node = monitoredWargaNodes.get(meta._wargaNodeKey);
      node.lastPongAt = now;
      node.rttMs = meta.rttMs;
      node.awaitingPongSince = 0;
      node.status = 'online';
      node.alertedOffline = false;
      if (node.pongTimer) {
        clearTimeout(node.pongTimer);
        node.pongTimer = null;
      }
      if (node.disconnectTimer) {
        clearTimeout(node.disconnectTimer);
        node.disconnectTimer = null;
      }
      engine.setDeviceStatus(node.key, node.id, 'online', {
        role: 'esp32-warga',
        house: node.house,
        rttMs: node.rttMs,
        lastPongAt: now,
        watchdogAlerted: false,
      });
    } else if (meta.endpoint === '/node' || String(meta.role).startsWith('esp32') || meta.role === 'pos') {
      engine.setDeviceStatus(meta.key || 'pos', meta.id, 'online', {
        role: meta.role,
        house: meta.house || '-',
        rttMs: meta.rttMs,
        lastPongAt: now,
      });
    }
  }

  function sendPingToClient(ws, meta, seq) {
    if (!ws || ws.readyState !== 1) return;
    const now = Date.now();
    meta.lastPingSentAt = now;
    ws.isAlive = false;

    // 1. Kirim JSON ping level aplikasi (dibalas { type:"pong", ts } oleh Web, HP Warga, HP Satpam, & ESP32)
    sendJson(ws, { type: 'ping', seq, ts: now, intervalMs: PING_INTERVAL_MS });

    // 2. Kirim juga frame ping level protokol WebSocket (RFC 6455)
    try { ws.ping(); } catch (e) { /* abaikan */ }

    // 3. Jika ini adalah ESP32 Warga: pasang timer keras 15 detik!
    if (meta._wargaNodeKey && monitoredWargaNodes.has(meta._wargaNodeKey)) {
      const node = monitoredWargaNodes.get(meta._wargaNodeKey);
      if (node.ws !== ws) return;
      node.lastPingSentAt = now;
      if (!node.awaitingPongSince) node.awaitingPongSince = now;
      if (node.pongTimer) clearTimeout(node.pongTimer);

      node.pongTimer = setTimeout(() => {
        if (node.ws === ws && node.awaitingPongSince > 0 && Date.now() - node.awaitingPongSince >= PONG_TIMEOUT_MS - 100) {
          try { ws.terminate(); } catch (e) {}
          clients.delete(ws);
          fireEsp32WargaOfflineAlert(node, 'tidak mengirimkan kembali balasan ping dalam 15 detik').catch(() => {});
        }
      }, PONG_TIMEOUT_MS);
    }
  }

  // ---------- Penanganan Koneksi Masuk ----------
  wss.on('connection', (ws) => {
    const now = Date.now();
    ws.isAlive = true;

    const defaultRole = ws._endpoint === '/node' ? 'esp32-warga' : 'web';
    const meta = {
      id: defaultRole + '-' + Math.random().toString(16).slice(2, 8),
      role: defaultRole,
      key: 'ALL',
      house: '',
      name: '',
      endpoint: ws._endpoint,
      connectedAt: now,
      lastPingSentAt: 0,
      lastPongAt: now,
      rttMs: 0,
      missedPings: 0,
      _wargaNodeKey: null,
    };
    clients.set(ws, meta);

    ws.on('pong', () => {
      markClientAlive(ws, meta, meta.lastPingSentAt);
    });

    // Kirim status awal beserta konfigurasi heartbeat 15 detik
    const active = getCombinedActiveAlarms ? getCombinedActiveAlarms() : engine.list();
    const syncEng = getSyncEngine ? getSyncEngine() : null;
    sendJson(ws, {
      type: 'welcome',
      clientId: meta.id,
      serverTime: new Date().toISOString(),
      pingIntervalMs: PING_INTERVAL_MS,
      pongTimeoutMs: PONG_TIMEOUT_MS,
      ...engine.getLineModeInfo(),
      serverSettings: syncEng ? syncEng.getSettings() : null,
      sync: syncEng ? syncEng.getStatus() : null,
      heartbeat: getHeartbeatSummary(),
      alarms: active,
    });

    if (ws._endpoint === '/node' && engine.isWebsocketLineEnabled() && active.length > 0) {
      const cur = active[0];
      sendJson(ws, {
        type: 'alarm',
        state: 'ON',
        eventId: cur.eventId || cur.id,
        key: cur.key,
        perumahan: cur.perumahanNama || cur.key,
        rumah: cur.houseNumber || '-',
        sumber: cur.message || cur.priority || 'darurat',
        priority: cur.priority || 'darurat',
      });
    }

    ws.on('message', async (buf) => {
      let msg;
      try {
        msg = JSON.parse(buf.toString());
      } catch (e) {
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      // Setiap pesan valid dari klien menandakan koneksi masih hidup
      markClientAlive(ws, meta, msg.type === 'pong' ? msg.ts : null);

      // 1. Balasan Pong dari Klien (atas Ping 15 Detik Server)
      if (msg.type === 'pong') {
        if (meta.role === 'dashboard' || meta.role === 'satpam') {
          sendJson(ws, { type: 'heartbeat', ...getHeartbeatSummary() });
        }
        return;
      }

      // 2. Ping Aktif dari Klien -> Balas Pong Seketika
      if (msg.type === 'ping') {
        sendJson(ws, {
          type: 'pong',
          ts: msg.ts || Date.now(),
          serverTs: Date.now(),
          seq: msg.seq || 0,
        });
        return;
      }

      // 3. Handshake Identitas Klien / Perangkat IoT (Warga, Satpam, Dashboard, ESP32 Warga, ESP32 Pos)
      if (msg.type === 'hello') {
        if (msg.id) meta.id = String(msg.id).slice(0, 64);
        if (msg.role) meta.role = String(msg.role).slice(0, 32);
        if (msg.key) meta.key = String(msg.key).slice(0, 64);
        if (msg.house) meta.house = String(msg.house).slice(0, 32);
        if (msg.name) meta.name = String(msg.name).slice(0, 80);

        if (isEsp32WargaMeta(meta)) {
          registerOrRefreshWargaNode(ws, meta);
          // Kirim ping verifikasi pertama segera setelah ESP32 Warga tersambung
          sendPingToClient(ws, meta, ++pingSeq);
        } else if (meta.endpoint === '/node' || String(meta.role).startsWith('esp32') || meta.role === 'pos') {
          engine.setDeviceStatus(meta.key || 'pos', meta.id, 'online', {
            role: meta.role,
            house: meta.house || 'POS',
            rttMs: meta.rttMs,
            lastPongAt: Date.now(),
          });
        }

        console.log(`[WS ${meta.endpoint}] Terhubung: ${meta.id} (role=${meta.role}, key=${meta.key}${meta.house ? ', rumah=' + meta.house : ''})`);

        const curActive = getCombinedActiveAlarms ? getCombinedActiveAlarms() : engine.list();
        sendJson(ws, { type: 'line_mode', ...engine.getLineModeInfo() });
        if (engine.isWebsocketLineEnabled() && curActive.length > 0) {
          const cur = curActive[0];
          sendJson(ws, {
            type: 'alarm',
            state: 'ON',
            eventId: cur.eventId || cur.id,
            lineMode: engine.lineMode,
            key: cur.key,
            perumahan: cur.perumahanNama || cur.key,
            perumahanNama: cur.perumahanNama || cur.key,
            rumah: cur.houseNumber || '-',
            houseNumber: cur.houseNumber || '-',
            name: cur.name || 'Warga',
            sumber: cur.message || cur.priority || 'darurat',
            message: cur.message || '',
            priority: cur.priority || 'darurat',
            time: cur.time || '',
          });
        }
        broadcastHeartbeatUpdate();
        broadcast({ type: 'clients_update', wsClients: clients.size, heartbeat: getHeartbeatSummary() }, (m) => m.role === 'dashboard');
        return;
      }

      // 4. Ganti Mode Jalur / Pengaturan Server Langsung via WebSocket
      if ((msg.type === 'set_line_mode' || msg.type === 'update_server_settings') && (meta.role === 'dashboard' || meta.role === 'satpam')) {
        try {
          const sEng = getSyncEngine ? getSyncEngine() : null;
          if (sEng) {
            const settings = await sEng.updateSettings(msg, msg.by || `${meta.role} (WebSocket)`, 'websocket-local');
            sendJson(ws, { type: 'ack', action: msg.type, ok: true, settings, sync: sEng.getStatus() });
          } else if (msg.lineMode) {
            const info = engine.setLineMode(msg.lineMode, msg.by || 'WebSocket');
            sendJson(ws, { type: 'ack', action: msg.type, ok: true, ...info });
          }
        } catch (e) {
          sendJson(ws, { type: 'ack', action: msg.type, ok: false, error: e.message });
        }
        return;
      }

      if (msg.type === 'sync_now' && (meta.role === 'dashboard' || meta.role === 'satpam')) {
        const sEng = getSyncEngine ? getSyncEngine() : null;
        if (sEng) {
          const out = await sEng.syncNow(msg.by || `${meta.role} (WebSocket)`);
          sendJson(ws, { type: 'ack', action: 'sync_now', ...out });
        }
        return;
      }

      // 5. LINE 2 INPUT: Peringatan Panik dari Aplikasi HP Warga / Dashboard
      if (msg.type === 'panic') {
        const key = String(msg.key || meta.key || '').trim();
        if (!key || key === 'ALL') {
          sendJson(ws, { type: 'error', error: 'key perumahan wajib diisi.' });
          return;
        }
        const res = await engine.trigger(key, {
          eventId: msg.eventId,
          via: 'websocket',
          source: msg.source || 'app-ws',
          priority: ['darurat', 'penting', 'biasa'].includes(msg.priority) ? msg.priority : 'darurat',
          name: msg.name || 'Warga',
          houseNumber: msg.houseNumber != null ? String(msg.houseNumber) : '?',
          phoneNumber: msg.phoneNumber || '',
          message: msg.message || 'TOMBOL PANIK DITEKAN DARI APLIKASI',
          latitude: msg.latitude != null ? Number(msg.latitude) : null,
          longitude: msg.longitude != null ? Number(msg.longitude) : null,
          time: msg.time || '',
        });
        sendJson(ws, { type: 'ack', action: 'panic', ...res });
        return;
      }

      // 6. LINE 2 INPUT: Sensor Fisik dari ESP32 Warga (gas / door / button)
      if (msg.type === 'sensor') {
        const key = String(msg.key || meta.key || '').trim();
        if (!key) return;
        if (msg.house) meta.house = String(msg.house).slice(0, 32);
        if (msg.name) meta.name = String(msg.name).slice(0, 80);
        if (!meta._wargaNodeKey) registerOrRefreshWargaNode(ws, meta);

        const map = {
          gas: { priority: 'darurat', message: 'KEBOCORAN GAS / ASAP TERDETEKSI (MQ-2), nilai ' + (msg.value || '-') },
          door: { priority: 'penting', message: 'PINTU/JENDELA TERBUKA saat mode keamanan AKTIF (MC-38)' },
          button: { priority: 'darurat', message: 'TOMBOL PANIK FISIK DITEKAN' },
        };
        const m = map[msg.sensorType || msg.sumber];
        if (!m) return;
        const res = await engine.trigger(key, {
          eventId: msg.eventId,
          via: 'websocket',
          source: 'esp32:' + (msg.sensorType || msg.sumber),
          name: msg.name || 'Warga',
          houseNumber: msg.house || msg.houseNumber || '?',
          ...m,
        });
        sendJson(ws, { type: 'ack', action: 'sensor', ...res });
        return;
      }

      // 7. LINE 2 INPUT: Selesai / Matikan Alarm dari Satpam / Admin
      if (msg.type === 'finish') {
        const key = String(msg.key || meta.key || '').trim();
        if (!key) return;
        const res = await engine.finish(key, msg.by || 'Satpam (WebSocket)', {
          actionId: msg.actionId || msg.eventId,
          via: 'websocket',
        });
        sendJson(ws, { type: 'ack', action: 'finish', ...res });
        return;
      }

      // 8. Ubah Mode Keamanan Rumah (ARMED / DISARMED)
      if (msg.type === 'mode') {
        if (!engine.isWebsocketLineEnabled()) {
          sendJson(ws, { type: 'ack', action: 'mode', ok: false, blockedByLineMode: true, lineMode: engine.lineMode });
          return;
        }
        const key = String(msg.key || meta.key || '').trim();
        const house = String(msg.house || meta.house || '').trim();
        const mode = String(msg.mode || '').toUpperCase();
        if (key && house && (mode === 'ARMED' || mode === 'DISARMED')) {
          if (onSecurityMode) onSecurityMode(key, house, mode, msg.actionId);
          sendJson(ws, { type: 'ack', action: 'mode', ok: true, key, house, mode });
        }
      }
    });

    ws.on('close', () => {
      const m = clients.get(ws);
      clients.delete(ws);

      if (m && m._wargaNodeKey && monitoredWargaNodes.has(m._wargaNodeKey)) {
        const node = monitoredWargaNodes.get(m._wargaNodeKey);
        if (node.ws === ws) {
          node.ws = null;
          if (node.pongTimer) { clearTimeout(node.pongTimer); node.pongTimer = null; }

          if (!node.alertedOffline) {
            node.status = 'waiting-15s';
            node.awaitingPongSince = Date.now();
            engine.setDeviceStatus(node.key, node.id, 'waiting-ping', {
              role: 'esp32-warga',
              house: node.house,
              rttMs: null,
            });
            console.log(
              `[WATCHDOG-15S] Koneksi ESP32 Warga "${node.id}" (Rumah ${node.house}) terputus. Menunggu ping kembali maks 15 detik sebelum kirim alert Satpam...`
            );
            if (node.disconnectTimer) clearTimeout(node.disconnectTimer);
            node.disconnectTimer = setTimeout(() => {
              if (!node.ws && !node.alertedOffline) {
                fireEsp32WargaOfflineAlert(node, 'koneksi terputus & tidak mengirim ping kembali dalam 15 detik').catch(() => {});
              }
            }, PONG_TIMEOUT_MS);
          }
        }
      } else if (m && (m.endpoint === '/node' || String(m.role).startsWith('esp32') || m.role === 'pos')) {
        engine.setDeviceStatus(m.key || 'pos', m.id, 'offline', { role: m.role });
        console.log(`[WS ${m.endpoint}] Terputus : ${m.id}`);
      }

      broadcastHeartbeatUpdate();
      broadcast({ type: 'clients_update', wsClients: clients.size, heartbeat: getHeartbeatSummary() }, (c) => c.role === 'dashboard');
    });
  });

  // ---------- Siklus Heartbeat Ping Setiap 15 Detik ----------
  const heartbeatTimer = setInterval(() => {
    const seq = ++pingSeq;
    lastPingCycleAt = new Date().toISOString();
    totalPingCycles++;

    for (const [ws, meta] of clients.entries()) {
      if (ws.readyState !== 1) {
        clients.delete(ws);
        continue;
      }

      // Untuk klien non-ESP32-Warga (browser/HP): toleransi 2 siklus tidak merespons sebelum bersihkan soket mati
      if (!meta._wargaNodeKey && ws.isAlive === false) {
        meta.missedPings = (meta.missedPings || 0) + 1;
        if (meta.missedPings >= 2) {
          clients.delete(ws);
          try { ws.terminate(); } catch (e) { /* abaikan */ }
          continue;
        }
      }

      sendPingToClient(ws, meta, seq);
    }

    broadcastHeartbeatUpdate();
  }, PING_INTERVAL_MS);
  heartbeatTimer.unref();

  // ---------- Simulator Uji Watchdog ESP32 Warga Putus Ping 15 Detik ----------
  function simulateEsp32WargaTimeout({ key = 'malang', house = 'A-12', name = 'Simulasi ESP32 Warga', silenceDelayMs = 2000 } = {}) {
    const simId = `esp32-warga-${String(house).replace(/\s+/g, '')}`;
    const simWs = new WebSocket(`ws://127.0.0.1:${port}/node`);
    let muted = false;

    simWs.on('open', () => {
      simWs.send(JSON.stringify({
        type: 'hello',
        role: 'esp32-warga',
        id: simId,
        key,
        house,
        name,
      }));

      // Setelah silenceDelayMs, simulasi kabel putus / perangkat mati (berhenti membalas ping!)
      setTimeout(() => {
        muted = true;
        console.log(`[SIMULASI-WATCHDOG] Node "${simId}" (Rumah ${house}) sekarang berhenti membalas ping (simulasi kabel/perangkat putus)...`);
        // Kirim ping langsung ke node ini agar hitungan mundur 15 detik segera berjalan
        for (const [clientWs, meta] of clients.entries()) {
          if (meta.id === simId) {
            sendPingToClient(clientWs, meta, ++pingSeq);
          }
        }
      }, silenceDelayMs);
    });

    simWs.on('message', (data) => {
      if (muted) return; // Pura-pura mati / kabel putus -> tidak membalas pong!
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'ping') {
          simWs.send(JSON.stringify({ type: 'pong', ts: msg.ts, seq: msg.seq }));
        }
      } catch (e) {}
    });

    // Pastikan soket simulasi tertutup rapi setelah watchdog memutusnya
    setTimeout(() => {
      try { simWs.close(); } catch (e) {}
    }, silenceDelayMs + PONG_TIMEOUT_MS + 3000);

    return {
      ok: true,
      simulatedDeviceId: simId,
      key,
      house,
      timeoutSeconds: PONG_TIMEOUT_MS / 1000,
      message: `Node ${simId} (Rumah ${house}) tersambung, lalu berhenti merespons ping. Alert Satpam otomatis menyala dalam 15 detik.`,
    };
  }

  return {
    wss,
    PING_INTERVAL_MS,
    PONG_TIMEOUT_MS,
    get connectedClients() {
      return clients.size;
    },
    clientList() {
      return Array.from(clients.values()).map(({ _wargaNodeKey, ...pub }) => pub);
    },
    heartbeatSummary: getHeartbeatSummary,
    simulateEsp32WargaTimeout,
    broadcast,
  };
}

module.exports = createWsHub;
