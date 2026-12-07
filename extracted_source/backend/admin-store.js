// =====================================================================
//  admin-store.js - daftar admin dashboard disimpan di database.
//
//  Struktur Realtime Database:
//    admins/{emailKey} = { email, name, role, addedBy, addedAt }
//      emailKey = email huruf kecil, tanda "." diganti "," (key Firebase tidak boleh ada ".")
//      role     = "owner" (admin awal dari ADMIN_EMAILS, tidak bisa dihapus lewat dashboard)
//                 "admin" (ditambahkan lewat dashboard)
//
//    admin_requests/{emailKey} = { email, name, picture, requestedAt }  (menunggu persetujuan owner)
//
//  - ADMIN_EMAILS di .env tetap dipakai sebagai admin awal (bootstrap): otomatis
//    dimasukkan ke database saat server start, jadi tidak pernah terkunci.
//  - Cek hak akses memakai salinan di memori (diperbarui listener Firebase) sehingga
//    tidak ada query database di setiap request.
//  - Salinan juga disimpan ke data/admins.json agar tetap jalan saat database offline.
// =====================================================================
const fs = require('fs');
const path = require('path');

const CACHE_FILE = path.join(__dirname, 'data', 'admins.json');
const EMAIL_RE = /^[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,}$/;

const normEmail = (e) => String(e || '').trim().toLowerCase();
const toKey = (email) => normEmail(email).replace(/\./g, ',');
const isValidEmail = (e) => EMAIL_RE.test(normEmail(e)) && normEmail(e).length <= 254;

class AdminStore {
  constructor(db, seedEmails = []) {
    this.db = db;
    this.ref = db ? db.ref('admins') : null;
    this.seed = [...new Set(seedEmails.map(normEmail).filter(Boolean))];
    this.admins = {}; // { emailKey: record }
    this.reqRef = db ? db.ref('admin_requests') : null;
    this.requests = {}; // { emailKey: record }
    this.settingsRef = db ? db.ref('admin_settings') : null;
    this.settings = {}; // { autoApprove: boolean }
    this.ready = this._start();
  }

  async _start() {
    // 1) Muat cache lokal (dipakai bila database belum terjangkau)
    try {
      this.admins = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')) || {};
    } catch (e) { /* belum ada cache */ }
    if (!this.db) return;

    // 2) Dengarkan perubahan di database
    await new Promise((resolve) => {
      let first = true;
      const done = () => { if (first) { first = false; resolve(); } };
      this.ref.on(
        'value',
        (snap) => {
          this.admins = snap.val() || {};
          this._saveCache();
          done();
        },
        (err) => {
          console.error('[ADMIN] Gagal membaca daftar admin: ' + err.message);
          done();
        }
      );
      setTimeout(done, 8000); // jangan menahan startup bila database lambat
    });

    // 2b) Permintaan akses yang menunggu persetujuan
    this.reqRef.on('value', (snap) => { this.requests = snap.val() || {}; }, (err) => console.error('[ADMIN] Gagal membaca permintaan akses: ' + err.message));

    // 2c) Pengaturan (auto-approve). Bawaan: MATI -> akun baru hanya jadi user biasa sampai disetujui owner.
    this.settingsRef.on('value', (snap) => { this.settings = snap.val() || {}; }, (err) => console.error('[ADMIN] Gagal membaca pengaturan: ' + err.message));

    // 3) Masukkan email dari ADMIN_EMAILS yang belum ada di database sebagai "owner"
    const updates = {};
    for (const email of this.seed) {
      const key = toKey(email);
      if (!this.admins[key]) {
        updates[key] = { email, name: '', role: 'owner', addedBy: 'ADMIN_EMAILS', addedAt: new Date().toISOString() };
      }
    }
    if (Object.keys(updates).length) {
      try {
        await this.ref.update(updates);
        console.log('[ADMIN] Admin awal dari ADMIN_EMAILS dimasukkan ke database: ' + Object.values(updates).map((u) => u.email).join(', '));
      } catch (e) {
        console.error('[ADMIN] Gagal menyimpan admin awal: ' + e.message);
      }
    }
  }

  _saveCache() {
    fs.writeFile(CACHE_FILE, JSON.stringify(this.admins), () => {});
  }

  // Admin = ada di database ATAU ada di ADMIN_EMAILS (cadangan bila database tak terbaca)
  isAdmin(email) {
    const e = normEmail(email);
    if (!e) return false;
    return Boolean(this.admins[toKey(e)]) || this.seed.includes(e);
  }

  list() {
    const items = new Map();
    Object.values(this.admins).forEach((r) => {
      if (r && r.email) items.set(normEmail(r.email), { email: normEmail(r.email), name: r.name || '', role: r.role === 'owner' ? 'owner' : 'admin', addedBy: r.addedBy || '', addedAt: r.addedAt || '' });
    });
    this.seed.forEach((e) => { if (!items.has(e)) items.set(e, { email: e, name: '', role: 'owner', addedBy: 'ADMIN_EMAILS', addedAt: '' }); });
    return [...items.values()].sort((a, b) => (a.role === b.role ? a.email.localeCompare(b.email) : a.role === 'owner' ? -1 : 1));
  }

  get(email) {
    return this.list().find((r) => r.email === normEmail(email)) || null;
  }

  async add(email, name, addedBy) {
    const e = normEmail(email);
    const record = { email: e, name: String(name || '').trim().slice(0, 80), role: 'admin', addedBy: addedBy || '', addedAt: new Date().toISOString() };
    await this.ref.child(toKey(e)).set(record);
    this.admins[toKey(e)] = record; // langsung berlaku tanpa menunggu listener
    this._saveCache();
    return record;
  }

  get autoApprove() {
    return this.settings.autoApprove === true; // bawaan MATI: admin harus disetujui owner
  }

  async setAutoApprove(on) {
    await this.settingsRef.child('autoApprove').set(Boolean(on));
    this.settings.autoApprove = Boolean(on);
  }

  // ---- Permintaan akses (orang yang login Google tapi belum terdaftar) ----
  listRequests() {
    return Object.values(this.requests)
      .filter((r) => r && r.email)
      .map((r) => ({ email: normEmail(r.email), name: r.name || '', picture: r.picture || '', requestedAt: r.requestedAt || '' }))
      .sort((a, b) => String(b.requestedAt).localeCompare(String(a.requestedAt)));
  }

  hasRequest(email) {
    return Boolean(this.requests[toKey(email)]);
  }

  async addRequest(email, name, picture) {
    const e = normEmail(email);
    const record = { email: e, name: String(name || '').slice(0, 80), picture: /^https:\/\//.test(picture || '') ? String(picture).slice(0, 300) : '', requestedAt: new Date().toISOString() };
    await this.reqRef.child(toKey(e)).set(record);
    this.requests[toKey(e)] = record;
    return record;
  }

  async removeRequest(email) {
    await this.reqRef.child(toKey(email)).remove();
    delete this.requests[toKey(email)];
  }

  // Setujui permintaan: jadikan admin lalu hapus dari antrean
  async approveRequest(email, approvedBy) {
    const req = this.requests[toKey(email)];
    const rec = await this.add(email, req && req.name, approvedBy);
    await this.removeRequest(email);
    return rec;
  }

  async remove(email) {
    const e = normEmail(email);
    await this.ref.child(toKey(e)).remove();
    delete this.admins[toKey(e)];
    this._saveCache();
  }
}

module.exports = AdminStore;
module.exports.isValidEmail = isValidEmail;
module.exports.normEmail = normEmail;
