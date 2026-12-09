# 🛡️ APB Command Center — Sistem Keamanan Perumahan Berbasis IoT

Repositori terpadu untuk proyek **Aplikasi Panic Button (APB) & Jaringan Sensor Deteksi Dini Perumahan**, mencakup **Server Node.js**, **Website Monitoring**, **Aplikasi Android (Warga & Satpam/Admin)**, **Firmware ESP32 (Warga & Pos Satpam)**, serta **Desain PCB KiCad 9.0 Pos Satpam**.

---

## ✨ Fitur Utama Sistem

1. **3 Opsi Mode Jalur Konektivitas (Tanpa MQTT):**
   - **Opsi 1 — Firebase Sendiri (`firebase`):** Jalur cloud menggunakan Firebase Realtime Database.
   - **Opsi 2 — Lokal via WebSocket (`websocket`):** Berjalan 100% mandiri di Wi-Fi / LAN lokal tanpa internet (`ws://<IP>:12212/ws` & `/node`).
   - **Opsi 3 — Keduanya Bersamaan / Dual-Line (`dual`):** Firebase + WebSocket berjalan serentak dengan **Kode Unik Anti-Collision (`<epochMs>-APB-<hex6>`)** sehingga urutan kronologis kompatibel 100% dengan server online & bebas input ganda (*0 double input*).
2. **Pengaturan Server Identik (Lokal ↔ Firebase) & Auto-Sync 3-Arah (`Offline ↔ Online ↔ Cloud`):**
   - Pengaturan server tersimpan identik di lokal (`server-settings.json`) dan Firebase (`server_settings/config`), serta status alarm global untuk ESP32 di `server_settings/active_alarm`.
   - Perubahan data/alarm saat internet mati otomatis masuk ke **Antrean Offline (`sync-outbox.json`)** dan disinkronkan ke Cloud begitu internet menyala.
3. **Heartbeat Ping WebSocket 15 Detik & Watchdog Fisik/Kabel ESP32 Warga:**
   - Seluruh klien (Warga, Satpam, Dashboard, ESP32) bertukar `ping`/`pong` setiap **15 detik**.
   - Jika **ESP32 Warga** tidak mengembalikan balasan ping dalam **15 detik**, server otomatis membunyikan **Alert Cek Fisik/Kabel** ke Satpam.
4. **Tombol Fisik Auto-Kalibrasi (Anti-Bug & Anti-Spam):**
   - **ESP32 Warga (`D18`)** & **ESP32 Pos Satpam (`GPIO 27` Tombol Selesai)** otomatis mengkalibrasi polaritas tombol saat boot (`Active-LOW` maupun `Active-HIGH/NC`) dengan debounce stabil dan 1× pemicu per tekanan.

---

## 📂 Struktur Folder Repositori (Rapi & Siap Tim)

| Folder / File | Keterangan |
| :--- | :--- |
| `server.js` & `jalankan-server.bat` | Entry point utama untuk menyalakan seluruh server di port **`12212`** |
| `extracted_source/backend/` | Backend Express, WebSocket Hub (`ws-hub.js`), Mesin Alarm (`alert-engine.js`), & Mesin AutoSync (`sync-engine.js`) |
| `extracted_source/frontend/` | Website Monitoring Command Center (`http://localhost:12212/`) |
| `Aplikasi-Warga/` | Source PWA/WebView Aplikasi HP Warga (`/warga/`) |
| `Aplikasi-Admin/` | Source PWA/WebView Aplikasi HP Satpam & Admin (`/satpam/`) |
| `Aplikasi-Handphone/` | Source Aplikasi HP Gabungan (`/mobile/`) |
| `APB-Warga.apk`, `APB-Admin.apk`, `APB-PanicButton.apk` | File installer APK Android siap pasang |
| `compile_both_apks.bat` & `build-apk.bat` | Skrip kompilasi otomatis ulang file `.apk` menggunakan Android SDK |
| `Firmware-ESP32-Pos-Satpam/esp32_pos_satpam.ino` | Firmware **ESP32 Pos Satpam (`COM6`)** — TFT ST7789, Sirine (`D13`), Relay (`D26`), Tombol Fisik Selesai (`D27`), WebSocket + Firebase |
| `Firmware-ESP32/ESP32-Warga/ESP32-Warga.ino` | Firmware **ESP32 Warga Rumah A-01 (`COM11`)** — Gas MQ-2 (`D4`/`D2`), Pintu MC-38 (`D5`), Tombol Panik (`D18`), WebSocket + Ping 15s |
| `Firmware-ESP32/ESP32-Warga-A02/ESP32-Warga-A02.ino` | Firmware **ESP32 Warga Rumah A-02 (`COM5`)** — Konfigurasi identik untuk node rumah kedua |
| `Desain-PCB-Pos-Satpam/` | Proyek Skematik & Layout PCB Pos Satpam untuk **KiCad 9.0** |
| `mikrotik_apb_setup.rsc` | Skrip konfigurasi router MikroTik jaringan lokal `WIFI_POS_SATPAM` (`192.168.20.0/24`) |
| `push-ke-github.bat` & `tarik-update-github.bat` | Skrip 1-klik untuk push update & menarik update tim dari GitHub |

---

## 🔌 Ringkasan Pinout Hardware ESP32

### ESP32 Pos Satpam (`Firmware-ESP32-Pos-Satpam/esp32_pos_satpam.ino`)
- **Layar TFT ST7789 (240×240 SPI):** `SCK=18`, `SDA=23`, `RES=4`, `DC=16`, `BLK=5`, `VCC=3V3`, `GND=GND`
- **Buzzer Sirine:** `(+)=GPIO 13`, `(-)=GND`
- **Relay Lampu/Sirine:** `IN/S=GPIO 26`, `VCC=5V (VIN)`, `GND=GND`
- **Tombol Fisik "Selesai":** `GPIO 27` ↔ `GND` (auto-kalibrasi polaritas saat boot)

### ESP32 Warga (`Firmware-ESP32/ESP32-Warga/` & `ESP32-Warga-A02/`)
- **Tombol Panik Fisik:** `GPIO 18 (D18)` ↔ `GND` (auto-kalibrasi polaritas saat boot, hold ≥ `300 ms`)
- **Sensor Gas MQ-2:** `DO=GPIO 4 (D4)`, `AO=GPIO 2 (D2)`, `VCC=5V (VIN)`, `GND=GND`
- **Sensor Pintu MC-38:** `GPIO 5 (D5)` ↔ `GND` (`LOW`=tertutup, `HIGH`=terbuka ≥ `800 ms`)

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
