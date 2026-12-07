/* =====================================================================
 *  APB (Aplikasi Panic Button) - FIRMWARE GABUNGAN ESP32 (OPSI A)
 *  Sensor Gas MQ-2 + Sensor Pintu MC-38 + Tombol Panik Fisik
 *  Terkoneksi langsung ke Server VPS APB: http://78.154.103.39:12212/
 * =====================================================================
 *  Fitur & Pinout Hardware ESP32:
 *    - Dual WiFi Auto-Connect:
 *        1. WiFi MikroTik APB : SSID "WIFI_POS_SATPAM" / Pass "PasswordAPB123"
 *        2. WiFi Kampus       : SSID "Polinema Hotspot" (Open WiFi)
 *    - SENSOR GAS / ASAP MQ:
 *        Pin D4 (GPIO 4)  -> DO Digital Out (1: Bersih, 0: Gas Pekat / Tombol)
 *        Pin D2 (GPIO 2)  -> AO Analog Out  (ADC Kepekatan Gas)
 *    - SENSOR PINTU MC-38 (MAGNETIK):
 *        Pin D5 (GPIO 5)  -> Kabel 1 MC-38 (Internal PULLUP)
 *        Pin GND          -> Kabel 2 MC-38 (Ground bersama)
 *        * Logika:
 *          - Pintu TERTUTUP (Magnet nempel) : Pin D5 terhubung ke GND (LOW = 0) -> AMAN
 *          - Pintu TERBUKA  (Magnet lepas)  : Pin D5 terlepas dari GND (HIGH = 1) -> ALARM!
 *    - Target Server:
 *        http://78.154.103.39:12212/api/mobile/panic
 * =====================================================================
 */

#include <WiFi.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>

// =====================================================================
// 1. DAFTAR WIFI & SERVER VPS APB
// =====================================================================
struct WiFiCredential {
  const char* ssid;
  const char* password;
};

// Prioritas 1: WiFi MikroTik Pos Satpam | Prioritas 2: Hotspot Kampus
WiFiCredential wifiList[] = {
  { "WIFI_POS_SATPAM", "PasswordAPB123" },
  { "Polinema Hotspot", "" }
};
const int TOTAL_NETWORKS = sizeof(wifiList) / sizeof(wifiList[0]);

// Endpoint API Panic VPS APB
const char* API_PANIC_URL = "http://78.154.103.39:12212/api/mobile/panic";

// Identitas Node APB
const char* PERUMAHAN_KEY = "nung";
const char* HOUSE_NUMBER  = "A-01";
const char* RESIDENT_NAME = "Warga Nung (Singosari - ESP32)";

// =====================================================================
// 2. DEFINISI PIN HARDWARE
// =====================================================================
#define PIN_DO_DIGITAL   4   // D4 -> Pin DO Sensor MQ (Digital Out)
#define PIN_AO_ANALOG    2   // D2 -> Pin AO Sensor MQ (Analog Out)
#define PIN_DOOR_MC38    5   // D5 -> Pin Sensor Pintu MC-38 (Internal PULLUP)

// Ambang Batas Analog Gas (Udara bersih 0 - 400. Jika kena gas naik > 1500)
const int GAS_ANALOG_THRESHOLD = 1500;
const unsigned long ALARM_COOLDOWN = 8000; // Jeda 8 detik antar alarm agar tidak spam

unsigned long lastAlarmSentTime = 0;
unsigned long lastLogPrintTime = 0;

// Debounce sensor pintu
unsigned long doorOpenStartTime = 0;
const unsigned long DOOR_TRIGGER_HOLD_MS = 400; // Pintu harus terbuka minimal 400ms

// =====================================================================
// AUTO-CONNECT WIFI CERDAS (MULTI-SSID)
// =====================================================================
void setupWiFi() {
  delay(10);
  WiFi.mode(WIFI_STA);

  bool connected = false;

  for (int i = 0; i < TOTAL_NETWORKS && !connected; i++) {
    Serial.println();
    Serial.print("[WiFi] Mencoba konek ke: ");
    Serial.println(wifiList[i].ssid);

    if (strlen(wifiList[i].password) == 0) {
      WiFi.begin(wifiList[i].ssid);
    } else {
      WiFi.begin(wifiList[i].ssid, wifiList[i].password);
    }

    int attempts = 0;
    while (WiFi.status() != WL_CONNECTED && attempts < 15) {
      delay(500);
      Serial.print(".");
      attempts++;
    }

    if (WiFi.status() == WL_CONNECTED) {
      connected = true;
      Serial.println();
      Serial.println("==================================================");
      Serial.print(">>> [WiFi] BERHASIL TERHUBUNG KE: ");
      Serial.println(wifiList[i].ssid);
      Serial.print(">>> [WiFi] IP Address ESP32    : ");
      Serial.println(WiFi.localIP());
      Serial.print(">>> [WiFi] Gateway Router      : ");
      Serial.println(WiFi.gatewayIP());
      Serial.print(">>> [API] Target Server VPS    : ");
      Serial.println(API_PANIC_URL);
      Serial.println("==================================================");
      return;
    } else {
      Serial.println(" [Gagal / Tidak terjangkau]");
      WiFi.disconnect();
      delay(500);
    }
  }

  if (!connected) {
    Serial.println("[WiFi] Tidak ada WiFi terhubung, mencoba ulang dalam 2 detik...");
    delay(2000);
  }
}

