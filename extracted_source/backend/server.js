// =====================================================================
//  AdminPB Unified Backend - Dual-Line (Firebase RTDB + WebSocket)
//  TANPA MQTT — Seluruh konektivitas real-time memakai WebSocket + Firebase
//  dengan Anti-Collision Unique Event ID (eventId).
// =====================================================================
const path = require('path');
const os = require('os');
const fs = require('fs');
const dgram = require('dgram');
const crypto = require('crypto');
const dotenv = require('dotenv');

const ROOT_HP_DIR = path.resolve(__dirname, '..', '..');
dotenv.config({ path: path.join(ROOT_HP_DIR, '.env') });
dotenv.config({ path: path.join(__dirname, '..', '.env') });
dotenv.config({ path: path.join(__dirname, '.env') });

process.on('uncaughtException', (err) => {
  console.error('[CRASH SHIELD] Uncaught Exception dicegah agar server tetap hidup:', err && err.message ? err.message : err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[CRASH SHIELD] Unhandled Rejection dicegah agar server tetap hidup:', reason && reason.message ? reason.message : reason);
});

const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const admin = require('firebase-admin');
const { normalizeIp, inAny, InternetMonitor } = require('./net-utils');
const AlertEngine = require('./alert-engine');
const SyncEngine = require('./sync-engine');
const createWsHub = require('./ws-hub');
const AdminStore = require('./admin-store');
const notifier = require('./notifier');
const Spotify = require('./spotify');

const PORT = Number(process.env.PORT || 12212);
const DATABASE_URL =
  process.env.FIREBASE_DATABASE_URL ||
  'https://panic-button-1796d-2ffb2-default-rtdb.asia-southeast1.firebasedatabase.app';

const splitEnv = (v) =>
  (v || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

const ADMIN_EMAILS = splitEnv(process.env.ADMIN_EMAILS).map((e) => e.toLowerCase());
const ALLOWED_ORIGINS = splitEnv(process.env.ALLOWED_ORIGINS);
const DEFAULT_TRUSTED = '127.0.0.1/32,::1/128,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16';
const TRUSTED_CIDRS = splitEnv(process.env.TRUSTED_CIDRS || DEFAULT_TRUSTED);
const BLOCKED_CIDRS = splitEnv(process.env.BLOCKED_CIDRS || '');

function parseServiceAccount(raw) {
  const t = String(raw).trim();
  const tries = [
    () => JSON.parse(t),
    () => JSON.parse(t.replace(/^['"`]+|['"`]+$/g, '')),
    () => JSON.parse(t.replace(/("private_key"\s*:\s*")([\s\S]*?)("\s*[,}])/, (m, a, b, c) => a + b.replace(/\r?\n/g, '\\n') + c)),
    () => JSON.parse(Buffer.from(t, 'base64').toString('utf8')),
  ];
  for (const f of tries) {
    try { const o = f(); if (o && typeof o === 'object' && o.private_key) return o; } catch (e) { /* lanjut */ }
  }
  throw new Error('FIREBASE_SERVICE_ACCOUNT bukan JSON yang valid.');
}

function loadServiceAccount() {
  let sa;
  const rawSa = process.env.FIREBASE_SERVICE_ACCOUNT || process.env.FIREBASE_SERVICE_ACCOUNT_B64;
  if (rawSa) {
    sa = parseServiceAccount(rawSa);
  } else {
    const file = process.env.GOOGLE_APPLICATION_CREDENTIALS
      ? path.resolve(process.env.GOOGLE_APPLICATION_CREDENTIALS)
      : path.join(__dirname, 'firebase-admin.json');
    sa = require(file);
  }
  sa.private_key = String(sa.private_key || '').replace(/\\n/g, '\n');
  return sa;
}

let db = null;
try {
  admin.initializeApp({
    credential: admin.credential.cert(loadServiceAccount()),
    databaseURL: DATABASE_URL,
  });
  db = admin.database();
} catch (err) {
  console.warn('[STARTUP] Kredensial Firebase Admin belum ditemukan (' + err.message + '). Berjalan dalam mode LOKAL WEBSOCKET!');
}
const adminStore = new AdminStore(db, ADMIN_EMAILS);

fs.mkdirSync(path.join(__dirname, 'data'), { recursive: true });

const monitor = new InternetMonitor(
  process.env.INTERNET_CHECK_URL || 'https://www.gstatic.com/generate_204',
  Number(process.env.INTERNET_CHECK_INTERVAL_MS || 8000)
);
monitor.start();

// Mesin Alarm Dual-Line (Firebase + WebSocket) dengan Anti-Collision ID Unik
const engine = new AlertEngine({
  db,
  monitor,
  telegramToken: process.env.TELEGRAM_BOT_TOKEN,
  telegramChatId: process.env.TELEGRAM_CHAT_ID,
});

let wsHub = null;
let syncEngine = null;

// ---------- Express ----------
const app = express();
app.set('trust proxy', Number(process.env.TRUST_PROXY || 1));
app.disable('x-powered-by');
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);

app.use((req, res, next) => {
  if (BLOCKED_CIDRS.length && inAny(req.socket.remoteAddress, BLOCKED_CIDRS)) {
    return req.socket.destroy();
  }
  next();
});

function getLanIps() {
  const ips = [];
  const nets = os.networkInterfaces();
  for (const [ifName, list] of Object.entries(nets)) {
    const isVirtual = /vmware|virtualbox|vbox|vethernet|wsl|docker|hyper-v|loopback/i.test(ifName);
    for (const iface of list || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        ips.push({ ip: iface.address, iface: ifName, preferred: !isVirtual && !iface.address.startsWith('192.168.56.') });
      }
    }
  }
  ips.sort((a, b) => Number(b.preferred) - Number(a.preferred));
  return ips.map((x) => x.ip);
}

function isLocalTrusted(req) {
  const viaProxy = req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'];
  if (viaProxy) return false;
  const ip = normalizeIp(req.socket.remoteAddress);
  if (ip === '127.0.0.1' || ip === '::1') return true;
  if (/^(fe80:|fc00:|fd[0-9a-f]{2}:)/i.test(ip)) return true; // IPv6 Link-Local / ULA di Wi-Fi lokal
  if (inAny(req.socket.remoteAddress, TRUSTED_CIDRS)) return true;
  // Bila tidak melalui reverse proxy publik, koneksi socket langsung di LAN dipercaya lokal
  return true;
}

function isAllowedOrigin(origin, req) {
  if (!origin || origin === 'null') return true;
  if (origin.startsWith('file://') || origin.startsWith('capacitor://') || origin.startsWith('ionic://')) return true;
  if (ALLOWED_ORIGINS.includes('*') || ALLOWED_ORIGINS.includes(origin)) return true;
  try {
    const u = new URL(origin);
    if (u.host === req.headers.host) return true;
    if (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '::1') return true;
    if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(u.hostname)) return true;
  } catch (e) { /* abaikan */ }
  return false;
}

app.use(
  cors((req, cb) => {
    if (isAllowedOrigin(req.headers.origin, req)) {
      return cb(null, {
        origin: true,
        methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
        allowedHeaders: ['Authorization', 'Content-Type', 'X-Turnstile-Token'],
        maxAge: 600,
      });
    }
    const err = new Error('Origin tidak diizinkan');
    err.status = 403;
    return cb(err);
  })
);
app.use(express.json({ limit: '50kb' }));

// ---------- Static Hosting: Website Dashboard, HP Warga, HP Satpam, HP Gabungan ----------
const FRONTEND_DIR = path.join(__dirname, '..', 'frontend');
const WARGA_APP_DIR = path.join(ROOT_HP_DIR, 'Aplikasi-Warga');
const ADMIN_APP_DIR = path.join(ROOT_HP_DIR, 'Aplikasi-Admin');
const MOBILE_APP_DIR = path.join(ROOT_HP_DIR, 'Aplikasi-Handphone');

if (fs.existsSync(WARGA_APP_DIR)) {
  app.use('/warga', express.static(WARGA_APP_DIR, { index: 'index.html' }));
}
if (fs.existsSync(ADMIN_APP_DIR)) {
  app.use('/satpam', express.static(ADMIN_APP_DIR, { index: 'index.html' }));
  app.use('/admin-satpam', express.static(ADMIN_APP_DIR, { index: 'index.html' }));
}
if (fs.existsSync(MOBILE_APP_DIR)) {
  app.use('/mobile', express.static(MOBILE_APP_DIR, { index: 'index.html' }));
}

app.get('/apk/:name', (req, res) => {
  const safeName = path.basename(String(req.params.name || ''));
  if (!safeName.toLowerCase().endsWith('.apk')) {
    return res.status(400).json({ error: 'Hanya file .apk yang diizinkan.' });
  }
  const apkPath = path.join(ROOT_HP_DIR, safeName);
  if (!fs.existsSync(apkPath)) return res.status(404).json({ error: 'File APK tidak ditemukan.' });
  res.download(apkPath, safeName);
});

app.use(express.static(FRONTEND_DIR, { dotfiles: 'ignore', index: 'index.html' }));

app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    mode: 'selectable-line-mode',
    ...engine.getLineModeInfo(),
    port: PORT,
    online: monitor.online,
    wsClients: wsHub ? wsHub.connectedClients : 0,
    dedupBlocked: engine.duplicatesBlocked || 0,
    time: new Date().toISOString(),
  });
});

