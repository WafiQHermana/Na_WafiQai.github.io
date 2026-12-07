// =====================================================================
//  layout.js - kerangka halaman: sidebar, topbar, banner alarm global.
//  Setiap halaman cukup memanggil:  const { user } = await boot();
//  Memancarkan event "apb:system" (data /api/system) tiap 4 detik.
//
//  NAVIGASI TANPA RELOAD: klik menu/tautan antar-halaman tidak memuat ulang browser.
//  Kerangka (sidebar, topbar, pemutar musik) tetap, hanya isi #contentSlot yang diganti
//  dan skrip halaman baru dijalankan. Inilah yang membuat musik tidak berhenti.
//  Aturan untuk skrip halaman: timer/listener global harus didaftarkan lewat
//  onPageLeave() (api.js), atau gunakan poll() / onSystem() yang sudah otomatis.
// =====================================================================
import { api, API_BASE, generateEventId, requireLogin, signOutAll, poll, endPage, onPageLeave } from "./api.js";
import { icon, esc, $, $$, toast, modal, confirmBox } from "./ui.js";
import { particles } from "./particles.js";

export const LINE_MODE_META = {
  firebase: {
    label: "Line 1 · Khusus Firebase",
    short: "Line: Firebase Saja",
    ico: "cloud",
    desc: "Hanya menggunakan Firebase Realtime Database (Cloud) sebagai jalur input & output.",
  },
  websocket: {
    label: "Line 2 · Lokal WebSocket",
    short: "Line: WebSocket Lokal",
    ico: "router",
    desc: "Hanya menggunakan jaringan lokal via WebSocket (/ws & /node) tanpa bergantung pada Firebase.",
  },
  dual: {
    label: "Dual-Line · Firebase + WS",
    short: "Line: Dual (FB + WS)",
    ico: "shield",
    desc: "Firebase & WebSocket berjalan bersamaan dengan Kode Unik Anti-Collision (0 Input Double).",
  },
};

const NAV = [
  { group: "Monitoring" },
  { id: "beranda", href: "/", ico: "shield", label: "Beranda" },
  { id: "perumahan", href: "/pages/perumahan.html", ico: "home", label: "Data Perumahan" },
  { id: "pengguna", href: "/pages/pengguna.html", ico: "users", label: "Data Pengguna" },
  { id: "statistik", href: "/pages/statistik.html", ico: "chart", label: "Statistik & Grafik" },
  { group: "Hiburan" },
  { id: "musik", href: "/pages/musik.html", ico: "music", label: "Musik (Spotify)" },
  { group: "Aplikasi Mobile" },
  { id: "warga-app", href: "/warga/", ico: "home", label: "HP Warga (Web/PWA)", blank: true },
  { id: "satpam-app", href: "/satpam/", ico: "shield", label: "HP Satpam (Web/PWA)", blank: true },
  { id: "mobile", href: "/mobile/", ico: "phone", label: "HP Gabungan (Web/PWA)", blank: true },
  { id: "apk-warga", href: "/apk/APB-Warga.apk", ico: "ext", label: "Unduh APB-Warga.apk", download: true },
  { id: "apk-admin", href: "/apk/APB-Admin.apk", ico: "ext", label: "Unduh APB-Admin.apk", download: true },
  { group: "Informasi" },
  { id: "arsitektur", href: "/pages/arsitektur.html", ico: "server", label: "Arsitektur & Alur" },
  { group: "Pengaturan" },
  { id: "admin", href: "/pages/admin.html", ico: "lock", label: "Kelola Admin" },
];

