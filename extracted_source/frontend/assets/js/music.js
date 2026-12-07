// =====================================================================
//  music.js - pencarian lagu & panel koneksi Spotify, dipakai bersama oleh dashboard
//  USER (user.html) dan dashboard ADMIN (pages/musik.html).
//  - Pencarian lewat backend (/api/user/music/search).
//  - Pemutaran dikelola oleh player-dock.js (singleton) sehingga lagu TIDAK berhenti
//    saat pengguna pindah halaman:
//      (a) embed resmi Spotify (cuplikan 30 dtk bila belum login Spotify), atau
//      (b) bila clientId diberikan & halaman HTTPS: lagu PENUH lewat Web Playback SDK
//          (login Spotify Premium, lihat spotify-player.js).
//  - Opsi { inline: true } menaruh pemutar di dalam kartu (dashboard user, satu halaman);
//    bawaannya pemutar melayang di pojok kanan bawah dan ikut ke semua halaman.
// =====================================================================
import { api, onPageLeave } from "./api.js";
import { icon, esc, $, $$, emptyState } from "./ui.js";
import * as sp from "./spotify-player.js";
import * as dock from "./player-dock.js";

const dur = (ms) => { const s = Math.round(ms / 1000); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };

export function mountMusic(root, { clientId = "", inline = false } = {}) {
  const sdkAvailable = Boolean(clientId) && sp.canUseSdk();
  root.innerHTML = `
    ${sdkAvailable ? `<div data-m="sdk" style="margin-bottom:14px"></div>` : ""}
    <div style="display:flex;gap:10px;flex-wrap:wrap">
      <div class="search" style="flex:1;min-width:220px"><span data-m="ico"></span><input data-m="q" type="search" maxlength="100" placeholder="Cari judul lagu atau artis…" autocomplete="off"></div>
      <button class="btn primary" data-m="btn">Cari</button>
    </div>
    <div data-m="msg"></div>
    ${inline ? `<div data-m="player" style="margin-top:14px"></div>` : ""}
    <div data-m="res" style="margin-top:14px"></div>
    <div class="muted small" style="margin:12px 0 0;line-height:1.55" data-m="tip">
      Tanda <b>Preview</b> di pemutar berarti lagu hanya diputar 30 detik. Untuk memutar <b>penuh</b>, login Spotify di browser yang sama
      (<a href="https://accounts.spotify.com/login" target="_blank" rel="noopener noreferrer">accounts.spotify.com</a>), lalu muat ulang halaman ini.
      Jika masih Preview, izinkan cookie pihak ketiga untuk <code>[*.]spotify.com</code> di pengaturan browser.
      ${inline ? "" : "<br>Pemutar ada di pojok kanan bawah dan <b>tetap berjalan saat Anda pindah halaman</b>."}
    </div>`;
  const el = (n) => $(`[data-m="${n}"]`, root);
  el("ico").innerHTML = icon("search", 16);
  const say = (text) => { el("msg").innerHTML = text ? `<div class="err-box" style="margin-top:12px">${esc(text)}</div>` : ""; };

  dock.mount(inline ? el("player") : null);

  const mark = () => { const cur = dock.getCurrent(); $$("[data-track]", root).forEach((r) => r.style.background = r.dataset.track === cur ? "var(--blue-soft)" : ""); };

  // ---------- panel koneksi Spotify (SDK) ----------
  function sdkUi() {
    const box = el("sdk"); if (!box) return;
    const st = dock.getStatus();
    const wrap = (inner) => `<div style="padding:14px;border-radius:12px;background:#f4f7fb;border:1px solid #e3eaf4">${inner}</div>`;
    if (st.mode === "off") {
      box.innerHTML = wrap(`<div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">
        <div style="flex:1;min-width:220px"><b>Putar lagu penuh di website</b>
          <div class="muted small">Hubungkan akun Spotify <b>Premium</b> Anda. Lagu diputar langsung di browser ini.</div></div>
        <button class="btn primary" data-m="connect">${icon("music", 15)} Hubungkan Spotify</button></div>
        <div class="muted small" style="margin-top:8px">Redirect URI untuk Spotify Dashboard: <code>${esc(sp.redirectUri())}</code></div>`);
      el("connect").onclick = async () => { try { await sp.startLogin(clientId); } catch (e) { say(e.message); } };
      el("tip").hidden = false;
    } else if (st.mode === "loading") {
      box.innerHTML = wrap(`<span class="muted small">Menghubungkan pemutar Spotify…</span>`);
    } else if (st.mode === "error") {
      box.innerHTML = wrap(`<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><div style="flex:1;min-width:200px" class="small">${esc(st.error)}</div>
        <button class="btn sm" data-m="retry">Coba lagi</button><button class="btn sm" data-m="drop">Putuskan</button></div>`);
      el("retry").onclick = () => dock.init(clientId); el("drop").onclick = dock.drop;
    } else {
      box.innerHTML = wrap(`<div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">
        <div style="flex:1;min-width:200px"><b>Spotify terhubung</b>
          <div class="muted small">Pilih lagu lalu tekan Putar. Pemutar ada di pojok kanan bawah dan tetap berjalan saat pindah halaman.</div></div>
        <button class="btn sm" data-m="drop">Putuskan</button></div>`);
      el("drop").onclick = dock.drop;
      el("tip").hidden = true;
    }
  }

  // Ikuti perubahan status pemutar; berhenti mengikuti saat halaman ditinggalkan
  onPageLeave(dock.subscribe((e) => {
    if (e.type === "status") sdkUi();
    else if (e.type === "track") mark();
    else if (e.type === "error") say(e.message);
  }));

  async function play(id) {
    say("");
    const err = await dock.play(id);
    if (err) say(err);
    mark();
  }

  async function search() {
    const q = el("q").value.trim();
    if (!q) return;
    el("btn").disabled = true; el("res").innerHTML = '<div class="muted small">Mencari…</div>';
    try {
      const { items } = await api.userMusicSearch(q);
      el("res").innerHTML = items.length ? items.map((t) => `<div data-track="${esc(t.id)}" style="display:flex;align-items:center;gap:12px;padding:8px;border-radius:10px;cursor:pointer">
        ${t.image ? `<img src="${esc(t.image)}" alt="" width="44" height="44" loading="lazy" style="border-radius:6px;object-fit:cover">` : `<div style="width:44px;height:44px;border-radius:6px;background:#eef2f7"></div>`}
        <div style="flex:1;min-width:0"><b style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(t.name)}</b>
          <span class="muted small" style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(t.artists)}${t.album ? " · " + esc(t.album) : ""}</span></div>
        <span class="muted small">${t.durationMs ? dur(t.durationMs) : ""}</span>
        <button class="btn sm primary" data-play="${esc(t.id)}" aria-label="Putar ${esc(t.name)}">${icon("play", 14)} Putar</button>
        <a class="btn sm icon" href="https://open.spotify.com/track/${esc(t.id)}" target="_blank" rel="noopener noreferrer" title="Buka di Spotify" aria-label="Buka di Spotify">${icon("ext", 14)}</a></div>`).join("")
        : emptyState("Lagu tidak ditemukan.", "music");
      $$("[data-play]", root).forEach((b) => b.onclick = (e) => { e.stopPropagation(); play(b.dataset.play); });
      $$("[data-track]", root).forEach((r) => r.onclick = () => play(r.dataset.track));
      mark();
    } catch (e) { el("res").innerHTML = `<div class="err-box">${esc(e.message)}</div>`; }
    finally { el("btn").disabled = false; }
  }

  el("btn").onclick = search;
  el("q").addEventListener("keydown", (e) => { if (e.key === "Enter") search(); });

  if (sdkAvailable) {
    if (dock.getStatus().mode === "off" && sp.isConnected()) dock.init(clientId); // memicu sdkUi lewat event status
    sdkUi();
  }
  // Setelah muat ulang penuh: kembalikan lagu terakhir (cuplikan) bila SDK tidak dipakai
  if (!(sdkAvailable && sp.isConnected())) dock.restore();
  mark();
}