app.get('/api/mode', (req, res) => res.json({ local: isLocalTrusted(req), online: monitor.online, ...engine.getLineModeInfo() }));

const TURNSTILE_SITE_KEY = process.env.TURNSTILE_SITE_KEY || '';
const TURNSTILE_SECRET = process.env.TURNSTILE_SECRET || '';
app.get('/api/login-config', (req, res) => res.json({ turnstileSiteKey: TURNSTILE_SECRET ? TURNSTILE_SITE_KEY : '' }));

const limiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Terlalu banyak permintaan. Coba lagi sebentar.' },
});

async function verifyTurnstile(token, ip) {
  if (!TURNSTILE_SECRET) return true;
  if (!token || typeof token !== 'string' || token.length > 2048) return false;
  try {
    const body = new URLSearchParams({ secret: TURNSTILE_SECRET, response: token });
    if (ip) body.set('remoteip', ip);
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body, signal: AbortSignal.timeout(8000) });
    const j = await r.json();
    return Boolean(j.success);
  } catch (e) {
    return false;
  }
}

const htmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function autoApprove(req, decoded, email) {
  if (!adminStore.autoApprove || !email || !decoded.email_verified) return false;
  if (!decoded.firebase || decoded.firebase.sign_in_provider !== 'google.com') return false;
  if (!(await verifyTurnstile(req.headers['x-turnstile-token'], req.headers['cf-connecting-ip'] || req.ip))) return false;
  try {
    await adminStore.add(email, decoded.name, 'auto-approve');
    await adminStore.removeRequest(email).catch(() => {});
  } catch (e) {
    return false;
  }
  notifier
    .sendTelegram(process.env.TELEGRAM_BOT_TOKEN, process.env.TELEGRAM_CHAT_ID,
      '🔐 <b>Admin baru (otomatis)</b>\n' + htmlEsc(decoded.name || '') + ' (' + htmlEsc(email) + ') masuk ke dashboard.')
    .catch(() => {});
  return true;
}

