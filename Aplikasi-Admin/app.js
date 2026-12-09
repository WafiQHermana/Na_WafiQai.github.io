// =====================================================================
//  APB Admin & Satpam - Command Center Client
//  100% OFFLINE-READY: WebSocket Lokal Berjalan Murni Tanpa Internet!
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
        push: dbMod.push,
        remove: dbMod.remove,
        update: dbMod.update,
        get: dbMod.get
      };
      console.log("[APB-ADMIN] Firebase Cloud SDK siap.");
      return fbFns;
    } catch (e) {
      console.info("[APB-ADMIN] Mode Offline Lokal aktif (tanpa internet/CDN Firebase).");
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
  return `${Date.now()}-${prefix}-${hex}`;
}

const state = {
  session: null,
  perumahanKey: localStorage.getItem("apb_admin_perumahan") || "malang",
  perumahanNama: "Malang",
  activeAlarm: false,
  soundMuted: localStorage.getItem("apb_admin_sound_muted") === "true",
  audioContext: null,
  sirenInterval: null,
  pendingDeleteUserId: null,
  pendingDeleteUserName: null,
  lineMode: "dual",
  autoSync: true,
  settingsUpdatedAtMs: 0,
  settingsSyncId: "",
  fbConnected: false,
  wsConnected: false
};

