require('dotenv').config();
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const qrcode = require('qrcode-terminal');
const { spawn } = require('child_process');
const net = require('net');
const fs = require('fs');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { ensureCloudflared } = require('./cf-install');
const { startAlertServer } = require('./wa-alert');

const NOISE_PATTERNS = ['Bad MAC', 'Failed to decrypt message with any known session'];
let suppressed = 0;
for (const level of ['log', 'info', 'warn', 'error']) {
  const original = console[level].bind(console);
  console[level] = (...args) => {
    const hit = args.some((a) => {
      const text = typeof a === 'string' ? a : a instanceof Error ? a.message : '';
      return NOISE_PATTERNS.some((p) => text.includes(p));
    });
    if (hit) {
      suppressed++;
      return;
    }
    original(...args);
  };
}
setInterval(() => {
  if (!suppressed) return;
  console.log(
    `⚠️ ${suppressed} pesan gagal didekripsi (sesi WhatsApp tidak sinkron). Kalau perintah di grup tidak masuk, hapus folder auth_info lalu scan QR ulang.`
  );
  suppressed = 0;
}, 30000).unref();

const PREFIX = process.env.PREFIX || '!';
// Kalau diisi (mis. http://78.154.103.39:12212), !tunnel hanya membalas link ini
// dan TIDAK membuat tunnel Cloudflare (untuk hosting yang sudah punya alamat publik).
const PUBLIC_URL = (process.env.PUBLIC_URL || '').trim();
// Login WhatsApp dengan KODE (tanpa scan QR). Isi nomor bot, contoh 628123456789
const PAIRING_NUMBER = (process.env.PAIRING_NUMBER || '').replace(/\D/g, '');
const OWNERS = (process.env.OWNER_NUMBERS || '')
  .split(',')
  .map((s) => s.replace(/\D/g, ''))
  .filter(Boolean);
const STATIC_DIR = process.env.STATIC_DIR ? path.resolve(process.env.STATIC_DIR) : '';
const STATIC_PORT = Number(process.env.STATIC_PORT || 8080);
const AUTH_USER = process.env.BASIC_AUTH_USER || 'admin';
const AUTH_PASS = process.env.BASIC_AUTH_PASS || '';
const ALLOW_NO_AUTH = String(process.env.ALLOW_NO_AUTH || 'false') === 'true';
const DEFAULT_PORT = STATIC_DIR ? STATIC_PORT : Number(process.env.DEFAULT_PORT || process.env.PORT || 3000);
const TARGET_HOST = process.env.TARGET_HOST || '127.0.0.1';
let CLOUDFLARED = process.env.CLOUDFLARED_PATH || 'cloudflared';
const PUBLIC_LINK = String(process.env.PUBLIC_LINK || 'false') === 'true';
const PUBLIC_TUNNEL = String(process.env.PUBLIC_TUNNEL || 'true') === 'true';
// Perintah yang boleh dipakai SEMUA anggota grup yang diizinkan (bukan hanya owner).
// Atur lewat .env, mis.  GUEST_COMMANDS=tunnel,start,help,menu,admin,groupid,list
const GUEST_COMMANDS = (process.env.GUEST_COMMANDS || 'tunnel,start,help,menu')
  .split(',').map((c) => c.trim().toLowerCase()).filter(Boolean);
// Dashboard ADMIN: port backend (server.js) + halaman login admin. Command !admin hanya untuk owner.
const ADMIN_PORT = Number(process.env.ADMIN_PORT || process.env.PORT || 3000);
const ADMIN_PATH = '/admin-login.html';
const ALLOWED_GROUPS = (process.env.ALLOWED_GROUPS || '')
  .split(',')
  .map((g) => g.trim())
  .filter(Boolean)
  .map((g) => (g.includes('@') ? g : `${g}@g.us`));

const URL_RE = /https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/i;

const tunnels = new Map();
let sock = null;

const jidDigits = (jid) => (jid || '').split('@')[0].split(':')[0].replace(/\D/g, '');

function unwrapMessage(m) {
  let cur = m;
  for (let i = 0; i < 5; i++) {
    const inner =
      cur?.ephemeralMessage?.message ||
      cur?.viewOnceMessage?.message ||
      cur?.viewOnceMessageV2?.message ||
      cur?.documentWithCaptionMessage?.message;
    if (!inner) break;
    cur = inner;
  }
  return cur;
}

function getText(msg) {
  const m = unwrapMessage(msg.message);
  return (
    m?.conversation ||
    m?.extendedTextMessage?.text ||
    m?.imageMessage?.caption ||
    m?.videoMessage?.caption ||
    ''
  ).trim();
}

