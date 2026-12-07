// wa-alert.js — penerima notifikasi darurat dari server.js -> kirim ke WhatsApp
// Hanya mendengarkan di 127.0.0.1 (tidak terbuka ke jaringan), dilindungi secret.
const http = require('http');

function toJid(t) {
  t = t.trim();
  if (t.includes('@')) return t;
  const d = t.replace(/\D/g, '');
  // ID grup biasanya panjang / berisi '-' ; nomor biasa -> @s.whatsapp.net
  return t.includes('-') || d.length > 15 ? `${t}@g.us` : `${d}@s.whatsapp.net`;
}

function startAlertServer({ getSock, port, secret, targets }) {
  const jids = targets.map(toJid).filter(Boolean);
  if (!jids.length) console.warn('⚠️  ALERT_TARGETS kosong: notifikasi darurat tidak akan dikirim.');
  if (!secret) console.warn('⚠️  ALERT_SECRET kosong: endpoint alert ditolak demi keamanan.');

  http
    .createServer((req, res) => {
      if (req.method !== 'POST' || req.url !== '/alert') { res.writeHead(404); return res.end(); }
      if (!secret || req.headers['x-secret'] !== secret) { res.writeHead(401); return res.end(); }

      let body = '';
      req.on('data', (c) => { body += c; if (body.length > 5000) req.destroy(); });
      req.on('end', async () => {
        const sock = getSock();
        let teks = '';
        try { teks = String(JSON.parse(body).teks || '').slice(0, 1000); } catch { /* abaikan */ }
        if (!teks) { res.writeHead(400); return res.end(); }
        if (!sock || !jids.length) { res.writeHead(503); return res.end(); }

        const hasil = await Promise.allSettled(jids.map((j) => sock.sendMessage(j, { text: teks })));
        const gagal = hasil.filter((h) => h.status === 'rejected').length;
        if (gagal) console.error(`Alert: ${gagal}/${jids.length} pesan gagal terkirim`);
        res.writeHead(gagal === jids.length ? 502 : 200);
        res.end();
      });
    })
    .listen(port, '127.0.0.1', () => console.log(`🚨 Penerima alert aktif di 127.0.0.1:${port}`));
}

module.exports = { startAlertServer };
