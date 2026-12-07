// =====================================================================
//  APB Mobile - Futuristic Cyber-Tactical Command & Emergency Client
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
        update: dbMod.update,
        get: dbMod.get
      };
      console.log("[APB-COMMAND] Firebase Cloud SDK siap.");
      return fbFns;
    } catch (e) {
      console.info("[APB-COMMAND] Mode Offline Lokal aktif (tanpa internet/CDN Firebase).");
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
  perumahanKey: localStorage.getItem("apb_perumahan_key") || "malang",
  perumahanNama: localStorage.getItem("apb_perumahan_nama") || "Malang",
  residentName: localStorage.getItem("apb_resident_name") || "Budi Santoso",
  houseNumber: localStorage.getItem("apb_house_number") || "A-12",
  phoneNumber: localStorage.getItem("apb_phone_number") || "",
  role: localStorage.getItem("apb_role") || "user",
  priority: "darurat",
  emergencyMessage: "Tolong! Ada Maling / Penyusup Masuk Rumah!",
  securityArmed: localStorage.getItem("apb_security_armed") !== "false",
  latitude: null,
  longitude: null,
  gpsAccuracy: null,
  isHolding: false,
  holdStartTime: 0,
  holdDuration: 1500,
  activeAlarm: false,
  soundMuted: localStorage.getItem("apb_sound_muted") === "true",
  audioContext: null,
  sirenInterval: null,
  lineMode: "dual",
  autoSync: true,
  settingsUpdatedAtMs: 0,
  settingsSyncId: "",
  fbConnected: false,
  wsConnected: false
};

let mobileOutbox = JSON.parse(localStorage.getItem("apb_mobile_outbox") || "[]");
function saveMobileOutbox() {
  mobileOutbox = mobileOutbox.slice(-50);
  localStorage.setItem("apb_mobile_outbox", JSON.stringify(mobileOutbox));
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

  if (!isHttpOrigin && cfg.httpUrl && !state.wsConnected && normalizeServerUrl(cfg.httpUrl) !== API_BASE) {
    API_BASE = normalizeServerUrl(cfg.httpUrl);
    localStorage.setItem("apb_server_url", API_BASE);
    connectWebSocket();
  }
  updateConnectionBadge();
  renderMergedMonitor();
}

async function flushMobileOutbox() {
  if (!mobileOutbox.length) return;
  const remaining = [];
  const fb = isFbLineActive() ? await ensureFirebase() : null;
  for (const item of mobileOutbox) {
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
  mobileOutbox = remaining;
  saveMobileOutbox();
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

const notifiedEventIds = new Set(JSON.parse(sessionStorage.getItem("apb_mobile_seen_ids") || "[]"));
function hasNotifiedEvent(eventId) {
  if (!eventId) return false;
  if (notifiedEventIds.has(eventId)) return true;
  notifiedEventIds.add(eventId);
  sessionStorage.setItem("apb_mobile_seen_ids", JSON.stringify([...notifiedEventIds].slice(-200)));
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
  if (state.lineMode === "websocket") {
    el.textContent = state.wsConnected ? "TERHUBUNG · WEBSOCKET SERVER LOKAL" : "MENYAMBUNGKAN WS LOKAL…";
  } else if (state.lineMode === "firebase") {
    el.textContent = state.fbConnected ? "TERHUBUNG · KHUSUS FIREBASE" : "MENUNGGU FIREBASE…";
  } else if (state.fbConnected && state.wsConnected) {
    el.textContent = "MODE: DUAL-LINE (FB + WS)";
  } else if (state.wsConnected) {
    el.textContent = "OFFLINE LAN · WEBSOCKET LOKAL AKTIF";
  } else if (state.fbConnected) {
    el.textContent = "FIREBASE CLOUD AKTIF";
  } else {
    el.textContent = "MENYAMBUNGKAN KE SERVER LOKAL…";
  }
}

async function syncServerState() {
  try {
    const rp = await fetch(`${API_BASE}/api/mobile/perumahan`, { cache: "no-store" });
    if (rp.ok) {
      const dp = await rp.json();
      const select = $("selectPerumahan");
      if (select && dp && Array.isArray(dp.items) && dp.items.length) {
        select.innerHTML = "";
        dp.items.forEach(({ key, nama }) => {
          const opt = document.createElement("option");
          opt.value = key;
          opt.textContent = nama;
          if (key === state.perumahanKey) opt.selected = true;
          select.appendChild(opt);
        });
      }
    }
  } catch (e) {}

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
    role: state.role === "satpam" ? "satpam" : "warga",
    key: state.perumahanKey,
    house: state.houseNumber,
    id: `mobile-${state.role}-${state.houseNumber}`
  }));
}

