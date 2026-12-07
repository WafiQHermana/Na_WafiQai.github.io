// =====================================================================
//  api.js - klien REST API. Firebase Auth dimuat HANYA bila diperlukan
//  (akses jarak jauh). Dari VLAN 20 (mode lokal) tidak ada dependensi internet.
// =====================================================================
export class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// Isi hanya bila frontend dihosting terpisah (mis. Cloudflare Pages)
const PRODUCTION_API = "";
export const API_BASE = location.hostname.endsWith(".pages.dev") && PRODUCTION_API ? PRODUCTION_API : location.origin;

let fb = null;
const firebase = async () => (fb ??= await import("./firebase-config.js"));

let localMode = null;
export async function detectLocal() {
  if (localMode !== null) return localMode;
  try {
    const r = await fetch(API_BASE + "/api/mode", { cache: "no-store" });
    localMode = r.ok ? Boolean((await r.json()).local) : false;
  } catch (e) { localMode = false; }
  return localMode;
}

// Mengembalikan objek user atau null bila belum login
export async function waitForUser() {
  if (await detectLocal()) return { email: "satpam@vlan20.local", displayName: "Satpam / Admin", local: true };
  try {
    const { auth } = await firebase();
    await auth.authStateReady();
    return auth.currentUser;
  } catch (e) { return null; }
}

// Halaman user & beranda "/" -> login USER (tampil lebih dulu); halaman admin lainnya -> login admin
const onLoginPage = () => /\/(admin-)?login\.html$/.test(location.pathname);
export function loginUrl() {
  const p = location.pathname;
  return p === "/" || p === "/index.html" || p.startsWith("/user") ? "/login.html" : "/admin-login.html";
}

export async function requireLogin() {
  const user = await waitForUser();
  if (!user) { location.replace(loginUrl()); return new Promise(() => {}); }
  return user;
}

export async function loginConfig() {
  try { const r = await fetch(API_BASE + "/api/login-config", { cache: "no-store" }); return r.ok ? await r.json() : {}; } catch (e) { return {}; }
}

export async function signIn() { return (await firebase()).signInWithGoogle(); }
export async function signOutAll() {
  if (localMode) return;
  try { await (await firebase()).signOutUser(); } catch (e) { /* abaikan */ }
}

// ---- Lingkup halaman (dipakai navigasi tanpa reload, lihat layout.js) ----
// Timer/listener milik sebuah halaman didaftarkan lewat onPageLeave() dan dibersihkan
// otomatis saat pengguna pindah halaman. endPage() juga membuat permintaan API yang
// masih berjalan dari halaman lama "menggantung" agar tidak menulis ke halaman baru.
let pageGen = 0;
const leaveFns = new Set();
export function onPageLeave(fn) { leaveFns.add(fn); return fn; }
export function endPage() {
  pageGen++;
  const fns = [...leaveFns]; leaveFns.clear();
  fns.forEach((f) => { try { f(); } catch (e) { console.error(e); } });
}
const never = () => new Promise(() => {});

