// =====================================================================
//  APB Warga - Cyber-Tactical Panic Button & Security Interface
//  100% OFFLINE-READY: WebSocket Lokal Berjalan Tanpa Internet!
//  Firebase SDK hanya dimuat secara dinamis (opsional) bila internet ada.
// =====================================================================

const firebaseConfig = {
  apiKey: "AIzaSyBBm--wO7eoQYcATHbvSyS1cZQ9nSw4Tow",
  authDomain: "panic-button-1796d-2ffb2.firebaseapp.com",
  databaseURL: "https://panic-button-1796d-2ffb2-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "panic-button-1796d-2ffb2",
  storageBucket: "panic-button-1796d-2ffb2.appspot.com",
  messagingSenderId: "476091834199",
  appId: "1:476091834199:web:ae7fc143afd7e07348a812"
};

let fbApp = null;
let fbDb = null;
let fbFns = null;
let fbInitPromise = null;

async function ensureFirebase() {
  if (fbDb && fbFns) return fbFns;
  if (fbInitPromise) return fbInitPromise;
  fbInitPromise = (async () => {
    try {
      const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error("Offline")), 3500));
      const [appMod, dbMod] = await Promise.race([
        Promise.all([
          import("https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js"),
          import("https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js")
        ]),
        timeout
      ]);
      fbApp = appMod.initializeApp(firebaseConfig);
      fbDb = dbMod.getDatabase(fbApp);
      fbFns = {
        ref: dbMod.ref,
        onValue: dbMod.onValue,
        update: dbMod.update,
        get: dbMod.get
      };
      console.log("[APB-WARGA] Firebase Cloud SDK siap.");
      return fbFns;
    } catch (e) {
      console.info("[APB-WARGA] Mode Offline Lokal aktif (tanpa internet/CDN Firebase).");
      fbInitPromise = null;
      return null;
    }
  })();
  return fbInitPromise;
}

const DEFAULT_SERVER_URL = "http://192.168.20.195:12212";
const urlServerParam = new URLSearchParams(location.search).get("server");
if (urlServerParam) localStorage.setItem("apb_server_url", urlServerParam);
const isHttpOrigin = location.protocol === "http:" || location.protocol === "https:";
let API_BASE = (urlServerParam || (isHttpOrigin ? location.origin : (localStorage.getItem("apb_server_url") || DEFAULT_SERVER_URL))).replace(/\/+$/, "");

