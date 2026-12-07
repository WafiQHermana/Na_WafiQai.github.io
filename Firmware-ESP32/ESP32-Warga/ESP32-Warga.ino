/* =====================================================================
 *  APB (Aplikasi Panic Button) - FIRMWARE ESP32 NODE WARGA (WEBSOCKET)
 *  Deteksi Gas/Asap (MQ-2), Sensor Pintu (MC-38), & Tombol Panik Fisik
 *  Dilengkapi:
 *    - Konektivitas WebSocket Lokal Real-Time (:12212/node) Tanpa MQTT
 *    - UDP Auto-Discovery IP Server Lokal (Jalan 100% Tanpa Internet!)
 *    - Heartbeat Ping-Pong 15 Detik (Jika ESP32 mati/kabel putus >15 dtk,
 *      Server otomatis mengirim Alert Cek Fisik/Kabel ke Pos Satpam!)
 *    - Kode Unik Anti-Collision (APB-<millis>-<hex6>)
 * =====================================================================
 *  Board      : ESP32 Dev Module / NodeMCU-32S
 *  Library    : WebSockets (Markus Sattler / Links2004), ArduinoJson (v7)
 * =====================================================================
 */

#include <WiFi.h>
#include <WiFiUdp.h>
#include <WebSocketsClient.h>
#include <ArduinoJson.h>

// =====================================================================
// 1. KONFIGURASI WIFI & SERVER LOKAL APB
// =====================================================================
struct WiFiCredential {
  const char* ssid;
  const char* password;
};

WiFiCredential daftarWiFi[] = {
  { "Robot Rakitan Lantai 1", "11223345" },
  { "WIFI_POS_SATPAM",        "PasswordAPB123" }
};
const int JUMLAH_WIFI = sizeof(daftarWiFi) / sizeof(daftarWiFi[0]);

const char*    WS_HOST_DEFAULT = "192.168.20.195"; // Otomatis dicari via UDP APB_DISCOVER!
const uint16_t WS_PORT         = 12212;
const char*    WS_PATH         = "/node";

// Identitas Rumah Warga
const char* PERUMAHAN_KEY = "malang";
const char* HOUSE_NUMBER  = "A-12";
const char* RESIDENT_NAME = "Budi Santoso";
const char* NODE_ID       = "esp32-warga-A-12";

// =====================================================================
// 2. DEFINISI PINOUT HARDWARE ESP32 WARGA
// =====================================================================
#define PIN_PANIC_BUTTON   4    // Push button darurat fisik (INPUT_PULLUP, Aktif LOW)
#define PIN_MC38_DOOR      5    // Sensor magnetik pintu MC-38 (INPUT_PULLUP, HIGH = Terbuka)
#define PIN_MQ2_ANALOG     34   // Sensor Gas MQ-2 pin A0 -> GPIO 34 (ADC1)
#define PIN_MQ2_DIGITAL    18   // Sensor Gas MQ-2 pin D0 (Aktif LOW)
#define PIN_BUZZER_LOCAL   19   // Buzzer lokal rumah
#define PIN_LED_INDICATOR  2    // LED onboard ESP32

const int           GAS_THRESHOLD_ADC = 1800;
const unsigned long HOLD_TIME_MS      = 1000;
const unsigned long DEDUP_DELAY       = 6000;
const unsigned long PING_INTERVAL_MS  = 15000; // Heartbeat aktif setiap 15 detik

// =====================================================================
// 3. STATE & OBJEK WEBSOCKET
// =====================================================================
WebSocketsClient ws;
WiFiUDP          udpDiscover;
String           wsHostAktif = WS_HOST_DEFAULT;
bool             wsTerhubung = false;
bool             isArmed     = true;

unsigned long btnPressStartTime = 0;
bool          isBtnPressed      = false;
unsigned long lastAlarmSentTime = 0;
unsigned long lastPingSentTime  = 0;

String buatEventId() {
  uint32_t rnd = esp_random() & 0xFFFFFF;
  char hexBuf[8];
  snprintf(hexBuf, sizeof(hexBuf), "%06X", rnd);
  return String("APB-") + String(millis()) + "-" + String(hexBuf);
}

void beep(int ms) {
  digitalWrite(PIN_BUZZER_LOCAL, HIGH);
  delay(ms);
  digitalWrite(PIN_BUZZER_LOCAL, LOW);
}