async function request(path, { method = "GET", query, body, headers, keep = false } = {}) {
  const gen = pageGen, stale = () => !keep && gen !== pageGen;
  const local = await detectLocal();
  let token = null;
  if (!local) {
    const { auth } = await firebase();
    if (!auth.currentUser) throw new ApiError(401, "Belum login.");
    token = await auth.currentUser.getIdToken();
  }
  const url = new URL(API_BASE + path);
  if (query) Object.entries(query).forEach(([k, v]) => v !== undefined && v !== null && v !== "" && url.searchParams.set(k, v));

  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { ...(token ? { Authorization: "Bearer " + token } : {}), ...(body ? { "Content-Type": "application/json" } : {}), ...(headers || {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) { if (stale()) return never(); throw new ApiError(0, "Tidak dapat terhubung ke server."); }

  let data = null;
  try { data = await res.json(); } catch (e) { /* bukan JSON */ }
  if (stale()) return never(); // halaman sudah berganti: abaikan hasilnya
  if (!res.ok) {
    if (res.status === 401) { await signOutAll(); if (!onLoginPage()) location.replace(loginUrl()); }
    throw new ApiError(res.status, (data && data.error) || "Permintaan gagal (" + res.status + ").");
  }
  return data;
}

const enc = encodeURIComponent;

export function generateEventId(prefix = "APB") {
  const bytes = new Uint8Array(3);
  if (globalThis.crypto && crypto.getRandomValues) crypto.getRandomValues(bytes);
  else for (let i = 0; i < 3; i++) bytes[i] = Math.floor(Math.random() * 256);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  return `${prefix}-${Date.now()}-${hex}`;
}

export const api = {
  me: (headers) => request("/api/me", { headers }),
  system: () => request("/api/system", { keep: true }),
  summary: () => request("/api/summary"),
  alarmLog: (limit) => request("/api/alarm/log", { query: { limit } }),
  finishAlarm: (key, actionId = generateEventId("FIN")) => request("/api/alarm/finish", { method: "POST", body: { key, actionId }, keep: true }),
  testAlarm: (key, priority, eventId = generateEventId("APB")) => request("/api/alarm/test", { method: "POST", body: { key, priority, eventId } }),
  setMode: (key, house, mode) => request("/api/mode", { method: "POST", body: { key, house, mode } }),
  getLineMode: () => request("/api/line-mode", { keep: true }),
  setLineMode: (lineMode) => request("/api/line-mode", { method: "POST", body: { lineMode }, keep: true }),
  getServerSettings: () => request("/api/server-settings", { keep: true }),
  setServerSettings: (body) => request("/api/server-settings", { method: "POST", body, keep: true }),
  syncNow: () => request("/api/sync/now", { method: "POST", keep: true }),
  simulateWatchdog: (key, house) => request("/api/watchdog/simulate", { method: "POST", body: { key, house }, keep: true }),

  listPerumahan: (p) => request("/api/perumahan", { query: p }),
  getPerumahan: (k) => request("/api/perumahan/" + enc(k)),
  createPerumahan: (d) => request("/api/perumahan", { method: "POST", body: d }),
  updatePerumahan: (k, d) => request("/api/perumahan/" + enc(k), { method: "PUT", body: d }),
  deletePerumahan: (k) => request("/api/perumahan/" + enc(k), { method: "DELETE" }),
  getStats: (k) => request("/api/perumahan/" + enc(k) + "/stats"),
  listUsers: (p) => request("/api/users", { query: p }),

  listAdmins: () => request("/api/admins"),
  addAdmin: (d) => request("/api/admins", { method: "POST", body: d }),
  deleteAdmin: (email) => request("/api/admins/" + enc(email), { method: "DELETE" }),
  // ---- dashboard user (hanya baca, tanpa perlu jadi admin) ----
  userMe: () => request("/api/user/me"),
  userStatus: () => request("/api/user/status"),
  userMusicSearch: (q) => request("/api/user/music/search", { query: { q } }),
  userHistory: (limit) => request("/api/user/history", { query: { limit } }),

  getAdminSettings: () => request("/api/admin-settings"),
  setAdminSettings: (d) => request("/api/admin-settings", { method: "PUT", body: d }),
  requestAccess: (headers) => request("/api/access-request", { method: "POST", headers }),
  listAdminRequests: () => request("/api/admin-requests"),
  approveAdminRequest: (email) => request("/api/admin-requests/" + enc(email) + "/approve", { method: "POST" }),
  rejectAdminRequest: (email) => request("/api/admin-requests/" + enc(email), { method: "DELETE" }),
};

// Polling berkala (jeda saat tab tersembunyi). Mengembalikan fungsi stop().
// Secara bawaan polling berhenti otomatis saat pindah halaman; { persistent: true } untuk kerangka.
export function poll(fn, ms, { persistent = false } = {}) {
  let stopped = false, timer = null, running = false;
  const schedule = () => { if (!stopped) timer = setTimeout(tick, ms); };
  async function tick() {
    if (stopped || running) return;
    if (document.hidden) return schedule();
    running = true;
    try { await fn(); } catch (e) { console.error(e); }
    running = false;
    schedule();
  }
  const onVisible = () => { if (!document.hidden && !running) { clearTimeout(timer); tick(); } };
  document.addEventListener("visibilitychange", onVisible);
  tick();
  const stop = () => { stopped = true; clearTimeout(timer); document.removeEventListener("visibilitychange", onVisible); };
  if (!persistent) onPageLeave(stop);
  return stop;
}
export const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