function connectWebSocket() {
  clearTimeout(wsReconnectTimer);
  if (wsSock) {
    try { wsSock.onclose = null; wsSock.close(); } catch (e) {}
    wsSock = null;
  }
  try {
    wsSock = new WebSocket(getWsUrl());
    wsSock.onopen = () => {
      state.wsConnected = true;
      updateConnectionBadge();
      sendWsHello();
      flushMobileOutbox();
      clearInterval(wsPingTimer);
      wsPingTimer = setInterval(() => {
        if (!wsSock || wsSock.readyState !== WebSocket.OPEN) return;
        wsSock.send(JSON.stringify({ type: "ping", ts: Date.now() }));
        clearTimeout(wsPongTimeout);
        wsPongTimeout = setTimeout(() => {
          try { wsSock.close(); } catch (e) {}
        }, 15000);
      }, 15000);
      console.log("[APB-COMMAND] WebSocket Lokal tersambung ke:", getWsUrl());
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
          if (msg.state === "ON") {
            const eventId = msg.eventId || generateEventId("APB");
            wsMonitorCache[eventId] = {
              eventId,
              name: msg.name || "Warga",
              houseNumber: msg.houseNumber || "-",
              message: msg.message || "-",
              priority: msg.priority || "darurat",
              status: "proses",
              time: msg.time || formatWIB(),
              latitude: msg.latitude ?? null,
              longitude: msg.longitude ?? null
            };
            handleBuzzerChange(true, String(msg.priority || "darurat").toLowerCase(), eventId);
            renderMergedMonitor();
          } else if (msg.state === "OFF") {
            if (msg.actionId) hasNotifiedEvent(msg.actionId);
            Object.keys(wsMonitorCache).forEach((k) => { wsMonitorCache[k].status = "selesai"; });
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
      wsReconnectTimer = setTimeout(connectWebSocket, 2500);
    };
    wsSock.onerror = () => { try { wsSock.close(); } catch (e) {} };
  } catch (e) {
    wsReconnectTimer = setTimeout(connectWebSocket, 3000);
  }
}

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
    gain.gain.setValueAtTime(0.35, now);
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
      playTone(high ? 950 : 650, "sawtooth", 0.45);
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

function requestNotificationPermission() {
  if ("Notification" in window && Notification.permission === "default") {
    Notification.requestPermission().catch(() => {});
  }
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
        vibrate: [300, 100, 300, 100, 500],
        requireInteraction: true
      });
    } catch (e) {}
  }
}

function initGeolocation() {
  if (!("geolocation" in navigator)) {
    $("geoCoords").textContent = "GPS TIDAK DIDUKUNG";
    return;
  }

  $("geoCoords").textContent = "Mencari Sinyal Satelit…";
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      state.latitude = pos.coords.latitude;
      state.longitude = pos.coords.longitude;
      state.gpsAccuracy = Math.round(pos.coords.accuracy);
      $("geoCoords").textContent = `${state.latitude.toFixed(5)}, ${state.longitude.toFixed(5)}`;
      $("geoStatusText").textContent = `Akurasi ±${state.gpsAccuracy} Meter (Terkunci)`;
    },
    () => {
      $("geoCoords").textContent = "Mode Lokal LAN (Tanpa GPS)";
      $("geoStatusText").textContent = "Tetap siap mengirim alarm via jaringan lokal";
    },
    { enableHighAccuracy: true, timeout: 8000, maximumAge: 15000 }
  );
}

// =====================================================================
//  LINE 1 (OPSIONAL): FIREBASE REALTIME LISTENERS
// =====================================================================
async function setupFirebaseListeners() {
  const fb = await ensureFirebase();
  if (!fb || !fbDb) return;

  fb.onValue(fb.ref(fbDb, ".info/connected"), (snap) => {
    state.fbConnected = Boolean(snap.val());
    updateConnectionBadge();
    if (state.fbConnected) flushMobileOutbox();
  });

  // Dengarkan pengaturan server dari Firebase Cloud (server_settings/config)
  fb.onValue(fb.ref(fbDb, "server_settings/config"), (snap) => {
    const cfg = snap.val();
    if (cfg) applyIncomingServerSettings(cfg);
  });

  fb.onValue(fb.ref(fbDb, "daftar_perumahan"), (snap) => {
    const data = snap.val();
    if (data) {
      const select = $("selectPerumahan");
      if (select) {
        select.innerHTML = "";
        Object.entries(data).forEach(([key, nama]) => {
          const opt = document.createElement("option");
          opt.value = key;
          opt.textContent = nama;
          if (key === state.perumahanKey) opt.selected = true;
          select.appendChild(opt);
        });
      }
    }
  });

  listenPerumahanBuzzer();
  listenPerumahanMonitor();
}