// =====================================================================
// KIRIM ALARM KE VPS APB (PORT 12212)
// =====================================================================
void sendAlarmToVPS(const char* detailMessage, const char* priority = "darurat") {
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("[ERROR] WiFi belum terhubung!");
    setupWiFi();
    return;
  }

  HTTPClient http;
  http.begin(API_PANIC_URL);
  http.addHeader("Content-Type", "application/json");

  StaticJsonDocument<300> doc;
  doc["key"]         = PERUMAHAN_KEY;
  doc["name"]        = RESIDENT_NAME;
  doc["houseNumber"] = HOUSE_NUMBER;
  doc["message"]     = detailMessage;
  doc["priority"]    = priority;

  String requestBody;
  serializeJson(doc, requestBody);

  Serial.println("\n**************************************************");
  Serial.print(">>> [DARURAT - ");
  Serial.print(priority);
  Serial.println("] MENGIRIM NOTIFIKASI ALARM KE VPS...");
  Serial.print(">>> [PAYLOAD]: ");
  Serial.println(requestBody);

  int httpCode = http.POST(requestBody);

  if (httpCode > 0) {
    String resp = http.getString();
    Serial.print(">>> [STATUS HTTP]: ");
    Serial.println(httpCode);
    Serial.print(">>> [SERVER VPS] : ");
    Serial.println(resp);
    Serial.println(">>> [SUKSES] ALARM AKTIF DI DASHBOARD COMMAND CENTER & HP!");
  } else {
    Serial.print(">>> [ERROR] Gagal kirim alarm HTTP: ");
    Serial.println(httpCode);
  }

  http.end();
  Serial.println("**************************************************\n");
}

// =====================================================================
// SETUP UTAMA
// =====================================================================
void setup() {
  Serial.begin(115200);
  delay(1000);

  Serial.println("\n\n==================================================");
  Serial.println("  APB - FIRMWARE GABUNGAN (GAS + SENSOR PINTU)");
  Serial.println("  Server APB   : http://78.154.103.39:12212/");
  Serial.println("  Perumahan    : " + String(PERUMAHAN_KEY));
  Serial.println("  Sensor Gas   : D4 (Digital DO) | D2 (Analog AO)");
  Serial.println("  Sensor Pintu : D5 (MC-38 / Reed Switch ke GND)");
  Serial.println("==================================================");

  pinMode(PIN_DO_DIGITAL, INPUT_PULLUP);
  pinMode(PIN_AO_ANALOG, INPUT);
  pinMode(PIN_DOOR_MC38, INPUT_PULLUP);

  setupWiFi();

  Serial.println("[SISTEM] Monitoring Sensor Gas & Pintu Siap 100%!");
}

// =====================================================================
// LOOP UTAMA
// =====================================================================
void loop() {
  if (WiFi.status() != WL_CONNECTED) {
    setupWiFi();
  }

  // 1. Baca Sinyal Gas Digital DO (1: Bersih, 0: Gas/Tombol)
  int do_digital = digitalRead(PIN_DO_DIGITAL);

  // 2. Baca Sinyal Gas Analog AO (Nilai 0 - 4095)
  int ao_analog  = analogRead(PIN_AO_ANALOG);

  // 3. Baca Sensor Pintu MC-38 (LOW: Tertutup/Aman, HIGH: Terbuka/Alarm)
  int door_raw = digitalRead(PIN_DOOR_MC38);

  bool triggerAlarm = false;
  String reason = "";
  String priority = "darurat";

  // Evaluasi Sensor Gas / Tombol Fisik
  if (do_digital == LOW) {
    triggerAlarm = true;
    priority = "darurat";
    reason = "PERINGATAN: KEBOCORAN GAS / TOMBOL PANIK TERDETEKSI (PIN D4)!";
  } else if (ao_analog > GAS_ANALOG_THRESHOLD) {
    triggerAlarm = true;
    priority = "darurat";
    reason = "PERINGATAN: GAS PEKAT TERDETEKSI! (Nilai Analog D2: " + String(ao_analog) + ")";
  }

  // Evaluasi Sensor Pintu MC-38 dengan Debounce 400ms
  if (door_raw == HIGH) {
    if (doorOpenStartTime == 0) {
      doorOpenStartTime = millis();
    } else if (millis() - doorOpenStartTime >= DOOR_TRIGGER_HOLD_MS) {
      if (!triggerAlarm) {
        triggerAlarm = true;
        priority = "penting";
        reason = "PERINGATAN: PINTU / JENDELA TERBUKA! (SENSOR MC-38 PIN D5)";
      }
    }
  } else {
    doorOpenStartTime = 0; // Pintu tertutup (LOW), reset timer
  }

  // Cetak status ke Serial Monitor setiap 1 detik
  if (millis() - lastLogPrintTime > 1000) {
    Serial.print("[APB NODE] GAS-DO(D4): ");
    Serial.print(do_digital);
    Serial.print(" | GAS-AO(D2): ");
    Serial.print(ao_analog);
    Serial.print(" | PINTU(D5): ");
    Serial.print(door_raw == LOW ? "0 [TERTUTUP]" : "1 [TERBUKA]");
    Serial.print(" -> ");

    if (triggerAlarm) {
      Serial.print("[STATUS: ALARM AKTIF - ");
      Serial.print(priority);
      Serial.println("]");
    } else {
      Serial.println("[STATUS: STANDBY AMAN / NORMAL]");
    }
    lastLogPrintTime = millis();
  }

  // Kirim alarm jika terpicu dan jeda cooldown terlewati
  if (triggerAlarm) {
    if (millis() - lastAlarmSentTime > ALARM_COOLDOWN) {
      Serial.println(">>> " + reason);
      sendAlarmToVPS(reason.c_str(), priority.c_str());
      lastAlarmSentTime = millis();
    }
  }

  delay(50);
}
