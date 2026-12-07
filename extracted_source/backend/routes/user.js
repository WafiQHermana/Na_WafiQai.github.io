// =====================================================================
//  routes/user.js - API untuk dashboard USER (warga) - hanya baca.
//  Cukup login Google (email terverifikasi); TIDAK perlu jadi admin.
//  Data sengaja dibatasi: tanpa nama warga, nomor rumah, pesan, koordinat,
//  maupun email petugas.
//    GET /api/user/me        profil + apakah akun ini admin
//    GET /api/user/status    status internet + alarm aktif (ringkas)
//    GET /api/user/history   riwayat alarm terbaru (ringkas)
//    GET /api/user/music/search?q=   cari lagu di Spotify (hanya bila diaktifkan)
// =====================================================================
const express = require('express');
const rateLimit = require('express-rate-limit');

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

module.exports = function userRouter(engine, monitor, adminStore, music) {
  const r = express.Router();
  // Pencarian musik dibatasi lebih ketat agar kuota Spotify tidak habis
  const musicLimiter = rateLimit({
    windowMs: 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false,
    message: { error: 'Terlalu banyak pencarian musik. Coba lagi sebentar.' },
  });

  r.get('/me', (req, res) => {
    const u = req.user || {};
    res.json({
      email: u.email || '',
      name: u.name || '',
      picture: u.picture || '',
      isAdmin: Boolean(u.local) || adminStore.isAdmin(u.email),
      music: Boolean(music && music.enabled),
      musicClientId: music && music.enabled ? music.id : '', // Client ID bersifat publik (untuk login PKCE pemutar penuh)
    });
  });

  r.get('/status', (req, res) => {
    const alarms = engine.list().map((a) => ({
      perumahanNama: a.perumahanNama || '',
      priority: a.priority || 'biasa',
      time: a.time || '',
    }));
    res.json({ online: monitor.online, alarms });
  });

  r.get('/history', (req, res) => {
    const n = Math.min(Math.max(parseInt(req.query.limit, 10) || 15, 1), 30);
    const items = engine.readLog(n).map((e) => ({
      at: e.at,
      event: e.event === 'trigger' ? 'trigger' : 'finish',
      perumahan: e.perumahanNama || e.key || '',
      priority: e.priority || '',
    }));
    res.json({ items });
  });

  r.get(
    '/music/search',
    musicLimiter,
    wrap(async (req, res) => {
      if (!music || !music.enabled) return res.status(503).json({ error: 'Fitur musik belum diaktifkan.' });
      if (!monitor.online) return res.status(503).json({ error: 'Pencarian musik butuh koneksi internet.' });
      res.json({ items: await music.search(req.query.q) });
    })
  );

  r.use((req, res) => res.status(404).json({ error: 'Endpoint tidak ditemukan.' }));
  return r;
};