function normalizeServerUrl(raw) {
  let s = String(raw || "").trim().replace(/\/+$/, "");
  if (!s) return isHttpOrigin ? location.origin : DEFAULT_SERVER_URL;
  if (!/^https?:\/\//i.test(s)) s = "http://" + s;
  return s;
}

function generateEventId(prefix = "APB") {
  const bytes = new Uint8Array(3);
  if (globalThis.crypto && crypto.getRandomValues) crypto.getRandomValues(bytes);
  else for (let i = 0; i < 3; i++) bytes[i] = Math.floor(Math.random() * 256);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  return `${prefix}-${Date.now()}-${hex}`;
}

const state = {
  session: null,
  perumahanKey: "malang",
  perumahanNama: "Malang",
  residentName: "Warga",
  houseNumber: "A-12",
  phoneNumber: "",
  priority: "darurat",
  emergencyMessage: "Tolong! Ada Maling / Penyusup Masuk Rumah!",
  securityArmed: localStorage.getItem("apb_security_armed") !== "false",
  latitude: null,
  longitude: null,
  gpsAccuracy: null,
  isHolding: false,
  holdStartTime: 0,
  holdDuration: 1500,
  lineMode: "dual",
  autoSync: true,
  settingsUpdatedAtMs: 0,
  settingsSyncId: "",
  fbConnected: false,
  wsConnected: false
};

// Antrean AutoSync Offline di HP Warga (menyimpan sinyal panik jika Wi-Fi & internet sempat putus bersamaan)
let wargaOutbox = JSON.parse(localStorage.getItem("apb_warga_outbox") || "[]");
function saveWargaOutbox() {
  wargaOutbox = wargaOutbox.slice(-50);
  localStorage.setItem("apb_warga_outbox", JSON.stringify(wargaOutbox));
}

function applyIncomingServerSettings(cfg) {
  if (!cfg || typeof cfg !== "object") return;
  const incomingMs = Number(cfg.updatedAtMs || 0);
  if (cfg.syncId && cfg.syncId === state.settingsSyncId) return;
  if (state.settingsUpdatedAtMs > 0 && incomingMs > 0 && incomingMs < state.settingsUpdatedAtMs) return;

  if (["firebase", "websocket", "dual"].includes(cfg.lineMode)) state.lineMode = cfg.lineMode;
  if (typeof cfg.autoSync === "boolean") state.autoSync = cfg.autoSync;
  if (incomingMs > 0) state.settingsUpdatedAtMs = incomingMs;
  if (cfg.syncId) state.settingsSyncId = cfg.syncId;

  // Auto-Discovery IP Server dari Firebase server_settings/config saat dibuka via APK!
  if (!isHttpOrigin && cfg.httpUrl && !state.wsConnected && normalizeServerUrl(cfg.httpUrl) !== API_BASE) {
    API_BASE = normalizeServerUrl(cfg.httpUrl);
    localStorage.setItem("apb_server_url", API_BASE);
    if ($("loginServerUrl")) $("loginServerUrl").value = API_BASE;
    connectWebSocket(true);
  }
  updateConnectionBadge();
  renderMergedMonitor();
}

async function flushWargaOutbox() {
  if (!wargaOutbox.length) return;
  const remaining = [];
  const fb = isFbLineActive() ? await ensureFirebase() : null;

  for (const item of wargaOutbox) {
    let sent = false;
    if (isWsLineActive()) {
      if (wsSock && wsSock.readyState === WebSocket.OPEN) {
        try { wsSock.send(JSON.stringify(item.wsPayload)); sent = true; } catch (e) {}
      } else {
        try {
          const r = await fetch(`${API_BASE}/api/mobile/panic`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(item.wsPayload),
          });
          if (r.ok) sent = true;
        } catch (e) {}
      }
    }
    if (isFbLineActive() && fb && fbDb) {
      try {
        await fb.update(fb.ref(fbDb), {
          [`perumahan/${item.key}/monitor/${item.eventId}`]: item.fbRecord,
          [`perumahan/${item.key}/buzzers/main`]: { state: "on", priority: item.fbRecord.priority, eventId: item.eventId },
          [`perumahan/${item.key}/buzzers/buzzer_utama`]: { state: "on", priority: item.fbRecord.priority, eventId: item.eventId },
        });
        sent = true;
      } catch (e) {}
    }
    if (!sent) remaining.push(item);
  }
  wargaOutbox = remaining;
  saveWargaOutbox();
}

const isFbLineActive = () => state.lineMode === "dual" || state.lineMode === "firebase";
const isWsLineActive = () => state.lineMode === "dual" || state.lineMode === "websocket";

let wsSock = null;
let wsReconnectTimer = null;
let wsPingTimer = null;
let wsPongTimeout = null;
let lastPingRttMs = null;
let fbMonitorCache = {};
let wsMonitorCache = {};
const seenEventIds = new Set(JSON.parse(sessionStorage.getItem("apb_warga_seen_ids") || "[]"));

function markEventSeen(eventId) {
  if (!eventId) return false;
  if (seenEventIds.has(eventId)) return true;
  seenEventIds.add(eventId);
  sessionStorage.setItem("apb_warga_seen_ids", JSON.stringify([...seenEventIds].slice(-150)));
  return false;
}

const $ = (id) => document.getElementById(id);

const formatWIB = (date = new Date()) => {
  return date.toLocaleString("id-ID", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  }).replace(/\./g, ":");
};

function updateConnectionBadge() {
  const el = $("connStatusText");
  if (!el) return;
  const rttInfo = lastPingRttMs != null ? ` (${lastPingRttMs}ms)` : "";
  if (state.lineMode === "websocket") {
    el.textContent = state.wsConnected ? `WS LOKAL AKTIF · PING 15s OK${rttInfo}` : "MENYAMBUNGKAN WEBSOCKET LOKAL…";
  } else if (state.lineMode === "firebase") {
    el.textContent = state.fbConnected ? "TERHUBUNG · KHUSUS FIREBASE" : "MENUNGGU KONEKSI FIREBASE…";
  } else if (state.fbConnected && state.wsConnected) {
    el.textContent = `DUAL-LINE · FB + WS PING 15s OK${rttInfo}`;
  } else if (state.wsConnected) {
    el.textContent = `LAN AKTIF · WS PING 15s OK${rttInfo}`;
  } else if (state.fbConnected) {
    el.textContent = "ONLINE · FIREBASE CLOUD AKTIF";
  } else {
    el.textContent = "MENYAMBUNGKAN KE SERVER LOKAL…";
  }
}

