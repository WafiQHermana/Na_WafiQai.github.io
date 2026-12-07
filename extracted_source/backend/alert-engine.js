// =====================================================================
//  alert-engine.js - Mesin Peringatan Darurat Multi-Mode (3 Opsi Jalur)
//  Mendukung pemilihan mode jalur secara real-time dari Website Monitoring:
//    1. "firebase"  : Khusus Line 1 (Firebase Realtime Database saja)
//    2. "websocket" : Khusus Line 2 (Lokal via WebSocket saja)
//    3. "dual"      : Keduanya berjalan bersamaan (Firebase + WebSocket)
//                     dilengkapi Anti-Collision Unique Event ID (eventId)
// =====================================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const notifier = require('./notifier');

const RANK = { biasa: 1, penting: 2, darurat: 3 };
const VALID_LINE_MODES = ['firebase', 'websocket', 'dual'];
const ACTIVE_FILE = path.join(__dirname, 'data', 'active.json');
const LOG_FILE = path.join(__dirname, 'data', 'alarm-log.jsonl');
const SEEN_FILE = path.join(__dirname, 'data', 'seen-events.json');
const LINE_MODE_FILE = path.join(__dirname, 'data', 'line-mode.json');

const wib = () =>
  new Date().toLocaleString('en-GB', { timeZone: 'Asia/Jakarta', hour12: false }).replace(',', '');

function generateEventId(prefix = 'APB') {
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `${prefix}-${Date.now()}-${rand}`;
}