async function listenPerumahanBuzzer() {
  if (!state.perumahanKey) return;
  const fb = await ensureFirebase();
  if (!fb || !fbDb) return;
  fb.onValue(fb.ref(fbDb, `perumahan/${state.perumahanKey}/buzzers/main`), (snap) => {
    if (!isFbLineActive()) return;
    const val = snap.val() || {};
    const isOn = String(val.state || "off").toLowerCase() === "on";
    const priority = String(val.priority || "biasa").toLowerCase();
    handleBuzzerChange(isOn, priority, val.eventId || val.actionId || null);
  });
}

function handleBuzzerChange(isOn, priority, eventId = null) {
  const banner = $("activeSirenBanner");
  if (!banner) return;

  if (isOn) {
    const alreadySeen = eventId ? hasNotifiedEvent(eventId) : state.activeAlarm;
    if (!alreadySeen) {
      triggerSystemNotification(
        `🚨 ALARM AKTIF (${priority.toUpperCase()})`,
        `Sirine darurat berbunyi di ${state.perumahanNama}${eventId ? ` [${eventId}]` : ""}!`,
        priority
      );
      vibrate([500, 200, 500, 200, 800]);
    }

    state.activeAlarm = true;
    banner.classList.add("active");
    $("sirenBadge").textContent = priority.toUpperCase();
    $("sirenPerumahan").textContent = `${state.perumahanNama}${eventId ? ` · ${eventId}` : ""}`;
    $("btnFinishAlarm").style.display = state.role === "satpam" ? "flex" : "none";

    startSirenLoop();
  } else {
    state.activeAlarm = false;
    banner.classList.remove("active");
    stopSirenLoop();
  }
}

