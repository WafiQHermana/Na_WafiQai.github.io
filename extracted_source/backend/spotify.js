// =====================================================================
//  spotify.js - pencarian lagu lewat Spotify Web API (Client Credentials).
//  - Hanya katalog (tanpa login Spotify milik user), jadi tidak kena batas 5 user.
//  - Secret hanya di server (SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET).
//  - Token di-cache; hasil pencarian di-cache 10 menit agar hemat kuota
//    (Development Mode: maks 10 hasil per pencarian, kuota dibagi per akun developer).
//  Pemutaran TIDAK lewat server: frontend memakai pemutar tersemat (embed) resmi Spotify.
// =====================================================================
const ID_RE = /^[A-Za-z0-9]{22}$/;
const CACHE_TTL = 10 * 60 * 1000;
const CACHE_MAX = 200;

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

class Spotify {
  constructor({ clientId, clientSecret, market = 'ID' } = {}) {
    this.id = (clientId || '').trim();
    this.secret = (clientSecret || '').trim();
    this.market = (market || 'ID').trim().toUpperCase().slice(0, 2);
    this.token = { value: '', exp: 0 };
    this.pending = null;
    this.cache = new Map();
  }

  get enabled() {
    return Boolean(this.id && this.secret);
  }

  async _fetchToken() {
    const r = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + Buffer.from(this.id + ':' + this.secret).toString('base64'),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) {
      console.error('[SPOTIFY] Gagal mengambil token: HTTP ' + r.status + ' (cek Client ID / Secret)');
      throw httpError(502, 'Layanan musik tidak dapat diakses saat ini.');
    }
    const j = await r.json();
    this.token = { value: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000 };
    return this.token.value;
  }

  async getToken(force = false) {
    if (!force && this.token.value && Date.now() < this.token.exp - 30000) return this.token.value;
    if (!this.pending) this.pending = this._fetchToken().finally(() => { this.pending = null; });
    return this.pending;
  }

  async search(query) {
    if (!this.enabled) throw httpError(503, 'Fitur musik belum diaktifkan.');
    const q = String(query || '').trim().slice(0, 100);
    if (!q) throw httpError(400, 'Ketik judul lagu atau nama artis.');

    const ck = this.market + '|' + q.toLowerCase();
    const hit = this.cache.get(ck);
    if (hit && Date.now() - hit.at < CACHE_TTL) return hit.items;

    const url = new URL('https://api.spotify.com/v1/search');
    url.searchParams.set('q', q);
    url.searchParams.set('type', 'track');
    url.searchParams.set('limit', '10'); // batas maksimum Development Mode sejak Februari 2026
    url.searchParams.set('market', this.market);

    let res;
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await this.getToken(attempt > 0);
      try {
        res = await fetch(url, { headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(8000) });
      } catch (e) {
        throw httpError(503, 'Tidak dapat terhubung ke Spotify. Periksa koneksi internet server.');
      }
      if (res.status !== 401) break; // token kedaluwarsa -> ulangi sekali dengan token baru
    }
    if (res.status === 429) throw httpError(429, 'Terlalu banyak pencarian musik. Coba lagi sebentar.');
    if (!res.ok) {
      console.error('[SPOTIFY] Pencarian gagal: HTTP ' + res.status);
      throw httpError(502, 'Pencarian musik gagal. Coba lagi nanti.');
    }

    const j = await res.json();
    const items = ((j.tracks && j.tracks.items) || [])
      .filter((t) => t && ID_RE.test(String(t.id)))
      .map((t) => {
        const imgs = (t.album && t.album.images) || [];
        const img = imgs.length ? imgs[imgs.length - 1].url : '';
        return {
          id: t.id,
          name: String(t.name || '').slice(0, 150),
          artists: (t.artists || []).map((a) => a.name).join(', ').slice(0, 150),
          album: String((t.album && t.album.name) || '').slice(0, 150),
          image: /^https:\/\//.test(img || '') ? img : '',
          durationMs: Number(t.duration_ms) || 0,
        };
      });

    if (this.cache.size >= CACHE_MAX) this.cache.delete(this.cache.keys().next().value);
    this.cache.set(ck, { at: Date.now(), items });
    return items;
  }
}

module.exports = Spotify;
module.exports.ID_RE = ID_RE;