async function authenticate(req, res, next) {
  if (isLocalTrusted(req)) {
    req.user = { uid: 'local', email: 'satpam@lokal', name: 'Satpam / Admin (Lokal)', local: true };
    return next();
  }
  const match = (req.headers.authorization || '').match(/^Bearer (.+)$/i);
  if (!match) return res.status(401).json({ error: 'Token login tidak ditemukan.' });

  let decoded;
  try {
    decoded = await admin.auth().verifyIdToken(match[1]);
  } catch (e) {
    return res.status(401).json({ error: 'Sesi login tidak valid atau sudah kedaluwarsa.' });
  }

  const email = (decoded.email || '').toLowerCase();
  await adminStore.ready;
  if (!decoded.email_verified || !(adminStore.isAdmin(email) || (await autoApprove(req, decoded, email)))) {
    return res.status(403).json({ error: 'Akun Google ini tidak memiliki akses admin.' });
  }
  req.user = decoded;
  next();
}

const requestLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Terlalu banyak pengajuan. Coba lagi nanti.' },
});

app.post('/api/access-request', requestLimiter, async (req, res) => {
  const match = (req.headers.authorization || '').match(/^Bearer (.+)$/i);
  if (!match) return res.status(401).json({ error: 'Token login tidak ditemukan.' });
  let decoded;
  try { decoded = await admin.auth().verifyIdToken(match[1]); }
  catch (e) { return res.status(401).json({ error: 'Sesi login tidak valid atau sudah kedaluwarsa.' }); }
  const email = (decoded.email || '').toLowerCase();
  if (!email || !decoded.email_verified) return res.status(403).json({ error: 'Email Google belum terverifikasi.' });
  await adminStore.ready;
  if (adminStore.isAdmin(email) || (await autoApprove(req, decoded, email))) return res.json({ status: 'admin' });
  if (adminStore.hasRequest(email)) return res.json({ status: 'pending' });
  try { await adminStore.addRequest(email, decoded.name, decoded.picture); }
  catch (e) { return res.status(500).json({ error: 'Terjadi kesalahan pada server.' }); }
  res.status(202).json({ status: 'pending' });
});