async function syncServerState() {
  try {
    const r = await fetch(`${API_BASE}/api/mobile/monitor?key=${encodeURIComponent(state.perumahanKey)}`, { cache: "no-store" });
    if (r.ok) {
      const d = await r.json();
      if (d && ["firebase", "websocket", "dual"].includes(d.lineMode)) {
        state.lineMode = d.lineMode;
      }
      if (d && d.monitor && typeof d.monitor === "object") {
        wsMonitorCache = { ...d.monitor, ...wsMonitorCache };
      }
      updateConnectionBadge();
      renderMergedMonitor();
    }
  } catch (e) {}
}

// =====================================================================
//  LINE 2: PERSISTENT WEBSOCKET CLIENT LOKAL (/ws) - TANPA INTERNET!
// =====================================================================
function getWsUrl() {
  const u = new URL(API_BASE);
  const proto = u.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${u.host}/ws`;
}

function sendWsHello() {
  if (!wsSock || wsSock.readyState !== WebSocket.OPEN) return;
  wsSock.send(JSON.stringify({
    type: "hello",
    role: state.session ? "warga" : "warga-login",
    key: state.perumahanKey,
    house: state.houseNumber,
    id: state.session ? `warga-${state.perumahanKey}-${state.houseNumber}` : `warga-standby-${Math.random().toString(16).slice(2, 6)}`
  }));
}

function connectWebSocket(forceReconnect = false) {
  clearTimeout(wsReconnectTimer);
  if (forceReconnect && wsSock) {
    try { wsSock.onclose = null; wsSock.close(); } catch (e) {}
    wsSock = null;
  }
  if (wsSock && (wsSock.readyState === WebSocket.OPEN || wsSock.readyState === WebSocket.CONNECTING)) {
    sendWsHello();
    return;
  }
  try {
    wsSock = new WebSocket(getWsUrl());
    wsSock.onopen = () => {
      state.wsConnected = true;
      updateConnectionBadge();
      sendWsHello();
      flushWargaOutbox();
      clearInterval(wsPingTimer);
      wsPingTimer = setInterval(() => {
        if (!wsSock || wsSock.readyState !== WebSocket.OPEN) return;
        wsSock.send(JSON.stringify({ type: "ping", ts: Date.now() }));
        clearTimeout(wsPongTimeout);
        wsPongTimeout = setTimeout(() => {
          try { wsSock.close(); } catch (e) {}
        }, 15000);
      }, 15000);
      console.log("[APB-WARGA] WebSocket Lokal tersambung ke:", getWsUrl());
    };
    wsSock.onmessage = (ev) => {
      clearTimeout(wsPongTimeout);
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === "ping") {
          wsSock.send(JSON.stringify({ type: "pong", ts: msg.ts, seq: msg.seq }));
          return;
        }
        if (msg.type === "pong") {
          if (msg.ts) {
            lastPingRttMs = Math.max(1, Date.now() - Number(msg.ts));
            updateConnectionBadge();
          }
          return;
        }
        if (msg.type === "server_settings" && msg.settings) {
          applyIncomingServerSettings(msg.settings);
        }
        if ((msg.type === "welcome" || msg.type === "line_mode") && ["firebase", "websocket", "dual"].includes(msg.lineMode)) {
          if (msg.serverSettings) applyIncomingServerSettings(msg.serverSettings);
          const changed = state.lineMode !== msg.lineMode;
          state.lineMode = msg.lineMode;
          updateConnectionBadge();
          renderMergedMonitor();
          if (changed && msg.type === "line_mode") {
            showToast(`Mode jalur server: ${msg.lineMode.toUpperCase()}`, "success");
          }
        }
        if (msg.type === "alarm" && isWsLineActive() && (!msg.key || msg.key === state.perumahanKey)) {
          if (msg.state === "ON" && msg.eventId) {
            markEventSeen(msg.eventId);
            wsMonitorCache[msg.eventId] = {
              eventId: msg.eventId,
              name: msg.name || "Warga",
              houseNumber: msg.houseNumber || "-",
              message: msg.message || "-",
              priority: msg.priority || "darurat",
              status: "proses",
              time: msg.time || formatWIB()
            };
          } else if (msg.state === "OFF") {
            Object.keys(wsMonitorCache).forEach((k) => {
              wsMonitorCache[k].status = "selesai";
            });
          }
          renderMergedMonitor();
        }
      } catch (e) {}
    };
    wsSock.onclose = () => {
      state.wsConnected = false;
      clearInterval(wsPingTimer);
      clearTimeout(wsPongTimeout);
      updateConnectionBadge();
      wsReconnectTimer = setTimeout(() => connectWebSocket(false), 2500);
    };
    wsSock.onerror = () => {
      try { wsSock.close(); } catch (e) {}
    };
  } catch (e) {
    wsReconnectTimer = setTimeout(() => connectWebSocket(false), 3000);
  }
}

// =====================================================================
//  GETARAN NATIVE & TOAST
// =====================================================================
function vibrate(pattern = [100, 50, 100]) {
  if (window.AndroidBridge && typeof window.AndroidBridge.vibrate === "function") {
    try { window.AndroidBridge.vibrate(300); } catch (e) {}
  } else if ("vibrate" in navigator) {
    try { navigator.vibrate(pattern); } catch (e) {}
  }
}

function showToast(text, type = "success") {
  if (window.AndroidBridge && typeof window.AndroidBridge.showToast === "function") {
    try { window.AndroidBridge.showToast(text); } catch (e) {}
  }
  const t = $("toast");
  if (!t) return;
  t.textContent = text;
  t.className = `cyber-toast show ${type}`;
  setTimeout(() => {
    t.className = "cyber-toast";
  }, 3800);
}

// =====================================================================
//  GPS TELEMETRI PRESISI TINGGI
// =====================================================================
function initGeolocation() {
  if (!("geolocation" in navigator)) {
    if ($("geoCoords")) $("geoCoords").textContent = "GPS TIDAK DIDUKUNG";
    return;
  }

  if ($("geoCoords")) $("geoCoords").textContent = "Mencari Sinyal Satelit…";
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      state.latitude = pos.coords.latitude;
      state.longitude = pos.coords.longitude;
      state.gpsAccuracy = Math.round(pos.coords.accuracy);
      if ($("geoCoords")) $("geoCoords").textContent = `${state.latitude.toFixed(5)}, ${state.longitude.toFixed(5)}`;
      if ($("geoStatusText")) $("geoStatusText").textContent = `Akurasi ±${state.gpsAccuracy} Meter (Terkunci)`;
    },
    () => {
      if ($("geoCoords")) $("geoCoords").textContent = "Mode Lokal LAN (Tanpa GPS)";
      if ($("geoStatusText")) $("geoStatusText").textContent = "Tetap siap mengirim alarm via jaringan lokal";
    },
    { enableHighAccuracy: true, timeout: 8000, maximumAge: 15000 }
  );
}

// =====================================================================
//  AUTENTIKASI & MANAJEMEN SESI WARGA (100% OFFLINE-CAPABLE!)
// =====================================================================
async function populatePerumahanDropdown() {
  const select = $("loginPerumahan");
  if (!select) return;

  // 1. Utamakan ambil dari Server Lokal Node.js (jalan tanpa internet!)
  try {
    const r = await fetch(`${API_BASE}/api/mobile/perumahan`, { cache: "no-store" });
    if (r.ok) {
      const d = await r.json();
      if (d && Array.isArray(d.items) && d.items.length > 0) {
        select.innerHTML = "";
        d.items.forEach(({ key, nama }) => {
          const opt = document.createElement("option");
          opt.value = key;
          opt.textContent = `Perumahan ${nama}`;
          select.appendChild(opt);
        });
        return;
      }
    }
  } catch (e) {}

  // 2. Cadangan dari Firebase bila server lokal belum terjangkau tapi internet ada
  const fb = await ensureFirebase();
  if (fb && fbDb) {
    fb.onValue(fb.ref(fbDb, "daftar_perumahan"), (snap) => {
      const data = snap.val();
      if (data) {
        select.innerHTML = "";
        Object.entries(data).forEach(([key, nama]) => {
          const opt = document.createElement("option");
          opt.value = key;
          opt.textContent = `Perumahan ${nama}`;
          select.appendChild(opt);
        });
      }
    });
  }
}

function checkUserSession() {
  if ($("loginServerUrl")) $("loginServerUrl").value = API_BASE;

  // Langsung buka koneksi WebSocket lokal sejak awal (tanpa menunggu login/internet!)
  connectWebSocket();

  const savedSession = localStorage.getItem("apb_user_session");
  if (savedSession) {
    try {
      const u = JSON.parse(savedSession);
      state.session = u;
      state.perumahanKey = u.key || "malang";
      state.perumahanNama = u.perumahanNama || (u.key === "pasuruan" ? "Pasuruan" : "Malang");
      state.residentName = u.name || "Warga";
      state.houseNumber = u.houseNumber || "-";
      state.phoneNumber = u.phoneNumber || "";
      showMainDashboard();
      return;
    } catch (e) {
      localStorage.removeItem("apb_user_session");
    }
  }

  showLoginScreen();
}

function showLoginScreen() {
  $("loginSection").style.display = "flex";
  $("mainSection").style.display = "none";
  if ($("loginServerUrl")) $("loginServerUrl").value = API_BASE;
  populatePerumahanDropdown();
}

async function handleLoginSubmit(e) {
  e.preventDefault();
  if ($("loginServerUrl") && $("loginServerUrl").value.trim()) {
    const nextBase = normalizeServerUrl($("loginServerUrl").value);
    if (nextBase !== API_BASE) {
      API_BASE = nextBase;
      localStorage.setItem("apb_server_url", API_BASE);
      connectWebSocket(true);
    }
  }

  const perumahanKey = $("loginPerumahan").value;
  const loginId = $("loginId").value.trim();
  const loginPass = $("loginPassword").value.trim();
  const errorBox = $("loginErrorMsg");
  const submitBtn = $("btnSubmitLogin");

  errorBox.style.display = "none";
  submitBtn.disabled = true;
  submitBtn.innerHTML = `<span>MEMVERIFIKASI AKUN...</span>`;

  try {
    let foundUser = null;

    // 1. Login via Server Lokal Node.js terlebih dahulu (100% jalan tanpa internet!)
    try {
      const localRes = await fetch(`${API_BASE}/api/mobile/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ perumahanKey, loginId, password: loginPass })
      });
      if (localRes.ok) {
        const localData = await localRes.json();
        if (localData && localData.ok && localData.user) {
          foundUser = localData.user;
        }
      }
    } catch (localErr) {
      console.warn("[LOGIN LOKAL] Gagal menghubungi server lokal, mencoba Firebase:", localErr.message);
    }

    // 2. Bila belum ketemu dan internet/Firebase tersedia, cek Firebase RTDB
    if (!foundUser && isFbLineActive()) {
      const fb = await ensureFirebase();
      if (fb && fbDb) {
        const snap = await fb.get(fb.ref(fbDb, `perumahan/${perumahanKey}/users`));
        const users = snap.val();
        if (users) {
          for (const [id, u] of Object.entries(users)) {
            if (!u) continue;
            const matchHouse = u.houseNumber && u.houseNumber.toLowerCase() === loginId.toLowerCase();
            const matchPhone = u.phoneNumber && u.phoneNumber === loginId;
            if ((matchHouse || matchPhone) && String(u.password) === String(loginPass)) {
              foundUser = { ...u, id, key: perumahanKey };
              break;
            }
          }
        }
      }
    }

    if (foundUser) {
      const perumahanNama = foundUser.perumahanNama || $("loginPerumahan").selectedOptions[0]?.textContent.replace("Perumahan ", "") || perumahanKey;
      foundUser.perumahanNama = perumahanNama;

      localStorage.setItem("apb_user_session", JSON.stringify(foundUser));
      state.session = foundUser;
      state.perumahanKey = foundUser.key;
      state.perumahanNama = perumahanNama;
      state.residentName = foundUser.name;
      state.houseNumber = foundUser.houseNumber;
      state.phoneNumber = foundUser.phoneNumber || "";

      vibrate([100, 50, 100]);
      showToast(`Selamat datang, ${foundUser.name}!`, "success");
      showMainDashboard();
    } else {
      errorBox.textContent = "⚠️ Nomor rumah atau PIN salah, atau IP Server Lokal belum sesuai.";
      errorBox.style.display = "flex";
      vibrate([200]);
    }
  } catch (err) {
    errorBox.textContent = `⚠️ Gagal memverifikasi login: ${err.message}`;
    errorBox.style.display = "flex";
  } finally {
    submitBtn.disabled = false;
    submitBtn.innerHTML = `<span>MASUK KE SISTEM WARGA</span><svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M5 13h11.86l-5.43 5.43 1.42 1.42L21.14 12l-8.29-8.29-1.42 1.42L16.86 11H5v2z"/></svg>`;
  }
}

