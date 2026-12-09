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
  return `${Date.now()}-${prefix}-${rand}`;
}

function extractEpochMs(id, item = null) {
  const s = String(id || '');
  let m = /^(\d{10,15})/.exec(s);
  if (m) return Number(m[1]);
  m = /^[A-Za-z]+-(\d{10,15})/.exec(s);
  if (m) return Number(m[1]);
  if (item && item.at) {
    const t = Date.parse(item.at);
    if (!Number.isNaN(t)) return t;
  }
  if (item && item.time) {
    const wm = /^(\d{2})\/(\d{2})\/(\d{4})[,\s]+(\d{2}):(\d{2}):(\d{2})/.exec(String(item.time).trim());
    if (wm) {
      return Date.UTC(Number(wm[3]), Number(wm[2]) - 1, Number(wm[1]), Number(wm[4]) - 7, Number(wm[5]), Number(wm[6]));
    }
  }
  return 0;
}

function compareEventIdsDesc(idA, idB, itemA = null, itemB = null) {
  const msA = extractEpochMs(idA, itemA);
  const msB = extractEpochMs(idB, itemB);
  if (msA !== msB) return msB - msA;
  return String(idB || '').localeCompare(String(idA || ''));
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
    this._recentLocalFinishes = {}; // key -> epochMs agar echo Firebase lama tidak memicu ulang saat proses reset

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

  _buildGlobalActiveAlarmPayload(actionId = '', by = '') {
    const activeList = this.list().sort((x, y) => {
      const rDiff = (RANK[y.priority] || 0) - (RANK[x.priority] || 0);
      if (rDiff !== 0) return rDiff;
      return compareEventIdsDesc(x.eventId || x.id, y.eventId || y.id, x, y);
    });
    if (activeList.length > 0) {
      const cur = activeList[0];
      return {
        state: 'on',
        priority: cur.priority || 'darurat',
        eventId: cur.eventId || cur.id,
        key: cur.key,
        perumahanNama: cur.perumahanNama || cur.key,
        houseNumber: cur.houseNumber || '-',
        name: cur.name || 'Warga',
        message: String(cur.message || 'PERINGATAN DARURAT').slice(0, 140),
        time: cur.time || wib(),
        activeCount: activeList.length,
        updatedAtMs: Date.now(),
      };
    }
    return {
      state: 'off',
      priority: 'off',
      actionId: actionId || generateEventId('FIN'),
      by: by || 'Satpam',
      activeCount: 0,
      updatedAtMs: Date.now(),
    };
  }

  _syncGlobalActiveAlarmToCloud(actionId = '', by = '') {
    if (!this.db || !this.isFirebaseLineEnabled()) return;
    const payload = this._buildGlobalActiveAlarmPayload(actionId, by);
    this.db.ref('server_settings/active_alarm').set(payload).catch(() => {});
  }

  _processFirebaseSnapshot(all, silentRestore = false) {
    if (!this.isFirebaseLineEnabled() || !all || typeof all !== 'object') return;

    for (const [key, h] of Object.entries(all)) {
      if (!h || typeof h !== 'object') continue;
      const mainBuzzer = (h.buzzers && h.buzzers.main) || {};
      const buzzerState = String(mainBuzzer.state || 'off').toLowerCase();
      const mon = h.monitor || {};

      if (buzzerState === 'on') {
        if (this._recentLocalFinishes[key] && Date.now() - this._recentLocalFinishes[key] < 3500) {
          continue;
        }
        const sortedIds = Object.keys(mon).sort((a, b) => compareEventIdsDesc(a, b, mon[a], mon[b]));
        const latestProsesId =
          sortedIds.find((id) => mon[id] && String(mon[id].status || 'proses').toLowerCase() === 'proses') ||
          sortedIds[0];
        if (latestProsesId && mon[latestProsesId]) {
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
            })
              .then(() => this._syncGlobalActiveAlarmToCloud())
              .catch((e) => console.error('[ENGINE FB-IN]', e.message));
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
        this.finish(key, mainBuzzer.by || 'Satpam (Online/Firebase)', {
          actionId: actId,
          via: 'firebase',
          skipFirebaseWrite: true,
        })
          .then(() => this._syncGlobalActiveAlarmToCloud(actId, mainBuzzer.by || 'Satpam (Online/Firebase)'))
          .catch(() => {});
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
      up['server_settings/active_alarm'] = this._buildGlobalActiveAlarmPayload();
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
    this._recentLocalFinishes[key] = Date.now();

    // Kumpulkan HANYA ID monitor yang masih berstatus 'proses' sebelum diubah menjadi 'selesai'
    const prosesIds = new Set(a && Array.isArray(a.ids) ? a.ids : []);
    const localMonBefore =
      this.localStore &&
      this.localStore.state &&
      this.localStore.state.perumahan &&
      this.localStore.state.perumahan[key] &&
      this.localStore.state.perumahan[key].monitor;
    if (localMonBefore) {
      Object.keys(localMonBefore).forEach((id) => {
        if (localMonBefore[id] && String(localMonBefore[id].status || 'proses').toLowerCase() === 'proses') {
          prosesIds.add(id);
        }
      });
    }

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
      prosesIds.forEach((id) => {
        up['perumahan/' + key + '/monitor/' + id + '/status'] = 'selesai';
      });
      up['perumahan/' + key + '/buzzers/main'] = { state: 'off', priority: 'off', actionId, by };
      up['perumahan/' + key + '/buzzers/buzzer_utama'] = { state: 'off', priority: 'off', actionId, by };
      up['server_settings/active_alarm'] = this._buildGlobalActiveAlarmPayload(actionId, by);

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
    const list = Object.values(this.active).sort((x, y) => compareEventIdsDesc(x.eventId || x.id, y.eventId || y.id, x, y));
    return list[0] || null;
  }
  list() { return Object.values(this.active); }
  deviceList() { return Object.values(this.devices).sort((a, b) => (a.key + a.device).localeCompare(b.key + b.device)); }
  readLog(n = 40) {
    let localRows = [];
    try {
      localRows = fs.readFileSync(LOG_FILE, 'utf8').trim().split('\n').slice(-400)
        .map((l) => { try { return JSON.parse(l); } catch (e) { return null; } })
        .filter((e) => e && e.event);
    } catch (e) { localRows = []; }

    const seenTriggerIds = new Set();
    for (const r of localRows) {
      if (r.event === 'trigger') {
        if (r.eventId) seenTriggerIds.add(String(r.eventId));
        if (r.id) seenTriggerIds.add(String(r.id));
      }
    }

    // Gabungkan riwayat monitor dari Firebase Cloud / Cache Lokal agar alarm dari Server Online juga tampil tersinkron!
    const cloudRows = [];
    if (this.isFirebaseLineEnabled() && this.localStore && this.localStore.state && this.localStore.state.perumahan) {
      const daftar = this.localStore.state.daftar || {};
      for (const [key, h] of Object.entries(this.localStore.state.perumahan)) {
        if (!h || !h.monitor) continue;
        // Lewati duplikat key beda huruf besar/kecil bila tidak terdaftar di daftar_perumahan (mis. "Nung" vs "nung")
        if (Object.keys(daftar).length > 0 && !daftar[key] && daftar[key.toLowerCase()]) continue;
        const perumNama = (h.info && h.info.nama) || daftar[key] || key;
        const monIds = Object.keys(h.monitor)
          .sort((a, b) => compareEventIdsDesc(a, b, h.monitor[a], h.monitor[b]))
          .slice(0, n);
        for (const id of monIds) {
          const m = h.monitor[id];
          if (!m) continue;
          const evId = String(m.eventId || id);
          if (seenTriggerIds.has(evId) || seenTriggerIds.has(id)) continue;
          const ms = extractEpochMs(evId, m) || extractEpochMs(id, m);
          if (!ms) continue;
          seenTriggerIds.add(evId);
          cloudRows.push({
            at: new Date(ms).toISOString(),
            _sortMs: ms,
            event: 'trigger',
            id: evId,
            eventId: evId,
            via: m.via || 'firebase-online',
            key,
            perumahanNama: perumNama,
            houseNumber: m.houseNumber != null ? String(m.houseNumber) : '-',
            name: m.name || 'Warga',
            priority: m.priority || 'darurat',
            status: m.status || 'selesai',
            message: m.message || 'Peringatan Firebase Cloud',
          });
        }
      }
    }

    const merged = localRows
      .map((r) => ({ ...r, _sortMs: Date.parse(r.at) || extractEpochMs(r.eventId || r.id, r) || 0 }))
      .concat(cloudRows)
      .sort((a, b) => b._sortMs - a._sortMs)
      .slice(0, n)
      .map(({ _sortMs, ...clean }) => clean);

    return merged;
  }
}

AlertEngine.generateEventId = generateEventId;
AlertEngine.sanitizeEventId = sanitizeEventId;
AlertEngine.extractEpochMs = extractEpochMs;
AlertEngine.compareEventIdsDesc = compareEventIdsDesc;
AlertEngine.VALID_LINE_MODES = VALID_LINE_MODES;
module.exports = AlertEngine;