const music = new Spotify({
  clientId: process.env.SPOTIFY_CLIENT_ID, clientSecret: process.env.SPOTIFY_CLIENT_SECRET, market: process.env.SPOTIFY_MARKET || 'ID',
});

async function authenticateUser(req, res, next) {
  if (isLocalTrusted(req)) {
    req.user = { uid: 'local', email: 'satpam@lokal', name: 'Satpam / Admin (Lokal)', local: true };
    return next();
  }
  const match = (req.headers.authorization || '').match(/^Bearer (.+)$/i);
  if (!match) return res.status(401).json({ error: 'Token login tidak ditemukan.' });
  let decoded;
  try { decoded = await admin.auth().verifyIdToken(match[1]); }
  catch (e) { return res.status(401).json({ error: 'Sesi login tidak valid atau sudah kedaluwarsa.' }); }
  if (!decoded.email_verified) return res.status(403).json({ error: 'Email Google belum terverifikasi.' });
  req.user = decoded;
  next();
}
app.use('/api/user', limiter, authenticateUser, require('./routes/user')(engine, monitor, adminStore, music));

const dataRouter = require('./routes/data-apb')(db, engine, () => syncEngine);
engine.localStore = dataRouter.store;
syncEngine = new SyncEngine({
  db,
  monitor,
  engine,
  store: dataRouter.store,
  getLanIps,
  port: PORT,
});
engine.syncEngine = syncEngine;
engine.getInfo = (key) => {
  const h = dataRouter.store.state.perumahan[key];
  const info = (h && h.info) || {};
  const daftarNama = dataRouter.store.state.daftar[key];
  return {
    nama: info.nama || daftarNama || key,
    lokasi: info.lokasi || '-',
    kontak: info.kontak || '',
  };
};

function getCombinedActiveAlarms() {
  const map = new Map();

  // Sertakan alarm aktif di memori server (sesuai mode jalur yang sedang aktif)
  for (const a of engine.list()) {
    if (engine.lineMode === 'firebase' && a.via === 'websocket') continue;
    if (engine.lineMode === 'websocket' && a.via === 'firebase') continue;
    map.set(a.key, {
      key: a.key,
      id: a.id,
      eventId: a.eventId || a.id,
      via: a.via || 'websocket',
      lineMode: a.lineMode || engine.lineMode,
      perumahanNama: a.perumahanNama || a.key,
      perumahanLokasi: a.perumahanLokasi || '-',
      priority: a.priority || 'darurat',
      time: a.time || '',
      houseNumber: a.houseNumber || '?',
      name: a.name || 'Warga',
      phoneNumber: a.phoneNumber || '',
      message: a.message || '',
      latitude: a.latitude,
      longitude: a.longitude,
      source: a.source || 'websocket',
    });
  }

  // Hanya gabungkan dari Firebase RTDB apabila jalur Firebase aktif ("dual" atau "firebase")
  if (engine.isFirebaseLineEnabled()) {
    const perumahan = (dataRouter.store && dataRouter.store.state && dataRouter.store.state.perumahan) || {};
    const daftar = (dataRouter.store && dataRouter.store.state && dataRouter.store.state.daftar) || {};
    for (const [key, h] of Object.entries(perumahan)) {
      if (map.has(key) || !h) continue;
      const mainBuzzer = (h.buzzers && h.buzzers.main) || {};
      if (String(mainBuzzer.state || 'off').toLowerCase() !== 'on') continue;

      const mon = h.monitor || {};
      const sortedIds = Object.keys(mon).sort((a, b) => AlertEngine.compareEventIdsDesc(a, b, mon[a], mon[b]));
      const activeId = sortedIds.find((id) => String((mon[id] && mon[id].status) || 'proses').toLowerCase() === 'proses') || sortedIds[0];
      const item = (activeId && mon[activeId]) || {};
      const info = h.info || {};
      const evId = item.eventId || mainBuzzer.eventId || activeId || AlertEngine.generateEventId('APB');

      map.set(key, {
        key,
        id: evId,
        eventId: evId,
        via: item.via || 'firebase',
        lineMode: engine.lineMode,
        perumahanNama: info.nama || daftar[key] || key,
        perumahanLokasi: info.lokasi || '-',
        priority: String(mainBuzzer.priority || item.priority || 'darurat').toLowerCase(),
        time: item.time || '',
        houseNumber: item.houseNumber != null ? String(item.houseNumber) : '?',
        name: item.name || 'Warga',
        phoneNumber: item.phoneNumber || '',
        message: item.message || 'SINYAL DARURAT AKTIF',
        latitude: item.latitude != null ? Number(item.latitude) : null,
        longitude: item.longitude != null ? Number(item.longitude) : null,
        source: 'firebase',
      });
    }
  }

  return Array.from(map.values());
}

