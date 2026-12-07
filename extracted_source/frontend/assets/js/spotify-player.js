// =====================================================================
//  spotify-player.js - pemutaran LAGU PENUH di website lewat Spotify
//  Web Playback SDK. Login memakai Authorization Code + PKCE (tanpa
//  client secret di browser). Syarat: akun Spotify PREMIUM, halaman
//  diakses lewat HTTPS (atau http://127.0.0.1), dan Redirect URI sama
//  persis dengan yang didaftarkan di Spotify Developer Dashboard.
//  Token disimpan di localStorage browser masing-masing admin.
// =====================================================================
const SCOPES = "streaming user-read-email user-read-private user-modify-playback-state user-read-playback-state";
const TOKEN_KEY = "apb_sp_tok";
const PKCE_KEY = "apb_sp_pkce";
const TOKEN_URL = "https://accounts.spotify.com/api/token";

export const canUseSdk = () => location.protocol === "https:" || location.hostname === "127.0.0.1";
export const redirectUri = () => location.origin + location.pathname;

export const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const rand = (n) => b64url(crypto.getRandomValues(new Uint8Array(n)));
export const challengeOf = async (verifier) => b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));

const loadTok = () => { try { return JSON.parse(localStorage.getItem(TOKEN_KEY) || "null"); } catch (e) { return null; } };
const saveTok = (j, prev) => {
  const t = { access: j.access_token, refresh: j.refresh_token || (prev && prev.refresh) || "", exp: Date.now() + (Number(j.expires_in) || 3600) * 1000 };
  try { localStorage.setItem(TOKEN_KEY, JSON.stringify(t)); } catch (e) { /* abaikan */ }
  return t;
};
export const isConnected = () => Boolean(loadTok() && loadTok().refresh);
export function forget() { try { localStorage.removeItem(TOKEN_KEY); } catch (e) { /* abaikan */ } }

async function tokenRequest(params) {
  const r = await fetch(TOKEN_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(params) });
  if (!r.ok) throw new Error("Spotify menolak permintaan token (HTTP " + r.status + ").");
  return r.json();
}

// Langkah 1: arahkan browser ke halaman izin Spotify
export async function startLogin(clientId) {
  const verifier = rand(64), state = rand(16);
  sessionStorage.setItem(PKCE_KEY, JSON.stringify({ v: verifier, s: state, r: redirectUri() }));
  const u = new URL("https://accounts.spotify.com/authorize");
  u.search = new URLSearchParams({
    response_type: "code", client_id: clientId, scope: SCOPES, redirect_uri: redirectUri(),
    code_challenge_method: "S256", code_challenge: await challengeOf(verifier), state,
  }).toString();
  location.assign(u.toString());
}

// Langkah 2: dipanggil saat halaman dibuka kembali dengan ?code=... Mengembalikan true bila sukses, null bila bukan callback.
export async function completeLogin(clientId) {
  const q = new URLSearchParams(location.search);
  if (!q.has("code") && !q.has("error")) return null;
  const code = q.get("code"), err = q.get("error"), state = q.get("state");
  history.replaceState(null, "", location.pathname + location.hash);
  let saved = null; try { saved = JSON.parse(sessionStorage.getItem(PKCE_KEY) || "null"); sessionStorage.removeItem(PKCE_KEY); } catch (e) { /* abaikan */ }
  if (err) throw new Error(err === "access_denied" ? "Izin Spotify ditolak." : "Login Spotify gagal: " + err);
  if (!saved || saved.s !== state) throw new Error("Sesi login Spotify tidak cocok. Ulangi dari awal.");
  const j = await tokenRequest({ client_id: clientId, grant_type: "authorization_code", code, redirect_uri: saved.r, code_verifier: saved.v });
  saveTok(j, null);
  return true;
}

export async function getAccessToken(clientId) {
  const t = loadTok();
  if (!t) throw new Error("Belum terhubung ke Spotify.");
  if (t.exp - 60000 > Date.now()) return t.access;
  try {
    return saveTok(await tokenRequest({ client_id: clientId, grant_type: "refresh_token", refresh_token: t.refresh }), t).access;
  } catch (e) { forget(); throw new Error("Sesi Spotify berakhir. Hubungkan ulang."); }
}

function loadSdk() {
  return new Promise((resolve, reject) => {
    if (window.Spotify && window.Spotify.Player) return resolve();
    window.onSpotifyWebPlaybackSDKReady = () => resolve();
    const s = document.createElement("script");
    s.src = "https://sdk.scdn.co/spotify-player.js";
    s.onerror = () => reject(new Error("SDK Spotify tidak dapat dimuat. Periksa koneksi internet."));
    document.head.append(s);
  });
}

// Membuat perangkat pemutar "APB Command Center" di browser ini
export async function createPlayer(clientId, { onState, onError } = {}) {
  await loadSdk();
  const player = new window.Spotify.Player({
    name: "APB Command Center", volume: 0.7,
    getOAuthToken: (cb) => getAccessToken(clientId).then(cb).catch((e) => onError && onError(e)),
  });
  let fail;
  const ready = new Promise((resolve, reject) => { fail = reject; player.addListener("ready", ({ device_id }) => resolve(device_id)); });
  const bad = (msg) => (e) => { const err = new Error(msg || (e && e.message) || "Kesalahan Spotify."); fail(err); onError && onError(err); };
  player.addListener("initialization_error", bad("Browser ini tidak mendukung pemutar Spotify."));
  player.addListener("authentication_error", bad("Izin Spotify tidak valid. Hubungkan ulang."));
  player.addListener("account_error", bad("Pemutaran penuh butuh akun Spotify Premium."));
  player.addListener("player_state_changed", (s) => onState && onState(s));
  if (!(await player.connect())) throw new Error("Gagal terhubung ke Spotify.");
  const deviceId = await Promise.race([ready, new Promise((_, rej) => setTimeout(() => rej(new Error("Pemutar Spotify tidak merespons.")), 15000))]);
  return { player, deviceId };
}

export async function playTrack(clientId, deviceId, trackId) {
  const token = await getAccessToken(clientId);
  const r = await fetch("https://api.spotify.com/v1/me/player/play?device_id=" + encodeURIComponent(deviceId), {
    method: "PUT", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ uris: ["spotify:track:" + trackId] }),
  });
  if (r.ok) return;
  if (r.status === 403) throw new Error("Spotify menolak: butuh akun Premium, atau akun ini belum didaftarkan (allowlist) di Developer Dashboard.");
  if (r.status === 404) throw new Error("Perangkat pemutar belum siap. Muat ulang halaman.");
  if (r.status === 429) throw new Error("Terlalu banyak permintaan ke Spotify. Coba lagi sebentar.");
  throw new Error("Gagal memutar lagu (HTTP " + r.status + ").");
}