// Antrean Offline AutoSync di sisi HP Admin/Satpam (tersimpan di localStorage saat HP tanpa sinyal sama sekali)
let clientOutbox = JSON.parse(localStorage.getItem("apb_admin_outbox") || "[]");
function saveClientOutbox() {
  clientOutbox = clientOutbox.slice(-100);
  localStorage.setItem("apb_admin_outbox", JSON.stringify(clientOutbox));
  renderAdminLineSettingsUI();
}
function enqueueClientAction(item) {
  clientOutbox.push({ ...item, queuedAt: Date.now() });
  saveClientOutbox();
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

const notifiedEventIds = new Set(JSON.parse(sessionStorage.getItem("apb_admin_seen_ids") || "[]"));
function hasNotifiedEvent(eventId) {
  if (!eventId) return false;
  if (notifiedEventIds.has(eventId)) return true;
  notifiedEventIds.add(eventId);
  sessionStorage.setItem("apb_admin_seen_ids", JSON.stringify([...notifiedEventIds].slice(-200)));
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

function renderAdminLineSettingsUI() {
  document.querySelectorAll("[data-set-line]").forEach((btn) => {
    const active = btn.dataset.setLine === state.lineMode;
    btn.style.opacity = active ? "1" : "0.52";
    btn.style.outline = active ? "2px solid #fbbf24" : "none";
  });
  const chk = $("adminAutoSyncToggle");
  if (chk) chk.checked = state.autoSync !== false;
  const badgeEl = $("adminSyncBadge");
  if (badgeEl) {
    if (clientOutbox.length > 0) badgeEl.textContent = `ANTREAN OFFLINE (${clientOutbox.length})`;
    else if (state.wsConnected && state.fbConnected) badgeEl.textContent = "TERSINKRON (LOKAL+CLOUD)";
    else if (state.wsConnected) badgeEl.textContent = "TERSINKRON (LOKAL)";
    else if (state.fbConnected) badgeEl.textContent = "TERSINKRON (FIREBASE)";
    else badgeEl.textContent = "SIAGA OFFLINE";
  }
  const outEl = $("adminOutboxText");
  if (outEl) outEl.textContent = `Mode: ${state.lineMode.toUpperCase()} · Antrean: ${clientOutbox.length}`;
}

function applyIncomingServerSettings(cfg, sourceLabel = "") {
  if (!cfg || typeof cfg !== "object") return;
  const incomingMs = Number(cfg.updatedAtMs || 0);
  if (cfg.syncId && cfg.syncId === state.settingsSyncId) return;
  if (state.settingsUpdatedAtMs > 0 && incomingMs > 0 && incomingMs < state.settingsUpdatedAtMs) return;

  const prevMode = state.lineMode;
  if (["firebase", "websocket", "dual"].includes(cfg.lineMode)) state.lineMode = cfg.lineMode;
  if (typeof cfg.autoSync === "boolean") state.autoSync = cfg.autoSync;
  if (incomingMs > 0) state.settingsUpdatedAtMs = incomingMs;
  if (cfg.syncId) state.settingsSyncId = cfg.syncId;

  // Auto-Discovery IP Server dari Firebase Cloud apabila aplikasi dibuka dari APK & WS belum tersambung!
  if (!isHttpOrigin && cfg.httpUrl && !state.wsConnected && normalizeServerUrl(cfg.httpUrl) !== API_BASE) {
    API_BASE = normalizeServerUrl(cfg.httpUrl);
    localStorage.setItem("apb_server_url", API_BASE);
    if ($("adminServerUrl")) $("adminServerUrl").value = API_BASE;
    connectWebSocket(true);
  }

  updateConnectionBadge();
  renderAdminLineSettingsUI();
  renderMergedMonitor();
  if (sourceLabel && prevMode !== state.lineMode) {
    showToast(`Pengaturan server (${sourceLabel}): ${state.lineMode.toUpperCase()}`, "success");
  }
}

async function pushServerSettingsEverywhere(patch = {}) {
  const syncId = generateEventId("CFG");
  const nowMs = Date.now();
  const nextLineMode = patch.lineMode || state.lineMode;
  const nextAutoSync = patch.autoSync !== undefined ? Boolean(patch.autoSync) : state.autoSync;

  state.lineMode = nextLineMode;
  state.autoSync = nextAutoSync;
  state.settingsSyncId = syncId;
  state.settingsUpdatedAtMs = nowMs;
  updateConnectionBadge();
  renderAdminLineSettingsUI();
  renderMergedMonitor();

  const cloudCfg = {
    syncId,
    lineMode: nextLineMode,
    autoSync: nextAutoSync,
    updatedAt: new Date(nowMs).toISOString(),
    updatedAtMs: nowMs,
    updatedBy: "Satpam / Admin Mobile",
    origin: "admin-mobile-app",
  };

  let sentLocal = false;
  let sentCloud = false;

  // 1. Kirim ke Server Lokal (WebSocket atau HTTP)
  if (wsSock && wsSock.readyState === WebSocket.OPEN) {
    try {
      wsSock.send(JSON.stringify({ type: "update_server_settings", ...cloudCfg, by: cloudCfg.updatedBy }));
      sentLocal = true;
    } catch (e) {}
  } else {
    try {
      const r = await fetch(`${API_BASE}/api/mobile/server-settings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...cloudCfg, by: cloudCfg.updatedBy }),
      });
      if (r.ok) sentLocal = true;
    } catch (e) {}
  }

  // 2. Kirim ke Firebase Cloud (server_settings/config) dengan struktur & konsep yang SAMA PERSIS!
  try {
    const fb = await ensureFirebase();
    if (fb && fbDb) {
      await fb.update(fb.ref(fbDb), { "server_settings/config": cloudCfg });
      sentCloud = true;
    }
  } catch (e) {}

  if (!sentLocal && !sentCloud) {
    enqueueClientAction({ kind: "server_settings", payload: cloudCfg });
    showToast("Offline: Pengaturan disimpan di antrean HP & otomatis disinkronkan saat tersambung!", "success");
  } else {
    showToast(`Pengaturan diterapkan (${sentLocal && sentCloud ? "Lokal + Firebase" : sentLocal ? "Server Lokal" : "Firebase Cloud"})!`, "success");
  }
}

async function flushClientOutbox() {
  if (!clientOutbox.length) return;
  const remaining = [];
  const fb = await ensureFirebase();

  for (const item of clientOutbox) {
    let ok = false;
    if (item.kind === "server_settings") {
      try {
        const r = await fetch(`${API_BASE}/api/mobile/server-settings`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(item.payload),
        });
        if (r.ok) ok = true;
      } catch (e) {}
      if (fb && fbDb) {
        try {
          await fb.update(fb.ref(fbDb), { "server_settings/config": item.payload });
          ok = true;
        } catch (e) {}
      }
    } else if (item.kind === "finish") {
      try {
        const r = await fetch(`${API_BASE}/api/mobile/finish`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(item.payload),
        });
        if (r.ok) ok = true;
      } catch (e) {}
    }
    if (!ok) remaining.push(item);
  }
  clientOutbox = remaining;
  saveClientOutbox();
}

function updateConnectionBadge() {
  const el = $("connStatusText");
  if (!el) return;
  const rttInfo = lastPingRttMs != null ? ` (${lastPingRttMs}ms)` : "";
  if (state.lineMode === "websocket") {
    el.textContent = state.wsConnected ? `POS SIAGA · WS PING 15s OK${rttInfo}` : "MENYAMBUNGKAN WS LOKAL…";
  } else if (state.lineMode === "firebase") {
    el.textContent = state.fbConnected ? "POS SIAGA · KHUSUS FIREBASE" : "MENUNGGU FIREBASE…";
  } else if (state.fbConnected && state.wsConnected) {
    el.textContent = `POS SIAGA · DUAL-LINE PING 15s${rttInfo}`;
  } else if (state.wsConnected) {
    el.textContent = `POS SIAGA · WS LOKAL PING 15s${rttInfo}`;
  } else if (state.fbConnected) {
    el.textContent = "POS SIAGA · FIREBASE CLOUD AKTIF";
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
      try {
        const rs = await fetch(`${API_BASE}/api/mobile/server-settings`, { cache: "no-store" });
        if (rs.ok) {
          const ds = await rs.json();
          if (ds && ds.settings) applyIncomingServerSettings(ds.settings);
        }
      } catch (e) {}
      if (d && d.buzzer && isWsLineActive()) {
        const isOn = String(d.buzzer.state || "off").toLowerCase() === "on";
        const prio = String(d.buzzer.priority || "darurat").toLowerCase();
        handleBuzzerChange(isOn, prio, d.buzzer.eventId || null);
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
    role: "satpam",
    key: state.perumahanKey,
    id: `satpam-admin-${state.perumahanKey}`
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
      renderAdminLineSettingsUI();
      sendWsHello();
      flushClientOutbox();
      clearInterval(wsPingTimer);
      wsPingTimer = setInterval(() => {
        if (!wsSock || wsSock.readyState !== WebSocket.OPEN) return;
        wsSock.send(JSON.stringify({ type: "ping", ts: Date.now() }));
        clearTimeout(wsPongTimeout);
        wsPongTimeout = setTimeout(() => {
          try { wsSock.close(); } catch (e) {}
        }, 15000);
      }, 15000);
      console.log("[APB-ADMIN] WebSocket Lokal Pos Satpam terhubung ke:", getWsUrl());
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
          applyIncomingServerSettings(msg.settings, "Server");
        }
        if ((msg.type === "welcome" || msg.type === "line_mode") && ["firebase", "websocket", "dual"].includes(msg.lineMode)) {
          if (msg.serverSettings) applyIncomingServerSettings(msg.serverSettings);
          const changed = state.lineMode !== msg.lineMode;
          state.lineMode = msg.lineMode;
          updateConnectionBadge();
          renderAdminLineSettingsUI();
          renderMergedMonitor();
          if (changed && msg.type === "line_mode") {
            showToast(`Mode jalur server: ${msg.lineMode.toUpperCase()}`, "success");
          }
        }
        if (msg.type === "alarm" && isWsLineActive() && (!msg.key || msg.key === state.perumahanKey)) {
          if (msg.state === "ON") {
            const eventId = msg.eventId || generateEventId("APB");
            wsMonitorCache[eventId] = {
              eventId,
              name: msg.name || "Warga",
              houseNumber: msg.houseNumber || "-",
              phoneNumber: msg.phoneNumber || "",
              message: msg.message || "Peringatan Darurat!",
              priority: msg.priority || "darurat",
              status: "proses",
              via: msg.via || "websocket",
              time: msg.time || formatWIB(),
              latitude: msg.latitude ?? null,
              longitude: msg.longitude ?? null
            };
            handleBuzzerChange(true, String(msg.priority || "darurat").toLowerCase(), eventId);
            renderMergedMonitor();
          } else if (msg.state === "OFF") {
            if (msg.actionId) hasNotifiedEvent(msg.actionId);
            Object.keys(wsMonitorCache).forEach((k) => {
              wsMonitorCache[k].status = "selesai";
            });
            handleBuzzerChange(false, "off", msg.actionId);
            renderMergedMonitor();
          }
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
//  AUDIO SYNTESIZER SIRINE & GETARAN NATIVE
// =====================================================================
function playTone(freq, type = "sawtooth", duration = 0.4) {
  if (state.soundMuted) return;
  try {
    if (!state.audioContext) {
      state.audioContext = new (window.AudioContext || window.webkitAudioContext)();
    }
    const ctx = state.audioContext;
    if (ctx.state === "suspended") ctx.resume();

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;

    const now = ctx.currentTime;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.4, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration);
  } catch (e) {}
}

function startSirenLoop() {
  if (state.sirenInterval) return;
  let high = true;
  state.sirenInterval = setInterval(() => {
    if (state.activeAlarm) {
      playTone(high ? 980 : 620, "sawtooth", 0.45);
      high = !high;
    } else {
      stopSirenLoop();
    }
  }, 480);
}

function stopSirenLoop() {
  if (state.sirenInterval) {
    clearInterval(state.sirenInterval);
    state.sirenInterval = null;
  }
}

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

function triggerSystemNotification(title, message, priority = "darurat") {
  if (window.AndroidBridge && typeof window.AndroidBridge.showEmergencyNotification === "function") {
    try {
      window.AndroidBridge.showEmergencyNotification(title, message, priority);
    } catch (e) {}
  }

  if ("Notification" in window && Notification.permission === "granted") {
    try {
      new Notification(title, {
        body: message,
        icon: "./icons/icon.svg",
        badge: "./icons/icon.svg",
        vibrate: [400, 100, 400, 100, 800],
        requireInteraction: true
      });
    } catch (e) {}
  }
}

// =====================================================================
//  AUTENTIKASI & SESI ADMIN / SATPAM (100% OFFLINE-CAPABLE!)
// =====================================================================
async function populatePerumahanSelect(selectEl) {
  if (!selectEl) return;
  try {
    const r = await fetch(`${API_BASE}/api/mobile/perumahan`, { cache: "no-store" });
    if (r.ok) {
      const d = await r.json();
      if (d && Array.isArray(d.items) && d.items.length > 0) {
        selectEl.innerHTML = "";
        d.items.forEach(({ key, nama }) => {
          const opt = document.createElement("option");
          opt.value = key;
          opt.textContent = `Perumahan ${nama}`;
          if (key === state.perumahanKey) {
            opt.selected = true;
            state.perumahanNama = nama;
          }
          selectEl.appendChild(opt);
        });
        return;
      }
    }
  } catch (e) {}

  const fb = await ensureFirebase();
  if (fb && fbDb) {
    fb.onValue(fb.ref(fbDb, "daftar_perumahan"), (snap) => {
      const data = snap.val();
      if (data) {
        selectEl.innerHTML = "";
        Object.entries(data).forEach(([key, nama]) => {
          const opt = document.createElement("option");
          opt.value = key;
          opt.textContent = `Perumahan ${nama}`;
          if (key === state.perumahanKey) {
            opt.selected = true;
            state.perumahanNama = nama;
          }
          selectEl.appendChild(opt);
        });
      }
    });
  }
}

function checkAdminSession() {
  if ($("adminServerUrl")) $("adminServerUrl").value = API_BASE;
  connectWebSocket();

  const session = localStorage.getItem("apb_admin_session");
  if (session) {
    try {
      state.session = JSON.parse(session);
      state.perumahanKey = state.session.perumahanKey || "malang";
      showMainDashboard();
      return;
    } catch (e) {
      localStorage.removeItem("apb_admin_session");
    }
  }
  showLoginScreen();
}

function showLoginScreen() {
  $("loginSection").style.display = "flex";
  $("mainSection").style.display = "none";
  if ($("adminServerUrl")) $("adminServerUrl").value = API_BASE;
  populatePerumahanSelect($("adminSelectPerumahan"));
}

function handleAdminLogin(e) {
  e.preventDefault();
  if ($("adminServerUrl") && $("adminServerUrl").value.trim()) {
    const nextBase = normalizeServerUrl($("adminServerUrl").value);
    if (nextBase !== API_BASE) {
      API_BASE = nextBase;
      localStorage.setItem("apb_server_url", API_BASE);
      connectWebSocket(true);
    }
  }

  const perumahan = $("adminSelectPerumahan").value;
  const pass = $("adminPasswordInput").value.trim();
  const errorBox = $("adminLoginError");

  if (pass === "admin123" || pass === "satpam123" || pass === "123") {
    errorBox.style.display = "none";
    const sessionData = {
      role: "admin",
      perumahanKey: perumahan,
      loggedInAt: Date.now()
    };
    localStorage.setItem("apb_admin_session", JSON.stringify(sessionData));
    localStorage.setItem("apb_admin_perumahan", perumahan);
    state.session = sessionData;
    state.perumahanKey = perumahan;

    vibrate([100, 50, 100]);
    showToast("Berhasil masuk ke Command Center Admin & Satpam!", "success");
    showMainDashboard();
  } else {
    errorBox.textContent = "⚠️ Kata sandi admin / satpam salah! (Gunakan default: admin123)";
    errorBox.style.display = "flex";
    vibrate([200]);
  }
}

function showLogoutModal() {
  $("modalLogoutAdmin").style.display = "flex";
}

function closeLogoutModal() {
  $("modalLogoutAdmin").style.display = "none";
}

function executeLogout() {
  closeLogoutModal();
  stopSirenLoop();
  localStorage.removeItem("apb_admin_session");
  state.session = null;
  showToast("Anda telah keluar dari Command Center.", "success");
  showLoginScreen();
}

function showMainDashboard() {
  $("loginSection").style.display = "none";
  $("mainSection").style.display = "flex";

  const select = $("activePerumahanSelect");
  if (select) select.value = state.perumahanKey;

  updateConnectionBadge();
  connectWebSocket();
  syncServerState();
  populatePerumahanSelect($("activePerumahanSelect"));
  setupFirebaseListeners();
  loadUsersList();
  if ("Notification" in window && Notification.permission === "default") {
    Notification.requestPermission().catch(() => {});
  }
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
    renderAdminLineSettingsUI();
    if (state.fbConnected) flushClientOutbox();
  });

  // Listener Pengaturan Server via Firebase Cloud (konsep identik dengan Server Lokal!)
  fb.onValue(fb.ref(fbDb, "server_settings/config"), (snap) => {
    const remoteCfg = snap.val();
    if (remoteCfg) applyIncomingServerSettings(remoteCfg, "Firebase Cloud");
  });

  const buzzerRef = fb.ref(fbDb, `perumahan/${state.perumahanKey}/buzzers/main`);
  fb.onValue(buzzerRef, (snap) => {
    if (!isFbLineActive()) return;
    const val = snap.val() || {};
    const isOn = String(val.state || "off").toLowerCase() === "on";
    const priority = String(val.priority || "biasa").toLowerCase();
    handleBuzzerChange(isOn, priority, val.eventId || val.actionId || null);
  });

  const monitorRef = fb.ref(fbDb, `perumahan/${state.perumahanKey}/monitor`);
  fb.onValue(monitorRef, (snap) => {
    fbMonitorCache = snap.val() || {};
    renderMergedMonitor();
  });
}

function handleBuzzerChange(isOn, priority, eventId = null) {
  const banner = $("activeSirenBanner");
  if (!banner) return;

  if (isOn) {
    const alreadySeen = eventId ? hasNotifiedEvent(eventId) : state.activeAlarm;
    if (!alreadySeen) {
      triggerSystemNotification(
        `🚨 PERINGATAN DARURAT AKTIF (${priority.toUpperCase()})`,
        `Sirine darurat berbunyi di Perumahan ${state.perumahanNama}${eventId ? ` [${eventId}]` : ""}!`,
        priority
      );
      vibrate([500, 200, 500, 200, 800]);
    }

    state.activeAlarm = true;
    banner.classList.add("active");
    $("sirenBadge").textContent = priority.toUpperCase();
    $("sirenPerumahan").textContent = `Perumahan ${state.perumahanNama}${eventId ? ` · ${eventId}` : ""}`;
    startSirenLoop();
  } else {
    state.activeAlarm = false;
    banner.classList.remove("active");
    stopSirenLoop();
  }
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
    .slice(0, 25);

  if (entries.length === 0) {
    listEl.innerHTML = `<div class="empty-state-card">Belum ada catatan insiden di ${state.perumahanNama}.</div>`;
    return;
  }

  const activeIncident = entries.find(([, it]) => (it.status || "proses") === "proses");
  if (activeIncident) {
    const [incId, item] = activeIncident;
    const code = item.eventId || incId;
    $("sirenReporter").textContent = `${item.name || "Warga"} (Rumah ${item.houseNumber || "-"})`;
    $("sirenMessage").textContent = `"${item.message || "-"}"`;
    $("sirenTime").textContent = `${item.time || "-"} · Kode: ${code}`;

    if (item.latitude && item.longitude) {
      $("btnViewMap").href = `https://maps.google.com/?q=${item.latitude},${item.longitude}`;
      $("btnViewMap").style.display = "flex";
    } else {
      $("btnViewMap").style.display = "none";
    }

    if (item.phoneNumber) {
      const cleanPhone = item.phoneNumber.replace(/^0/, "62").replace(/\D/g, "");
      $("btnContactWa").href = `https://wa.me/${cleanPhone}?text=Halo%20Bpk/Ibu%20${encodeURIComponent(item.name || "Warga")},%20Petugas%20Satpam%20menerima%20sinyal%20darurat%20(${encodeURIComponent(code)})%20dari%20Rumah%20${encodeURIComponent(item.houseNumber || "")}.%20Regu%20kami%20segera%20menuju%20lokasi.`;
      $("btnContactWa").style.display = "flex";
    } else {
      $("btnContactWa").style.display = "none";
    }
  }

  listEl.innerHTML = entries.map(([id, item]) => {
    const isProses = (item.status || "proses") === "proses";
    const code = item.eventId || id;
    return `
      <div class="incident-item">
        <div class="incident-meta">
          <div class="incident-reporter">${item.name || "Warga"} · Rumah ${item.houseNumber || "-"}</div>
          <div class="incident-msg">${item.message || "-"}</div>
          <div class="incident-time">${item.time || "-"} · <span style="font-family:monospace;font-size:10px;opacity:0.85">${code}</span></div>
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
//  SELESAI / MATIKAN ALARM (BERJALAN LOKAL TANPA INTERNET!)
// =====================================================================
function openFinishAlarmModal() {
  $("modalFinishAlarm").style.display = "flex";
  vibrate([80]);
}

function closeFinishAlarmModal() {
  $("modalFinishAlarm").style.display = "none";
}

async function executeFinishAlarm() {
  closeFinishAlarmModal();
  const actionId = generateEventId("FIN");
  hasNotifiedEvent(actionId);
  showToast(`Mengirim perintah reset [${actionId}]...`, "success");

  Object.keys(wsMonitorCache).forEach((k) => { wsMonitorCache[k].status = "selesai"; });

  // LINE 2 (LOKAL): WebSocket Server Lokal
  const line2Promise = (async () => {
    if (!isWsLineActive()) return;
    const finishPayload = {
      type: "finish",
      actionId,
      key: state.perumahanKey,
      by: "Komandan Satpam (Admin Command)"
    };
    if (wsSock && wsSock.readyState === WebSocket.OPEN) {
      try { wsSock.send(JSON.stringify(finishPayload)); return; } catch (e) {}
    }
    try {
      await fetch(`${API_BASE}/api/mobile/finish`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(finishPayload)
      });
    } catch (e) {}
  })();

  // LINE 1 (CLOUD): Firebase RTDB bila aktif & online
  const line1Promise = (async () => {
    if (!isFbLineActive()) return;
    const fb = await ensureFirebase();
    if (!fb || !fbDb) return;
    try {
      const updates = {};
      updates[`perumahan/${state.perumahanKey}/buzzers/main`] = { state: "off", priority: "off", actionId };
      updates[`perumahan/${state.perumahanKey}/buzzers/buzzer_utama`] = { state: "off", priority: "off", actionId };
      const snap = await fb.get(fb.ref(fbDb, `perumahan/${state.perumahanKey}/monitor`));
      const val = snap.val() || {};
      Object.keys(val).forEach((id) => {
        if (val[id].status === "proses") updates[`perumahan/${state.perumahanKey}/monitor/${id}/status`] = "selesai";
      });
      await fb.update(fb.ref(fbDb), updates);
    } catch (e) {}
  })();

  await Promise.allSettled([line2Promise, line1Promise]);
  stopSirenLoop();
  handleBuzzerChange(false, "off", actionId);
  renderMergedMonitor();
  showToast(`✅ Status SIAGA dipulihkan (${actionId}).`, "success");
}

// =====================================================================
//  UJI COBA SIRINE (DRILL SIMULASI LOKAL / DUAL-LINE)
// =====================================================================
async function testDrillAlarm() {
  const eventId = generateEventId("APB");
  hasNotifiedEvent(eventId);
  showToast(`🚨 Sirine simulasi 10 detik [${eventId}]...`, "error");
  vibrate([300, 100, 300]);

  const drillRecord = {
    eventId,
    name: "Pos Satpam (Drill)",
    houseNumber: "POS",
    message: "UJI COBA SIRINE SIMULASI (10 DETIK)",
    priority: "penting",
    status: "proses",
    via: state.lineMode,
    time: formatWIB()
  };

  if (isWsLineActive()) wsMonitorCache[eventId] = drillRecord;
  renderMergedMonitor();

  const wsPayload = {
    type: "panic",
    eventId,
    key: state.perumahanKey,
    name: "Pos Satpam (Drill)",
    houseNumber: "POS",
    message: "UJI COBA SIRINE SIMULASI (10 DETIK)",
    priority: "penting"
  };

  if (isWsLineActive()) {
    if (wsSock && wsSock.readyState === WebSocket.OPEN) {
      try { wsSock.send(JSON.stringify(wsPayload)); } catch (e) {}
    } else {
      fetch(`${API_BASE}/api/mobile/panic`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(wsPayload)
      }).catch(() => {});
    }
  }

  if (isFbLineActive()) {
    ensureFirebase().then((fb) => {
      if (!fb || !fbDb) return;
      fb.update(fb.ref(fbDb), {
        [`perumahan/${state.perumahanKey}/monitor/${eventId}`]: drillRecord,
        [`perumahan/${state.perumahanKey}/buzzers/main`]: { state: "on", priority: "penting", eventId },
        [`perumahan/${state.perumahanKey}/buzzers/buzzer_utama`]: { state: "on", priority: "penting", eventId }
      }).catch(() => {});
    });
  }

  setTimeout(() => {
    quickStopSiren();
  }, 10000);
}

async function quickStopSiren() {
  const actionId = generateEventId("FIN");
  hasNotifiedEvent(actionId);
  Object.keys(wsMonitorCache).forEach((k) => { wsMonitorCache[k].status = "selesai"; });

  const finishPayload = { type: "finish", actionId, key: state.perumahanKey, by: "Pos Satpam (Stop Sirine)" };
  if (isWsLineActive()) {
    if (wsSock && wsSock.readyState === WebSocket.OPEN) {
      try { wsSock.send(JSON.stringify(finishPayload)); } catch (e) {}
    } else {
      fetch(`${API_BASE}/api/mobile/panic`, { method: "HEAD" }).catch(() => {});
      fetch(`${API_BASE}/api/mobile/finish`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(finishPayload)
      }).catch(() => {});
    }
  }

  if (isFbLineActive()) {
    const fb = await ensureFirebase();
    if (fb && fbDb) {
      try {
        const updates = {
          [`perumahan/${state.perumahanKey}/buzzers/main`]: { state: "off", priority: "off", actionId },
          [`perumahan/${state.perumahanKey}/buzzers/buzzer_utama`]: { state: "off", priority: "off", actionId }
        };
        const snap = await fb.get(fb.ref(fbDb, `perumahan/${state.perumahanKey}/monitor`));
        const val = snap.val() || {};
        Object.keys(val).forEach((id) => {
          if (val[id].status === "proses") updates[`perumahan/${state.perumahanKey}/monitor/${id}/status`] = "selesai";
        });
        await fb.update(fb.ref(fbDb), updates);
      } catch (e) {}
    }
  }

  stopSirenLoop();
  handleBuzzerChange(false, "off", actionId);
  renderMergedMonitor();
  showToast("Sirine berhasil dihentikan.", "success");
}

// =====================================================================
//  MANAJEMEN AKUN WARGA (OFFLINE SERVER LOKAL + SINKRON FIREBASE)
// =====================================================================
async function loadUsersList() {
  if (!state.perumahanKey) return;

  // 1. Ambil dari Cache Lokal Server Node.js (jalan 100% tanpa internet!)
  try {
    const r = await fetch(`${API_BASE}/api/mobile/users?key=${encodeURIComponent(state.perumahanKey)}`, { cache: "no-store" });
    if (r.ok) {
      const d = await r.json();
      if (d && d.users) {
        renderUsersList(d.users);
      }
    }
  } catch (e) {}

  // 2. Listener live Firebase bila internet ada
  const fb = await ensureFirebase();
  if (fb && fbDb) {
    fb.onValue(fb.ref(fbDb, `perumahan/${state.perumahanKey}/users`), (snap) => {
      renderUsersList(snap.val() || {});
    });
  }
}

function renderUsersList(usersObj) {
  const container = $("usersList");
  const countEl = $("userCount");
  if (!container) return;

  const entries = Object.entries(usersObj);
  if (countEl) countEl.textContent = `${entries.length} Warga`;

  if (entries.length === 0) {
    container.innerHTML = `<div class="empty-state-card">Belum ada akun warga di ${state.perumahanNama}. Silakan daftarkan di form atas.</div>`;
    return;
  }

  container.innerHTML = entries.map(([id, u]) => {
    const initial = (u.name || "W").trim().charAt(0).toUpperCase();
    return `
      <div class="user-item-card">
        <div class="user-item-left">
          <div class="user-avatar-circle">${initial}</div>
          <div class="user-item-info">
            <div class="user-item-name">${u.name || "Warga"}</div>
            <div class="user-item-meta">WA: ${u.phoneNumber || "-"}</div>
            <div class="user-item-tags">
              <span class="user-house-tag">Rumah ${u.houseNumber || "-"}</span>
              <span class="user-pin-tag">PIN: ${u.password || "-"}</span>
            </div>
          </div>
        </div>
        <button class="btn-delete-user" data-id="${id}" data-name="${u.name || "Warga"}">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>
          <span>Hapus</span>
        </button>
      </div>
    `;
  }).join("");

  container.querySelectorAll(".btn-delete-user").forEach((btn) => {
    btn.addEventListener("click", () => {
      promptDeleteUser(btn.dataset.id, btn.dataset.name);
    });
  });
}

async function handleAddUser(e) {
  e.preventDefault();
  const name = $("inputUserName").value.trim();
  const houseNumber = $("inputUserHouse").value.trim().toUpperCase();
  const phoneNumber = $("inputUserPhone").value.trim();
  const password = $("inputUserPass").value.trim();
  const submitBtn = $("btnAddCitizen");

  if (!name || !houseNumber || !phoneNumber || !password) {
    showToast("Harap isi semua data formulir warga!", "error");
    return;
  }

  submitBtn.disabled = true;
  submitBtn.innerHTML = `<span>MENYIMPAN AKUN WARGA...</span>`;

  try {
    // Simpan ke Server Lokal (yang otomatis menyinkronkan ke Firebase bila online & aktif)
    const r = await fetch(`${API_BASE}/api/mobile/users`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: state.perumahanKey, name, houseNumber, phoneNumber, password })
    });
    if (!r.ok) throw new Error("Gagal menyimpan ke server lokal.");

    vibrate([80]);
    showToast(`✅ Akun Warga ${name} (Rumah ${houseNumber}) berhasil didaftarkan!`, "success");

    $("inputUserName").value = "";
    $("inputUserHouse").value = "";
    $("inputUserPhone").value = "";
    $("inputUserPass").value = "";
    loadUsersList();
  } catch (err) {
    showToast(`Gagal menambahkan warga: ${err.message}`, "error");
  } finally {
    submitBtn.disabled = false;
    submitBtn.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg><span>DAFTARKAN AKUN WARGA</span>`;
  }
}

function promptDeleteUser(userId, userName) {
  state.pendingDeleteUserId = userId;
  state.pendingDeleteUserName = userName;
  $("deleteCitizenTargetName").textContent = `"${userName}"`;
  $("modalDeleteCitizen").style.display = "flex";
  vibrate([60]);
}

function closeDeleteUserModal() {
  $("modalDeleteCitizen").style.display = "none";
  state.pendingDeleteUserId = null;
  state.pendingDeleteUserName = null;
}

async function executeDeleteUser() {
  const userId = state.pendingDeleteUserId;
  const userName = state.pendingDeleteUserName;
  closeDeleteUserModal();
  if (!userId) return;

  try {
    const r = await fetch(`${API_BASE}/api/mobile/users/${encodeURIComponent(state.perumahanKey)}/${encodeURIComponent(userId)}`, {
      method: "DELETE"
    });
    if (!r.ok) throw new Error("Gagal menghapus dari server lokal.");
    showToast(`Akun warga "${userName}" berhasil dihapus.`, "success");
    vibrate([50]);
    loadUsersList();
  } catch (err) {
    showToast(`Gagal menghapus warga: ${err.message}`, "error");
  }
}

// =====================================================================
//  SETUP CONTROLS & LISTENERS
// =====================================================================
function setupControls() {
  $("adminLoginForm").addEventListener("submit", handleAdminLogin);

  if ($("adminServerUrl")) {
    $("adminServerUrl").addEventListener("change", () => {
      const nextBase = normalizeServerUrl($("adminServerUrl").value);
      if (nextBase !== API_BASE) {
        API_BASE = nextBase;
        localStorage.setItem("apb_server_url", API_BASE);
        populatePerumahanSelect($("adminSelectPerumahan"));
        connectWebSocket(true);
      }
    });
  }

  $("btnLogoutAdmin").addEventListener("click", showLogoutModal);
  $("btnCancelLogout").addEventListener("click", closeLogoutModal);
  $("btnConfirmLogout").addEventListener("click", executeLogout);

  $("btnFinishAlarm").addEventListener("click", openFinishAlarmModal);
  $("btnCancelFinishAlarm").addEventListener("click", closeFinishAlarmModal);
  $("btnConfirmFinishAlarm").addEventListener("click", executeFinishAlarm);

  $("btnCancelDeleteCitizen").addEventListener("click", closeDeleteUserModal);
  $("btnConfirmDeleteCitizen").addEventListener("click", executeDeleteUser);

  $("formAddUser").addEventListener("submit", handleAddUser);

  $("btnRefreshUsers").addEventListener("click", () => {
    loadUsersList();
    syncServerState();
    showToast("Menyinkronkan data warga dari server...", "success");
  });

  const selectPerumahan = $("activePerumahanSelect");
  if (selectPerumahan) {
    selectPerumahan.addEventListener("change", (e) => {
      state.perumahanKey = e.target.value;
      state.perumahanNama = selectPerumahan.selectedOptions[0]?.textContent.replace("Perumahan ", "") || state.perumahanKey;
      localStorage.setItem("apb_admin_perumahan", state.perumahanKey);
      wsMonitorCache = {};
      syncServerState();
      setupFirebaseListeners();
      sendWsHello();
      loadUsersList();
      showToast(`Beralih ke Command Center: Perumahan ${state.perumahanNama}`, "success");
    });
  }

  $("btnTriggerTestAlarm").addEventListener("click", testDrillAlarm);
  $("btnQuickStopSiren").addEventListener("click", quickStopSiren);

  // Kontrol 3 Mode Jalur & AutoSync (Lokal <-> Firebase Cloud)
  document.querySelectorAll("[data-set-line]").forEach((btn) => {
    btn.addEventListener("click", () => {
      vibrate([50]);
      pushServerSettingsEverywhere({ lineMode: btn.dataset.setLine });
    });
  });

  if ($("adminAutoSyncToggle")) {
    $("adminAutoSyncToggle").addEventListener("change", (e) => {
      vibrate([40]);
      pushServerSettingsEverywhere({ autoSync: Boolean(e.target.checked) });
    });
  }

  if ($("btnAdminSyncNow")) {
    $("btnAdminSyncNow").addEventListener("click", async () => {
      vibrate([50]);
      showToast("Menyinkronkan Lokal ↔ Firebase Cloud…", "success");
      await flushClientOutbox();
      try {
        await fetch(`${API_BASE}/api/mobile/sync-now`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ by: "Satpam Mobile" }),
        });
      } catch (e) {}
      await syncServerState();
      loadUsersList();
      showToast("Sinkronisasi Offline ↔ Online ↔ Cloud selesai!", "success");
    });
  }
  renderAdminLineSettingsUI();

  $("btnToggleSound").addEventListener("click", () => {
    state.soundMuted = !state.soundMuted;
    localStorage.setItem("apb_admin_sound_muted", state.soundMuted);
    vibrate([40]);
    $("soundIcon").style.opacity = state.soundMuted ? "0.4" : "1";
    showToast(state.soundMuted ? "Suara Alarm Dibungkam (Mute)" : "Suara Alarm Aktif", "success");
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
  checkAdminSession();
  initServiceWorker();
});
