# 🛠️ PANDUAN LENGKAP SETTING & WIRING ESP32 APB (PANIC BUTTON)

Dokumen ini adalah panduan langkah demi langkah untuk merakit, mengonfigurasi, dan mengunggah kode firmware ke **ESP32 Node Warga** dan **ESP32 Node Pos Satpam** yang terhubung langsung dengan sistem **APB Command Center** dan aplikasi Android (`APB-Warga.apk` & `APB-Admin.apk`).

---

## 📌 DAFTAR ISI
1. [Struktur Node Perangkat](#1-struktur-node-perangkat)
2. [Persiapan Software & Library](#2-persiapan-software--library)
3. [ESP32 Node Warga (Sensor & Tombol Panik)](#3-esp32-node-warga)
   - [Skema Wiring Pinout](#wiring-pinout-warga)
   - [Konfigurasi Kode](#konfigurasi-kode-warga)
4. [ESP32 Node Pos Satpam (Sirine & Strobo)](#4-esp32-node-pos-satpam)
   - [Skema Wiring Pinout](#wiring-pinout-pos-satpam)
   - [Konfigurasi Kode](#konfigurasi-kode-pos-satpam)
5. [Pengujian & Verifikasi Lapangan](#5-pengujian--verifikasi-lapangan)

---

## 1. Struktur Node Perangkat

Sistem APB membagi ESP32 menjadi dua jenis node:

| Node | Lokasi | Komponen Terpasang | Protokol Komunikasi |
| :--- | :--- | :--- | :--- |
| **Node Warga** | Rumah Tiap Warga | Tombol Panik Fisik, Sensor Pintu MC-38, Sensor Gas MQ-2, Buzzer Kecil | MQTT (`apb/<key>/sensor`) |
| **Node Pos Satpam**| Gardu / Pos Satpam | Relay Sirine Horn 12V/220V, Relay Strobo, Tombol Reset Meja | MQTT (`apb/<key>/alarm`) |

---

## 2. Persiapan Software & Library

### A. Install Board ESP32 di Arduino IDE
1. Buka **Arduino IDE** -> Menu **File** -> **Preferences**.
2. Pada kolom **Additional Boards Manager URLs**, tambahkan URL berikut:
   ```text
   https://raw.githubusercontent.com/espressif/arduino-esp32/gh-pages/package_esp32_index.json
   ```
3. Buka **Tools** -> **Board** -> **Boards Manager**, cari `ESP32` oleh *Espressif Systems*, lalu klik **Install**.
4. Pilih board: **Tools** -> **Board** -> **ESP32 Arduino** -> **ESP32 Dev Module**.

### B. Install Library yang Dibutuhkan
Buka menu **Sketch** -> **Include Library** -> **Manage Libraries...**, cari dan pasang:
1. **PubSubClient** (oleh *Nick O'Leary*) — Untuk komunikasi MQTT.
2. **ArduinoJson** (oleh *Benoît Blanchon*) — Untuk serialisasi JSON.

> ⚠️ **Catatan Penting Ukuran Buffer MQTT:**  
> Buka file library `PubSubClient.h` di komputer Anda, pastikan nilai buffer mencukupi:  
> Ubah `#define MQTT_MAX_PACKET_SIZE 128` menjadi `#define MQTT_MAX_PACKET_SIZE 512`.

---

## 3. ESP32 Node Warga

Lokasi file: `c:\Users\Administrator\Downloads\Aplikasi HP\Firmware-ESP32\ESP32-Warga\ESP32-Warga.ino`

### Wiring Pinout Warga

```
+--------------------------------------------------------------------------+
|                        SKEMA WIRING ESP32 WARGA                          |
+---------------------+-------------------+--------------------------------+
| Komponen Hardware   | Pin ESP32         | Keterangan                     |
+---------------------+-------------------+--------------------------------+
| Tombol Panik Fisik  | GPIO 4            | Kaki 1 -> GPIO 4, Kaki 2 -> GND|
| Sensor Pintu MC-38  | GPIO 5            | Kabel 1 -> GPIO 5, Kabel 2->GND|
| Sensor Gas MQ-2 (A0)| GPIO 34 (ADC1)    | Pin A0 MQ-2 -> GPIO 34 ESP32   |
| Sensor Gas MQ-2 VCC | VIN (5V)          | Suplai 5V                      |
| Sensor Gas MQ-2 GND | GND               | Ground Bersama                 |
| Buzzer Lokal Rumah  | GPIO 19           | Positif Buzzer -> GPIO 19      |
| Buzzer Lokal GND    | GND               | Negatif Buzzer -> GND          |
+---------------------+-------------------+--------------------------------+
```

### Konfigurasi Kode Warga
Buka file `ESP32-Warga.ino` dan sesuaikan baris 20-35:

```cpp
const char* WIFI_SSID     = "NAMA_WIFI_RUMAH";     // Nama WiFi Anda
const char* WIFI_PASSWORD = "PASSWORD_WIFI";      // Sandi WiFi

// IP Server APB (Broker MQTT)
const char* MQTT_SERVER   = "192.168.20.10";      // Atau IP Publik "78.154.103.39"
const int   MQTT_PORT     = 1883;
const char* MQTT_USER     = "admin";              // Default Server APB
const char* MQTT_PASS     = "JTD2A";

// Identitas Pemilik Rumah
const char* PERUMAHAN_KEY = "malang";             // Sesuaikan: malang / pasuruan
const char* HOUSE_NUMBER  = "A-12";               // Nomor Rumah Warga
const char* RESIDENT_NAME = "Budi Santoso";       // Nama Lengkap Warga
```

* **Cara Kerja:**
  1. **Tombol Panik:** Ditekan selama 1 detik -> mengirim sinyal `button` ke pos.
  2. **Sensor Pintu (MC-38):** Saat mode **ARMED (Siaga)** diaktifkan via aplikasi dan pintu dibuka -> otomatis memicu alarm ke pos.
  3. **Sensor Gas (MQ-2):** Jika kadar gas melampaui nilai ambang batas -> memicu alarm darurat kebakaran/gas.

---

## 4. ESP32 Node Pos Satpam

Lokasi file: `c:\Users\Administrator\Downloads\Aplikasi HP\Firmware-ESP32\ESP32-Pos-Satpam\ESP32-Pos-Satpam.ino`

### Wiring Pinout Pos Satpam

```
+--------------------------------------------------------------------------+
|                     SKEMA WIRING ESP32 POS SATPAM                        |
+---------------------+-------------------+--------------------------------+
| Komponen Hardware   | Pin ESP32         | Keterangan                     |
+---------------------+-------------------+--------------------------------+
| Modul Relay Sirine  | GPIO 22           | IN Relay 1 -> GPIO 22          |
| Modul Relay Strobo  | GPIO 23           | IN Relay 2 -> GPIO 23          |
| VCC Relay           | VIN (5V)          | Suplai 5V                      |
| GND Relay           | GND               | Ground Bersama                 |
| Tombol Reset Meja   | GPIO 4            | Tombol Hijau: GPIO 4 ke GND    |
| Tombol Uji Coba Pos | GPIO 18           | Tombol Kuning: GPIO 18 ke GND  |
+---------------------+-------------------+--------------------------------+
```

> ⚠️ **Catatan Kelistrikan Sirine 12V / 220V:**  
> Sirine dan lampu strobo dihubungkan ke terminal **COM (Common)** dan **NO (Normally Open)** pada relay, dengan sumber daya adaptor 12V tersendiri agar arus tidak membebani ESP32.

### Konfigurasi Kode Pos Satpam
Buka file `ESP32-Pos-Satpam.ino` dan sesuaikan baris 20-30:

```cpp
const char* WIFI_SSID     = "WIFI_POS_SATPAM";    // WiFi di Pos Satpam
const char* WIFI_PASSWORD = "PASSWORD_WIFI";

const char* MQTT_SERVER   = "192.168.20.10";      // IP Server APB
const int   MQTT_PORT     = 1883;
const char* MQTT_USER     = "admin";
const char* MQTT_PASS     = "JTD2A";

const char* PERUMAHAN_KEY = "malang";             // Wilayah perumahan
```

* **Cara Kerja:**
  1. ESP32 Pos mendengarkan pesan MQTT `apb/malang/alarm`.
  2. Begitu ada warga menekan panik (dari aplikasi HP maupun sensor rumah), status menjadi `ON` -> **Relay Sirine & Lampu Strobo otomatis MENYALA**.
  3. Satpam dapat mematikan sirine pos lewat tombol **"✅ SELESAI"** di aplikasi `APB-Admin.apk`, dashboard web, atau menekan **Tombol Fisik Hijau** di meja pos (GPIO 4).

---

## 5. Pengujian & Verifikasi Lapangan

1. Buka **Tools** -> **Serial Monitor** di Arduino IDE pada kecepatan **115200 baud**.
2. Tekan tombol **EN / RST** pada ESP32:
   * Periksa apakah muncul log:  
     `[WIFI] TERHUBUNG! IP: 192.168.x.x`  
     `[MQTT] Menghubungkan ke broker... TERHUBUNG!`
3. Uji tombol panik fisik atau pemicu gas:
   * Di Serial Monitor akan muncul: `[MQTT PUB] Berhasil kirim: apb/malang/sensor -> {"type":"button",...}`.
   * Sirine di pos satpam langsung berbunyi seketika, dan notifikasi darurat langsung berdering di HP Warga dan Satpam!