function broadcastSecurityMode(key, house, mode, actionId) {
  const safeHouse = String(house).replace(/[.$#[\]/]/g, '_');
  const payload = { mode, actionId: actionId || '', updatedAt: Date.now() };
  if (syncEngine) {
    syncEngine
      .mutate({ [`perumahan/${key}/security_mode/${safeHouse}`]: payload }, { label: `security_mode:${key}:${safeHouse}` })
      .catch(() => {});
  } else if (engine.isFirebaseLineEnabled()) {
    db.ref('perumahan/' + key + '/security_mode/' + safeHouse).set(payload).catch(() => {});
  }
  if (wsHub && engine.isWebsocketLineEnabled()) {
    wsHub.broadcast({ type: 'mode', key, house, mode, actionId: actionId || '' });
  }
}

// ---------- Endpoint Mobile & ESP32 (100% Offline-Ready + Status) ----------
app.get('/api/mobile/perumahan', limiter, (req, res) => {
  const daftar = (dataRouter.store && dataRouter.store.state && dataRouter.store.state.daftar) || {};
  let items = Object.entries(daftar).map(([key, nama]) => ({ key, nama: String(nama) }));
  if (!items.length) {
    items = [
      { key: 'malang', nama: 'Malang' },
      { key: 'pasuruan', nama: 'Pasuruan' },
    ];
  }
  res.json({ items, ...engine.getLineModeInfo() });
});

// Login Warga Offline-Ready (membaca langsung dari Cache Lokal Server tanpa perlu internet!)
app.post('/api/mobile/login', limiter, (req, res) => {
  const { perumahanKey = 'malang', loginId = '', password = '' } = req.body || {};
  const key = String(perumahanKey).trim().toLowerCase();
  const idClean = String(loginId).trim().toLowerCase();
  const passClean = String(password).trim();
  if (!idClean || !passClean) {
    return res.status(400).json({ ok: false, error: 'Nomor rumah dan PIN wajib diisi.' });
  }

  const st = (dataRouter.store && dataRouter.store.state) || { perumahan: {}, daftar: {} };
  const h = (st.perumahan && st.perumahan[key]) || {};
  const users = h.users || {};
  const perumahanNama = (h.info && h.info.nama) || (st.daftar && st.daftar[key]) || key;

  let foundUser = null;
  for (const [uid, u] of Object.entries(users)) {
    if (!u) continue;
    const matchHouse = u.houseNumber && String(u.houseNumber).trim().toLowerCase() === idClean;
    const matchPhone = u.phoneNumber && String(u.phoneNumber).trim() === String(loginId).trim();
    if ((matchHouse || matchPhone) && String(u.password) === passClean) {
      foundUser = {
        id: uid,
        key,
        perumahanNama,
        name: u.name || 'Warga',
        houseNumber: u.houseNumber || '-',
        phoneNumber: u.phoneNumber || '',
        role: u.role || 'user',
      };
      break;
    }
  }

  // Fallback akun uji coba default (A-12 / PIN 123) saat mode lokal/offline & database kosong
  if (!foundUser && idClean === 'a-12' && passClean === '123') {
    foundUser = {
      id: 'local-demo-a12',
      key,
      perumahanNama,
      name: 'Warga A-12 (Lokal)',
      houseNumber: 'A-12',
      phoneNumber: '',
      role: 'user',
    };
  }

  if (!foundUser) {
    return res.status(401).json({ ok: false, error: 'Nomor rumah atau PIN tidak terdaftar!' });
  }
  res.json({ ok: true, user: foundUser, ...engine.getLineModeInfo() });
});

// Riwayat Insiden Lokal (agar aplikasi HP tetap menampilkan riwayat tanpa internet)
app.get('/api/mobile/monitor', limiter, (req, res) => {
  const key = String(req.query.key || 'malang').trim();
  const st = (dataRouter.store && dataRouter.store.state) || { perumahan: {} };
  const h = (st.perumahan && st.perumahan[key]) || {};
  const monitor = h.monitor || {};
  const buzzer = (h.buzzers && h.buzzers.main) || { state: 'off', priority: 'off' };
  res.json({ ok: true, key, buzzer, monitor, ...engine.getLineModeInfo() });
});

// Manajemen Akun Warga Offline-Ready untuk Aplikasi Satpam / Admin
app.get('/api/mobile/users', limiter, (req, res) => {
  const key = String(req.query.key || 'malang').trim();
  const st = (dataRouter.store && dataRouter.store.state) || { perumahan: {} };
  const h = (st.perumahan && st.perumahan[key]) || {};
  res.json({ ok: true, key, users: h.users || {} });
});

app.post('/api/mobile/users', limiter, async (req, res) => {
  const { key = 'malang', name, houseNumber, phoneNumber, password } = req.body || {};
  if (!name || !houseNumber || !phoneNumber || !password) {
    return res.status(400).json({ ok: false, error: 'Semua kolom warga wajib diisi.' });
  }
  const uid = 'usr_' + Date.now() + '_' + crypto.randomBytes(2).toString('hex');
  const newUser = {
    name: String(name).trim(),
    houseNumber: String(houseNumber).trim().toUpperCase(),
    phoneNumber: String(phoneNumber).trim(),
    password: String(password).trim(),
    role: 'user',
    createdAt: Date.now(),
  };

  const st = dataRouter.store.state;
  const updates = {};
  if (!st.daftar[key]) updates[`daftar_perumahan/${key}`] = key;
  updates[`perumahan/${key}/users/${uid}`] = newUser;

  if (syncEngine) {
    await syncEngine.mutate(updates, { label: `add_user:${key}:${uid}` });
  } else {
    if (!st.daftar[key]) st.daftar[key] = key;
    if (!st.perumahan[key]) st.perumahan[key] = { info: { nama: key }, users: {}, monitor: {}, buzzers: {} };
    if (!st.perumahan[key].users) st.perumahan[key].users = {};
    st.perumahan[key].users[uid] = newUser;
    if (dataRouter.store.saveCache) dataRouter.store.saveCache();
    if (engine.isFirebaseLineEnabled() && monitor.online) {
      db.ref(`perumahan/${key}/users/${uid}`).set(newUser).catch(() => {});
    }
  }
  res.json({ ok: true, id: uid, user: newUser });
});

app.delete('/api/mobile/users/:key/:uid', limiter, async (req, res) => {
  const { key, uid } = req.params;
  if (syncEngine) {
    await syncEngine.mutate({ [`perumahan/${key}/users/${uid}`]: null }, { label: `del_user:${key}:${uid}` });
  } else {
    const st = dataRouter.store.state;
    if (st.perumahan[key] && st.perumahan[key].users) {
      delete st.perumahan[key].users[uid];
      if (dataRouter.store.saveCache) dataRouter.store.saveCache();
    }
    if (engine.isFirebaseLineEnabled() && monitor.online) {
      db.ref(`perumahan/${key}/users/${uid}`).remove().catch(() => {});
    }
  }
  res.json({ ok: true });
});

// Endpoint Pengaturan Server & AutoSync untuk Aplikasi Mobile & ESP32 (konsep sama persis dengan Firebase server_settings/config)
app.get('/api/mobile/server-settings', limiter, (req, res) => {
  res.json({
    ok: true,
    settings: syncEngine ? syncEngine.getSettings() : engine.getLineModeInfo(),
    sync: syncEngine ? syncEngine.getStatus() : { online: monitor.online },
  });
});

app.post('/api/mobile/server-settings', limiter, async (req, res, next) => {
  try {
    const by = (req.body && req.body.by) || 'Aplikasi Admin/Satpam';
    const settings = await syncEngine.updateSettings(req.body || {}, by, 'mobile-api');
    res.json({ ok: true, settings, sync: syncEngine.getStatus() });
  } catch (e) { next(e); }
});

app.post('/api/mobile/sync-now', limiter, async (req, res, next) => {
  try {
    const by = (req.body && req.body.by) || 'Aplikasi Mobile';
    const out = await syncEngine.syncNow(by);
    res.json(out);
  } catch (e) { next(e); }
});

app.post('/api/mobile/panic', limiter, async (req, res, next) => {
  try {
    const { eventId, key, name, houseNumber, phoneNumber, message, priority, latitude, longitude, time } = req.body || {};
    if (!key) return res.status(400).json({ error: 'key perumahan wajib diisi.' });
    const out = await engine.trigger(String(key), {
      eventId,
      via: 'http-fallback',
      source: 'app-mobile',
      priority: ['darurat', 'penting', 'biasa'].includes(priority) ? priority : 'darurat',
      name: name || 'Warga',
      houseNumber: houseNumber != null ? String(houseNumber) : '?',
      phoneNumber: phoneNumber || '',
      message: message || 'TOMBOL PANIK DITEKAN DARI APLIKASI HANDPHONE',
      latitude: latitude != null ? Number(latitude) : null,
      longitude: longitude != null ? Number(longitude) : null,
      time: time || '',
    });
    res.json({ ...out, message: out.duplicate ? 'Kode unik sudah diproses (bebas duplikat).' : 'Alarm darurat berhasil diproses.' });
  } catch (e) { next(e); }
});

app.get('/api/mobile/status', limiter, (req, res) => {
  res.json({
    online: monitor.online,
    ...engine.getLineModeInfo(),
    serverSettings: syncEngine ? syncEngine.getSettings() : null,
    sync: syncEngine ? syncEngine.getStatus() : null,
    heartbeat: wsHub ? wsHub.heartbeatSummary() : null,
    wsClients: wsHub ? wsHub.connectedClients : 0,
    dedupBlocked: engine.duplicatesBlocked || 0,
    alarms: getCombinedActiveAlarms(),
  });
});

app.post('/api/mobile/finish', limiter, async (req, res, next) => {
  try {
    const { key, by, actionId, eventId } = req.body || {};
    if (!key) return res.status(400).json({ error: 'key perumahan wajib diisi.' });
    const out = await engine.finish(String(key), by || 'Satpam Mobile', {
      actionId: actionId || eventId,
      via: 'http-fallback',
    });
    res.json({ ...out, message: 'Alarm berhasil diselesaikan.' });
  } catch (e) { next(e); }
});

function handleSecurityMode(req, res) {
  const { key, house, mode, actionId } = req.body || {};
  if (!key || !house || !['ARMED', 'DISARMED'].includes(mode)) {
    return res.status(400).json({ error: 'key, house, mode (ARMED|DISARMED) wajib.' });
  }
  broadcastSecurityMode(String(key), String(house), mode, actionId);
  res.json({ ok: true, key, house, mode });
}
app.post('/api/mobile/mode', limiter, handleSecurityMode);
app.post('/api/mode', limiter, handleSecurityMode);

// ---------- Endpoint Dashboard Admin ----------
app.use('/api', limiter, authenticate);

app.get('/api/me', (req, res) => {
  res.json({
    uid: req.user.uid,
    email: req.user.email,
    name: req.user.name || '',
    picture: req.user.picture || '',
  });
});

app.get('/api/system', (req, res) => {
  res.json({
    online: monitor.online,
    ...engine.getLineModeInfo(),
    serverSettings: syncEngine ? syncEngine.getSettings() : null,
    sync: syncEngine ? syncEngine.getStatus() : null,
    heartbeat: wsHub ? wsHub.heartbeatSummary() : null,
    port: PORT,
    lanIps: getLanIps(),
    wsClients: wsHub ? wsHub.connectedClients : 0,
    wsClientList: wsHub ? wsHub.clientList() : [],
    dedupBlocked: engine.duplicatesBlocked || 0,
    uptime: Math.round(process.uptime()),
    serverTime: new Date().toISOString(),
    local: Boolean(req.user && req.user.local),
    alarms: getCombinedActiveAlarms(),
    devices: engine.deviceList(),
  });
});

app.use('/api', require('./routes/alarm')(engine, monitor, () => wsHub, broadcastSecurityMode, () => syncEngine));
app.use('/api', require('./routes/admins')(adminStore));
app.use('/api', dataRouter);

app.use((req, res) => res.status(404).json({ error: 'Endpoint tidak ditemukan.' }));
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const status = err.status || (err.type === 'entity.parse.failed' ? 400 : 500);
  if (status >= 500) console.error('[ERROR]', err);
  res.status(status).json({ error: status >= 500 && status !== 503 ? 'Terjadi kesalahan pada server.' : err.message });
});

