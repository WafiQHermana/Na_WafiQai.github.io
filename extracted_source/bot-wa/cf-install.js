// cf-install.js — menyiapkan binary cloudflared otomatis (Linux) bila belum ada.
// Dipakai di hosting seperti Wispbyte yang tidak menyediakan cloudflared.
const fs = require('fs');
const path = require('path');

const BIN = path.join(__dirname, '..', 'bin', 'cloudflared');

async function ensureCloudflared() {
  if (process.env.CLOUDFLARED_PATH) return process.env.CLOUDFLARED_PATH;
  if (process.platform !== 'linux') return 'cloudflared';      // Windows/Mac: pakai yang terpasang di PATH
  if (fs.existsSync(BIN)) return BIN;

  const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
  const url = `https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${arch}`;
  console.log(`⬇️  Mengunduh cloudflared (${arch})...`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`Unduhan cloudflared gagal (HTTP ${res.status})`);
  fs.mkdirSync(path.dirname(BIN), { recursive: true });
  const tmp = BIN + '.tmp';
  fs.writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
  fs.chmodSync(tmp, 0o755);
  fs.renameSync(tmp, BIN);
  console.log('✅ cloudflared siap.');
  return BIN;
}

module.exports = { ensureCloudflared };