function openLogoutWargaModal() {
  $("modalLogoutWarga").style.display = "flex";
  vibrate([60]);
}

function closeLogoutWargaModal() {
  $("modalLogoutWarga").style.display = "none";
}

function executeLogoutWarga() {
  closeLogoutWargaModal();
  localStorage.removeItem("apb_user_session");
  state.session = null;
  showToast("Anda telah keluar dari aplikasi.", "success");
  showLoginScreen();
}

function showMainDashboard() {
  $("loginSection").style.display = "none";
  $("mainSection").style.display = "flex";

  $("residentName").textContent = state.residentName;
  $("residentHouse").textContent = `Rumah ${state.houseNumber} · Perumahan ${state.perumahanNama}`;
  $("residentAvatar").textContent = state.residentName.trim().charAt(0).toUpperCase() || "W";

  updateConnectionBadge();
  connectWebSocket();
  syncServerState();
  initGeolocation();
  setupFirebaseListeners();
}

// =====================================================================
//  LINE 1 (OPSIONAL): FIREBASE LISTENERS - NON-BLOCKING SAAT OFFLINE
// =====================================================================
async function setupFirebaseListeners() {
  if (!state.perumahanKey) return;
  const fb = await ensureFirebase();
  if (!fb || !fbDb) return;

  fb.onValue(fb.ref(fbDb, ".info/connected"), (snap) => {
    state.fbConnected = Boolean(snap.val());
    updateConnectionBadge();
    if (state.fbConnected) flushWargaOutbox();
  });

  // Dengarkan pengaturan server langsung dari Firebase Cloud (server_settings/config)
  fb.onValue(fb.ref(fbDb, "server_settings/config"), (snap) => {
    const cfg = snap.val();
    if (cfg) applyIncomingServerSettings(cfg);
  });

  const monitorRef = fb.ref(fbDb, `perumahan/${state.perumahanKey}/monitor`);
  fb.onValue(monitorRef, (snap) => {
    fbMonitorCache = snap.val() || {};
    Object.keys(fbMonitorCache).forEach((k) => markEventSeen(k));
    renderMergedMonitor();
  });
}