let lastAlarmCount = Number(sessionStorage.getItem('apb_alarms') || 0); // agar tidak berbunyi ulang tiap pindah halaman
const beepedEventIds = new Set(JSON.parse(sessionStorage.getItem("apb_beeped_ids") || "[]"));
function beepForEvent(eventId) {
  if (eventId && beepedEventIds.has(eventId)) return;
  if (eventId) {
    beepedEventIds.add(eventId);
    const arr = [...beepedEventIds].slice(-100);
    sessionStorage.setItem("apb_beeped_ids", JSON.stringify(arr));
  }
  beep();
}
function beep() {
  try {
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.25, 0.5].forEach((t) => {
      const o = ac.createOscillator(), g = ac.createGain();
      o.type = "square"; o.frequency.value = 880; g.gain.value = 0.06;
      o.connect(g); g.connect(ac.destination); o.start(ac.currentTime + t); o.stop(ac.currentTime + t + 0.18);
    });
  } catch (e) { /* butuh interaksi pengguna */ }
}

let booted = null;         // { user } setelah kerangka dibangun (hanya sekali per muat penuh)
let lastSystem = null;     // data /api/system terakhir

// Dengarkan data sistem (tiap 4 dtk). Langsung dipanggil dengan data terakhir bila ada,
// dan berhenti otomatis saat pindah halaman.
export function onSystem(fn) {
  const h = (e) => fn(e.detail);
  addEventListener("apb:system", h);
  onPageLeave(() => removeEventListener("apb:system", h));
  if (lastSystem) fn(lastSystem);
}