async function listenPerumahanMonitor() {
  if (!state.perumahanKey) return;
  const fb = await ensureFirebase();
  if (!fb || !fbDb) return;
  fb.onValue(fb.ref(fbDb, `perumahan/${state.perumahanKey}/monitor`), (snap) => {
    fbMonitorCache = snap.val() || {};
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
    .slice(0, 10);

  if (entries.length === 0) {
    listEl.innerHTML = `<div style="text-align:center;padding:16px;color:var(--text-muted);font-size:13px;">Belum ada catatan insiden di ${state.perumahanNama}.</div>`;
    return;
  }

  if (entries.length > 0) {
    const [, latest] = entries[0];
    if (latest.status === "proses") {
      $("sirenReporter").textContent = `${latest.name || "Warga"} (Rumah ${latest.houseNumber || "-"})`;
      $("sirenMessage").textContent = `"${latest.message || "-"}"`;
      if (latest.latitude && latest.longitude) {
        $("btnViewMap").href = `https://maps.google.com/?q=${latest.latitude},${latest.longitude}`;
        $("btnViewMap").style.display = "flex";
      } else {
        $("btnViewMap").style.display = "none";
      }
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
//  TRIGGER TOMBOL PANIK DARURAT (BERJALAN LOKAL TANPA INTERNET!)
// =====================================================================
async function triggerPanic() {
  vibrate([400, 150, 400, 150, 800]);
  playTone(1100, "sawtooth", 1.2);

  const eventId = generateEventId("APB");
  hasNotifiedEvent(eventId);

  const payload = {
    eventId,
    name: state.residentName,
    houseNumber: state.houseNumber,
    phoneNumber: state.phoneNumber,
    message: state.emergencyMessage,
    priority: state.priority,
    status: "proses",
    via: state.lineMode,
    time: formatWIB(),
    latitude: state.latitude,
    longitude: state.longitude
  };

  if (isWsLineActive()) wsMonitorCache[eventId] = payload;
  renderMergedMonitor();
  showToast(`🚨 MEMICU SINYAL [${state.lineMode.toUpperCase()}]...`, "error");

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

  // LINE 2 (LOKAL): WebSocket Server Lokal
  const line2Promise = (async () => {
    if (!isWsLineActive()) return;
    if (wsSock && wsSock.readyState === WebSocket.OPEN) {
      try { wsSock.send(JSON.stringify(wsPayload)); sentAny = true; return; } catch (e) {}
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

  // LINE 1 (CLOUD): Firebase RTDB bila aktif & online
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
    mobileOutbox.push({ eventId, key: state.perumahanKey, wsPayload, fbRecord: payload, queuedAt: Date.now() });
    saveMobileOutbox();
    showToast(`📦 Sinyal disimpan di AutoSync Offline (${eventId}) & otomatis dikirim saat tersambung!`, "error");
    return;
  }

  triggerSystemNotification(
    `🚨 ALARM DARURAT TERKIRIM (${eventId})`,
    `Laporan dari Rumah ${state.houseNumber} (${state.residentName}) telah disiarkan.`,
    state.priority
  );

  showToast(`🚨 ALARM TERKIRIM (${eventId})`, "error");
}

async function finishAlarm() {
  if (!confirm("Konfirmasi Keamanan: Apakah situasi di lokasi sudah aman dan alarm ingin dimatikan?")) return;

  const actionId = generateEventId("FIN");
  hasNotifiedEvent(actionId);
  showToast(`Mengirim sinyal reset [${actionId}]...`, "success");
  Object.keys(wsMonitorCache).forEach((k) => { wsMonitorCache[k].status = "selesai"; });

  const line2Promise = (async () => {
    if (!isWsLineActive()) return;
    const finishPayload = {
      type: "finish",
      actionId,
      key: state.perumahanKey,
      by: `${state.residentName} (Satpam Command)`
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
    playTone(750, "sine", 0.15);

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
        if (holdText) holdText.textContent = "ALARM TERKIRIM!";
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
    if (holdText) holdText.textContent = "TAHAN 1.5 DETIK UNTUK MEMICU ALARM";
  }

  btn.addEventListener("mousedown", startHold);
  window.addEventListener("mouseup", stopHold);
  btn.addEventListener("touchstart", startHold, { passive: false });
  window.addEventListener("touchend", stopHold);
  window.addEventListener("touchcancel", stopHold);
}

function initUI() {
  $("residentName").textContent = state.residentName;
  $("residentHouse").textContent = `Rumah ${state.houseNumber} · Perumahan ${state.perumahanNama}`;
  $("residentAvatar").textContent = state.residentName.trim().charAt(0).toUpperCase() || "W";

  const roleBadge = $("roleBadge");
  roleBadge.textContent = state.role === "satpam" ? "🛡️ Satpam / Pos" : "👤 Warga";
  roleBadge.className = `role-tag ${state.role}`;
  $("btnFinishAlarm").style.display = state.role === "satpam" ? "flex" : "none";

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

  $("btnToggleSound").addEventListener("click", () => {
    state.soundMuted = !state.soundMuted;
    localStorage.setItem("apb_sound_muted", state.soundMuted);
    vibrate([40]);
    $("soundIcon").style.opacity = state.soundMuted ? "0.4" : "1";
    showToast(state.soundMuted ? "Suara Alarm Dibungkam (Mute)" : "Suara Alarm Aktif", "success");
  });

  $("btnRefreshGps").addEventListener("click", () => {
    initGeolocation();
    vibrate([40]);
    showToast("Memperbarui koordinat lokasi...", "success");
  });

  $("btnOpenProfile").addEventListener("click", () => {
    $("inputName").value = state.residentName;
    $("inputHouse").value = state.houseNumber;
    $("inputPhone").value = state.phoneNumber;
    $("selectRole").value = state.role;
    $("selectPerumahan").value = state.perumahanKey;
    $("inputServerUrl").value = API_BASE;
    $("modalProfile").classList.add("active");
  });

  $("btnCloseProfile").addEventListener("click", () => {
    $("modalProfile").classList.remove("active");
  });

  $("profileForm").addEventListener("submit", (e) => {
    e.preventDefault();
    state.residentName = $("inputName").value.trim() || "Budi Santoso";
    state.houseNumber = $("inputHouse").value.trim() || "A-12";
    state.phoneNumber = $("inputPhone").value.trim();
    state.role = $("selectRole").value;
    state.perumahanKey = $("selectPerumahan").value;
    API_BASE = normalizeServerUrl($("inputServerUrl").value);

    const opt = $("selectPerumahan").selectedOptions[0];
    if (opt) state.perumahanNama = opt.textContent;

    localStorage.setItem("apb_resident_name", state.residentName);
    localStorage.setItem("apb_house_number", state.houseNumber);
    localStorage.setItem("apb_phone_number", state.phoneNumber);
    localStorage.setItem("apb_role", state.role);
    localStorage.setItem("apb_perumahan_key", state.perumahanKey);
    localStorage.setItem("apb_perumahan_nama", state.perumahanNama);
    localStorage.setItem("apb_server_url", API_BASE);

    $("modalProfile").classList.remove("active");
    wsMonitorCache = {};
    initUI();
    syncServerState();
    listenPerumahanBuzzer();
    listenPerumahanMonitor();
    connectWebSocket();
    showToast("Pengaturan sistem berhasil disimpan!", "success");
  });

  $("btnFinishAlarm").addEventListener("click", finishAlarm);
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
  initUI();
  connectWebSocket();
  syncServerState();
  initGeolocation();
  setupPanicButtonEvents();
  setupFirebaseListeners();
  initServiceWorker();
  requestNotificationPermission();
});