function renderMergedMonitor() {
  let merged = {};
  if (state.lineMode === "firebase") merged = { ...fbMonitorCache };
  else if (state.lineMode === "websocket") merged = { ...wsMonitorCache };
  else merged = { ...wsMonitorCache, ...fbMonitorCache };
  renderMonitorEntries(merged);
}

function renderMonitorEntries(monitorObj) {
  const listEl = $("historyList");
  if (!listEl) return;

  const entries = Object.entries(monitorObj)
    .sort(([idA], [idB]) => idB.localeCompare(idA))
    .slice(0, 15);

  if (entries.length === 0) {
    listEl.innerHTML = `<div style="text-align:center;padding:16px;color:var(--text-muted);font-size:13px;">Belum ada catatan insiden di ${state.perumahanNama}.</div>`;
    return;
  }

  listEl.innerHTML = entries.map(([id, item]) => {
    const isProses = (item.status || "proses") === "proses";
    const code = item.eventId || id;
    return `
      <div class="incident-item">
        <div class="incident-meta">
          <div class="incident-reporter">${item.name || "Warga"} · Rumah ${item.houseNumber || "-"}</div>
          <div class="incident-msg">${item.message || "-"}</div>
          <div class="incident-time">${item.time || "-"} · <span style="font-family:monospace;font-size:10px;opacity:0.8">${code}</span></div>
        </div>
        <div>
          <span class="incident-badge ${isProses ? "proses" : "selesai"}">
            ${isProses ? "PROSES" : "SELESAI"}
          </span>
        </div>
      </div>
    `;
  }).join("");
}

