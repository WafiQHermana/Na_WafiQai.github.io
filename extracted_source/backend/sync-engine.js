// =====================================================================
//  sync-engine.js - Mesin Pengaturan Server Identik (Lokal <-> Firebase)
//  & AutoSync 3-Arah (Offline Queue <-> Online Local <-> Firebase Cloud)
//
//  Fitur Utama:
//    1. Bidirectional Server Settings (server_settings/config di Firebase
//       & data/server-settings.json di Lokal) dengan konsep yang sama persis:
//       - Ubah dari Dashboard / API Lokal -> langsung berlaku di server &
//         otomatis disinkronkan ke Firebase (atau masuk antrean saat offline).
//       - Ubah dari Firebase / HP Admin Cloud -> langsung terdeteksi server
//         lokal melalui listener real-time & diterapkan ke seluruh klien WS.
//    2. Persistent Offline Outbox (data/sync-outbox.json):
//       - Semua perubahan saat offline (alarm, reset, tambah/hapus warga,
//         data perumahan, mode keamanan, setting server) tersimpan aman di
//         antrean lokal dan otomatis di-upload begitu internet/cloud aktif.
//    3. Smart Cloud Merge (Anti-Data-Loss & Anti-Collision):
//       - Saat internet pulih, data cloud tidak menimpa data offline yang
//         belum terkirim; antrean offline diprioritaskan dengan ID unik.
// =====================================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SETTINGS_FILE = path.join(__dirname, 'data', 'server-settings.json');
const OUTBOX_FILE = path.join(__dirname, 'data', 'sync-outbox.json');
const VALID_LINE_MODES = ['firebase', 'websocket', 'dual'];

