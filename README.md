# 🛡️ APB Command Center — Sistem Keamanan Perumahan Berbasis IoT

Repositori terpadu untuk proyek **Aplikasi Panic Button (APB) & Jaringan Sensor Deteksi Dini Perumahan**, mencakup **Server Node.js**, **Website Monitoring**, **Aplikasi Android (Warga & Satpam/Admin)**, **Firmware ESP32 (Warga & Pos Satpam)**, serta **Desain PCB KiCad 9.0 Pos Satpam**.

---

## ✨ Fitur Utama Sistem

1. **3 Opsi Mode Jalur Konektivitas (Tanpa MQTT):**
   - **Opsi 1 — Firebase Sendiri (`firebase`):** Jalur cloud menggunakan Firebase Realtime Database.
   - **Opsi 2 — Lokal via WebSocket (`websocket`):** Berjalan 100% mandiri di Wi-Fi / LAN lokal tanpa internet (`ws://<IP>:12212/ws` & `/node`).
   - **Opsi 3 — Keduanya Bersamaan / Dual-Line (`dual`):** Firebase + WebSocket berjalan serentak dengan **Kode Unik Anti-Collision (`APB-<epochMs>-<hex6>`)** sehingga bebas input ganda (*0 double input*).
2. **Pengaturan Server Identik (Lokal ↔ Firebase) & Auto-Sync 3-Arah (`Offline ↔ Online ↔ Cloud`):**
   - Pengaturan server tersimpan identik di lokal (`server-settings.json`) dan Firebase (`server_settings/config`).
   - Perubahan data/alarm saat internet mati otomatis masuk ke **Antrean Offline (`sync-outbox.json`)** dan disinkronkan ke Cloud begitu internet menyala.
3. **Heartbeat Ping WebSocket 15 Detik & Watchdog Fisik/Kabel ESP32 Warga:**
   - Seluruh klien (Warga, Satpam, Dashboard, ESP32) bertukar `ping`/`pong` setiap **15 detik**.
   - Jika **ESP32 Warga** tidak mengembalikan balasan ping dalam **15 detik**, server otomatis membunyikan **Alert Cek Fisik/Kabel** ke Satpam.

---

## 📂 Struktur Folder Repositori

| Folder / File | Keterangan |
| :--- | :--- |
| `server.js` & `jalankan-server.bat` | Entry point utama untuk menyalakan seluruh server di port **`12212`** |
| `extracted_source/backend/` | Backend Express, WebSocket Hub (`ws-hub.js`), Mesin Alarm (`alert-engine.js`), & Mesin AutoSync (`sync-engine.js`) |
| `extracted_source/frontend/` | Website Monitoring Command Center (`http://localhost:12212/`) |
| `Aplikasi-Warga/` | Source PWA/WebView Aplikasi HP Warga (`/warga/`) |
| `Aplikasi-Admin/` | Source PWA/WebView Aplikasi HP Satpam & Admin (`/satpam/`) |
| `Aplikasi-Handphone/` | Source Aplikasi HP Gabungan (`/mobile/`) |
| `APB-Warga.apk` & `APB-Admin.apk` | File installer APK Android siap pasang (termasuk `APB-PanicButton.apk`) |
| `compile_both_apks.bat` & `build-apk.bat` | Skrip kompilasi otomatis ulang file `.apk` menggunakan Android SDK |
| `Firmware-ESP32/ESP32-Warga/` | Sketch Arduino ESP32 Warga (WebSocket `/node`, UDP Auto-Discovery, Ping 15s, MQ-2, MC-38) |
| `Firmware-ESP32-Pos-Satpam/` | Sketch Arduino ESP32 Pos Satpam (TFT ST7789, Sirine, Relay Strobo, WebSocket + Firebase) |
| `Desain-PCB-Pos-Satpam/` | Proyek Skematik & Layout PCB Pos Satpam untuk **KiCad 9.0** |

---

## 🚀 Cara Menjalankan untuk Anggota Tim (Clone & Run)

1. **Clone repositori ini:**
   ```bash
   git clone https://github.com/WafiQHermana/Na_WafiQai.github.io.git
   cd Na_WafiQai.github.io
   ```
2. **Install dependencies Node.js:**
   ```bash
   npm install
   ```
3. **Pasang kredensial tim (untuk mode Cloud Firebase):**
   - Salin `.env.example` menjadi `.env`.
   - Minta file `firebase-admin.json` dari ketua tim lalu taruh di `extracted_source/backend/firebase-admin.json`.
4. **Jalankan server:**
   ```bash
   npm start
   ```
   *(Atau klik 2x `jalankan-server.bat` di Windows).*

---

## 🔗 Endpoint Akses Lokal (Port `12212`)

- **Website Monitoring:** `http://localhost:12212/`
- **Aplikasi HP Warga:** `http://localhost:12212/warga/` (Login uji coba: Rumah `A-12`, PIN `123`)
- **Aplikasi HP Satpam / Admin:** `http://localhost:12212/satpam/` (Sandi default: `admin123`)
- **Unduh APK Langsung via Wi-Fi:**
  - `http://<IP-LAPTOP>:12212/apk/APB-Warga.apk`
  - `http://<IP-LAPTOP>:12212/apk/APB-Admin.apk`
- **WebSocket App/Web:** `ws://<IP-LAPTOP>:12212/ws`
- **WebSocket Node ESP32:** `ws://<IP-LAPTOP>:12212/node`

---

## 📱 Cara Build Ulang APK Android (Setelah Update Kodingan Aplikasi HP)

Jika anggota tim mengedit kode di dalam `Aplikasi-Warga/` atau `Aplikasi-Admin/`, jalankan:
```bat
compile_both_apks.bat
```
File `APB-Warga.apk` dan `APB-Admin.apk` di root folder akan langsung ter-update dengan kodingan terbaru.