function messageAgeSeconds(msg) {
  const t = msg.messageTimestamp;
  const sec = typeof t === 'number' ? t : t?.toNumber ? t.toNumber() : Number(t);
  return Number.isFinite(sec) && sec > 0 ? Date.now() / 1000 - sec : 0;
}

function isOwner(msg) {
  if (msg.key.fromMe) return true;
  const candidates = [
    msg.key.participant,
    msg.key.remoteJid,
    msg.key.participantPn,
    msg.key.senderPn,
  ];
  return candidates.some((j) => j && OWNERS.includes(jidDigits(j)));
}

function isPortOpen(host, port, timeout = 2000) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (ok) => {
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(timeout);
    s.once('connect', () => done(true));
    s.once('timeout', () => done(false));
    s.once('error', () => done(false));
  });
}

function formatUptime(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 60) return `${m} menit`;
  return `${Math.floor(m / 60)} jam ${m % 60} menit`;
}

function linkText(t) {
  return (
    `🌐 *Project sudah online!*\n\n` +
    `🔗 ${t.url}\n\n` +
    `Port lokal: ${t.port}\n` +
    (STATIC_DIR && AUTH_PASS && t.port === STATIC_PORT ? `🔒 Login: username *${AUTH_USER}* (password dari admin)\n` : '') +
    `Aktif sejak: ${formatUptime(Date.now() - t.startedAt)} lalu\n\n` +
    `_Link ini bersifat sementara & bisa berubah setiap tunnel di-restart._\n` +
    `_Kelompok Wong Mumet._`
  );
}

const adminUrl = (base) => String(base).replace(/\/+$/, '') + ADMIN_PATH;

function adminLinkText(base, t) {
  return (
    `🔐 *Dashboard Admin*\n\n` +
    `🔗 ${adminUrl(base)}\n\n` +
    `Masuk dengan akun Google yang terdaftar sebagai admin.\n` +
    (t ? `Aktif sejak: ${formatUptime(Date.now() - t.startedAt)} lalu\n` : '') +
    `\n_Link bersifat sementara & berubah setiap tunnel di-restart. Jangan dibagikan ke orang lain._\n` +
    (t ? `_Matikan dengan ${PREFIX}admin stop._` : '')
  );
}

// Chat pribadi pengirim (agar link admin tidak tampil di grup)
function ownerDmJid(msg) {
  const chat = msg.key.remoteJid;
  if (!chat.endsWith('@g.us')) return chat;
  if (msg.key.fromMe && sock?.user?.id) return jidDigits(sock.user.id) + '@s.whatsapp.net';
  for (const j of [msg.key.participantPn, msg.key.senderPn, msg.key.participant]) {
    if (j && OWNERS.includes(jidDigits(j))) return jidDigits(j) + '@s.whatsapp.net';
  }
  return msg.key.participant || null;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function checkAuth(req) {
  if (!AUTH_PASS) return true;
  const h = req.headers.authorization || '';
  if (!h.startsWith('Basic ')) return false;
  const decoded = Buffer.from(h.slice(6), 'base64').toString();
  const i = decoded.indexOf(':');
  if (i < 0) return false;
  const okUser = safeEqual(decoded.slice(0, i), AUTH_USER);
  const okPass = safeEqual(decoded.slice(i + 1), AUTH_PASS);
  return okUser && okPass;
}

function startStaticServer() {
  if (!STATIC_DIR) return;
  if (!fs.existsSync(STATIC_DIR)) {
    console.error(`❌ STATIC_DIR tidak ditemukan: ${STATIC_DIR}`);
    process.exit(1);
  }
  if (!AUTH_PASS && !ALLOW_NO_AUTH) {
    console.warn('⚠️  BASIC_AUTH_PASS kosong: !tunnel akan ditolak demi keamanan (atau set ALLOW_NO_AUTH=true).');
  }

  http
    .createServer((req, res) => {
      if (!checkAuth(req)) {
        res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Dashboard", charset="UTF-8"' });
        return res.end('Login diperlukan');
      }

      let pathname;
      try {
        pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      } catch {
        res.writeHead(400);
        return res.end('Bad request');
      }
      if (pathname.endsWith('/')) pathname += 'index.html';

      const parts = pathname.split('/').filter(Boolean);
      if (parts.some((p) => p.startsWith('.') || p.includes('\0'))) {
        res.writeHead(404);
        return res.end('Not found');
      }
      const file = path.join(STATIC_DIR, ...parts);
      if (!file.startsWith(STATIC_DIR + path.sep)) {
        res.writeHead(403);
        return res.end('Forbidden');
      }

      fs.stat(file, (err, st) => {
        const type = MIME[path.extname(file).toLowerCase()];
        if (err || !st.isFile() || !type) {
          res.writeHead(404);
          return res.end('Not found');
        }
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
        fs.createReadStream(file).pipe(res);
      });
    })
    .listen(STATIC_PORT, '127.0.0.1', () => {
      console.log(`📂 Menyajikan ${STATIC_DIR} di http://127.0.0.1:${STATIC_PORT}` + (AUTH_PASS ? ' (login aktif)' : ''));
    });
}

function startTunnel(port, chat, onExit) {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      CLOUDFLARED,
      ['tunnel', '--no-autoupdate', '--url', `http://${TARGET_HOST}:${port}`],
      { windowsHide: true }
    );
    const t = { port, proc, url: null, startedAt: Date.now(), chat, stopped: false };
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      t.stopped = true;
      proc.kill();
      reject(new Error('Timeout: cloudflared tidak memberi URL dalam 30 detik. Cek koneksi internet.'));
    }, 30000);

    const onData = (buf) => {
      if (settled) return;
      const m = buf.toString().match(URL_RE);
      if (m) {
        settled = true;
        clearTimeout(timer);
        t.url = m[0];
        tunnels.set(port, t);
        resolve(t);
      }
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);

    proc.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(
        err.code === 'ENOENT'
          ? new Error('cloudflared tidak ditemukan. Install dulu, atau isi CLOUDFLARED_PATH di .env.')
          : err
      );
    });

    proc.on('exit', (code) => {
      clearTimeout(timer);
      const cur = tunnels.get(port);
      if (cur && cur.proc === proc) tunnels.delete(port);
      if (!settled) {
        settled = true;
        reject(new Error(`cloudflared berhenti sebelum siap (kode ${code}).`));
      } else if (!t.stopped && onExit) {
        onExit(t, code);
      }
    });
  });
}

