// =====================================================================
//  player-dock.js - pemutar musik yang TETAP HIDUP saat pindah halaman.
//  Modul ini bersifat singleton: dimuat sekali, dan state-nya (perangkat Spotify
//  Web Playback SDK, iframe embed, lagu yang sedang diputar) disimpan di sini,
//  bukan di dalam halaman. Elemen pemutarnya (#apbDock) menempel di <body>,
//  di luar area konten, sehingga tidak ikut dibuang saat konten halaman diganti
//  oleh navigasi tanpa reload (lihat layout.js).
//
//  Dipakai oleh music.js:  mount() -> init() -> play() / drop() / subscribe()
// =====================================================================
import * as sp from "./spotify-player.js";
import { icon, esc } from "./ui.js";

const ID_RE = /^[A-Za-z0-9]{22}$/;
const KEY = "apb_music_last";

let host = null;                       // elemen #apbDock
let clientId = "";
let sdk = null;                        // { player, deviceId } bila SDK aktif
let status = { mode: "off", error: "" }; // off | loading | ready | error
let current = "";                      // id lagu terakhir yang diputar / dipilih
let embedId = "";                      // id lagu yang sedang tampil di iframe embed
let last = { state: null, at: 0 };
let ticker = 0;
const subs = new Set();

const emit = (evt) => subs.forEach((fn) => { try { fn(evt); } catch (e) { console.error(e); } });
const q = (n) => host && host.querySelector(`[data-d="${n}"]`);

export const subscribe = (fn) => { subs.add(fn); return () => subs.delete(fn); };
export const getStatus = () => ({ ...status });
export const getCurrent = () => current;
export const isActive = () => Boolean(sdk) || Boolean(embedId);

function setStatus(mode, error = "") { status = { mode, error }; emit({ type: "status", ...status }); }

// ---------------------------------------------------------------- DOM ----
function build() {
  host = document.createElement("div");
  host.id = "apbDock";
  host.className = "dock";
  host.hidden = true;
  host.innerHTML = `
    <button class="dock-x" data-d="close" type="button" title="Tutup pemutar" aria-label="Tutup pemutar">${icon("x", 14)}</button>
    <div data-d="sdk" class="dock-sdk" hidden>
      <div class="dock-cover" data-d="cover"></div>
      <div class="dock-meta">
        <b data-d="np">Memuat…</b>
        <span class="muted small" data-d="npa"></span>
        <div class="dock-bar"><div data-d="bar"></div></div>
      </div>
      <button class="btn sm primary" data-d="toggle" type="button" style="min-width:76px">${icon("play", 14)} Putar</button>
      <input data-d="vol" type="range" min="0" max="100" value="70" aria-label="Volume">
    </div>
    <div data-d="embed" class="dock-embed" hidden></div>`;
  q("close").onclick = close;
  q("toggle").onclick = () => sdk && sdk.player.togglePlay();
  q("vol").oninput = (e) => sdk && sdk.player.setVolume(Number(e.target.value) / 100);
}

// Pasang elemen pemutar. parent = null -> melayang di pojok kanan bawah (tetap ada di semua halaman).
// parent = elemen -> tampil inline di dalam elemen itu (dipakai dashboard user yang hanya satu halaman).
export function mount(parent = null) {
  if (!host) build();
  if (parent) { host.classList.add("inline"); parent.append(host); }
  else if (host.parentElement !== document.body) { host.classList.remove("inline"); document.body.append(host); }
  refresh();
}

function refresh() {
  if (!host) return;
  const showSdk = Boolean(sdk) && Boolean(last.state && last.state.track_window && last.state.track_window.current_track);
  const showEmbed = Boolean(embedId);
  q("sdk").hidden = !showSdk;
  q("embed").hidden = !showEmbed;
  host.hidden = !(showSdk || showEmbed);
  document.body.classList.toggle("has-dock", !host.hidden && !host.classList.contains("inline"));
}