// =====================================================================
//  TRIGGER TOMBOL PANIK DARURAT (BERJALAN LOKAL TANPA INTERNET!)
// =====================================================================
async function triggerPanic() {
  vibrate([400, 150, 400, 150, 800]);

  const eventId = generateEventId("APB");
  markEventSeen(eventId);

  const nowStr = formatWIB();
  const payload = {
    eventId,
    name: state.residentName,
    houseNumber: state.houseNumber,
    phoneNumber: state.phoneNumber,
    message: state.emergencyMessage,
    priority: state.priority,
    status: "proses",
    via: state.lineMode,
    time: nowStr,
    latitude: state.latitude,
    longitude: state.longitude
  };

  if (isWsLineActive()) wsMonitorCache[eventId] = payload;
  renderMergedMonitor();
  showToast(`🚨 MENGIRIM SINYAL [${state.lineMode.toUpperCase()}]...`, "error");

  let sentAny = false;
  const wsPayload = {
    type: "panic",
    eventId,
    key: state.perumahanKey,
    name: state.residentName,
    houseNumber: state.houseNumber,
    phoneNumber: state.phoneNumber,
    message: state.emergencyMessage,
    priority: state.priority,
    latitude: state.latitude,
    longitude: state.longitude
  };

  // LINE 2 (LOKAL): Kirim seketika via WebSocket Lokal (0 internet diperlukan!)
  const line2Promise = (async () => {
    if (!isWsLineActive()) return;
    if (wsSock && wsSock.readyState === WebSocket.OPEN) {
      try {
        wsSock.send(JSON.stringify(wsPayload));
        sentAny = true;
        console.log("[LINE-2 WEBSOCKET LOKAL] Panic terkirim:", eventId);
        return;
      } catch (e) {}
    }

    try {
      const r = await fetch(`${API_BASE}/api/mobile/panic`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(wsPayload)
      });
      if (r.ok) sentAny = true;
    } catch (err) {}
  })();

  // LINE 1 (CLOUD): Hanya bila mode Firebase/Dual aktif & internet tersedia
  const line1Promise = (async () => {
    if (!isFbLineActive()) return;
    const fb = await ensureFirebase();
    if (!fb || !fbDb) return;
    try {
      const updates = {};
      updates[`perumahan/${state.perumahanKey}/monitor/${eventId}`] = payload;
      updates[`perumahan/${state.perumahanKey}/buzzers/main`] = { state: "on", priority: state.priority, eventId };
      updates[`perumahan/${state.perumahanKey}/buzzers/buzzer_utama`] = { state: "on", priority: state.priority, eventId };
      await fb.update(fb.ref(fbDb), updates);
      sentAny = true;
    } catch (e) {}
  })();

  await Promise.allSettled([line2Promise, line1Promise]);
  if (!sentAny && state.autoSync !== false) {
    wargaOutbox.push({ eventId, key: state.perumahanKey, wsPayload, fbRecord: payload, queuedAt: Date.now() });
    saveWargaOutbox();
    showToast(`📦 Sinyal disimpan di AutoSync Offline (${eventId}) & otomatis dikirim saat tersambung!`, "error");
    return;
  }
  showToast(`🚨 SINYAL DARURAT TERKIRIM (${eventId})`, "error");
}