function genSyncId(prefix = 'CFG') {
  return `${Date.now()}-${prefix}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

// Gabungkan daftar update path Firebase agar bebas konflik ancestor/descendant pada db.ref().update()
function compactFirebaseUpdates(pathValuePairs) {
  const map = new Map(); // normPath -> value

  for (const [rawPath, val] of pathValuePairs) {
    const p = String(rawPath || '').split('/').filter(Boolean).join('/');
    if (!p) continue;

    // 1. Jika ada descendant dari p yang sudah tercatat sebelumnya (mis. "a/b/status" lalu masuk "a/b"), hapus descendant lama
    for (const existingKey of Array.from(map.keys())) {
      if (existingKey === p || existingKey.startsWith(p + '/')) {
        map.delete(existingKey);
      }
    }

    // 2. Cek apakah ada ancestor dari p yang sudah tercatat sebagai objek (mis. "a/b" = {...} lalu masuk "a/b/status" = "selesai")
    let mergedIntoAncestor = false;
    const segs = p.split('/');
    for (let i = 1; i < segs.length; i++) {
      const anc = segs.slice(0, i).join('/');
      if (map.has(anc)) {
        const ancVal = map.get(anc);
        if (ancVal === null) {
          // Ancestor dihapus, abaikan atau bangun objek baru bila val !== null
          if (val === null) {
            mergedIntoAncestor = true;
            break;
          }
          map.delete(anc);
          break;
        }
        if (ancVal && typeof ancVal === 'object') {
          const rest = segs.slice(i);
          let cur = ancVal;
          for (let j = 0; j < rest.length - 1; j++) {
            if (!cur[rest[j]] || typeof cur[rest[j]] !== 'object') cur[rest[j]] = {};
            cur = cur[rest[j]];
          }
          const leaf = rest[rest.length - 1];
          if (val === null) delete cur[leaf];
          else cur[leaf] = JSON.parse(JSON.stringify(val));
          mergedIntoAncestor = true;
          break;
        }
      }
    }

    if (!mergedIntoAncestor) {
      map.set(p, val === null ? null : JSON.parse(JSON.stringify(val)));
    }
  }

  return Object.fromEntries(map.entries());
}

// Terapkan path bergaya Firebase ("perumahan/malang/users/u1" -> nilai / null) ke objek state lokal
function applyPathToState(rootState, fbPath, value) {
  const parts = String(fbPath || '').split('/').filter(Boolean);
  if (!parts.length) return;

  // Mapping root Firebase ke struktur store.state ({ perumahan, daftar, quick })
  let target = rootState;
  let mapped = parts.slice();
  if (mapped[0] === 'daftar_perumahan') {
    mapped[0] = 'daftar';
  } else if (mapped[0] === 'global_quick_messages') {
    mapped[0] = 'quick';
  } else if (mapped[0] !== 'perumahan') {
    // Path di luar store.state (mis. server_settings/config) tidak disimpan di cache perumahan
    return;
  }

  for (let i = 0; i < mapped.length - 1; i++) {
    const seg = mapped[i];
    if (!target[seg] || typeof target[seg] !== 'object') {
      if (value === null) return; // sudah tidak ada
      target[seg] = {};
    }
    target = target[seg];
  }

  const last = mapped[mapped.length - 1];
  if (value === null) {
    delete target[last];
  } else {
    target[last] = JSON.parse(JSON.stringify(value));
  }
}

class SyncEngine {
  constructor({ db, monitor, engine, store, getLanIps, port }) {
    this.db = db;
    this.monitor = monitor;
    this.engine = engine;
    this.store = store;
    this.getLanIps = getLanIps || (() => []);
    this.port = port || 12212;

    this.seenSyncIds = new Set();
    this.outbox = []; // [{ id, atMs, label, updates: { path: val }, attempts }]
    this.isFlushing = false;
    this.fbSocketConnected = false;
    this.lastSyncedAt = null;
    this.lastSyncSource = 'boot';
    this.lastSyncError = '';
    this.totalSyncedCount = 0;
    this.onBroadcast = null; // (payload, filterFn) => void
    this._cloudNotifyTimer = null;

    const lanIps = this.getLanIps();
    const primaryIp = lanIps[0] || 'localhost';

    this.settings = {
      syncId: genSyncId('CFG'),
      lineMode: this.engine ? this.engine.lineMode : 'dual',
      autoSync: true,
      publicUrl: '',
      serverHost: primaryIp,
      serverPort: this.port,
      httpUrl: `http://${primaryIp}:${this.port}`,
      wsAppUrl: `ws://${primaryIp}:${this.port}/ws`,
      wsNodeUrl: `ws://${primaryIp}:${this.port}/node`,
      lanIps,
      updatedAt: new Date().toISOString(),
      updatedAtMs: 0, // 0 saat awal agar setting cloud yang lebih baru bisa masuk bila belum ada file lokal
      updatedBy: 'system',
      origin: 'local-server',
    };

    this._loadLocalSettings();
    this._loadOutbox();
    this._refreshNetworkEndpoints();

    // Sinkronkan lineMode awal dari server-settings ke AlertEngine bila ada
    if (this.engine && VALID_LINE_MODES.includes(this.settings.lineMode) && this.engine.lineMode !== this.settings.lineMode) {
      this.engine.lineMode = this.settings.lineMode;
      this.engine.saveLineMode();
    }

    this._attachListeners();
  }

  _refreshNetworkEndpoints() {
    const lanIps = this.getLanIps();
    const primaryIp = lanIps[0] || this.settings.serverHost || 'localhost';
    const customBase = String(this.settings.publicUrl || '').trim().replace(/\/+$/, '');
    let httpUrl = `http://${primaryIp}:${this.port}`;
    let wsAppUrl = `ws://${primaryIp}:${this.port}/ws`;
    let wsNodeUrl = `ws://${primaryIp}:${this.port}/node`;

    if (customBase) {
      try {
        const u = new URL(/^https?:\/\//i.test(customBase) ? customBase : 'http://' + customBase);
        const wsProto = u.protocol === 'https:' ? 'wss:' : 'ws:';
        httpUrl = u.origin;
        wsAppUrl = `${wsProto}//${u.host}/ws`;
        wsNodeUrl = `${wsProto}//${u.host}/node`;
      } catch (e) { /* gunakan LAN IP */ }
    }

    this.settings.lanIps = lanIps;
    this.settings.serverHost = primaryIp;
    this.settings.serverPort = this.port;
    this.settings.httpUrl = httpUrl;
    this.settings.wsAppUrl = wsAppUrl;
    this.settings.wsNodeUrl = wsNodeUrl;
  }

  _rememberSyncId(id) {
    if (!id) return;
    this.seenSyncIds.add(id);
    if (this.seenSyncIds.size > 600) {
      const arr = Array.from(this.seenSyncIds).slice(-400);
      this.seenSyncIds = new Set(arr);
    }
  }

  _loadLocalSettings() {
    try {
      const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
      if (raw && typeof raw === 'object') {
        if (VALID_LINE_MODES.includes(raw.lineMode)) this.settings.lineMode = raw.lineMode;
        if (typeof raw.autoSync === 'boolean') this.settings.autoSync = raw.autoSync;
        if (typeof raw.publicUrl === 'string') this.settings.publicUrl = raw.publicUrl;
        if (raw.syncId) {
          this.settings.syncId = raw.syncId;
          this._rememberSyncId(raw.syncId);
        }
        if (raw.updatedAt) this.settings.updatedAt = raw.updatedAt;
        if (Number.isFinite(raw.updatedAtMs)) this.settings.updatedAtMs = raw.updatedAtMs;
        if (raw.updatedBy) this.settings.updatedBy = raw.updatedBy;
        if (raw.origin) this.settings.origin = raw.origin;
      }
    } catch (e) { /* belum ada file server-settings.json */ }
  }

  _saveLocalSettings() {
    try {
      fs.writeFileSync(SETTINGS_FILE, JSON.stringify(this.settings, null, 2));
    } catch (e) { /* abaikan */ }
  }

  _loadOutbox() {
    try {
      const raw = JSON.parse(fs.readFileSync(OUTBOX_FILE, 'utf8'));
      if (Array.isArray(raw)) {
        this.outbox = raw.slice(-500);
      }
    } catch (e) {
      this.outbox = [];
    }
  }

  _saveOutbox() {
    try {
      if (this.outbox.length > 500) this.outbox = this.outbox.slice(-500);
      fs.writeFileSync(OUTBOX_FILE, JSON.stringify(this.outbox));
    } catch (e) { /* abaikan */ }
  }

  isCloudReachable() {
    return Boolean(this.db && (this.monitor.online || this.fbSocketConnected));
  }

  getSettings() {
    this._refreshNetworkEndpoints();
    return {
      ...this.settings,
      firebaseEnabled: this.engine ? this.engine.isFirebaseLineEnabled() : true,
      websocketEnabled: this.engine ? this.engine.isWebsocketLineEnabled() : true,
    };
  }

  getStatus() {
    const mode = this.monitor.online
      ? (this.fbSocketConnected ? 'online-cloud' : 'online-wan')
      : 'offline-local';
    return {
      syncState: this.isFlushing ? 'syncing' : (this.outbox.length > 0 ? 'queued' : (this.isCloudReachable() ? 'synced' : 'offline-ready')),
      connectionTier: mode,
      online: Boolean(this.monitor.online),
      cloudConnected: Boolean(this.fbSocketConnected),
      autoSync: Boolean(this.settings.autoSync),
      pendingOutbox: this.outbox.length,
      lastSyncedAt: this.lastSyncedAt,
      lastSyncSource: this.lastSyncSource,
      lastSyncError: this.lastSyncError,
      totalSyncedCount: this.totalSyncedCount,
    };
  }

  _broadcastState() {
    if (!this.onBroadcast) return;
    this.onBroadcast({
      type: 'server_settings',
      settings: this.getSettings(),
      sync: this.getStatus(),
    });
  }

  // ---------- Listener Real-Time ke Firebase Cloud ----------
  _attachListeners() {
    if (!this.db) return;

    // 1. Pantau status koneksi socket langsung ke Google Firebase Cloud
    try {
      this.db.ref('.info/connected').on('value', (snap) => {
        const connected = Boolean(snap.val());
        const changed = this.fbSocketConnected !== connected;
        this.fbSocketConnected = connected;
        if (connected) {
          // Publikasikan info discovery endpoint server lokal ke Firebase agar aplikasi HP via Cloud tahu IP server!
          this._publishDiscoveryToCloud();
          if (this.settings.autoSync) {
            this.flushOutbox('firebase-connected').catch(() => {});
          }
        }
        if (changed) this._broadcastState();
      });
    } catch (e) {}

    // 2. Pantau perubahan internet WAN
    if (this.monitor) {
      this.monitor.on('change', (online) => {
        if (online && this.settings.autoSync) {
          this._publishDiscoveryToCloud();
          this.flushOutbox('wan-online').catch(() => {});
        }
        this._broadcastState();
      });
    }

    // 3. BIDIRECTIONAL SERVER SETTINGS LISTENER DARI FIREBASE CLOUD (server_settings/config)
    //    Selalu aktif bahkan ketika lineMode="websocket", supaya Admin tetap bisa
    //    mengubah setting server dari jarak jauh melalui Firebase Cloud!
    this.db.ref('server_settings/config').on(
      'value',
      (snap) => {
        const remote = snap.val();
        if (!remote || typeof remote !== 'object') {
          // Belum ada setting di Firebase Cloud -> inisialisasi dari setting lokal server!
          if (this.isCloudReachable()) {
            this._pushSettingsToCloud().catch(() => {});
          }
          return;
        }

        // Abaikan pantulan (echo) dari perubahan yang baru saja dikirim server ini sendiri
        if (remote.syncId && this.seenSyncIds.has(remote.syncId)) {
          return;
        }

        // Jika ada perubahan setting lokal yang masih mengantre di outbox offline dan lebih baru, jangan ditimpa!
        const hasNewerPendingCfg = this.outbox.some(
          (item) => item.updates && item.updates['server_settings/config'] && item.atMs > Number(remote.updatedAtMs || 0)
        );
        if (hasNewerPendingCfg) return;

        const remoteMs = Number(remote.updatedAtMs || 0);
        if (this.settings.updatedAtMs > 0 && remoteMs > 0 && remoteMs < this.settings.updatedAtMs) {
          // Versi lokal lebih baru -> dorong versi lokal ke Cloud bila autoSync aktif
          if (this.settings.autoSync && this.isCloudReachable()) {
            this._pushSettingsToCloud().catch(() => {});
          }
          return;
        }

        // Terapkan setting server yang masuk dari Firebase Cloud!
        if (remote.syncId) this._rememberSyncId(remote.syncId);
        const prevMode = this.settings.lineMode;
        const nextMode = VALID_LINE_MODES.includes(remote.lineMode) ? remote.lineMode : this.settings.lineMode;

        this.settings.syncId = remote.syncId || genSyncId('CFG');
        this.settings.lineMode = nextMode;
        if (typeof remote.autoSync === 'boolean') this.settings.autoSync = remote.autoSync;
        if (typeof remote.publicUrl === 'string') this.settings.publicUrl = remote.publicUrl;
        this.settings.updatedAt = remote.updatedAt || new Date().toISOString();
        this.settings.updatedAtMs = remoteMs || Date.now();
        this.settings.updatedBy = remote.updatedBy || 'Firebase Cloud';
        this.settings.origin = remote.origin || 'firebase-cloud';
        this._refreshNetworkEndpoints();
        this._saveLocalSettings();

        console.log(
          `[SYNC-FIREBASE] Pengaturan server diterima dari Cloud [${this.settings.syncId}]: lineMode=${nextMode.toUpperCase()}, autoSync=${this.settings.autoSync} (oleh ${this.settings.updatedBy})`
        );

        if (this.engine && prevMode !== nextMode) {
          this.engine.setLineMode(nextMode, `${this.settings.updatedBy} (via Firebase)`, { fromSync: true });
        }

        this.lastSyncedAt = new Date().toISOString();
        this.lastSyncSource = 'firebase-cloud';
        this._broadcastState();

        if (this.settings.autoSync && this.outbox.length > 0 && this.isCloudReachable()) {
          this.flushOutbox('autoSync-enabled-from-cloud').catch(() => {});
        }
      },
      (err) => {
        console.warn('[SYNC-FIREBASE] Listener server_settings tertunda:', err.message);
      }
    );

    // Timer berkala tiap 20 detik untuk memastikan antrean offline terkirim bila koneksi sempat fluktuatif
    const timer = setInterval(() => {
      if (this.settings.autoSync && this.outbox.length > 0 && this.isCloudReachable()) {
        this.flushOutbox('periodic-autosync').catch(() => {});
      }
    }, 20000);
    timer.unref();
  }

  _publishDiscoveryToCloud() {
    if (!this.db) return;
    this._refreshNetworkEndpoints();
    this.db
      .ref('server_settings/discovery')
      .set({
        serverHost: this.settings.serverHost,
        serverPort: this.settings.serverPort,
        httpUrl: this.settings.httpUrl,
        wsAppUrl: this.settings.wsAppUrl,
        wsNodeUrl: this.settings.wsNodeUrl,
        lanIps: this.settings.lanIps,
        heartbeatAt: new Date().toISOString(),
        heartbeatAtMs: Date.now(),
      })
      .catch(() => {});
  }

  async _pushSettingsToCloud() {
    if (!this.db) return;
    this._refreshNetworkEndpoints();
    const payload = {
      syncId: this.settings.syncId,
      lineMode: this.settings.lineMode,
      autoSync: this.settings.autoSync,
      publicUrl: this.settings.publicUrl || '',
      serverHost: this.settings.serverHost,
      serverPort: this.settings.serverPort,
      httpUrl: this.settings.httpUrl,
      wsAppUrl: this.settings.wsAppUrl,
      wsNodeUrl: this.settings.wsNodeUrl,
      lanIps: this.settings.lanIps,
      updatedAt: this.settings.updatedAt,
      updatedAtMs: this.settings.updatedAtMs || Date.now(),
      updatedBy: this.settings.updatedBy,
      origin: this.settings.origin,
    };
    await this.db.ref('server_settings/config').set(payload);
    this.lastSyncedAt = new Date().toISOString();
    this.lastSyncSource = this.settings.origin || 'local-server';
  }

  // ---------- Ubah Pengaturan Server (Berlaku Identik di Lokal & Firebase Cloud) ----------
  async updateSettings(patch = {}, by = 'Admin Dashboard', origin = 'local-server') {
    const next = { ...this.settings };
    if (patch.lineMode !== undefined) {
      const m = String(patch.lineMode || '').trim().toLowerCase();
      if (!VALID_LINE_MODES.includes(m)) {
        const err = new Error('Mode jalur tidak valid. Pilih: firebase, websocket, atau dual.');
        err.status = 400;
        throw err;
      }
      next.lineMode = m;
    }
    if (patch.autoSync !== undefined) {
      next.autoSync = Boolean(patch.autoSync);
    }
    if (patch.publicUrl !== undefined) {
      next.publicUrl = String(patch.publicUrl || '').trim().slice(0, 200);
    }

    const nowMs = Date.now();
    const syncId = patch.syncId && !this.seenSyncIds.has(patch.syncId) ? String(patch.syncId) : genSyncId('CFG');
    this._rememberSyncId(syncId);

    this.settings = {
      ...next,
      syncId,
      updatedAt: new Date(nowMs).toISOString(),
      updatedAtMs: nowMs,
      updatedBy: by,
      origin,
    };
    this._refreshNetworkEndpoints();
    this._saveLocalSettings();

    // Terapkan ke AlertEngine lokal bila lineMode berubah (atau dipanggil langsung)
    if (this.engine && !patch._skipEngineCall) {
      this.engine.setLineMode(this.settings.lineMode, by, { fromSync: true });
    }

    // Sinkronkan ke Firebase Cloud (atau simpan di Outbox Offline bila internet sedang mati!)
    const cloudPayload = {
      syncId: this.settings.syncId,
      lineMode: this.settings.lineMode,
      autoSync: this.settings.autoSync,
      publicUrl: this.settings.publicUrl || '',
      serverHost: this.settings.serverHost,
      serverPort: this.settings.serverPort,
      httpUrl: this.settings.httpUrl,
      wsAppUrl: this.settings.wsAppUrl,
      wsNodeUrl: this.settings.wsNodeUrl,
      lanIps: this.settings.lanIps,
      updatedAt: this.settings.updatedAt,
      updatedAtMs: this.settings.updatedAtMs,
      updatedBy: this.settings.updatedBy,
      origin: this.settings.origin,
    };

    await this.mutate(
      { 'server_settings/config': cloudPayload },
      { syncId, label: `server_settings:${this.settings.lineMode}`, alwaysCloud: true }
    );

    if (this.settings.autoSync && this.outbox.length > 0 && this.isCloudReachable()) {
      this.flushOutbox('settings-updated').catch(() => {});
    }

    this._broadcastState();
    return this.getSettings();
  }

  // ---------- Mutasi Data Terpadu (Local Cache Instan + Cloud / Offline Outbox) ----------
  async mutate(updatesMap, { syncId, label = 'mutation', alwaysCloud = false } = {}) {
    if (!updatesMap || typeof updatesMap !== 'object' || !Object.keys(updatesMap).length) {
      return { ok: true, synced: true };
    }

    const id = syncId || genSyncId('SYN');
    this._rememberSyncId(id);

    // 1. Terapkan SEKETIKA ke State Memori & Cache Disk Lokal (100% jalan walau internet putus!)
    if (this.store && this.store.state) {
      for (const [fbPath, val] of Object.entries(updatesMap)) {
        applyPathToState(this.store.state, fbPath, val);
      }
      if (this.store.saveCache) this.store.saveCache();
    }

    // 2. Apakah harus disinkronkan ke Firebase Cloud?
    //    - Setting server (alwaysCloud) selalu disinkronkan.
    //    - Data/alarm disinkronkan apabila autoSync=true ATAU jalur Firebase sedang aktif.
    const shouldSyncCloud = alwaysCloud || this.settings.autoSync || (this.engine && this.engine.isFirebaseLineEnabled());
    if (!shouldSyncCloud || !this.db) {
      return { ok: true, syncId: id, synced: false, localOnly: true };
    }

    // 3. Jika sedang Online & Cloud terjangkau, langsung kirim dengan batas waktu singkat (2.5 detik)
    const safeUpdates = compactFirebaseUpdates(Object.entries(updatesMap));
    if (this.isCloudReachable()) {
      try {
        const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('Cloud write timeout')), 2500));
        await Promise.race([this.db.ref().update(safeUpdates), timeout]);
        this.lastSyncedAt = new Date().toISOString();
        this.lastSyncSource = 'realtime-cloud';
        this.lastSyncError = '';
        this.totalSyncedCount++;
        this._broadcastState();
        return { ok: true, syncId: id, synced: true };
      } catch (err) {
        this.lastSyncError = err.message;
        console.warn(`[AUTOSYNC] Cloud lambat/putus (${err.message}) -> menyimpan "${label}" ke antrean offline.`);
      }
    }

    // 4. Sedang Offline / gagal kirim -> masukkan ke Persistent Offline Outbox!
    this._enqueueOutbox(id, label, safeUpdates);
    this._broadcastState();
    return { ok: true, syncId: id, synced: false, queued: true, pendingOutbox: this.outbox.length };
  }

  _enqueueOutbox(id, label, updatesMap) {
    // Coalesce (gabungkan) jika path yang sama persis sudah ada di antrean terakhir agar efisien
    for (const [p, v] of Object.entries(updatesMap)) {
      for (const item of this.outbox) {
        if (item.updates && Object.prototype.hasOwnProperty.call(item.updates, p)) {
          delete item.updates[p];
        }
      }
      this.outbox = this.outbox.filter((item) => item.updates && Object.keys(item.updates).length > 0);
      this.outbox.push({
        id,
        atMs: Date.now(),
        label,
        updates: { [p]: v },
      });
    }
    this._saveOutbox();
  }

  // ---------- Merge Data Masuk dari Cloud Tanpa Menimpa Antrean Offline ----------
  applyCloudRoot(stateKey, cloudVal) {
    if (!this.store || !this.store.state) return;
    this.fbSocketConnected = true;
    // Jika AutoSync dimatikan DAN jalur Firebase sedang dimatikan (mode websocket murni), abaikan pembaruan data cloud
    if (!this.settings.autoSync && this.engine && !this.engine.isFirebaseLineEnabled()) {
      return;
    }

    const base = cloudVal && typeof cloudVal === 'object' ? JSON.parse(JSON.stringify(cloudVal)) : {};
    this.store.state[stateKey] = base;

    // Timpa kembali semua mutasi lokal yang masih ada di Outbox Offline agar data offline TIDAK PERNAH HILANG!
    for (const item of this.outbox) {
      if (!item.updates) continue;
      for (const [fbPath, val] of Object.entries(item.updates)) {
        applyPathToState(this.store.state, fbPath, val);
      }
    }

    if (this.store.saveCache) this.store.saveCache();
    this.lastSyncedAt = new Date().toISOString();
    this.lastSyncSource = 'cloud-stream';

    if (stateKey === 'perumahan' && this.engine && this.engine.isFirebaseLineEnabled()) {
      this.engine._processFirebaseSnapshot(this.store.state.perumahan, Date.now() - this.engine.bootTime < 4000);
    }

    // Beri tahu seluruh Dashboard & Satpam lokal secara real-time saat ada perubahan dari Server Online / Firebase!
    clearTimeout(this._cloudNotifyTimer);
    this._cloudNotifyTimer = setTimeout(() => {
      this._broadcastState();
      if (this.onBroadcast) {
        this.onBroadcast(
          { type: 'dashboard_sync', stateKey, source: 'firebase-cloud', syncedAt: this.lastSyncedAt },
          (m) => m.role === 'dashboard' || m.role === 'satpam'
        );
      }
    }, 200);
  }

  // ---------- Flush Antrean Offline ke Firebase Cloud Secara Otomatis ----------
  async flushOutbox(reason = 'auto') {
    if (this.isFlushing || !this.outbox.length || !this.db) {
      return this.getStatus();
    }
    if (!this.isCloudReachable() && reason !== 'manual-force') {
      return this.getStatus();
    }

    this.isFlushing = true;
    this._broadcastState();

    try {
      // Gabungkan batch mutasi secara berurutan (kronologis) dan aman dari konflik ancestor/descendant
      const batch = this.outbox.slice(0, 100);
      const pairs = [];
      for (const item of batch) {
        for (const [p, v] of Object.entries(item.updates || {})) {
          pairs.push([p, v]);
        }
      }
      const combinedUpdates = compactFirebaseUpdates(pairs);

      if (Object.keys(combinedUpdates).length > 0) {
        const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('Flush timeout')), 6000));
        await Promise.race([this.db.ref().update(combinedUpdates), timeout]);
      }

      this.outbox.splice(0, batch.length);
      this._saveOutbox();
      this.lastSyncedAt = new Date().toISOString();
      this.lastSyncSource = `flush:${reason}`;
      this.lastSyncError = '';
      this.totalSyncedCount += batch.length;
      console.log(`[AUTOSYNC] Berhasil menyinkronkan ${batch.length} item antrean offline ke Firebase Cloud (${reason}).`);

      // Jika masih ada sisa batch, lanjutkan
      if (this.outbox.length > 0 && this.isCloudReachable()) {
        this.isFlushing = false;
        return this.flushOutbox(reason);
      }
    } catch (err) {
      this.lastSyncError = err.message;
      console.warn(`[AUTOSYNC] Gagal flush antrean (${reason}):`, err.message);
    } finally {
      this.isFlushing = false;
      this._broadcastState();
    }

    return this.getStatus();
  }

  // ---------- Sinkronisasi Penuh Dua Arah Sekarang (Manual / Reconcile) ----------
  async syncNow(by = 'Admin Dashboard') {
    this._publishDiscoveryToCloud();

    // 1. Dorong semua antrean offline lokal ke Cloud terlebih dahulu
    await this.flushOutbox('manual-force');

    // 2. Pastikan setting server juga sinkron di Cloud
    if (this.db) {
      try {
        const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('Cloud unreachable')), 4500));
        await Promise.race([this._pushSettingsToCloud(), timeout]);

        // 3. Tarik snapshot terbaru dari Firebase Cloud ke cache lokal
        const [pSnap, dSnap, qSnap] = await Promise.race([
          Promise.all([
            this.db.ref('perumahan').once('value'),
            this.db.ref('daftar_perumahan').once('value'),
            this.db.ref('global_quick_messages').once('value'),
          ]),
          timeout,
        ]);

        this.applyCloudRoot('perumahan', pSnap.val() || {});
        this.applyCloudRoot('daftar', dSnap.val() || {});
        this.applyCloudRoot('quick', qSnap.val() || {});

        if (this.engine && this.engine.isFirebaseLineEnabled()) {
          this.engine._processFirebaseSnapshot(this.store.state.perumahan, false);
          this.engine._syncGlobalActiveAlarmToCloud();
        }

        this.lastSyncedAt = new Date().toISOString();
        this.lastSyncSource = `manual:${by}`;
        this.lastSyncError = '';
      } catch (err) {
        this.lastSyncError = err.message;
      }
    }

    this._broadcastState();
    return {
      ok: !this.lastSyncError,
      settings: this.getSettings(),
      sync: this.getStatus(),
    };
  }
}

SyncEngine.genSyncId = genSyncId;
SyncEngine.applyPathToState = applyPathToState;
SyncEngine.compactFirebaseUpdates = compactFirebaseUpdates;
module.exports = SyncEngine;