// =====================================================================
// 4. UDP AUTO-DISCOVERY SERVER LOKAL (TANPA INTERNET)
// =====================================================================
void cariServerLokalUdp() {
  if (WiFi.status() != WL_CONNECTED || wsTerhubung) return;
  static unsigned long tLast = 0;
  if (tLast != 0 && millis() - tLast < 5000) return;
  tLast = millis();

  udpDiscover.beginPacket(IPAddress(255, 255, 255, 255), WS_PORT);
  udpDiscover.print("APB_DISCOVER");
  udpDiscover.endPacket();

  IPAddress bcast = WiFi.localIP();
  IPAddress mask  = WiFi.subnetMask();
  for (int i = 0; i < 4; i++) bcast[i] = (bcast[i] & mask[i]) | (~mask[i] & 0xFF);
  udpDiscover.beginPacket(bcast, WS_PORT);
  udpDiscover.print("APB_DISCOVER");
  udpDiscover.endPacket();
}

void cekBalasanUdp() {
  int pktSize = udpDiscover.parsePacket();
  if (pktSize <= 0) return;
  char buf[256];
  int len = udpDiscover.read(buf, sizeof(buf) - 1);
  if (len <= 0) return;
  buf[len] = '\0';

  if (String(buf).indexOf("APB_SERVER") >= 0) {
    String foundIp = udpDiscover.remoteIP().toString();
    if (foundIp.length() > 0 && (foundIp != wsHostAktif || !wsTerhubung)) {
      wsHostAktif = foundIp;
      Serial.printf("[UDP-DISCOVERY] Server APB ditemukan di %s:%d! Menyambungkan...\n", wsHostAktif.c_str(), WS_PORT);
      ws.disconnect();
      ws.begin(wsHostAktif.c_str(), WS_PORT, WS_PATH);
      ws.onEvent(onWsEvent);
      ws.setReconnectInterval(2500);
      ws.enableHeartbeat(15000, 3000, 2);
    }
  }
}

// =====================================================================
// 5. PROTOKOL WEBSOCKET & PING-PONG 15 DETIK
// =====================================================================
void kirimHello() {
  JsonDocument doc;
  doc["type"]  = "hello";
  doc["role"]  = "esp32-warga";
  doc["id"]    = NODE_ID;
  doc["key"]   = PERUMAHAN_KEY;
  doc["house"] = HOUSE_NUMBER;
  doc["name"]  = RESIDENT_NAME;
  String out;
  serializeJson(doc, out);
  ws.sendTXT(out);
  Serial.printf("[WS] Hello terkirim: %s\n", out.c_str());
}

void kirimPing15Detik() {
  if (!wsTerhubung) return;
  if (millis() - lastPingSentTime < PING_INTERVAL_MS) return;
  lastPingSentTime = millis();

  JsonDocument doc;
  doc["type"]  = "ping";
  doc["id"]    = NODE_ID;
  doc["house"] = HOUSE_NUMBER;
  doc["ts"]    = millis();
  String out;
  serializeJson(doc, out);
  ws.sendTXT(out);
  Serial.println("[HEARTBEAT-15S] Ping aktif dikirim ke Server Lokal");
}

void kirimAlarmSensor(const char* sensorType, int value = 0) {
  if (millis() - lastAlarmSentTime < DEDUP_DELAY) return;
  lastAlarmSentTime = millis();

  String eventId = buatEventId();
  JsonDocument doc;
  doc["type"]       = "sensor";
  doc["eventId"]    = eventId;
  doc["key"]        = PERUMAHAN_KEY;
  doc["house"]      = HOUSE_NUMBER;
  doc["name"]       = RESIDENT_NAME;
  doc["sensorType"] = sensorType;
  doc["value"]      = value;

  String out;
  serializeJson(doc, out);
  ws.sendTXT(out);
  Serial.printf("🚨 [ALARM SENSOR] %s terkirim (%s)\n", sensorType, eventId.c_str());
  beep(250);
}

void prosesPesanServer(const String& raw) {
  JsonDocument doc;
  if (deserializeJson(doc, raw)) return;
  const char* type = doc["type"] | "";

  // WAJIB: Balas ping 15 detik dari Server segera agar Watchdog tidak menganggap perangkat/kabel putus!
  if (strcmp(type, "ping") == 0) {
    JsonDocument pong;
    pong["type"]  = "pong";
    pong["id"]    = NODE_ID;
    pong["key"]   = PERUMAHAN_KEY;
    pong["house"] = HOUSE_NUMBER;
    pong["ts"]    = doc["ts"] | 0;
    pong["seq"]   = doc["seq"] | 0;
    String out;
    serializeJson(pong, out);
    ws.sendTXT(out);
    Serial.printf("[PONG-15S] Membalas ping server (seq=%d)\n", (int)(doc["seq"] | 0));
    return;
  }

  // Sinkronisasi Mode Keamanan Pintu (ARMED / DISARMED) dari Aplikasi HP / Dashboard
  if (strcmp(type, "mode") == 0) {
    String h = String(doc["house"] | "");
    if (h == String(HOUSE_NUMBER) || h.length() == 0) {
      String m = String(doc["mode"] | "ARMED");
      m.toUpperCase();
      isArmed = (m == "ARMED");
      Serial.printf("[SECURITY MODE] Rumah %s diubah menjadi: %s\n", HOUSE_NUMBER, m.c_str());
      beep(80);
    }
  }
}