// =====================================================================
//  HOLD-TO-ACTIVATE PANIC LOGIC (1.5 DETIK)
// =====================================================================
function setupPanicButtonEvents() {
  const btn = $("panicBtn");
  const progressCircle = $("progressCircle");
  const holdText = $("holdCounter");
  const circumference = 2 * Math.PI * 125;

  let animFrame = null;

  function startHold(e) {
    if (e.type === "touchstart") e.preventDefault();
    if (state.isHolding) return;
    state.isHolding = true;
    state.holdStartTime = Date.now();
    btn.classList.add("holding");
    vibrate([70]);

    function step() {
      if (!state.isHolding) return;
      const elapsed = Date.now() - state.holdStartTime;
      const progress = Math.min(elapsed / state.holdDuration, 1);
      const offset = circumference * (1 - progress);
      progressCircle.style.strokeDashoffset = offset;

      const remaining = ((state.holdDuration - elapsed) / 1000).toFixed(1);
      if (holdText) holdText.textContent = `MENAHAN TOMBOL [${Math.max(remaining, 0)}s]`;

      if (progress >= 1) {
        state.isHolding = false;
        btn.classList.remove("holding");
        progressCircle.style.strokeDashoffset = circumference;
        if (holdText) holdText.textContent = "SINYAL TERKIRIM!";
        triggerPanic();
      } else {
        animFrame = requestAnimationFrame(step);
      }
    }
    animFrame = requestAnimationFrame(step);
  }

  function stopHold() {
    if (!state.isHolding) return;
    state.isHolding = false;
    btn.classList.remove("holding");
    cancelAnimationFrame(animFrame);
    progressCircle.style.strokeDashoffset = circumference;
    if (holdText) holdText.textContent = "TAHAN 1.5 DETIK UNTUK MENGIRIM SINYAL DARURAT";
  }

  btn.addEventListener("mousedown", startHold);
  window.addEventListener("mouseup", stopHold);
  btn.addEventListener("touchstart", startHold, { passive: false });
  window.addEventListener("touchend", stopHold);
  window.addEventListener("touchcancel", stopHold);
}