// ------------------------------------------------------------- embed ----
function playEmbed(id) {
  current = id;
  try { sessionStorage.setItem(KEY, id); } catch (e) { /* abaikan */ }
  if (!host) build();
  if (sdk) { try { sdk.player.pause(); } catch (e) { /* abaikan */ } }
  if (embedId !== id) { // lagu sama & iframe sudah ada -> jangan dimuat ulang (menghindari lagu terputus)
    embedId = id;
    q("embed").innerHTML = `<iframe title="Pemutar Spotify" style="border-radius:12px;border:0;width:100%" height="152"
      allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
      src="https://open.spotify.com/embed/track/${esc(id)}?utm_source=generator&theme=0"></iframe>`;
  }
  refresh();
  emit({ type: "track", id });
}

// Kembalikan lagu terakhir (mode cuplikan) setelah halaman dimuat ulang penuh
export function restore() {
  if (isActive()) return;
  let saved = ""; try { saved = sessionStorage.getItem(KEY) || ""; } catch (e) { /* abaikan */ }
  if (ID_RE.test(saved)) playEmbed(saved);
}

function close() {
  if (sdk) { try { sdk.player.pause(); } catch (e) { /* abaikan */ } }
  embedId = ""; if (q("embed")) q("embed").innerHTML = "";
  last = { state: null, at: 0 };
  try { sessionStorage.removeItem(KEY); } catch (e) { /* abaikan */ }
  refresh();
}

// --------------------------------------------------------------- SDK ----
function onState(s) {
  last = { state: s, at: Date.now() };
  if (!s) return;
  const t = s.track_window && s.track_window.current_track;
  if (t) {
    q("np").textContent = t.name;
    q("npa").textContent = (t.artists || []).map((a) => a.name).join(", ");
    const img = t.album && t.album.images && t.album.images[0] && t.album.images[0].url;
    q("cover").innerHTML = /^https:\/\//.test(img || "") ? `<img src="${esc(img)}" alt="" width="56" height="56" style="object-fit:cover">` : "";
    if (ID_RE.test(String(t.id)) && current !== t.id) { current = t.id; emit({ type: "track", id: current }); }
  }
  q("toggle").innerHTML = s.paused ? `${icon("play", 14)} Putar` : "Jeda";
  refresh();
}

function tick() {
  const bar = q("bar"), s = last.state;
  if (!bar || !s || !s.duration) return;
  const pos = s.position + (s.paused ? 0 : Date.now() - last.at);
  bar.style.width = Math.min(100, (pos / s.duration) * 100) + "%";
}

// Hubungkan pemutar SDK (aman dipanggil berulang: tidak membuat perangkat ganda)
export async function init(cid) {
  if (sdk || status.mode === "loading") return;
  clientId = cid;
  if (!host) build();
  setStatus("loading");
  try {
    sdk = await sp.createPlayer(clientId, { onState, onError: (e) => emit({ type: "error", message: e.message }) });
    clearInterval(ticker); ticker = setInterval(tick, 500);
    setStatus("ready");
  } catch (e) {
    sdk = null;
    setStatus("error", e.message);
  }
}

export function drop() {
  try { sdk && sdk.player.disconnect(); } catch (e) { /* abaikan */ }
  sdk = null; last = { state: null, at: 0 }; clearInterval(ticker); sp.forget();
  setStatus("off");
  refresh();
}

// Putar lagu. Mengembalikan string pesan bila SDK gagal dan jatuh ke pemutar cuplikan, selain itu "".
export async function play(id) {
  if (!ID_RE.test(id)) return "";
  if (!host) build();
  if (sdk) {
    try {
      if (embedId) { embedId = ""; q("embed").innerHTML = ""; }
      await sdk.player.activateElement(); // wajib dari klik pengguna agar audio diizinkan
      await sp.playTrack(clientId, sdk.deviceId, id);
      current = id; emit({ type: "track", id }); refresh();
      return "";
    } catch (e) { playEmbed(id); return e.message + " Memakai pemutar cuplikan."; }
  }
  playEmbed(id);
  return "";
}
