// =====================================================================
//  ui.js - ikon, escape HTML, toast, modal, pagination, grafik SVG
// =====================================================================
const P = {
  shield: '<path d="M12 3l8 3v6c0 5-3.500 8-8 9-4.500-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
  home: '<path d="M3 11l9-8 9 8M5 10v10h14V10M10 20v-6h4v6"/>',
  users: '<circle cx="9" cy="8" r="3.200"/><path d="M3 20c0-3.300 2.700-6 6-6s6 2.700 6 6"/><circle cx="17" cy="9" r="2.500"/><path d="M16.500 14.200c2.600.3 4.500 2.400 4.500 5"/>',
  chart: '<path d="M4 20V4M4 20h16M8 16v-5M12 16V8M16 16v-8"/>',
  bell: '<path d="M6 16v-5a6 6 0 1112 0v5l2 2H4zM10 20a2 2 0 004 0"/>',
  wifi: '<path d="M2 9a15 15 0 0120 0M5 12.500a10 10 0 0114 0M8.500 16a5 5 0 017 0M12 19.500h.01"/>',
  wifioff: '<path d="M5 12.500a10 10 0 015-2.700M8.500 16a5 5 0 017 0M12 19.500h.01M2 9a15 15 0 015-3M3 3l18 18M19 12.500a10 10 0 00-2.500-1.800"/>',
  server: '<rect x="3" y="4" width="18" height="6" rx="1.500"/><rect x="3" y="14" width="18" height="6" rx="1.500"/><path d="M7 7h.01M7 17h.01"/>',
  cpu: '<rect x="7" y="7" width="10" height="10" rx="1"/><path d="M9 3v4M15 3v4M9 17v4M15 17v4M3 9h4M3 15h4M17 9h4M17 15h4"/>',
  book: '<path d="M4 5a2 2 0 012-2h13v16H6a2 2 0 00-2 2zM4 19V5M8 7h7"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16zM13.500 6.500l4 4"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4-4"/>',
  check: '<path d="M5 12l5 5 9-10"/>',
  map: '<path d="M12 21s7-6.200 7-11a7 7 0 10-14 0c0 4.800 7 11 7 11z"/><circle cx="12" cy="10" r="2.500"/>',
  logout: '<path d="M9 4H5v16h4M16 8l4 4-4 4M20 12H9"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  alert: '<path d="M12 3l10 18H2zM12 10v5M12 18h.01"/>',
  activity: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  router: '<rect x="3" y="14" width="18" height="6" rx="2"/><path d="M7 17h.01M11 17h.01M12 14V9M8.500 7a5 5 0 017 0"/>',
  cloud: '<path d="M7 18a4 4 0 010-8 5.500 5.500 0 0110.500 1.500A3.300 3.300 0 0117 18z"/>',
  phone: '<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  left: '<path d="M15 6l-6 6 6 6"/>',
  right: '<path d="M9 6l6 6-6 6"/>',
  ext: '<path d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6"/>',
  refresh: '<path d="M20 11a8 8 0 10-2.300 5.700M20 4v7h-7"/>',
  flame: '<path d="M12 3c1 4 5 5 5 10a5 5 0 01-10 0c0-2 1-3 2-4 0 2 1 3 2 3 0-3-1-5 1-9z"/>',
  door: '<path d="M5 21V4h10v17M3 21h18M12 12h.01"/>',
  siren: '<path d="M7 18v-5a5 5 0 0110 0v5M5 18h14v3H5zM12 3v2M4 7l1.500 1M20 7l-1.500 1"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 018 0v3"/>',
  music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  play: '<path d="M7 4l13 8-13 8z"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
};
export const icon = (n, s = 18) =>
  `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[n] || ""}</svg>`;

export const esc = (v) =>
  String(v == null ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];

export const badge = (v) => `<span class="badge ${esc(v)}">${esc(v)}</span>`;
export const fmtTime = (t) => { const s = String(t || "-"); return s.startsWith("ms:") ? "(waktu perangkat) " + s.slice(3) : s; };
export const fmtUptime = (sec) => { const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60); return (d ? d + " h " : "") + h + " j " + m + " m"; };
export const emptyState = (txt, ic = "list") => `<div class="empty">${icon(ic, 34)}<div>${esc(txt)}</div></div>`;

// ---------- Toast ----------
export function toast(msg, type = "") {
  let box = $(".toasts");
  if (!box) { box = document.createElement("div"); box.className = "toasts"; document.body.append(box); }
  const t = document.createElement("div");
  t.className = "toast " + type;
  t.textContent = msg;
  box.append(t);
  setTimeout(() => t.remove(), 3800);
}

