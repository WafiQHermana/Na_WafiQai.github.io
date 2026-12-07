# APB Panic Button — Aplikasi Handphone (Flutter / Android)

Aplikasi Mobile Resmi untuk **Sistem Keamanan Perumahan APB (Panic Button & Deteksi Dini IoT)**.
Aplikasi ini terhubung langsung ke **Firebase Realtime Database** dan Backend APB Command Center.

---

## 🚀 Fitur Utama
1. **Tombol Panik Darurat (Giant Interactive Button)**:
   - Tekan dan tahan 1.5 detik dengan animasi lingkar pengaman (mencegah salah pencet di saku).
   - Getaran haptic feedback pada smartphone.
   - Pilihan tingkat prioritas: **Darurat (Merah)**, **Penting (Oranye)**, **Biasa (Biru)**.
2. **Pilihan Pesan Cepat**:
   - 🚨 Maling / Penyusup Masuk
   - 🔥 Kebakaran / Gas Bocor Terdeteksi
   - 🚑 Darurat Medis / Butuh Ambulans
   - ⚠️ Orang Mencurigakan di Depan Rumah
3. **Pelacakan Lokasi GPS Presisi Tinggi**:
   - Menyertakan koordinat Latitude & Longitude pelapor ke pos satpam secara otomatis.
4. **Sinkronisasi Realtime Firebase**:
   - Terhubung langsung ke Realtime Database: `https://panic-button-1796d-2ffb2-default-rtdb.asia-southeast1.firebasedatabase.app`
   - Memperbarui status sirine pos (`buzzers/main`) dan entri monitor (`monitor/<id>`).
5. **Mode Satpam (Petugas Keamanan)**:
   - Banner alarm aktif dengan notifikasi real-time.
   - Tombol **"Matikan Alarm (Satpam)"** untuk mereset status buzzer dan menyelesaikan laporan.
6. **Riwayat Kejadian**:
   - Daftar riwayat alarm di lingkungan dengan status badge (`PROSES` / `SELESAI`).

---

## 🛠️ Cara Menjalankan & Build APK

### 1. Prasyarat
- Pasang [Flutter SDK](https://flutter.dev) (v3.0+) dan Android Studio.
- Sambungkan HP Android dengan kabel data (USB Debugging aktif).

### 2. Mengunduh Dependencies
Buka terminal di folder ini:
```bash
flutter pub get
```

### 3. Menjalankan di Handphone Langsung (Debug)
```bash
flutter run
```

### 4. Membangun File APK Siap Pasang
Untuk menghasilkan file `.apk` mandiri yang bisa dikirim dan diinstall di semua HP Android warga:
```bash
flutter build apk --release
```
File APK hasil build akan berada di:
`build/app/outputs/flutter-apk/app-release.apk`

---

## 🌐 Alternatif Tanpa Install SDK: Versi Web PWA
Jika Anda ingin aplikasi ini langsung berjalan di HP siapa pun **tanpa perlu kompilasi APK**:
- Buka browser di HP Anda (Chrome / Safari / Firefox).
- Buka folder `Aplikasi-Handphone/index.html` atau buka URL server backend pada port 12212: `http://<IP-SERVER>:12212/mobile/index.html`
- Tekan tombol **"Tambahkan ke Layar Utama" (Add to Home Screen)** di menu browser.
- Aplikasi akan terpasang di layar utama HP dengan tampilan dan performa 100% seperti aplikasi native Android!
