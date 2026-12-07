# APB Mobile — Aplikasi Handphone Tombol Panik (PWA & Web App)

Aplikasi Mobile Resmi **APB Command Center (Panic Button & Keamanan Perumahan)** berbasis Web App / Progressive Web App (PWA).

Aplikasi ini dapat langsung dibuka di peramban handphone (Chrome, Safari, Firefox, Edge) atau **di-install ke layar utama HP** (Android / iOS) sebagai aplikasi mandiri full screen dengan fitur native (getar, GPS, suara sirine, offline support).

---

## ⚡ Fitur Utama

- **Direct Firebase Realtime Database Integration**:
  - URL Database: `https://panic-button-1796d-2ffb2-default-rtdb.asia-southeast1.firebasedatabase.app`
  - Membaca dan menulis secara realtime ke node `daftar_perumahan`, `perumahan/<key>/buzzers/main`, dan `perumahan/<key>/monitor`.
- **Dual-Channel Synchronization**:
  - Saluran 1: Langsung ke Firebase Realtime Database.
  - Saluran 2: Mengirim HTTP POST ke endpoint server backend APB (`/api/mobile/panic` dan `/api/mobile/finish`).
- **Tombol Panik Interaktif (Hold-to-Activate)**:
  - Tekan dan tahan 1.5 detik dengan indikator lingkar progres melingkar untuk mencegah sentuhan tidak sengaja di kantong celana.
  - Haptic feedback (getaran HP) dan audio synthesizer sirine darurat.
- **Pilihan Prioritas Bahaya**:
  - 🚨 **Darurat** (Merah) - Sirine maksimal, prioritas utama.
  - ⚠️ **Penting** (Oranye) - Butuh tindakan cepat.
  - ℹ️ **Biasa** (Biru) - Pemberitahuan umum.
- **Pesan Cepat Darurat**:
  - 🚨 "Tolong! Ada Maling / Penyusup Masuk Rumah!"
  - 🔥 "Kebakaran / Gas Bocor Terdeteksi!"
  - 🚑 "Darurat Medis! Butuh Ambulans Segera!"
  - ⚠️ "Ada Orang Mencurigakan di Depan Rumah!"
  - Input teks bebas untuk pesan kustom.
- **Deteksi Lokasi GPS Otomatis**:
  - Mengambil koordinat GPS presisi tinggi dan akurasi (meter) untuk navigasi petugas ke lokasi rumah.
- **Mode Keamanan Rumah (ARMED vs DISARMED)**:
  - Sakelar mode keamanan untuk sinkronisasi dengan sensor pintu MC-38 ESP32 warga.
- **Banner Alarm Aktif & Mode Satpam**:
  - Saat ada alarm berbunyi di perumahan, muncul banner darurat berkedip disertai suara peringatan.
  - Mode Satpam menyediakan tombol **"Matikan Alarm (Satpam)"** untuk mereset status buzzer pos dan menandai laporan telah selesai ditangani.
- **PWA (Progressive Web App)**:
  - Dilengkapi `manifest.json` dan `sw.js` (Service Worker) untuk caching offline dan pengalaman aplikasi native tanpa bilah alamat browser.

---

## 📱 Cara Menggunakan di Handphone

### Cara 1: Mengakses dari Jaringan Server APB
1. Pastikan HP terhubung ke jaringan WiFi yang sama dengan server APB (atau via Cloudflare Tunnel / IP Publik).
2. Buka browser di HP dan ketik alamat:
   ```
   http://<IP-SERVER>:12212/mobile/index.html
   ```
   *(Atau dari Dashboard Web, klik menu **Aplikasi Handphone**)*.

### Cara 2: Menjadikan Aplikasi Layar Utama (Install PWA di HP)
1. Buka halaman aplikasi di Google Chrome (Android) atau Safari (iPhone).
2. Pada Chrome Android: Tekan tombol titik tiga (⋮) di kanan atas > Pilih **"Tambahkan ke Layar Utama" (Add to Home screen)** atau **"Pasang Aplikasi" (Install App)**.
3. Pada Safari iPhone: Tekan tombol Bagikan (Share / tanda panah ke atas) > Pilih **"Tambahkan ke Layar Utama" (Add to Home Screen)**.
4. Ikon aplikasi **APB Mobile** akan muncul di layar utama smartphone Anda dan dapat dibuka selayaknya aplikasi native tanpa URL bar browser!

### Cara 3: Menjalankan Secara Mandiri (Hosting Statis)
Folder ini (`Aplikasi-Handphone/`) bersifat independen. Anda dapat langsung mengunggahnya ke layanan hosting statis apa pun:
- Cloudflare Pages
- Firebase Hosting
- Vercel / Netlify
- GitHub Pages
Semua fitur Firebase Realtime Database dan GPS akan langsung berfungsi penuh tanpa perlu backend tambahan!