// ---------- Modal ----------
export function modal({ title, body, okText = "Simpan", cancelText = "Batal", danger = false, hideCancel = false, onOk, onClose }) {
  const bg = document.createElement("div");
  bg.className = "modal-bg";
  bg.innerHTML = `<div class="modal" role="dialog" aria-modal="true">
    <div class="modal-h"><h3>${esc(title)}</h3><button class="btn icon" data-x aria-label="Tutup">${icon("x")}</button></div>
    <div class="modal-b">${body}</div>
    <div class="modal-f">${hideCancel ? "" : `<button class="btn" data-x>${esc(cancelText)}</button>`}<button class="btn ${danger ? "solid-danger" : "primary"}" data-ok>${esc(okText)}</button></div></div>`;
  document.body.append(bg);
  const close = () => { if (bg.isConnected) { bg.remove(); onClose?.(); } };
  bg.addEventListener("mousedown", (e) => e.target === bg && close());
  $$("[data-x]", bg).forEach((b) => b.addEventListener("click", close));
  const ok = $("[data-ok]", bg);
  ok.addEventListener("click", async () => {
    ok.disabled = true;
    try { if ((await onOk?.(bg)) !== false) close(); } finally { ok.disabled = false; }
  });
  setTimeout(() => $("input,select,textarea", bg)?.focus(), 30);
  return { el: bg, close };
}
export const confirmBox = (message, opts = {}) =>
  new Promise((resolve) => {
    let done = false;
    modal({ title: opts.title || "Konfirmasi", body: `<p>${message}</p>`, okText: opts.okText || "Ya, lanjutkan", danger: opts.danger,
      onOk: () => { done = true; }, onClose: () => resolve(done) });
  });

// ---------- Pagination ----------
export function pager(el, { page, pages, total, limit }, onPage) {
  const from = total ? (page - 1) * limit + 1 : 0, to = Math.min(page * limit, total);
  const nums = [];
  for (let i = Math.max(1, page - 2); i <= Math.min(pages, page + 2); i++) nums.push(i);
  el.innerHTML = `<span class="muted small">Menampilkan ${from}-${to} dari ${total}</span><span class="sp"></span>
    <button class="btn sm" data-p="${page - 1}" ${page <= 1 ? "disabled" : ""}>${icon("left", 15)}</button>
    ${nums.map((n) => `<button class="btn sm ${n === page ? "active" : ""}" data-p="${n}">${n}</button>`).join("")}
    <button class="btn sm" data-p="${page + 1}" ${page >= pages ? "disabled" : ""}>${icon("right", 15)}</button>`;
  $$("[data-p]", el).forEach((b) => b.addEventListener("click", () => onPage(Number(b.dataset.p))));
}

// ---------- Grafik SVG (tanpa library) ----------
export function donut(el, data, centerLabel = "Total") {
  const total = data.reduce((a, d) => a + d.value, 0);
  const R = 56, C = 2 * Math.PI * R;
  let off = 0;
  const arcs = total
    ? data.map((d) => { const len = (d.value / total) * C; const s = `<circle r="${R}" cx="80" cy="80" fill="none" stroke="${d.color}" stroke-width="22" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-off}" transform="rotate(-90 80 80)"/>`; off += len; return s; }).join("")
    : `<circle r="${R}" cx="80" cy="80" fill="none" stroke="#e5eaf1" stroke-width="22"/>`;
  el.innerHTML = `<div class="donut-wrap"><svg width="160" height="160" viewBox="0 0 160 160">${arcs}
    <text x="80" y="78" text-anchor="middle" font-size="26" font-weight="700" fill="#0b2545">${total}</text>
    <text x="80" y="98" text-anchor="middle" font-size="11" fill="#64748b">${esc(centerLabel)}</text></svg>
    <div class="legend">${data.map((d) => `<div><i style="background:${d.color}"></i>${esc(d.label)}<b>${d.value}</b></div>`).join("")}</div></div>`;
}
export function stackedBars(el, rows, segs) {
  const max = Math.max(1, ...rows.map((r) => r.total));
  el.innerHTML = rows.length
    ? rows.map((r) => `<div class="bar-row"><div class="nm" title="${esc(r.name)}">${esc(r.name)}</div>
        <div class="bar">${segs.map((s) => `<span style="width:${((r[s.key] || 0) / max) * 100}%;background:${s.color}" title="${esc(s.label)}: ${r[s.key] || 0}"></span>`).join("")}</div>
        <div class="right"><b>${r.total}</b></div></div>`).join("") +
      `<div class="legend" style="display:flex;gap:18px;margin-top:10px">${segs.map((s) => `<span><i style="background:${s.color}"></i>${esc(s.label)}</span>`).join("")}</div>`
    : emptyState("Belum ada data.", "chart");
}
export const COLORS = { darurat: "#c62828", penting: "#d97706", biasa: "#15803d", selesai: "#15803d", proses: "#1d4ed8" };
