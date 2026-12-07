// =====================================================================
//  particles.js - latar partikel ringan (canvas, tanpa library/CDN).
//  Pemakaian:  import { particles } from "/assets/js/particles.js";
//              particles(document.querySelector(".login-art"));
//  - Titik bergerak pelan, garis menghubungkan titik yang berdekatan
//  - Bereaksi pada kursor/sentuhan (menjauh halus + garis ke kursor)
//  - Jumlah titik menyesuaikan luas area; berhenti saat tab disembunyikan
//  - Opsi { pointer: window } agar kursor dipantau di seluruh layar (latar penuh)
//  - Selalu bergerak. Agar menghormati "kurangi animasi" sistem (digambar diam), beri opsi { respectMotion: true }
// =====================================================================
export function particles(host, opts = {}) {
  if (!host) return () => {};
  const o = { color: "127,176,255", density: 9500, max: 90, speed: 0.35, link: 125, mouse: 150, respectMotion: false, pointer: null, ...opts };
  const tgt = o.pointer || host; // elemen/window yang dipantau untuk gerak kursor (host bisa pointer-events:none)
  const reduce = o.respectMotion && window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const cv = document.createElement("canvas");
  cv.className = "particles";
  cv.setAttribute("aria-hidden", "true");
  host.prepend(cv);
  const ctx = cv.getContext("2d");
  if (!ctx) { cv.remove(); return () => {}; }

  let w = 0, h = 0, dpr = 1, pts = [], raf = 0, running = false;
  const mouse = { x: -9999, y: -9999 };
  const rnd = (a, b) => a + Math.random() * (b - a);

  function resize() {
    const r = host.getBoundingClientRect();
    w = Math.max(1, Math.round(r.width)); h = Math.max(1, Math.round(r.height));
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const n = Math.min(o.max, Math.round((w * h) / o.density));
    while (pts.length < n) pts.push({ x: rnd(0, w), y: rnd(0, h), vx: rnd(-o.speed, o.speed), vy: rnd(-o.speed, o.speed), r: rnd(1, 2.4) });
    pts.length = n;
    if (reduce) draw();
  }

  function step() {
    for (const p of pts) {
      // dorongan halus menjauhi kursor
      const dx = p.x - mouse.x, dy = p.y - mouse.y, d2 = dx * dx + dy * dy;
      if (d2 < o.mouse * o.mouse && d2 > 1) { const d = Math.sqrt(d2), f = (1 - d / o.mouse) * 0.35; p.vx += (dx / d) * f * 0.1; p.vy += (dy / d) * f * 0.1; }
      // batasi kecepatan agar tetap tenang
      const sp = Math.hypot(p.vx, p.vy), max = o.speed * 2.2;
      if (sp > max) { p.vx = (p.vx / sp) * max; p.vy = (p.vy / sp) * max; }
      p.x += p.vx; p.y += p.vy;
      if (p.x < -10) p.x = w + 10; else if (p.x > w + 10) p.x = -10;
      if (p.y < -10) p.y = h + 10; else if (p.y > h + 10) p.y = -10;
    }
  }

  function draw() {
    ctx.clearRect(0, 0, w, h);
    const L2 = o.link * o.link;
    ctx.lineWidth = 1;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      for (let j = i + 1; j < pts.length; j++) {
        const b = pts[j], dx = a.x - b.x, dy = a.y - b.y, d2 = dx * dx + dy * dy;
        if (d2 < L2) { ctx.strokeStyle = `rgba(${o.color},${(1 - d2 / L2) * 0.32})`; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
      }
      const mx = a.x - mouse.x, my = a.y - mouse.y, md2 = mx * mx + my * my, M2 = o.mouse * o.mouse;
      if (md2 < M2) { ctx.strokeStyle = `rgba(${o.color},${(1 - md2 / M2) * 0.5})`; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(mouse.x, mouse.y); ctx.stroke(); }
    }
    ctx.fillStyle = `rgba(${o.color},.85)`;
    for (const p of pts) { ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill(); }
  }

  function loop() { if (!running) return; step(); draw(); raf = requestAnimationFrame(loop); }
  const start = () => { if (!running && !reduce) { running = true; raf = requestAnimationFrame(loop); } };
  const stop = () => { running = false; cancelAnimationFrame(raf); };

  const onMove = (e) => { const r = host.getBoundingClientRect(); mouse.x = e.clientX - r.left; mouse.y = e.clientY - r.top; };
  const onLeave = () => { mouse.x = mouse.y = -9999; };
  const onVis = () => (document.hidden ? stop() : start());

  tgt.addEventListener("pointermove", onMove);
  tgt.addEventListener("pointerleave", onLeave);
  if (tgt === window) document.documentElement.addEventListener("pointerleave", onLeave);
  document.addEventListener("visibilitychange", onVis);
  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
  ro ? ro.observe(host) : window.addEventListener("resize", resize);
  resize(); start();

  return function destroy() {
    stop(); ro && ro.disconnect(); window.removeEventListener("resize", resize);
    tgt.removeEventListener("pointermove", onMove); tgt.removeEventListener("pointerleave", onLeave);
    document.documentElement.removeEventListener("pointerleave", onLeave);
    document.removeEventListener("visibilitychange", onVis); cv.remove();
  };
}