function stopTunnel(port) {
  const t = tunnels.get(port);
  if (!t) return false;
  t.stopped = true;
  t.proc.kill();
  tunnels.delete(port);
  return true;
}

async function handleCommand(msg, cmd, args) {
  const chat = msg.key.remoteJid;
  const reply = (text) => sock.sendMessage(chat, { text }, { quoted: msg });
  const owner = isOwner(msg);
  const inGroup = chat.endsWith('@g.us');
  const groupOk = inGroup && (ALLOWED_GROUPS.length === 0 || ALLOWED_GROUPS.includes(chat));

  if (cmd === 'link' && PUBLIC_LINK && (owner || groupOk)) {
    const t = tunnels.get(DEFAULT_PORT) || [...tunnels.values()][0];
    return reply(t ? linkText(t) : '⚠️ Project belum online saat ini.');
  }

  if (!owner && !(PUBLIC_TUNNEL && groupOk && GUEST_COMMANDS.includes(cmd))) {
    console.log('Ditolak (bukan owner / bukan dari grup yang diizinkan):', msg.key.participant || chat);
    return;
  }

  switch (cmd) {
    case 'help':
    case 'menu':
      if (!owner) {
        return reply(
          `*🤖 Bot Cloudflare Tunnel*\n\n` +
            (GUEST_COMMANDS.includes('tunnel') ? `${PREFIX}tunnel – buat link dashboard yang bisa dibuka dari mana saja\n` : '') +
            (GUEST_COMMANDS.includes('admin') ? `${PREFIX}admin – buka link login dashboard admin\n` : '') +
            (GUEST_COMMANDS.includes('list') ? `${PREFIX}list – daftar tunnel aktif\n` : '') +
            (GUEST_COMMANDS.includes('groupid') ? `${PREFIX}groupid – lihat ID grup ini\n` : '')
        );
      }
      return reply(
        `*🤖 Bot Cloudflare Tunnel*\n\n` +
          `${PREFIX}tunnel [port] – buka tunnel & kirim link (default ${DEFAULT_PORT})\n` +
          `${PREFIX}admin – buka tunnel dashboard ADMIN & kirim link login (dikirim ke chat pribadi)\n` +
          `${PREFIX}admin stop – tutup tunnel dashboard admin\n` +
          `${PREFIX}list – daftar tunnel aktif\n` +
          `${PREFIX}share <nomor> [port] – kirim link ke nomor lain\n` +
          `${PREFIX}stop [port|all] – matikan tunnel\n` +
          (PUBLIC_LINK ? `${PREFIX}link – (publik) minta link aktif\n` : '')
      );

    case 'admin':
    case 'dashboard': {
      const sub = (args[0] || '').toLowerCase();
      if (['stop', 'off', 'tutup', 'matikan'].includes(sub)) {
        if (!owner) return reply('❌ Hanya owner yang bisa mematikan tunnel.');
        if (PUBLIC_URL) return reply('ℹ️ PUBLIC_URL aktif, jadi tidak ada tunnel yang dikelola bot ini.');
        return reply(
          stopTunnel(ADMIN_PORT) ? `🛑 Tunnel dashboard admin (port ${ADMIN_PORT}) dimatikan.` : 'Tunnel dashboard admin tidak aktif.'
        );
      }

      // Link admin dikirim ke chat pribadi bila perintah dikirim dari grup
      // Non-owner (anggota grup): link dibalas di grup itu sendiri. Link tetap butuh login Google admin.
      const dm = inGroup && owner ? ownerDmJid(msg) : chat;
      if (!dm) return reply(`❌ Chat pribadi tidak ditemukan. Kirim ${PREFIX}admin lewat chat pribadi ke bot.`);
      const deliver = async (text) => {
        if (!inGroup || !owner) return reply(text);
        try {
          await sock.sendMessage(dm, { text });
          return reply('🔐 Link dashboard admin sudah dikirim lewat chat pribadi.');
        } catch (e) {
          return reply(`❌ Gagal mengirim ke chat pribadi. Kirim ${PREFIX}admin langsung ke bot.`);
        }
      };

      if (PUBLIC_URL) return deliver(adminLinkText(PUBLIC_URL));

      let t = tunnels.get(ADMIN_PORT);
      if (!t) {
        if (!(await isPortOpen(TARGET_HOST, ADMIN_PORT))) {
          return reply(`❌ Backend dashboard tidak berjalan di ${TARGET_HOST}:${ADMIN_PORT}.\nPastikan server menyala (atau isi ADMIN_PORT di .env), lalu ulangi.`);
        }
        await reply(`⏳ Membuat tunnel dashboard admin (port ${ADMIN_PORT})...`);
        try {
          CLOUDFLARED = await ensureCloudflared();
          t = await startTunnel(ADMIN_PORT, chat, (tun, code) => {
            sock?.sendMessage(dm, {
              text: `⚠️ Tunnel dashboard admin terputus (kode ${code}). Kirim ${PREFIX}admin untuk membuat link baru.`,
            });
          });
        } catch (e) {
          return reply(`❌ Gagal membuat tunnel:\n${e.message}`);
        }
      }
      return deliver(adminLinkText(t.url, t));
    }

    case 'groupid':
      return reply(inGroup ? `ID grup ini:\n${chat}` : 'Kirim perintah ini di dalam grup.');

    case 'tunnel':
    case 'start': {
      if (PUBLIC_URL) {
        return reply(`🌐 *Dashboard Panic Button*\n\n🔗 ${PUBLIC_URL}\n\n_Kelompok Wong Mumet._`);
      }
      const port = owner ? Number(args[0] || DEFAULT_PORT) : DEFAULT_PORT;
      if (!Number.isInteger(port) || port < 1 || port > 65535) return reply('❌ Port tidak valid.');

      if (STATIC_DIR && port === STATIC_PORT && !AUTH_PASS && !ALLOW_NO_AUTH) {
        return reply(
          '🔒 Tunnel ditolak: situs belum dilindungi login.\nIsi BASIC_AUTH_PASS di .env (atau ALLOW_NO_AUTH=true kalau memang sengaja publik), lalu restart bot.'
        );
      }

      if (tunnels.has(port)) return reply(linkText(tunnels.get(port)));

      if (!(await isPortOpen(TARGET_HOST, port))) {
        return reply(
          `❌ Tidak ada aplikasi yang berjalan di ${TARGET_HOST}:${port}.\nJalankan project kamu dulu, lalu ulangi.`
        );
      }

      await reply(`⏳ Membuat tunnel ke port ${port}...`);
      try {
        CLOUDFLARED = await ensureCloudflared();
        const t = await startTunnel(port, chat, (tun, code) => {
          sock?.sendMessage(tun.chat, {
            text: `⚠️ Tunnel port ${tun.port} terputus (kode ${code}). Kirim ${PREFIX}tunnel ${tun.port} untuk membuat link baru.`,
          });
        });
        return reply(linkText(t));
      } catch (e) {
        return reply(`❌ Gagal membuat tunnel:\n${e.message}`);
      }
    }

    case 'list':
    case 'status': {
      if (!tunnels.size) return reply('Tidak ada tunnel aktif.');
      const lines = [...tunnels.values()].map(
        (t) => `• Port ${t.port} → ${t.url} (${formatUptime(Date.now() - t.startedAt)})`
      );
      return reply(`*Tunnel aktif:*\n${lines.join('\n')}`);
    }

    case 'share': {
      const digits = (args[0] || '').replace(/\D/g, '');
      if (!digits) return reply(`Format: ${PREFIX}share 628123456789 [port]`);
      const port = Number(args[1] || DEFAULT_PORT);
      const t = tunnels.get(port);
      if (!t) return reply(`❌ Tunnel port ${port} belum aktif. Jalankan ${PREFIX}tunnel ${port} dulu.`);

      const jid = `${digits}@s.whatsapp.net`;
      const [exists] = (await sock.onWhatsApp(jid)) || [];
      if (!exists?.exists) return reply('❌ Nomor itu tidak terdaftar di WhatsApp.');
      await sock.sendMessage(exists.jid, { text: linkText(t) });
      return reply(`✅ Link dikirim ke ${digits}.`);
    }

    case 'stop': {
      const arg = (args[0] || String(DEFAULT_PORT)).toLowerCase();
      if (arg === 'all') {
        const n = tunnels.size;
        [...tunnels.keys()].forEach(stopTunnel);
        return reply(`🛑 ${n} tunnel dimatikan.`);
      }
      const port = Number(arg);
      return reply(stopTunnel(port) ? `🛑 Tunnel port ${port} dimatikan.` : `Tunnel port ${port} tidak aktif.`);
    }

    default:
      return;
  }
}

