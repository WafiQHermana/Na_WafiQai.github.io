// =====================================================================
//  Logika data APB. Struktur Realtime Database yang dipakai:
//    daftar_perumahan/{key}            = "Nama Perumahan"
//    perumahan/{key}/info              = { nama, kontak, lokasi }
//    perumahan/{key}/buzzers/main      = { state, priority }
//    perumahan/{key}/monitor/{id}      = { name, houseNumber, message, priority, status, time, latitude, longitude }
//    perumahan/{key}/users/{id}        = { name, houseNumber, phoneNumber, role, password }
//    global_quick_messages/{pushId}    = "teks pesan cepat"
//
//  Server menyimpan salinan data di memori yang diperbarui otomatis oleh
//  listener Firebase, sehingga polling dari dashboard tidak membebani database.
// =====================================================================
const express = require('express');
const fs = require('fs');
const path = require('path');

const CACHE_FILE = path.join(__dirname, '..', 'data', 'cache.json');

const KEY_RE = /^[^.$#[\]/\u0000-\u001f]{1,128}$/; // karakter terlarang di key Realtime Database
const PRIORITIES = ['darurat', 'penting', 'biasa'];

// ---------- Helper ----------
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function str(v, max) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

function toSlug(text) {
  return String(text)
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[.$#[\]/\u0000-\u001f]/g, '_')
    .slice(0, 100);
}

function toInt(v, def, min, max) {
  const n = parseInt(v, 10);
  if (Number.isNaN(n)) return def;
  return Math.min(Math.max(n, min), max);
}

const normPriority = (p) => {
  const v = String(p || '').toLowerCase();
  return PRIORITIES.includes(v) ? v : 'biasa';
};
const normStatus = (s) => (String(s || '').toLowerCase() === 'selesai' ? 'selesai' : 'proses');

function paginate(list, page, limit) {
  const total = list.length;
  const pages = Math.max(1, Math.ceil(total / limit));
  const cur = Math.min(Math.max(page, 1), pages);
  const start = (cur - 1) * limit;
  return { total, page: cur, limit, items: list.slice(start, start + limit) };
}

// Hitung statistik dari kumpulan entri monitor (dipakai grafik web & aplikasi Android)
function computeStats(entries) {
  const totals = { darurat: 0, penting: 0, biasa: 0, selesai: 0, proses: 0 };
  const perUser = {};
  entries.forEach((m) => {
    if (!m) return;
    const prio = normPriority(m.priority);
    const status = normStatus(m.status);
    const name = m.name || 'Unknown';
    totals[prio]++;
    totals[status]++;
    if (!perUser[name]) perUser[name] = { name, darurat: 0, penting: 0, biasa: 0, selesai: 0, proses: 0, total: 0 };
    perUser[name][prio]++;
    perUser[name][status]++;
    perUser[name].total++;
  });
  return {
    total: totals.darurat + totals.penting + totals.biasa,
    priority: { darurat: totals.darurat, penting: totals.penting, biasa: totals.biasa },
    status: { selesai: totals.selesai, proses: totals.proses },
    users: Object.values(perUser).sort((a, b) => b.total - a.total),
  };
}

// ---------- Salinan data di memori (terintegrasi AutoSync Offline-Online-Cloud) ----------
function createStore(db, getSyncEngine) {
  const state = { perumahan: {}, daftar: {}, quick: {} };

  // Salinan di disk: dashboard tetap bisa dibuka saat internet/Firebase putus
  let cached = false;
  try {
    const c = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    state.perumahan = c.perumahan || {};
    state.daftar = c.daftar || {};
    state.quick = c.quick || {};
    cached = true;
    console.log('[DB] Memuat cache lokal.');
  } catch (e) { /* belum ada cache */ }
  let saveTimer = null;
  const saveCache = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      fs.writeFile(CACHE_FILE, JSON.stringify(state), () => {});
    }, 1000);
  };

  const listen = (fbPath, stateKey) =>
    new Promise((resolve) => {
      if (!db) return resolve();
      let first = true;
      const done = () => {
        if (first) {
          first = false;
          resolve();
        }
      };
      db.ref(fbPath).on(
        'value',
        (snap) => {
          const val = snap.val() || {};
          const syncEng = getSyncEngine ? getSyncEngine() : null;
          if (syncEng) {
            syncEng.applyCloudRoot(stateKey, val);
          } else {
            state[stateKey] = val;
            saveCache();
          }
          done();
        },
        (err) => {
          console.error('[DB] Gagal membaca ' + fbPath + ': ' + err.message);
          done();
        }
      );
    });

  const ready = Promise.race([
    Promise.all([
      listen('perumahan', 'perumahan'),
      listen('daftar_perumahan', 'daftar'),
      listen('global_quick_messages', 'quick'),
    ]),
    new Promise((resolve) => setTimeout(resolve, 2500)),
  ]);
  return { state, saveCache, ready: cached ? Promise.resolve() : ready };
}