// =====================================================================
//  SETUP CONTROLS & LISTENERS
// =====================================================================
function setupControls() {
  $("loginForm").addEventListener("submit", handleLoginSubmit);

  if ($("loginServerUrl")) {
    $("loginServerUrl").addEventListener("change", () => {
      const nextBase = normalizeServerUrl($("loginServerUrl").value);
      if (nextBase !== API_BASE) {
        API_BASE = nextBase;
        localStorage.setItem("apb_server_url", API_BASE);
        populatePerumahanDropdown();
        connectWebSocket(true);
      }
    });
  }

  $("btnLogout").addEventListener("click", openLogoutWargaModal);
  $("btnCancelLogoutWarga").addEventListener("click", closeLogoutWargaModal);
  $("btnConfirmLogoutWarga").addEventListener("click", executeLogoutWarga);

  document.querySelectorAll(".prio-card").forEach((card) => {
    card.addEventListener("click", () => {
      document.querySelectorAll(".prio-card").forEach((x) => x.classList.remove("active"));
      card.classList.add("active");
      const p = card.dataset.priority;
      state.priority = p;
      $("panicBtn").className = `panic-core-btn ${p}`;
      vibrate([40]);
    });
  });

  document.querySelectorAll(".scenario-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      document.querySelectorAll(".scenario-chip").forEach((x) => x.classList.remove("active"));
      chip.classList.add("active");
      const msg = chip.dataset.msg;
      if (msg) {
        state.emergencyMessage = msg;
        $("customMsgInput").value = msg;
      }
      vibrate([30]);
    });
  });

  $("customMsgInput").addEventListener("input", (e) => {
    state.emergencyMessage = e.target.value.trim() || "Tolong! Ada Keadaan Darurat!";
  });

  const secSwitch = $("securitySwitch");
  secSwitch.checked = state.securityArmed;
  $("securityModeLabel").textContent = state.securityArmed ? "STATUS SENSOR: ARMED (SIAGA)" : "STATUS SENSOR: DISARMED (STANDBY)";
  secSwitch.addEventListener("change", () => {
    state.securityArmed = secSwitch.checked;
    localStorage.setItem("apb_security_armed", state.securityArmed);
    const mode = state.securityArmed ? "ARMED" : "DISARMED";
    $("securityModeLabel").textContent = state.securityArmed ? "STATUS SENSOR: ARMED (SIAGA)" : "STATUS SENSOR: DISARMED (STANDBY)";
    vibrate([60]);
    showToast(`Sensor Keamanan: ${state.securityArmed ? "ARMED (Siaga Pintu Aktif)" : "DISARMED"}`);

    if (wsSock && wsSock.readyState === WebSocket.OPEN) {
      wsSock.send(JSON.stringify({ type: "mode", key: state.perumahanKey, house: state.houseNumber, mode }));
    } else {
      fetch(`${API_BASE}/api/mobile/mode`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: state.perumahanKey, house: state.houseNumber, mode })
      }).catch(() => {});
    }
  });

  $("btnRefreshGps").addEventListener("click", () => {
    initGeolocation();
    vibrate([40]);
    showToast("Memperbarui koordinat lokasi...", "success");
  });

  window.addEventListener("online", () => setupFirebaseListeners());
}

function initServiceWorker() {
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    });
  }
}

document.addEventListener("DOMContentLoaded", () => {
  setupControls();
  setupPanicButtonEvents();
  checkUserSession();
  initServiceWorker();
});