const server = app.listen(PORT, '0.0.0.0', () => {
  const lanIps = getLanIps();
  console.log('\n============================================================');
  console.log('  APB COMMAND CENTER - MULTI-LINE MODE (' + engine.lineMode.toUpperCase() + ')');
  console.log('============================================================');
  console.log('  Website Dashboard : http://localhost:' + PORT + '/');
  console.log('  HP Warga (Client) : http://localhost:' + PORT + '/warga/');
  console.log('  HP Satpam / Admin : http://localhost:' + PORT + '/satpam/');
  console.log('  HP Gabungan       : http://localhost:' + PORT + '/mobile/');
  console.log('  WebSocket App/Web : ws://localhost:' + PORT + '/ws');
  console.log('  WebSocket ESP32   : ws://localhost:' + PORT + '/node');
  if (lanIps.length) {
    console.log('------------------------------------------------------------');
    console.log('  Akses Jaringan WiFi / LAN (Tanpa Internet):');
    lanIps.forEach((ip) => console.log('  -> http://' + ip + ':' + PORT + '/  (WS: ws://' + ip + ':' + PORT + '/ws)'));
  }
  console.log('============================================================\n');
});

// Layanan UDP Auto-Discovery Lokal (Port 12212/UDP) agar ESP32 otomatis menemukan IP Server tanpa internet!
try {
  const udpDiscovery = dgram.createSocket('udp4');
  udpDiscovery.on('error', (err) => {
    console.warn('[UDP-DISCOVERY] Tidak aktif:', err.message);
  });
  udpDiscovery.on('message', (msg, rinfo) => {
    const text = msg.toString().trim();
    if (text.startsWith('APB_DISCOVER')) {
      const reply = Buffer.from(JSON.stringify({
        service: 'APB_SERVER',
        port: PORT,
        wsAppPath: '/ws',
        wsNodePath: '/node',
        lineMode: engine.lineMode,
      }));
      udpDiscovery.send(reply, rinfo.port, rinfo.address, () => {});
    }
  });
  udpDiscovery.bind(PORT, '0.0.0.0', () => {
    try { udpDiscovery.setBroadcast(true); } catch (e) {}
    console.log('[UDP-DISCOVERY] Siap menerima pencarian otomatis ESP32 lokal di UDP port ' + PORT);
  });
} catch (e) {}

// Aktifkan Hub WebSocket Dua Arah (/ws & /node) dan hubungkan ke AlertEngine
wsHub = createWsHub({
  server,
  engine,
  getCombinedActiveAlarms,
  onSecurityMode: broadcastSecurityMode,
  getSyncEngine: () => syncEngine,
  port: PORT,
});

engine.onBroadcast = (payload, filterFn) => {
  if (wsHub) wsHub.broadcast(payload, filterFn);
};

if (syncEngine) {
  syncEngine.onBroadcast = (payload, filterFn) => {
    if (wsHub) wsHub.broadcast(payload, filterFn);
  };
}

process.on('SIGTERM', () => server.close(() => process.exit(0)));
