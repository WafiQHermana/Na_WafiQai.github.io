// =====================================================================
//  routes/admins.js - kelola daftar admin dashboard (disimpan di database)
//    GET    /api/admins          daftar admin
//    POST   /api/admins          { email, name? } tambah admin
//    DELETE /api/admins/:email   hapus admin (URL-encoded)
//  Semua endpoint sudah di belakang middleware authenticate (hanya admin).
// =====================================================================
const express = require('express');
const { isValidEmail, normEmail } = require('../admin-store');

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

module.exports = function adminsRouter(store) {
  const r = express.Router();
  const audit = (req, text) => console.log('[AUDIT] ' + (req.user && req.user.email) + ' ' + text);

  r.get('/admins', (req, res) => {
    const me = normEmail(req.user && req.user.email);
    res.json({ items: store.list().map((a) => ({ ...a, protected: a.role === 'owner', me: a.email === me })) });
  });

  r.post(
    '/admins',
    wrap(async (req, res) => {
      const email = normEmail(req.body && req.body.email);
      const name = typeof (req.body && req.body.name) === 'string' ? req.body.name : '';
      if (!isValidEmail(email)) throw httpError(400, 'Format email tidak valid.');
      if (store.get(email)) throw httpError(409, 'Email ini sudah terdaftar sebagai admin.');
      const rec = await store.add(email, name, req.user && req.user.email);
      audit(req, 'menambah admin "' + email + '"');
      res.status(201).json(rec);
    })
  );

  // ---- Pengaturan: akun Google baru otomatis jadi admin ----
  r.get('/admin-settings', (req, res) => res.json({ autoApprove: store.autoApprove }));
  r.put(
    '/admin-settings',
    wrap(async (req, res) => {
      const me = store.get(req.user && req.user.email);
      if (!(req.user && req.user.local) && !(me && me.role === 'owner')) throw httpError(403, 'Hanya owner yang dapat mengubah pengaturan ini.');
      if (typeof (req.body && req.body.autoApprove) !== 'boolean') throw httpError(400, 'Nilai autoApprove harus true/false.');
      await store.setAutoApprove(req.body.autoApprove);
      audit(req, 'mengubah persetujuan otomatis admin menjadi ' + (req.body.autoApprove ? 'AKTIF' : 'MATI'));
      res.json({ autoApprove: store.autoApprove });
    })
  );

  // ---- Permintaan akses dari akun Google yang belum terdaftar ----
  r.get('/admin-requests', (req, res) => res.json({ items: store.listRequests() }));

  r.post(
    '/admin-requests/:email/approve',
    wrap(async (req, res) => {
      const email = normEmail(req.params.email);
      if (!store.hasRequest(email)) throw httpError(404, 'Permintaan tidak ditemukan (mungkin sudah diproses).');
      const rec = await store.approveRequest(email, req.user && req.user.email);
      audit(req, 'menyetujui akses admin "' + email + '"');
      res.json(rec);
    })
  );

  r.delete(
    '/admin-requests/:email',
    wrap(async (req, res) => {
      const email = normEmail(req.params.email);
      if (!store.hasRequest(email)) throw httpError(404, 'Permintaan tidak ditemukan.');
      await store.removeRequest(email);
      audit(req, 'menolak permintaan akses "' + email + '"');
      res.json({ rejected: email });
    })
  );

  r.delete(
    '/admins/:email',
    wrap(async (req, res) => {
      const email = normEmail(req.params.email);
      const target = store.get(email);
      if (!target) throw httpError(404, 'Admin tidak ditemukan.');
      if (target.role === 'owner') throw httpError(403, 'Admin utama (owner) tidak dapat dihapus lewat dashboard.');
      if (email === normEmail(req.user && req.user.email)) throw httpError(400, 'Anda tidak dapat menghapus akun Anda sendiri.');
      await store.remove(email);
      audit(req, 'menghapus admin "' + email + '"');
      res.json({ deleted: email });
    })
  );

  return r;
};