void onWsEvent(WStype_t type, uint8_t* payload, size_t length) {
  switch (type) {
    case WStype_CONNECTED:
      wsTerhubung = true;
      digitalWrite(PIN_LED_INDICATOR, HIGH);
      Serial.println("[WS] Tersambung ke Server Lokal APB!");
      kirimHello();
      break;
    case WStype_DISCONNECTED:
      wsTerhubung = false;
      digitalWrite(PIN_LED_INDICATOR, LOW);
      Serial.println("[WS] Terputus dari server, mencari ulang...");
      break;
    case WStype_TEXT:
      prosesPesanServer(String((char*)payload));
      break;
    default:
      break;
  }
}

void taskWiFi() {
  static unsigned long tCek = 0;
  if (millis() - tCek < 4000) return;
  tCek = millis();
  if (WiFi.status() == WL_CONNECTED) return;

  wsTerhubung = false;
  for (int i = 0; i < JUMLAH_WIFI; i++) {
    Serial.printf("[WiFi] Menghubungkan ke %s...\n", daftarWiFi[i].ssid);
    WiFi.begin(daftarWiFi[i].ssid, daftarWiFi[i].password);
    int att = 0;
    while (WiFi.status() != WL_CONNECTED && att < 15) {
      delay(400);
      Serial.print(".");
      att++;
    }
    if (WiFi.status() == WL_CONNECTED) {
      Serial.printf("\n[WiFi] Terhubung! IP: %s\n", WiFi.localIP().toString().c_str());
      return;
    }
    WiFi.disconnect();
  }
}

// =====================================================================
// 6. PEMBACAAN SENSOR FISIK (TOMBOL PANIK, MQ-2 GAS, MC-38 PINTU)
// =====================================================================
void cekSensorFisik() {
  if (!wsTerhubung) return;

  // A. Tombol Panik Fisik (Tahan 1 detik)
  if (digitalRead(PIN_PANIC_BUTTON) == LOW) {
    if (!isBtnPressed) {
      isBtnPressed = true;
      btnPressStartTime = millis();
    } else if (millis() - btnPressStartTime >= HOLD_TIME_MS) {
      kirimAlarmSensor("button", 1);
      isBtnPressed = false;
    }
  } else {
    isBtnPressed = false;
  }

  // B. Sensor Gas / Asap MQ-2
  int gasAdc = analogRead(PIN_MQ2_ANALOG);
  if (gasAdc >= GAS_THRESHOLD_ADC || digitalRead(PIN_MQ2_DIGITAL) == LOW) {
    kirimAlarmSensor("gas", gasAdc);
  }

  // C. Sensor Magnetik Pintu MC-38 (Hanya memicu alarm bila Mode ARMED)
  if (isArmed && digitalRead(PIN_MC38_DOOR) == HIGH) {
    kirimAlarmSensor("door", 1);
  }
}

void setup() {
  Serial.begin(115200);
  delay(500);
  Serial.println("\n=== APB ESP32 NODE WARGA (WEBSOCKET + PING 15 DETIK) ===");

  pinMode(PIN_PANIC_BUTTON, INPUT_PULLUP);
  pinMode(PIN_MC38_DOOR, INPUT_PULLUP);
  pinMode(PIN_MQ2_DIGITAL, INPUT_PULLUP);
  pinMode(PIN_BUZZER_LOCAL, OUTPUT);
  pinMode(PIN_LED_INDICATOR, OUTPUT);
  digitalWrite(PIN_BUZZER_LOCAL, LOW);

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  taskWiFi();

  udpDiscover.begin(WS_PORT + 2);
  ws.begin(wsHostAktif.c_str(), WS_PORT, WS_PATH);
  ws.onEvent(onWsEvent);
  ws.setReconnectInterval(2500);
  ws.enableHeartbeat(15000, 3000, 2);
  cariServerLokalUdp();
}

void loop() {
  taskWiFi();
  if (WiFi.status() == WL_CONNECTED) {
    ws.loop();
    cariServerLokalUdp();
    cekBalasanUdp();
    kirimPing15Detik();
    cekSensorFisik();
  }
}
