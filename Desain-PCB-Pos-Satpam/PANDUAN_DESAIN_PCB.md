# Desain PCB Node Pos Satpam (ESP32 Guard Post)

Desain PCB ini dirancang khusus sesuai konfigurasi hardware & pinout firmware **ESP32 Guard Post - Multi-Alarm Carousel (Triple Redundancy)** yang terpasang di `COM6`.

## 1. Spesifikasi Fabrikasi PCB
- **Ukuran Board:** `90 mm × 70 mm` (sudut membulat + 4 lubang baut `M3` Ø `3.2 mm`)
- **Jumlah Layer:** `2 Layer` FR-4 (`1.6 mm`, ketebalan tembaga `1 oz`)
  - **Top Layer (`F.Cu`):** Jalur sinyal SPI layar ST7789, kontrol driver Relay/Buzzer, dan rel daya `+5V` / `+3.3V` tanpa persilangan jalur (*zero jumper*).
  - **Bottom Layer (`B.Cu`):** *Solid Ground Plane (`GND`)* dengan *keep-out* di bawah antena WiFi ESP32 dan di bawah kontak tegangan tinggi Relay `K1`.
- **Lebar Jalur (*Trace Width*):**
  - Sinyal GPIO & SPI 40 MHz: `0.40 mm`
  - Jalur Kolektor Driver Buzzer/Relay: `0.60 mm`
  - Rel Daya `+3.3V` & `+5V`: `0.80 mm – 1.00 mm`
  - Jalur Kontak Beban Relay (`NO`, `COM`, `NC`): `1.50 mm` + **celah isolasi (*milled slot* `2 mm`)** antara sisi koil DC dan kontak beban.

## 2. Pemetaan Jalur Net (100% Sesuai Firmware `COM6`)

| Net Name | Asal Pin ESP32 (30-Pin) | Tujuan Komponen PCB | Lebar Jalur |
| :--- | :--- | :--- | :--- |
| `+5V` | `L15` (`VIN`) | `J_PWR` (+), `C1` (+), Koil `K1`, `D1` Katoda, `BZ1` (+) | `1.0 mm` |
| `+3V3` | `R15` (`3V3`) | `J_TFT` Pin 7 (`VCC`), `C2` (`100nF`) | `0.8 mm` |
| `GND` | `L14` & `R14` (`GND`) | *Bottom Ground Plane* (`J_PWR`, `J_TFT`, Emitor `Q1`/`Q2`, `C1`/`C2`, `SW1`) | *Copper Pour* |
| `TFT_SDA_IO23` | `R1` (`GPIO 23`) | `J_TFT` Pin 1 (`SDA` / MOSI) | `0.4 mm` |
| `TFT_SCK_IO18` | `R7` (`GPIO 18`) | `J_TFT` Pin 2 (`SCL` / SCK) | `0.4 mm` |
| `TFT_BLK_IO5` | `R8` (`GPIO 5`) | `J_TFT` Pin 3 (`BLK` Backlight) | `0.4 mm` |
| `TFT_DC_IO16` | `R10` (`GPIO 16`) | `J_TFT` Pin 4 (`DC`) | `0.4 mm` |
| `TFT_RST_IO4` | `R11` (`GPIO 4`) | `J_TFT` Pin 5 (`RES`) | `0.4 mm` |
| `LED_STAT_IO2` | `R12` (`GPIO 2`) | Resistor `R3` (`470 Ω`) -> Anoda `D_STAT` | `0.4 mm` |
| `BUZZER_IO13` | `L13` (`GPIO 13`) | Resistor `R1` (`1 kΩ`) -> Basis Transistor `Q1` (`S8050`) | `0.4 mm` |
| `RELAY_IO26` | `L9` (`GPIO 26`) | Resistor `R2` (`1 kΩ`) -> Basis Transistor `Q2` (`S8050`) | `0.4 mm` |
| `STROBO_IO27` | `L10` (`GPIO 27`) | `J_EXP` Pin 3 (Ekspansi Relay Strobo Ch-2) | `0.4 mm` |
| `SW_ACK_IO32` | `L6` (`GPIO 32`) | Push Button `SW1` (Reset Alarm Meja Satpam) | `0.4 mm` |

## 3. Catatan Penting Desain Rekayasa (Anti-Reset & Keamanan)
1. **Keep-Out Area Antena WiFi:** Jangan menaruh *copper pour* `GND` tepat di bagian tepi atas tempat antena PCB modul `ESP32-WROOM-32` menonjol agar sinyal WiFi ke router (`Robot Rakitan Lantai 1` / Pos Satpam) maksimal.
2. **Anti-Brownout (`C1 = 470 µF`):** Saat alarm berbunyi, WiFi streaming, layar TFT penuh warna merah, buzzer PWM, dan koil relay `K1` (~70 mA) aktif serentak. Kapasitor `C1` di dekat pin `VIN` mencegah drop tegangan mendadak.
3. **Driver Transistor `Q1` & `Q2`:** Pin GPIO ESP32 hanya aman hingga ~12–20 mA pada `3.3V`. Menggunakan transistor NPN `S8050` + dioda *flyback* `1N4007` menjamin umur panjang chip ESP32.
