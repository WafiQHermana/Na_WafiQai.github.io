// =====================================================================
//  net-utils.js - CIDR check + pemantau koneksi internet (WAN MikroTik)
// =====================================================================
const { EventEmitter } = require('events');

function normalizeIp(ip) {
  return String(ip || '').replace(/^::ffff:/, '');
}

function ipToInt(ip) {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
}

function inCidr(ip, cidr) {
  const addr = ipToInt(normalizeIp(ip));
  const [base, bitsStr] = cidr.split('/');
  const baseInt = ipToInt(base);
  const bits = bitsStr === undefined ? 32 : Number(bitsStr);
  if (addr === null || baseInt === null || bits < 0 || bits > 32) return false;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return ((addr & mask) >>> 0) === ((baseInt & mask) >>> 0);
}

const inAny = (ip, list) => list.some((c) => inCidr(ip, c));

// Emit 'change' (true/false) ketika status internet berubah
class InternetMonitor extends EventEmitter {
  constructor(url, intervalMs) {
    super();
    this.url = url;
    this.intervalMs = intervalMs;
    this.online = false;
    this.fails = 0;
    this.started = false;
  }
  async check() {
    let ok = false;
    try {
      const res = await fetch(this.url, { signal: AbortSignal.timeout(4000), cache: 'no-store' });
      ok = res.status < 500;
    } catch (e) {
      ok = false;
    }
    this.fails = ok ? 0 : this.fails + 1;
    // Dianggap putus setelah 2 kali gagal berturut-turut (hindari false alarm)
    const next = ok ? true : this.fails >= 2 ? false : this.online;
    if (!this.started || next !== this.online) {
      this.started = true;
      this.online = next;
      console.log('[WAN] Internet ' + (next ? 'TERHUBUNG' : 'TERPUTUS (mode offline)'));
      this.emit('change', next);
    }
  }
  start() {
    this.check();
    this.timer = setInterval(() => this.check(), this.intervalMs);
  }
}

module.exports = { normalizeIp, inCidr, inAny, InternetMonitor };