module.exports = function createDataRouter(db, engine, getSyncEngine) {
  const router = express.Router();
  const store = createStore(db, getSyncEngine);
  router.store = store;

  async function mutateData(updates, label) {
    const syncEng = getSyncEngine ? getSyncEngine() : null;
    if (syncEng) {
      return syncEng.mutate(updates, { label });
    }
    return db.ref().update(updates);
  }

  // Tunggu salinan data siap (maks 10 detik)
  router.use(
    wrap(async (req, res, next) => {
      const timeout = new Promise((resolve) => setTimeout(() => resolve('timeout'), 10000));
      const result = await Promise.race([store.ready, timeout]);
      if (result === 'timeout') throw httpError(503, 'Database belum siap. Coba lagi sebentar.');
      next();
    })
  );

  const audit = (req, text) => console.log('[AUDIT] ' + (req.user && req.user.email) + ' ' + text);

  const exists = (key) => Boolean(store.state.daftar[key] || store.state.perumahan[key]);

  function validKeyParam(req, res, next) {
    if (!KEY_RE.test(req.params.key)) return next(httpError(400, 'Key perumahan tidak valid.'));
    next();
  }

  function mergedList() {
    const { daftar, perumahan } = store.state;
    return Object.keys(daftar)
      .map((key) => {
        const info = (perumahan[key] && perumahan[key].info) || {};
        return {
          key,
          nama: String(daftar[key]),
          kontak: info.kontak || '',
          lokasi: info.lokasi || '',
          _infoNama: info.nama || '',
        };
      })
      .sort((a, b) => a.nama.localeCompare(b.nama, 'id'));
  }

  function publicUser(id, u, extra) {
    // Password sengaja TIDAK dikirim ke browser
    return {
      id,
      name: u.name || '',
      houseNumber: u.houseNumber != null ? String(u.houseNumber) : '',
      phoneNumber: u.phoneNumber != null ? String(u.phoneNumber) : '',
      role: u.role || 'user',
      ...extra,
    };
  }

  // ---------- GET /api/summary : kartu dashboard + peringatan live ----------
  router.get(
    '/summary',
    wrap(async (req, res) => {
      const p = store.state.perumahan;
      const daftar = store.state.daftar || {};
      let totalUsers = 0;
      let latestId = '';
      let latestMs = -1;
      let latestEntry = null;
      let latestHouse = null;
      let latestHouseKey = '';

      for (const key of Object.keys(p)) {
        if (Object.keys(daftar).length > 0 && !daftar[key] && daftar[key.toLowerCase()]) continue;
        const h = p[key] || {};
        const monitor = h.monitor || {};
        for (const id of Object.keys(monitor)) {
          const item = monitor[id];
          const ms = engine && engine.constructor && engine.constructor.extractEpochMs
            ? engine.constructor.extractEpochMs(id, item)
            : 0;
          if (ms > latestMs || (ms === latestMs && id > latestId)) {
            latestMs = ms;
            latestId = id;
            latestEntry = item;
            latestHouse = h;
            latestHouseKey = key;
          }
        }
        totalUsers += Object.keys(h.users || {}).length;
      }

      const main = (latestHouse && latestHouse.buzzers && latestHouse.buzzers.main) || {};
      const state = String(main.state || 'off').toLowerCase();
      const priority = String(main.priority || 'off').toLowerCase();

      let alert = null;
      let buzzerOut = null;
      if (latestEntry && state === 'on') {
        const info = (latestHouse && latestHouse.info) || {};
        alert = {
          perumahanKey: latestHouseKey,
          perumahanNama: info.nama || latestHouseKey,
          perumahanLokasi: info.lokasi || '-',
          priority,
          name: latestEntry.name || '?',
          houseNumber: latestEntry.houseNumber != null ? String(latestEntry.houseNumber) : '?',
          message: latestEntry.message || '-',
          time: latestEntry.time || '-',
          latitude: latestEntry.latitude != null ? Number(latestEntry.latitude) : null,
          longitude: latestEntry.longitude != null ? Number(latestEntry.longitude) : null,
        };
      }

      // Alarm yang dipegang mesin alarm lokal selalu diprioritaskan (benar walau Firebase offline)
      const live = engine && engine.latestAlert();
      if (live) {
        alert = {
          perumahanKey: live.key, perumahanNama: live.perumahanNama, perumahanLokasi: live.perumahanLokasi,
          priority: live.priority, name: live.name, houseNumber: live.houseNumber, message: live.message,
          time: live.time, latitude: live.latitude, longitude: live.longitude,
        };
        buzzerOut = { state: 'on', priority: live.priority };
      }

      res.json({
        totalPerumahan: Object.keys(daftar).length || Object.keys(p).length,
        totalUsers,
        buzzer: buzzerOut || { state, priority },
        alert,
      });
    })
  );

  // ---------- GET /api/perumahan?q=&page=&limit= ----------
  router.get(
    '/perumahan',
    wrap(async (req, res) => {
      const q = str(req.query.q, 100).toLowerCase();
      const page = toInt(req.query.page, 1, 1, 100000);
      const limit = toInt(req.query.limit, 6, 1, 100);

      let list = mergedList();
      if (q) {
        list = list.filter(
          (x) =>
            x.nama.toLowerCase().includes(q) ||
            x.kontak.toLowerCase().includes(q) ||
            x.lokasi.toLowerCase().includes(q) ||
            String(x._infoNama).toLowerCase().includes(q)
        );
      }
      const result = paginate(list, page, limit);
      result.items = result.items.map(({ _infoNama, ...rest }) => rest);
      res.json(result);
    })
  );

  // ---------- POST /api/perumahan ----------
  router.post(
    '/perumahan',
    wrap(async (req, res) => {
      const nama = str(req.body.nama, 100);
      const kontak = str(req.body.kontak, 40);
      const lokasi = str(req.body.lokasi, 200);
      if (!nama || !kontak || !lokasi) throw httpError(400, 'Nama, kontak, dan lokasi wajib diisi.');

      const key = toSlug(nama);
      if (!key) throw httpError(400, 'Nama perumahan tidak valid.');
      if (exists(key)) throw httpError(409, 'Perumahan dengan nama tersebut sudah ada.');

      const updates = {};
      updates['daftar_perumahan/' + key] = nama;
      updates['perumahan/' + key + '/info'] = { kontak, lokasi, nama };
      updates['perumahan/' + key + '/buzzers'] = {
        main: { priority: 'off', state: 'off' },
        buzzer_utama: { priority: 'off', state: 'off' },
      };
      updates['perumahan/' + key + '/monitor'] = {};
      updates['perumahan/' + key + '/users'] = {};
      await mutateData(updates, 'create_perumahan:' + key);

      audit(req, 'menambah perumahan "' + key + '"');
      res.status(201).json({ key, nama, kontak, lokasi });
    })
  );

  // ---------- GET /api/perumahan/:key : detail + user + riwayat monitor ----------
  router.get(
    '/perumahan/:key',
    validKeyParam,
    wrap(async (req, res) => {
      const key = req.params.key;
      const data = store.state.perumahan[key];
      if (!data) throw httpError(404, 'Data perumahan tidak ditemukan.');

      const info = data.info || {};
      const users = Object.keys(data.users || {}).map((id) => publicUser(id, data.users[id]));
      const compareDesc = engine && engine.constructor && engine.constructor.compareEventIdsDesc
        ? (a, b) => engine.constructor.compareEventIdsDesc(a, b, data.monitor[a], data.monitor[b])
        : (a, b) => String(b).localeCompare(String(a));
      const monitor = Object.keys(data.monitor || {})
        .sort(compareDesc) // ID kronologis terbaru di atas
        .map((id) => {
          const m = data.monitor[id] || {};
          return {
            id,
            time: m.time || '',
            name: m.name || '',
            houseNumber: m.houseNumber != null ? String(m.houseNumber) : '',
            message: m.message || '',
            priority: normPriority(m.priority),
            status: normStatus(m.status),
            latitude: Number.isFinite(Number(m.latitude)) && m.latitude !== '' && m.latitude != null ? Number(m.latitude) : null,
            longitude: Number.isFinite(Number(m.longitude)) && m.longitude !== '' && m.longitude != null ? Number(m.longitude) : null,
          };
        });

      res.json({
        key,
        info: { nama: info.nama || key, lokasi: info.lokasi || '', kontak: info.kontak || '' },
        users,
        monitor,
      });
    })
  );

  // ---------- PUT /api/perumahan/:key ----------
  router.put(
    '/perumahan/:key',
    validKeyParam,
    wrap(async (req, res) => {
      const key = req.params.key;
      if (!exists(key)) throw httpError(404, 'Data perumahan tidak ditemukan.');

      const nama = str(req.body.nama, 100);
      const kontak = str(req.body.kontak, 40);
      const lokasi = str(req.body.lokasi, 200);
      if (!nama || !kontak || !lokasi) throw httpError(400, 'Nama, kontak, dan lokasi wajib diisi.');

      const updates = {};
      updates['daftar_perumahan/' + key] = nama;
      updates['perumahan/' + key + '/info'] = { kontak, lokasi, nama };
      await mutateData(updates, 'update_perumahan:' + key);

      audit(req, 'mengubah perumahan "' + key + '"');
      res.json({ key, nama, kontak, lokasi });
    })
  );

  // ---------- DELETE /api/perumahan/:key ----------
  router.delete(
    '/perumahan/:key',
    validKeyParam,
    wrap(async (req, res) => {
      const key = req.params.key;
      if (!exists(key)) throw httpError(404, 'Data perumahan tidak ditemukan.');

      const updates = {};
      updates['daftar_perumahan/' + key] = null;
      updates['perumahan/' + key] = null;
      await mutateData(updates, 'delete_perumahan:' + key);

      audit(req, 'MENGHAPUS perumahan "' + key + '"');
      res.json({ deleted: key });
    })
  );

  // ---------- GET /api/perumahan/:key/stats : data grafik satu perumahan ----------
  router.get(
    '/perumahan/:key/stats',
    validKeyParam,
    wrap(async (req, res) => {
      const key = req.params.key;
      const data = store.state.perumahan[key];
      if (!data) throw httpError(404, 'Data perumahan tidak ditemukan.');

      res.json({
        key,
        nama: (data.info && data.info.nama) || key,
        ...computeStats(Object.values(data.monitor || {})),
      });
    })
  );

  // ---------- GET /api/stats : data grafik gabungan semua perumahan ----------
  router.get(
    '/stats',
    wrap(async (req, res) => {
      const entries = [];
      Object.values(store.state.perumahan).forEach((h) => {
        Object.values((h && h.monitor) || {}).forEach((m) => entries.push(m));
      });
      res.json({ key: '', nama: 'Semua Perumahan', ...computeStats(entries) });
    })
  );

  // ---------- GET /api/users?perumahan=&role=&q=&page=&limit= ----------
  router.get(
    '/users',
    wrap(async (req, res) => {
      const perumahanKey = str(req.query.perumahan, 128);
      const role = str(req.query.role, 20).toLowerCase();
      const q = str(req.query.q, 100).toLowerCase();
      const page = toInt(req.query.page, 1, 1, 100000);
      const limit = toInt(req.query.limit, 10, 1, 100);

      const all = [];
      const options = [];
      const p = store.state.perumahan;

      for (const key of Object.keys(p)) {
        const h = p[key] || {};
        const users = h.users || {};
        const ids = Object.keys(users);
        const nama = (h.info && h.info.nama) || key;
        if (ids.length) options.push({ key, nama });
        ids.forEach((id) => all.push(publicUser(id, users[id], { perumahanKey: key, perumahanName: nama })));
      }

      let list = all.filter(
        (u) =>
          (!perumahanKey || u.perumahanKey === perumahanKey) &&
          (!role || u.role.toLowerCase() === role) &&
          (!q || u.name.toLowerCase().includes(q) || u.houseNumber.toLowerCase().includes(q))
      );
      list.sort((a, b) => a.name.localeCompare(b.name, 'id'));

      options.sort((a, b) => a.nama.localeCompare(b.nama, 'id'));
      const result = paginate(list, page, limit);
      result.perumahanOptions = options;
      res.json(result);
    })
  );

  // ---------- Pesan cepat (global_quick_messages) ----------
  router.get(
    '/quick-messages',
    wrap(async (req, res) => {
      const q = store.state.quick;
      const items = Object.keys(q)
        .sort()
        .map((id) => ({ id, text: String(q[id]) }));
      res.json({ items });
    })
  );

  router.post(
    '/quick-messages',
    wrap(async (req, res) => {
      const text = str(req.body.text, 200);
      if (!text) throw httpError(400, 'Pesan tidak boleh kosong.');
      const id = 'qm_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
      await mutateData({ ['global_quick_messages/' + id]: text }, 'add_quick_msg:' + id);
      audit(req, 'menambah pesan cepat');
      res.status(201).json({ id, text });
    })
  );

  router.delete(
    '/quick-messages/:id',
    wrap(async (req, res) => {
      const id = req.params.id;
      if (!KEY_RE.test(id)) throw httpError(400, 'ID pesan tidak valid.');
      if (store.state.quick[id] === undefined) throw httpError(404, 'Pesan tidak ditemukan.');
      await mutateData({ ['global_quick_messages/' + id]: null }, 'del_quick_msg:' + id);
      audit(req, 'menghapus pesan cepat "' + id + '"');
      res.json({ deleted: id });
    })
  );

  return router;
};