function sanitizeEventId(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const cleaned = raw.trim().replace(/[.$#[\]/\u0000-\u001f\s]/g, '-').slice(0, 80);
  return cleaned.length >= 6 ? cleaned : '';
}

function normalizeLineMode(raw) {
  const m = String(raw || '').trim().toLowerCase();
  return VALID_LINE_MODES.includes(m) ? m : 'dual';
}

class AlertEngine {
  constructor({ db, monitor, telegramToken, telegramChatId, defaultLineMode }) {
    this.db = db;
    this.net = monitor;
    this.cfg = { telegramToken, telegramChatId };
    this.active = {};            // key -> alarm aktif
    this.devices = {};           // status perangkat IoT WebSocket
    this.seenEvents = new Map(); // eventId / actionId -> { at, key, firstVia, duplicateCount }
    this.duplicatesBlocked = 0;
    this.lastFingerprint = {};
    this.lineMode = normalizeLineMode(defaultLineMode || process.env.DEFAULT_LINE_MODE || 'dual');
    this.lineModeUpdatedAt = new Date().toISOString();
    this.lineModeUpdatedBy = 'system';
    this.getInfo = () => ({});
    this.localStore = null;      // diisi oleh server.js agar riwayat lokal tetap tersimpan saat offline
    this.syncEngine = null;      // diisi oleh server.js untuk AutoSync Offline <-> Online <-> Cloud
    this.onBroadcast = null;     // diisi oleh server.js untuk meneruskan ke WebSocket Hub
    this.bootTime = Date.now();
    this._lastFbSnapshot = null;

    this.loadLineMode();
    this.loadActive();
    this.loadSeen();
    this.attachFirebaseInputListener();

    this.net.on('change', (online) => {
      if (online && this.isFirebaseLineEnabled()) {
        this.flushPending();
      }
    });
  }

  // ---------- Status & Pengaturan 3 Mode Jalur ----------
  isFirebaseLineEnabled() {
    return this.lineMode === 'dual' || this.lineMode === 'firebase';
  }

  isWebsocketLineEnabled() {
    return this.lineMode === 'dual' || this.lineMode === 'websocket';
  }

  getLineModeInfo() {
    return {
      lineMode: this.lineMode,
      firebaseEnabled: this.isFirebaseLineEnabled(),
      websocketEnabled: this.isWebsocketLineEnabled(),
      updatedAt: this.lineModeUpdatedAt,
      updatedBy: this.lineModeUpdatedBy,
    };
  }

  loadLineMode() {
    try {
      const raw = JSON.parse(fs.readFileSync(LINE_MODE_FILE, 'utf8'));
      if (raw && VALID_LINE_MODES.includes(raw.lineMode)) {
        this.lineMode = raw.lineMode;
        this.lineModeUpdatedAt = raw.updatedAt || this.lineModeUpdatedAt;
        this.lineModeUpdatedBy = raw.updatedBy || 'saved-config';
      }
    } catch (e) { /* gunakan default */ }
  }

  saveLineMode() {
    try {
      fs.writeFileSync(
        LINE_MODE_FILE,
        JSON.stringify({
          lineMode: this.lineMode,
          updatedAt: this.lineModeUpdatedAt,
          updatedBy: this.lineModeUpdatedBy,
        })
      );
    } catch (e) { /* abaikan */ }
  }

  setLineMode(mode, by = 'Admin Dashboard', opts = {}) {
    const next = String(mode || '').trim().toLowerCase();
    if (!VALID_LINE_MODES.includes(next)) {
      const err = new Error('Mode jalur tidak valid. Pilih: firebase, websocket, atau dual.');
      err.status = 400;
      throw err;
    }

    const prev = this.lineMode;
    this.lineMode = next;
    this.lineModeUpdatedAt = new Date().toISOString();
    this.lineModeUpdatedBy = by;
    this.saveLineMode();

    const labelMap = {
      firebase: 'KHUSUS FIREBASE (Line 1 Saja)',
      websocket: 'KHUSUS LOKAL WEBSOCKET (Line 2 Saja)',
      dual: 'DUAL-LINE BERSAMAAN (Firebase + WebSocket)',
    };
    console.log(`[LINE-MODE] Mode jalur diubah: ${prev.toUpperCase()} -> ${next.toUpperCase()} (${labelMap[next]}) oleh ${by}`);
    this.log({ event: 'line_mode', lineMode: next, prevMode: prev, by, message: `Mode jalur: ${labelMap[next]}` });

    // Sinkronkan setting mode jalur ke Firebase Cloud (atau antrean offline) bila perubahan berasal dari lokal
    if (this.syncEngine && !opts.fromSync) {
      this.syncEngine
        .updateSettings({ lineMode: next, _skipEngineCall: true }, by, 'local-server')
        .catch(() => {});
    }

    // Beri tahu seluruh klien (Dashboard, HP Warga, HP Satpam, ESP32) tentang perubahan mode jalur
    if (this.onBroadcast) {
      this.onBroadcast({
        type: 'line_mode',
        ...this.getLineModeInfo(),
      });
    }

    // Bila jalur Firebase baru saja diaktifkan kembali, proses snapshot terakhir & antrean tertunda
    if (this.isFirebaseLineEnabled()) {
      if (this._lastFbSnapshot) {
        this._processFirebaseSnapshot(this._lastFbSnapshot, true);
      }
      if (this.net.online) {
        this.flushPending().catch(() => {});
      }
    }

    return this.getLineModeInfo();
  }

  // ---------- Persistensi State & Registry Kode Unik ----------
  loadActive() {
    try { this.active = JSON.parse(fs.readFileSync(ACTIVE_FILE, 'utf8')); } catch (e) { this.active = {}; }
  }
  saveActive() {
    try { fs.writeFileSync(ACTIVE_FILE, JSON.stringify(this.active)); } catch (e) { /* abaikan */ }
  }
  loadSeen() {
    try {
      const raw = JSON.parse(fs.readFileSync(SEEN_FILE, 'utf8'));
      if (raw && Array.isArray(raw.items)) {
        raw.items.slice(-1000).forEach(([id, meta]) => this.seenEvents.set(id, meta));
      }
      this.duplicatesBlocked = Number((raw && raw.duplicatesBlocked) || 0);
    } catch (e) { /* belum ada file */ }
  }
  saveSeen() {
    try {
      if (this.seenEvents.size > 1000) {
        const entries = Array.from(this.seenEvents.entries()).slice(-800);
        this.seenEvents = new Map(entries);
      }
      fs.writeFileSync(
        SEEN_FILE,
        JSON.stringify({ duplicatesBlocked: this.duplicatesBlocked, items: Array.from(this.seenEvents.entries()) })
      );
    } catch (e) { /* abaikan */ }
  }
  log(obj) {
    try { fs.appendFileSync(LOG_FILE, JSON.stringify({ at: new Date().toISOString(), ...obj }) + '\n'); } catch (e) { /* abaikan */ }
  }

  setDeviceStatus(key, device, status, extra = {}) {
    const k = `${key}/${device}`;
    this.devices[k] = { ...(this.devices[k] || {}), key, device, status, ...extra, at: Date.now() };
  }

  // ---------- LINE 1 INPUT: Listener Langsung dari Firebase RTDB ----------
  attachFirebaseInputListener() {
    if (!this.db) return;

    this.db.ref('perumahan').on(
      'value',
      (snap) => {
        const all = snap.val() || {};
        this._lastFbSnapshot = all;

        // Jika mode aktif adalah "websocket" (Lokal saja), abaikan semua input dari Firebase!
        if (!this.isFirebaseLineEnabled()) {
          return;
        }

        this._processFirebaseSnapshot(all, Date.now() - this.bootTime < 4000);
      },
      (err) => console.error('[ENGINE] Listener Firebase error:', err.message)
    );
  }

  _processFirebaseSnapshot(all, silentRestore = false) {
    if (!this.isFirebaseLineEnabled()) return;

    for (const [key, h] of Object.entries(all)) {
      if (!h || typeof h !== 'object') continue;
      const mainBuzzer = (h.buzzers && h.buzzers.main) || {};
      const buzzerState = String(mainBuzzer.state || 'off').toLowerCase();
      const mon = h.monitor || {};

      if (buzzerState === 'on') {
        const sortedIds = Object.keys(mon).sort().reverse();
        const latestProsesId = sortedIds.find(
          (id) => mon[id] && String(mon[id].status || 'proses').toLowerCase() === 'proses'
        );
        if (latestProsesId) {
          const item = mon[latestProsesId];
          const evId = sanitizeEventId(item.eventId || mainBuzzer.eventId || latestProsesId);
          if (!this.seenEvents.has(evId)) {
            this.trigger(key, {
              eventId: evId,
              via: 'firebase',
              source: item.source || 'firebase-rtdb',
              priority: item.priority || mainBuzzer.priority || 'darurat',
              name: item.name || 'Warga',
              houseNumber: item.houseNumber != null ? String(item.houseNumber) : '?',
              phoneNumber: item.phoneNumber || '',
              message: item.message || 'PERINGATAN DARURAT',
              latitude: item.latitude,
              longitude: item.longitude,
              time: item.time,
              silentNotify: silentRestore,
              skipFirebaseMonitorWrite: true,
            }).catch((e) => console.error('[ENGINE FB-IN]', e.message));
          } else {
            const seen = this.seenEvents.get(evId);
            if (seen && seen.firstVia !== 'firebase' && !seen.firebaseEchoSeen) {
              seen.firebaseEchoSeen = true;
              seen.duplicateCount = (seen.duplicateCount || 0) + 1;
              this.duplicatesBlocked++;
              this.saveSeen();
              console.log(`[ANTI-COLLISION] Kode unik ${evId} tiba dari Line-1 (Firebase), diabaikan karena sudah diproses via Line-2 (${seen.firstVia}).`);
            }
          }
        }
      } else if (buzzerState === 'off' && this.active[key]) {
        const actId = sanitizeEventId(mainBuzzer.actionId || '');
        this.finish(key, mainBuzzer.by || 'Satpam (Firebase)', {
          actionId: actId,
          via: 'firebase',
          skipFirebaseWrite: true,
        }).catch(() => {});
      }
    }
  }

  // ---------- Trigger Peringatan (Idempoten dengan Kode Unik eventId) ----------
  async trigger(key, ev = {}) {
    const via = ev.via || 'websocket';

    // Penegakan Mode Jalur (Line Mode Gate) untuk input eksternal non-dashboard
    if (via === 'firebase' && !this.isFirebaseLineEnabled()) {
      console.log(`[LINE-MODE] Input Firebase ditolak karena mode aktif adalah: ${this.lineMode.toUpperCase()}`);
      return { ok: false, blockedByLineMode: true, lineMode: this.lineMode, error: 'Jalur Firebase sedang dinonaktifkan.' };
    }
    if ((via === 'websocket' || via === 'http-fallback') && !this.isWebsocketLineEnabled()) {
      console.log(`[LINE-MODE] Input WebSocket/Lokal ditolak karena mode aktif adalah: ${this.lineMode.toUpperCase()}`);
      return { ok: false, blockedByLineMode: true, lineMode: this.lineMode, error: 'Jalur WebSocket lokal sedang dinonaktifkan.' };
    }

    const eventId = sanitizeEventId(ev.eventId) || generateEventId('APB');

    // 1. CEK TABRAKAN KODE UNIK (IDEMPOTENCY GUARD UTAMA)
    if (this.seenEvents.has(eventId)) {
      const prev = this.seenEvents.get(eventId);
      prev.duplicateCount = (prev.duplicateCount || 0) + 1;
      this.duplicatesBlocked++;
      this.saveSeen();
      console.log(
        `[ANTI-COLLISION] Input ganda dicegah! eventId=${eventId} dari ${via} ditolak karena sudah diproses via ${prev.firstVia}.`
      );
      return { ok: true, eventId, duplicate: true, firstVia: prev.firstVia, lineMode: this.lineMode };
    }

    // 2. Cadangan anti-bounce (< 2.5 detik) untuk klien tanpa eventId eksplisit
    const fpKey = `${key}|${ev.houseNumber || '?'}|${ev.message || ''}`;
    const now = Date.now();
    if (!ev.eventId && this.lastFingerprint[fpKey] && now - this.lastFingerprint[fpKey].at < 2500) {
      this.duplicatesBlocked++;
      return { ok: true, eventId: this.lastFingerprint[fpKey].eventId, duplicate: true, firstVia: 'debounce', lineMode: this.lineMode };
    }
    this.lastFingerprint[fpKey] = { at: now, eventId };

    this.seenEvents.set(eventId, { at: now, key, firstVia: via, duplicateCount: 0 });
    this.saveSeen();

    const info = this.getInfo(key) || {};
    const a = {
      key,
      id: eventId,
      eventId,
      via,
      lineMode: this.lineMode,
      perumahanNama: info.nama || key,
      perumahanLokasi: info.lokasi || '-',
      priority: ['darurat', 'penting', 'biasa'].includes(ev.priority) ? ev.priority : 'darurat',
      name: ev.name || 'Warga',
      houseNumber: ev.houseNumber != null ? String(ev.houseNumber) : '?',
      phoneNumber: ev.phoneNumber || '',
      message: ev.message || 'PERINGATAN DARURAT',
      time: ev.time || wib(),
      latitude: ev.latitude != null ? Number(ev.latitude) : null,
      longitude: ev.longitude != null ? Number(ev.longitude) : null,
      source: ev.source || via,
      notifiedOnline: Boolean(ev.silentNotify) || !this.isFirebaseLineEnabled(),
    };

    const prev = this.active[key];
    const ids = prev ? Array.from(new Set(prev.ids.concat(eventId))) : [eventId];
    if (prev && RANK[prev.priority] > RANK[a.priority]) a.priority = prev.priority;
    this.active[key] = { ...a, ids };
    this.saveActive();
    this.log({ event: 'trigger', ...a });
    this._writeLocalCacheTrigger(key, a);

    console.log(
      `[ENGINE][MODE=${this.lineMode.toUpperCase()}] ALARM ${a.priority.toUpperCase()} [${eventId}] via ${via.toUpperCase()} | ${a.perumahanNama} Rumah ${a.houseNumber} | ${a.message}`
    );

    // LINE 2 OUTPUT: Siarkan lewat WebSocket HANYA jika jalur WebSocket aktif (dual / websocket)
    if (this.onBroadcast) {
      if (this.isWebsocketLineEnabled()) {
        this.onBroadcast({
          type: 'alarm',
          state: 'ON',
          eventId,
          via,
          lineMode: this.lineMode,
          key,
          perumahan: a.perumahanNama,
          perumahanNama: a.perumahanNama,
          perumahanLokasi: a.perumahanLokasi,
          rumah: a.houseNumber,
          houseNumber: a.houseNumber,
          name: a.name,
          phoneNumber: a.phoneNumber,
          sumber: a.message,
          message: a.message,
          priority: a.priority,
          time: a.time,
          latitude: a.latitude,
          longitude: a.longitude,
        });
      } else {
        // Mode "firebase" saja: segarkan tampilan Monitoring Website tanpa menyiarkan paket alarm di line WebSocket
        this.onBroadcast({ type: 'dashboard_sync', eventId, lineMode: this.lineMode }, (meta) => meta.role === 'dashboard');
      }
    }

    // LINE 1 & AUTOSYNC CLOUD OUTPUT:
    // Sinkronkan ke Firebase RTDB (atau masukkan ke antrean AutoSync Offline bila internet sedang mati!)
    if (!ev.skipFirebaseMonitorWrite && (this.isFirebaseLineEnabled() || (this.syncEngine && this.syncEngine.settings.autoSync))) {
      this.writeDb(key, a);
    }
    if (this.isFirebaseLineEnabled() && !ev.silentNotify && this.net.online) {
      await this.notifyOnline(a);
    }

    return { ok: true, eventId, duplicate: false, firstVia: via, lineMode: this.lineMode };
  }

  writeDb(key, a) {
    const up = {};
    up['perumahan/' + key + '/monitor/' + a.eventId] = {
      eventId: a.eventId,
      via: a.via,
      name: a.name,
      houseNumber: a.houseNumber,
      phoneNumber: a.phoneNumber || '',
      message: a.message,
      priority: a.priority,
      status: 'proses',
      time: a.time,
      latitude: a.latitude,
      longitude: a.longitude,
    };
    if (this.isFirebaseLineEnabled()) {
      const st = { state: 'on', priority: a.priority, eventId: a.eventId };
      up['perumahan/' + key + '/buzzers/main'] = st;
      up['perumahan/' + key + '/buzzers/buzzer_utama'] = st;
    }
    if (this.syncEngine) {
      this.syncEngine.mutate(up, { syncId: a.eventId, label: `alarm_trigger:${key}:${a.eventId}` }).catch(() => {});
    } else if (this.db && this.isFirebaseLineEnabled()) {
      this.db.ref().update(up).catch((e) => console.error('[DB] Gagal tulis:', e.message));
    }
  }

  async notifyOnline(a) {
    if (!this.isFirebaseLineEnabled()) return;
    const act = this.active[a.key];
    if (act) { act.notifiedOnline = true; this.saveActive(); }
    const results = await Promise.allSettled([
      notifier.sendPush(a),
      notifier.sendTelegram(this.cfg.telegramToken, this.cfg.telegramChatId, notifier.telegramText(a)),
      notifier.sendWhatsApp && notifier.waText ? notifier.sendWhatsApp(notifier.waText(a)) : Promise.resolve(),
    ]);
    const nama = ['FCM', 'Telegram', 'WhatsApp'];
    results.forEach((r, i) => r.status === 'rejected' && r.reason && console.error('[NOTIF ' + nama[i] + '] ' + r.reason.message));
  }

  async flushPending() {
    if (!this.isFirebaseLineEnabled()) return;
    for (const a of Object.values(this.active)) {
      if (!a.notifiedOnline) {
        await this.notifyOnline({ ...a, message: a.message + ' (tertunda: internet sempat putus)' });
      }
    }
  }

  // ---------- Reset / Matikan Alarm (Idempoten dengan actionId) ----------
  async finish(key, by = 'Satpam', opts = {}) {
    const via = opts.via || 'websocket';

    if (via === 'firebase' && !this.isFirebaseLineEnabled()) {
      return { ok: false, blockedByLineMode: true, lineMode: this.lineMode, error: 'Jalur Firebase sedang dinonaktifkan.' };
    }
    if ((via === 'websocket' || via === 'http-fallback') && !this.isWebsocketLineEnabled()) {
      return { ok: false, blockedByLineMode: true, lineMode: this.lineMode, error: 'Jalur WebSocket lokal sedang dinonaktifkan.' };
    }

    const actionId = sanitizeEventId(opts.actionId) || generateEventId('FIN');

    if (opts.actionId && this.seenEvents.has(actionId)) {
      this.duplicatesBlocked++;
      this.saveSeen();
      console.log(`[ANTI-COLLISION] Sinyal finish ganda (${actionId}) dari ${via} diabaikan.`);
      return { ok: true, actionId, duplicate: true, lineMode: this.lineMode };
    }
    this.seenEvents.set(actionId, { at: Date.now(), key, firstVia: via, type: 'finish' });
    this.saveSeen();

    const a = this.active[key];
    delete this.active[key];
    this.saveActive();
    this._writeLocalCacheFinish(key, actionId, by);

    // LINE 2 OUTPUT: Siarkan status OFF ke WebSocket HANYA jika jalur WebSocket aktif
    if (this.onBroadcast) {
      if (this.isWebsocketLineEnabled()) {
        const remaining = this.list();
        if (remaining.length === 0) {
          this.onBroadcast({ type: 'alarm', state: 'OFF', actionId, key, by, via, lineMode: this.lineMode });
        } else {
          const next = remaining[0];
          this.onBroadcast({
            type: 'alarm',
            state: 'ON',
            eventId: next.eventId || next.id,
            actionId,
            lineMode: this.lineMode,
            key: next.key,
            perumahan: next.perumahanNama || next.key,
            perumahanNama: next.perumahanNama || next.key,
            rumah: next.houseNumber || '-',
            houseNumber: next.houseNumber || '-',
            sumber: next.message || next.priority || 'darurat',
            message: next.message || '',
            priority: next.priority || 'darurat',
            time: next.time || '',
          });
        }
      } else {
        this.onBroadcast({ type: 'dashboard_sync', actionId, lineMode: this.lineMode }, (meta) => meta.role === 'dashboard');
      }
    }

    // LINE 1 & AUTOSYNC CLOUD RESET:
    // Pastikan status selesai & buzzer off juga tersinkron ke Cloud (atau antrean Offline Outbox!)
    if (!opts.skipFirebaseWrite && (this.isFirebaseLineEnabled() || (this.syncEngine && this.syncEngine.settings.autoSync))) {
      const up = {};
      if (a && Array.isArray(a.ids)) {
        a.ids.forEach((id) => { up['perumahan/' + key + '/monitor/' + id + '/status'] = 'selesai'; });
      }
      // Sertakan semua monitor lokal yang baru saja ditutup menjadi 'selesai'
      const localMon = this.localStore && this.localStore.state && this.localStore.state.perumahan[key] && this.localStore.state.perumahan[key].monitor;
      if (localMon) {
        Object.keys(localMon).forEach((id) => {
          if (localMon[id] && localMon[id].status === 'selesai') {
            up['perumahan/' + key + '/monitor/' + id + '/status'] = 'selesai';
          }
        });
      }
      up['perumahan/' + key + '/buzzers/main'] = { state: 'off', priority: 'off', actionId, by };
      up['perumahan/' + key + '/buzzers/buzzer_utama'] = { state: 'off', priority: 'off', actionId, by };

      if (this.syncEngine) {
        this.syncEngine.mutate(up, { syncId: actionId, label: `alarm_finish:${key}:${actionId}` }).catch(() => {});
      } else if (this.db && this.isFirebaseLineEnabled()) {
        this.db.ref().update(up).catch((e) => console.error('[DB] Gagal reset:', e.message));
      }
    }

    if (!a) {
      return { ok: true, actionId, duplicate: false, lineMode: this.lineMode };
    }

    this.log({ event: 'finish', eventId: actionId, via, lineMode: this.lineMode, key, perumahanNama: a.perumahanNama, by });
    console.log(`[ENGINE][MODE=${this.lineMode.toUpperCase()}] Alarm ${key} SELESAI [${actionId}] oleh ${by} via ${via.toUpperCase()}.`);

    if (this.isFirebaseLineEnabled() && this.net.online) {
      notifier.pushOff(key).catch(() => {});
      notifier
        .sendTelegram(this.cfg.telegramToken, this.cfg.telegramChatId, '✅ Situasi AMAN. Alarm ' + a.perumahanNama + ' diselesaikan oleh ' + by + ' (' + wib() + ')')
        .catch(() => {});
      if (notifier.sendWhatsApp) {
        notifier.sendWhatsApp('✅ *Situasi AMAN.* Alarm ' + a.perumahanNama + ' diselesaikan oleh ' + by + ' (' + wib() + ')').catch(() => {});
      }
    }

    return { ok: true, actionId, duplicate: false, lineMode: this.lineMode };
  }

  _writeLocalCacheTrigger(key, a) {
    if (!this.localStore || !this.localStore.state) return;
    const st = this.localStore.state;
    if (!st.daftar[key]) st.daftar[key] = a.perumahanNama || key;
    if (!st.perumahan[key]) st.perumahan[key] = { info: { nama: a.perumahanNama || key, lokasi: a.perumahanLokasi || '-', kontak: '' }, users: {}, monitor: {}, buzzers: {} };
    if (!st.perumahan[key].monitor) st.perumahan[key].monitor = {};
    if (!st.perumahan[key].buzzers) st.perumahan[key].buzzers = {};
    st.perumahan[key].monitor[a.eventId] = {
      eventId: a.eventId,
      via: a.via,
      name: a.name,
      houseNumber: a.houseNumber,
      phoneNumber: a.phoneNumber || '',
      message: a.message,
      priority: a.priority,
      status: 'proses',
      time: a.time,
      latitude: a.latitude,
      longitude: a.longitude,
    };
    st.perumahan[key].buzzers.main = { state: 'on', priority: a.priority, eventId: a.eventId };
    st.perumahan[key].buzzers.buzzer_utama = { state: 'on', priority: a.priority, eventId: a.eventId };
    if (this.localStore.saveCache) this.localStore.saveCache();
  }

  _writeLocalCacheFinish(key, actionId, by) {
    if (!this.localStore || !this.localStore.state) return;
    const h = this.localStore.state.perumahan[key];
    if (!h) return;
    if (!h.buzzers) h.buzzers = {};
    h.buzzers.main = { state: 'off', priority: 'off', actionId, by };
    h.buzzers.buzzer_utama = { state: 'off', priority: 'off', actionId, by };
    if (h.monitor) {
      Object.keys(h.monitor).forEach((id) => {
        if (h.monitor[id] && h.monitor[id].status === 'proses') {
          h.monitor[id].status = 'selesai';
        }
      });
    }
    if (this.localStore.saveCache) this.localStore.saveCache();
  }

  latestAlert() {
    const list = Object.values(this.active).sort((x, y) => String(y.id).localeCompare(String(x.id)));
    return list[0] || null;
  }
  list() { return Object.values(this.active); }
  deviceList() { return Object.values(this.devices).sort((a, b) => (a.key + a.device).localeCompare(b.key + b.device)); }
  readLog(n = 40) {
    try {
      const rows = fs.readFileSync(LOG_FILE, 'utf8').trim().split('\n').slice(-400)
        .map((l) => { try { return JSON.parse(l); } catch (e) { return null; } })
        .filter((e) => e && e.event);
      return rows.reverse().slice(0, n);
    } catch (e) { return []; }
  }
}

AlertEngine.generateEventId = generateEventId;
AlertEngine.sanitizeEventId = sanitizeEventId;
AlertEngine.VALID_LINE_MODES = VALID_LINE_MODES;
module.exports = AlertEngine;