export async function boot() {
  if (booted) return booted; // pindah halaman tanpa reload: kerangka sudah ada
  const user = await requireLogin();
  // Akun yang bukan admin dialihkan ke dashboard user
  if (!user.local) {
    try { await api.me(); }
    catch (e) { if (e.status === 403) { location.replace("/user.html"); return new Promise(() => {}); } }
  }
  const body = document.body;
  const { page = "beranda", title = "", sub = "" } = body.dataset;
  const content = $("#content");
  const name = user.displayName || user.email || "Admin";

  const shell = document.createElement("div");
  shell.innerHTML = `
  <aside class="sidebar" id="sidebar">
    <div class="brand"><img src="/assets/img/logo.svg" alt=""><div><b>APB Command Center</b><small>Sistem Keamanan Perumahan</small></div></div>
    <nav class="nav">${NAV.map((n) => n.group ? `<div class="nav-label">${n.group}</div>` :
      `<a href="${n.href}" ${n.download ? "download" : ""} ${n.blank ? 'target="_blank" rel="noopener"' : ''} class="${n.id === page ? "active" : ""}">${icon(n.ico, 19)}<span>${n.label}</span></a>`).join("")}</nav>
    <div class="side-foot"><b>Rancang Bangun Sistem Keamanan Perumahan</b><br>IoT, Panic Button &amp; Sensor Deteksi Dini<div style="margin-top:8px" id="sideMode"></div></div>
  </aside>
  <div class="scrim" id="scrim" hidden></div>
  <div class="shell-main">
    <header class="topbar">
      <button class="btn icon menu-btn" id="menuBtn" aria-label="Menu">${icon("menu", 20)}</button>
      <div class="ttl"><h1>${esc(title)}</h1><div class="sub">${esc(sub)}</div></div>
      <div class="sp"></div>
      <div class="chips">
        <span class="chip clickable" id="chipLineMode" title="Klik untuk mengatur Mode Jalur & AutoSync (Lokal ↔ Firebase)">${icon("shield", 14)} Memuat Line…</span>
        <span class="chip clickable hide-m" id="chipSync" title="Klik untuk Sinkronisasi Sekarang (Offline ↔ Online ↔ Cloud)">${icon("refresh", 14)} AutoSync…</span>
        <span class="chip hide-m" id="chipNet">${icon("wifi", 14)} Memeriksa…</span>
        <span class="chip hide-m" id="chipWs">${icon("cpu", 14)} WebSocket</span>
        <span class="chip info hide-m" id="chipClock">${icon("clock", 14)} --:--</span>
      </div>
      <div class="user-box"><div class="avatar">${esc(name.trim().charAt(0).toUpperCase())}</div>
        <div class="who"><b>${esc(name)}</b>${user.local ? "Akses lokal VLAN 20" : "Login Google"}</div>
        <button class="btn icon" id="logoutBtn" title="${user.local ? "Muat ulang" : "Keluar"}" aria-label="Keluar">${icon("logout", 18)}</button></div>
    </header>
    <div class="alarm-banner" id="banner" hidden></div>
    <main class="content" id="contentSlot"></main>
    <footer class="footer">APB Command Center · Node.js · WebSocket · Firebase Dual-Line · Anti-Collision ID</footer>
  </div>`;
  // Pindahkan konten halaman ke dalam kerangka
  $("#contentSlot", shell).append(...content.childNodes);
  content.remove();
  body.prepend(...shell.children);
  particles($("#sidebar"), { density: 7000, max: 70 }); // latar partikel di sidebar
  // Latar partikel PENUH di seluruh halaman (di belakang kartu). Dibuat sekali; tetap jalan saat pindah halaman.
  const bg = document.createElement("div");
  bg.className = "bg-particles";
  body.prepend(bg);
  particles(bg, { color: "29,78,216", density: 11000, max: 110, link: 140, pointer: window });

  const sb = $("#sidebar"), sc = $("#scrim");
  const toggle = (open) => { sb.classList.toggle("open", open); sc.hidden = !open; };
  $("#menuBtn").onclick = () => toggle(!sb.classList.contains("open"));
  sc.onclick = () => toggle(false);
  $("#logoutBtn").onclick = async () => { if (user.local) return location.reload(); await signOutAll(); location.replace("/admin-login.html"); };

  setInterval(() => { $("#chipClock").innerHTML = icon("clock", 14) + " " + new Date().toLocaleTimeString("id-ID", { hour12: false }); }, 1000);
  body.classList.add("ready");

  // ---- WebSocket real-time, Heartbeat Ping 15 Detik & polling status sistem ----
  let wsConnected = false;
  let wsSock = null;
  let wsPingTimer = null;
  let wsPongDeadline = null;
  let lastWsRttMs = null;

  async function refreshSystem() {
    let s;
    try { s = await api.system(); } catch (e) {
      $("#chipNet").className = "chip bad"; $("#chipNet").innerHTML = icon("alert", 14) + " Server tidak terjangkau"; return;
    }
    const modeKey = LINE_MODE_META[s.lineMode] ? s.lineMode : "dual";
    const mInfo = LINE_MODE_META[modeKey];
    const modeChip = $("#chipLineMode");
    modeChip.className = "chip clickable " + (modeKey === "dual" ? "ok" : "info");
    modeChip.innerHTML = icon(mInfo.ico, 14) + " " + esc(mInfo.short);

    const syncInfo = s.sync || {};
    const pending = syncInfo.pendingOutbox || 0;
    const syncChip = $("#chipSync");
    if (syncChip) {
      if (syncInfo.autoSync === false) {
        syncChip.className = "chip clickable hide-m";
        syncChip.innerHTML = icon("refresh", 14) + " AutoSync: Off";
      } else if (syncInfo.syncState === "syncing") {
        syncChip.className = "chip clickable hide-m info";
        syncChip.innerHTML = icon("refresh", 14) + " Menyinkronkan…";
      } else if (pending > 0) {
        syncChip.className = "chip clickable hide-m info";
        syncChip.innerHTML = icon("cloud", 14) + ` Antrean Offline (${pending})`;
      } else if (s.online) {
        syncChip.className = "chip clickable hide-m ok";
        syncChip.innerHTML = icon("cloud", 14) + " Cloud Tersinkron";
      } else {
        syncChip.className = "chip clickable hide-m info";
        syncChip.innerHTML = icon("router", 14) + " AutoSync Siaga (Lokal)";
      }
    }

    const net = $("#chipNet");
    if (s.online) {
      net.className = "chip hide-m ok";
      net.innerHTML = icon("wifi", 14) + " Internet Online";
    } else if (modeKey === "firebase") {
      net.className = "chip hide-m bad";
      net.innerHTML = icon("wifioff", 14) + " Butuh Internet (Firebase)";
    } else {
      net.className = "chip hide-m info";
      net.innerHTML = icon("router", 14) + " Mode LAN (Tanpa Internet)";
    }

    const wsClients = s.wsClients ?? 0;
    const wsActive = s.websocketEnabled !== false;
    const rttTxt = lastWsRttMs != null ? ` · ${lastWsRttMs}ms` : "";
    $("#chipWs").className = "chip hide-m " + (wsActive && (wsConnected || wsClients > 0) ? "ok" : "");
    $("#chipWs").innerHTML = icon("cpu", 14) + (wsActive
      ? (wsConnected ? ` WS Lokal · ${Math.max(wsClients, 1)} klien · Ping 15s${rttTxt}` : " WS Lokal · Menyambung…")
      : " WS · Nonaktif");
    $("#sideMode").innerHTML = `<span class="chip ${modeKey === "dual" ? "ok" : "info"}">${esc(mInfo.short)}</span>`;

    const banner = $("#banner");
    if (s.alarms.length) {
      const a = s.alarms.slice().sort((x, y) => String(y.eventId || y.id).localeCompare(String(x.eventId || x.id)))[0];
      const code = a.eventId || a.id;
      banner.hidden = false;
      banner.innerHTML = `${icon("siren", 26)}<div class="txt"><b>ALARM ${esc(a.priority.toUpperCase())}</b> · ${esc(a.perumahanNama)} · Rumah ${esc(a.houseNumber)} <code style="background:rgba(0,0,0,.22);padding:2px 6px;border-radius:4px;font-size:11px">${esc(code)}</code>
        <div class="small">${esc(a.message)} — ${esc(a.time)} · Jalur: ${esc(a.via || a.source || "Dual-Line")}${s.alarms.length > 1 ? ` (+${s.alarms.length - 1} lainnya)` : ""}</div></div>
        <button class="btn sm on-dark" id="bannerFinish">${icon("check", 15)} Selesai</button>`;
      $("#bannerFinish").onclick = async () => {
        if (!(await confirmBox("Pastikan situasi sudah <b>AMAN</b>. Matikan alarm &amp; strobo di Pos?", { okText: "Sudah Aman" }))) return;
        const actionId = generateEventId("FIN");
        try {
          if (wsSock && wsSock.readyState === WebSocket.OPEN) {
            wsSock.send(JSON.stringify({ type: "finish", actionId, key: a.key, by: name + " (Dashboard)" }));
          }
          await api.finishAlarm(a.key, actionId);
          toast("Alarm dimatikan. Sistem kembali siaga.", "ok");
        } catch (e) { toast(e.message, "err"); }
      };
      if (s.alarms.length > lastAlarmCount) beepForEvent(code);
    } else banner.hidden = true;
    lastAlarmCount = s.alarms.length;
    sessionStorage.setItem('apb_alarms', String(lastAlarmCount));
    lastSystem = s;
    window.dispatchEvent(new CustomEvent("apb:system", { detail: s }));
  }

  function connectDashboardWs() {
    try {
      const base = new URL(API_BASE);
      const wsProto = base.protocol === "https:" ? "wss:" : "ws:";
      wsSock = new WebSocket(`${wsProto}//${base.host}/ws`);
      wsSock.onopen = () => {
        wsConnected = true;
        wsSock.send(JSON.stringify({ type: "hello", role: "dashboard", id: "web-dashboard" }));
        clearInterval(wsPingTimer);
        wsPingTimer = setInterval(() => {
          if (!wsSock || wsSock.readyState !== WebSocket.OPEN) return;
          const sentAt = Date.now();
          wsSock.send(JSON.stringify({ type: "ping", ts: sentAt }));
          clearTimeout(wsPongDeadline);
          wsPongDeadline = setTimeout(() => {
            // Jika server tidak merespons ping dalam 15 detik, paksa sambung ulang
            try { wsSock.close(); } catch (e) {}
          }, 15000);
        }, 15000);
        refreshSystem();
      };
      wsSock.onmessage = (ev) => {
        clearTimeout(wsPongDeadline);
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === "ping") {
            wsSock.send(JSON.stringify({ type: "pong", ts: msg.ts, seq: msg.seq }));
            return;
          }
          if (msg.type === "pong") {
            if (msg.ts) lastWsRttMs = Math.max(1, Date.now() - Number(msg.ts));
            return;
          }
          if (msg.type === "heartbeat") {
            if (lastSystem) {
              lastSystem = { ...lastSystem, wsClients: msg.wsClients ?? lastSystem.wsClients, heartbeat: msg };
              window.dispatchEvent(new CustomEvent("apb:system", { detail: lastSystem }));
            }
            return;
          }
          if (msg.type === "alarm") {
            if (msg.state === "ON") beepForEvent(msg.eventId);
            refreshSystem();
            window.dispatchEvent(new CustomEvent("apb:ws-alarm", { detail: msg }));
          } else if (msg.type === "line_mode" || msg.type === "server_settings") {
            refreshSystem();
            window.dispatchEvent(new CustomEvent("apb:line-mode", { detail: msg }));
          } else if (msg.type === "dashboard_sync" || msg.type === "clients_update" || msg.type === "mode_update") {
            refreshSystem();
            window.dispatchEvent(new CustomEvent("apb:ws-alarm", { detail: msg }));
          }
        } catch (e) {}
      };
      wsSock.onclose = () => {
        wsConnected = false;
        clearInterval(wsPingTimer);
        clearTimeout(wsPongDeadline);
        setTimeout(connectDashboardWs, 2000);
      };
      wsSock.onerror = () => { try { wsSock.close(); } catch (e) {} };
    } catch (e) {
      setTimeout(connectDashboardWs, 4000);
    }
  }

  $("#chipSync").onclick = async () => {
    toast("Menjalankan sinkronisasi Lokal ↔ Firebase Cloud…");
    try {
      const r = await api.syncNow();
      await refreshSystem();
      const pend = (r && r.sync && r.sync.pendingOutbox) || 0;
      toast(pend > 0 ? `Offline: ${pend} item tersimpan di antrean lokal & otomatis dikirim saat online.` : "Sinkronisasi Lokal ↔ Firebase Cloud selesai!", "ok");
    } catch (e) {
      toast(e.message, "err");
    }
  };

  $("#chipLineMode").onclick = () => {
    const cur = (lastSystem && lastSystem.lineMode) || "dual";
    const curAuto = !(lastSystem && lastSystem.sync && lastSystem.sync.autoSync === false);
    modal({
      title: "Pengaturan Server & AutoSync (Lokal ↔ Firebase Cloud)",
      okText: "Simpan ke Lokal & Firebase",
      body: `<p class="muted small" style="margin-bottom:14px">Pengaturan ini berlaku identik di <b>Server Node.js Lokal</b> maupun di <b>Firebase Cloud (<code>server_settings/config</code>)</b>:</p>
        <div class="field" style="gap:10px">
          ${Object.entries(LINE_MODE_META).map(([k, v]) => `
            <label style="display:flex;gap:10px;align-items:flex-start;padding:12px;border:1.5px solid ${cur === k ? "var(--blue)" : "var(--line)"};border-radius:10px;background:${cur === k ? "#f3f7ff" : "#fafbfd"};cursor:pointer">
              <input type="radio" name="pickLineMode" value="${k}" ${cur === k ? "checked" : ""} style="width:auto;margin-top:3px">
              <div><b style="display:block;color:var(--navy)">${esc(v.label)}</b><span class="muted small">${esc(v.desc)}</span></div>
            </label>
          `).join("")}
        </div>
        <label style="display:flex;gap:10px;align-items:center;padding:12px;border:1px solid var(--line);border-radius:10px;background:#f7faff;cursor:pointer;margin-top:8px">
          <input type="checkbox" id="pickAutoSync" ${curAuto ? "checked" : ""} style="width:auto">
          <div><b style="display:block;color:var(--navy)">Auto-Sync 3-Arah (Offline ↔ Online ↔ Cloud)</b>
            <span class="muted small">Simpan semua perubahan saat offline ke antrean lokal &amp; sinkronkan otomatis ke Firebase begitu online.</span></div>
        </label>`,
      onOk: async () => {
        const picked = document.querySelector('input[name="pickLineMode"]:checked')?.value;
        const autoSync = Boolean($("#pickAutoSync")?.checked);
        if (!picked) return false;
        try {
          await api.setServerSettings({ lineMode: picked, autoSync });
          toast("Pengaturan tersimpan di Server Lokal & disinkronkan ke Firebase!", "ok");
          await refreshSystem();
        } catch (e) {
          toast(e.message, "err");
          return false;
        }
      },
    });
  };

  connectDashboardWs();
  poll(refreshSystem, 5000, { persistent: true });

  initSoftNav();
  booted = { user };
  return booted;
}