async function startBot() {
  const { state, saveCreds } = await useMultiFileAuthState('auth_info');
  const { version } = await fetchLatestBaileysVersion();

  sock = makeWASocket({ version, auth: state, logger: pino({ level: 'silent' }) });
  sock.ev.on('creds.update', saveCreds);
  let pairingRequested = false;

  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      if (PAIRING_NUMBER && !state.creds.registered) {
        if (!pairingRequested) {
          pairingRequested = true;
          try {
            const kode = await sock.requestPairingCode(PAIRING_NUMBER);
            const rapi = kode.match(/.{1,4}/g).join('-');
            console.log('\n==============================================');
            console.log(`  KODE PAIRING WHATSAPP:  ${rapi}`);
            console.log('  WhatsApp > Perangkat tertaut > Tautkan perangkat');
            console.log('  > "Tautkan dengan nomor telepon saja" > masukkan kode');
            console.log('==============================================\n');
          } catch (e) {
            pairingRequested = false;
            console.error('Gagal meminta kode pairing:', e.message);
          }
        }
      } else if (!PAIRING_NUMBER) {
        console.log('\nScan QR ini di WhatsApp > Perangkat tertaut:\n');
        qrcode.generate(qr, { small: true });
      }
    }
    if (connection === 'open') console.log('✅ Bot WhatsApp terhubung.');
    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        console.warn('⚠️ Sesi WhatsApp logout. Bot WA dinonaktifkan sementara agar server web dan website tetap berjalan normal (tidak crash). Hapus folder auth_info lalu scan QR ulang bila ingin menyambungkan bot kembali.');
        return;
      }
      console.log('Koneksi terputus, mencoba menyambung lagi...');
      setTimeout(startBot, 3000);
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify' && type !== 'append') return;
    for (const msg of messages) {
      try {
        if (!msg.message || msg.key.remoteJid === 'status@broadcast') continue;
        const text = getText(msg);
        if (!text.startsWith(PREFIX)) continue;
        if (messageAgeSeconds(msg) > 60) continue;

        const [cmd, ...args] = text.slice(PREFIX.length).split(/\s+/);
        const where = msg.key.remoteJid.endsWith('@g.us') ? `grup ${msg.key.remoteJid}` : 'pribadi';
        const from = msg.key.fromMe ? 'akun bot' : msg.key.participant || msg.key.remoteJid;
        console.log(`Perintah ${PREFIX}${cmd} (${where}) dari ${from}`);
        await handleCommand(msg, cmd.toLowerCase(), args);
      } catch (e) {
        console.error('Error handle pesan:', e);
      }
    }
  });
}

function shutdown() {
  console.log('\nMematikan semua tunnel...');
  [...tunnels.keys()].forEach(stopTunnel);
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

startStaticServer();
startAlertServer({
  getSock: () => sock,
  port: Number(process.env.ALERT_PORT || 3100),
  secret: process.env.ALERT_SECRET || '',
  targets: (process.env.ALERT_TARGETS || '').split(',').map((s) => s.trim()).filter(Boolean),
});
startBot();