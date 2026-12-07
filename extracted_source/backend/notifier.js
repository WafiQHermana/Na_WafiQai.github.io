// =====================================================================
//  notifier.js - Opsi 1 (Firebase Cloud Messaging) & Opsi 2 (Telegram)
//  Hanya dipanggil saat internet TERHUBUNG.
// =====================================================================
const admin = require('firebase-admin');

const ICON = { darurat: '🚨', penting: '⚠️', biasa: 'ℹ️' };

async function sendTelegram(token, chatId, text) {
  if (!token || !chatId) return console.log('[TELEGRAM] Dilewati (token/chat id belum diisi).');
  const res = await fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error('Telegram HTTP ' + res.status + ' ' + (await res.text()));
  console.log('[TELEGRAM] Terkirim.');
}

async function sendPush(a) {
  // Aplikasi Satpam/Warga subscribe ke topic "satpam" dan "satpam_<key>"
  const message = {
    topic: 'satpam',
    notification: {
      title: (ICON[a.priority] || '') + ' DARURAT - Rumah ' + a.houseNumber,
      body: a.perumahanNama + ': ' + a.message,
    },
    data: {
      key: a.key, priority: a.priority, name: a.name, houseNumber: String(a.houseNumber),
      message: a.message, time: a.time, type: 'alarm_on',
    },
    android: { priority: 'high', notification: { channelId: 'apb_alarm', sound: 'default' } },
  };
  await admin.messaging().send(message);
  console.log('[FCM] Push terkirim.');
}

async function pushOff(key) {
  await admin.messaging().send({ topic: 'satpam', data: { type: 'alarm_off', key }, android: { priority: 'high' } });
}

// ---------- WhatsApp (lewat bot-wa, endpoint lokal wa-alert.js) ----------
async function sendWhatsApp(text) {
  const secret = process.env.ALERT_SECRET;
  if (!secret) return console.log('[WA] Dilewati (ALERT_SECRET belum diisi).');
  const url = process.env.WA_ALERT_URL || 'http://127.0.0.1:3100/alert';
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-secret': secret },
    body: JSON.stringify({ teks: text }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error('WhatsApp bot HTTP ' + res.status + ' (bot belum terhubung / secret berbeda?)');
  console.log('[WA] Terkirim.');
}

function waText(a) {
  const maps = a.latitude != null && a.longitude != null
    ? '\n📍 https://maps.google.com/?q=' + a.latitude + ',' + a.longitude : '';
  return (
    (ICON[a.priority] || '') + ' *PERINGATAN ' + String(a.priority).toUpperCase() + '*\n' +
    '🏘 ' + a.perumahanNama + '\n' +
    '🏠 Rumah No. ' + a.houseNumber + ' (' + a.name + ')\n' +
    '💬 ' + a.message + '\n' +
    '🕒 ' + a.time + maps
  );
}

const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

function telegramText(a) {
  const maps = a.latitude != null && a.longitude != null
    ? '\n📍 <a href="https://maps.google.com/?q=' + a.latitude + ',' + a.longitude + '">Buka peta</a>' : '';
  return (
    (ICON[a.priority] || '') + ' <b>PERINGATAN ' + esc(a.priority.toUpperCase()) + '</b>\n' +
    '🏘 ' + esc(a.perumahanNama) + '\n' +
    '🏠 Rumah No. ' + esc(a.houseNumber) + ' (' + esc(a.name) + ')\n' +
    '💬 ' + esc(a.message) + '\n' +
    '🕒 ' + esc(a.time) + maps
  );
}

module.exports = { sendTelegram, sendPush, pushOff, telegramText, sendWhatsApp, waText };