// ---------------------------------------------------------------------
//  Navigasi tanpa reload
// ---------------------------------------------------------------------
const APP_PAGE = /^\/(index\.html)?$|^\/pages\/[\w-]+\.html$/; // halaman yang memakai kerangka ini
const isAppUrl = (u) => u.origin === location.origin && APP_PAGE.test(u.pathname);
let navSeq = 0, pageScript = null, here = location.pathname + location.search;

function initSoftNav() {
  document.addEventListener("click", (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest && e.target.closest("a[href]");
    if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
    const u = new URL(a.href, location.href);
    if (!isAppUrl(u)) return;
    if (u.pathname + u.search === here && u.hash) return; // loncat ke #anchor di halaman yang sama
    e.preventDefault();
    navigate(u.href);
  });
  addEventListener("popstate", () => { if (location.pathname + location.search !== here) navigate(location.href, false); });
}

async function navigate(href, push = true) {
  const seq = ++navSeq;
  let doc;
  try {
    const res = await fetch(href, { credentials: "same-origin", headers: { Accept: "text/html" } });
    if (!res.ok || !(res.headers.get("content-type") || "").includes("text/html") || !isAppUrl(new URL(res.url))) throw new Error("fallback");
    doc = new DOMParser().parseFromString(await res.text(), "text/html");
  } catch (e) { return location.assign(href); }
  if (seq !== navSeq) return; // ada klik yang lebih baru
  const main = doc.getElementById("content");
  const script = [...doc.querySelectorAll("script[type=module]")].find((x) => !x.src);
  if (!main || !script) return location.assign(href); // bukan halaman berkerangka: muat penuh seperti biasa

  endPage();                                                      // hentikan polling/listener halaman lama
  $$(".modal-bg").forEach((m) => m.remove());
  if (pageScript) { pageScript.remove(); pageScript = null; }
  if (push && href !== location.href) history.pushState(null, "", href);
  here = location.pathname + location.search;

  const d = doc.body.dataset, body = document.body;
  document.title = doc.title;
  ["page", "title", "sub"].forEach((k) => { body.dataset[k] = d[k] || ""; });
  $(".topbar .ttl h1").textContent = d.title || "";
  $(".topbar .ttl .sub").textContent = d.sub || "";
  $$(".nav a").forEach((a, i) => { const n = NAV.filter((x) => !x.group)[i]; a.classList.toggle("active", n && n.id === d.page); });
  $("#sidebar").classList.remove("open"); $("#scrim").hidden = true;

  $("#contentSlot").replaceChildren(...main.childNodes);
  window.scrollTo(0, 0);

  pageScript = document.createElement("script"); // jalankan skrip halaman baru
  pageScript.type = "module";
  pageScript.textContent = script.textContent;
  document.body.append(pageScript);
}
