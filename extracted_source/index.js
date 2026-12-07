// index.js — menjalankan backend AdminPB + bot WhatsApp dalam SATU proses (Wispbyte).
// Semua pengaturan lewat Environment Variables di panel (lihat env.example).
require('./backend/server.js');
if (String(process.env.BOT_WA || 'true') !== 'false') {
  try { require('./bot-wa/bot.js'); }
  catch (e) { console.error('[BOT WA] gagal dimuat, backend tetap jalan:', e.message); }
}
