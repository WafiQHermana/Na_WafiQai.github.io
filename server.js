// =====================================================================
//  server.js — Entry Point Utama di C:\Inaya\MCU\PBL\Aplikasi HP
//  Jalankan dengan:  node server.js   atau   npm start
// =====================================================================
const path = require('path');
const Module = require('module');

// Gunakan node_modules baik dari root maupun extracted_source/node_modules
const nmPaths = [
  path.join(__dirname, 'node_modules'),
  path.join(__dirname, 'extracted_source', 'node_modules'),
];
const combinedNm = nmPaths.join(path.delimiter);
process.env.NODE_PATH = process.env.NODE_PATH ? `${combinedNm}${path.delimiter}${process.env.NODE_PATH}` : combinedNm;
Module._initPaths();

// Jalankan server utama (Express + Website + HP Warga + HP Satpam + MQTT + WS ESP32)
require('./extracted_source/backend/server.js');

// Opsional: jalankan Bot WhatsApp bila diminta lewat argumen --with-wa atau BOT_WA=true
const wantWa = process.argv.includes('--with-wa') || String(process.env.BOT_WA || 'false').toLowerCase() === 'true';
if (wantWa) {
  try {
    require('./extracted_source/bot-wa/bot.js');
  } catch (e) {
    console.error('[BOT WA] Gagal dimuat, server web tetap berjalan:', e.message);
  }
}
