/* =====================================================================
 *  APB (Aplikasi Panic Button) - FIRMWARE ESP32 NODE WARGA (WEBSOCKET)
 *  Pinout Hardware Aktual (COM11 - Rumah A-01 / Perumahan nung):
 *    - Sensor Gas MQ-2 Digital DO : D4  (GPIO 4,  INPUT_PULLUP, LOW = Gas)
 *    - Sensor Gas MQ-2 Analog  AO : D2  (GPIO 2,  ADC > 1500 = Gas Pekat)
 *    - Sensor Pintu MC-38         : D5  (GPIO 5,  INPUT_PULLUP, HIGH = Terbuka)
 *    - Tombol Panik Fisik         : D18 (GPIO 18, INPUT_PULLUP, LOW = Ditekan,
 *                                        dengan proteksi boot-latch)
 *
 *  Fitur Konektivitas:
 *    - WebSocket Lokal Real-Time (:12212/node) Tanpa MQTT & Tanpa Internet
 *    - UDP Auto-Discovery IP Server Lokal (APB_DISCOVER -> otomatis ketemu IP server)
 *    - Heartbeat Ping-Pong 15 Detik (Watchdog deteksi putus fisik/kabel 15s)
 *    - Fallback HTTP POST (/api/mobile/panic) jika WS sempat terputus
 *    - Kode Unik Anti-Collision (<millis>-APB-<hex6>)
 * =====================================================================
 */

#include <WiFi.h>
#include <WiFiUdp.h>
#include <HTTPClient.h>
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
  { "WIFI_POS_SATPAM",        "PasswordAPB123" },
  { "WIFI_WARGA_APB",         "PasswordAPB123" },
  { "Robot Rakitan Lantai 1", "11223345" }
};
const int JUMLAH_WIFI = sizeof(daftarWiFi) / sizeof(daftarWiFi[0]);

const char*    WS_HOST_DEFAULT = "192.168.20.195"; // Otomatis diperbarui lewat UDP APB_DISCOVER
const uint16_t WS_PORT         = 12212;
const char*    WS_PATH         = "/node";

// Identitas Rumah Warga (sesuai node COM11)
const char* PERUMAHAN_KEY = "nung";
const char* HOUSE_NUMBER  = "A-01";
const char* RESIDENT_NAME = "Warga Nung (Singosari - ESP32)";
const char* NODE_ID       = "esp32-warga-A-01";

// =====================================================================
// 2. DEFINISI PINOUT HARDWARE ESP32 WARGA (SESUAI RANGKAIAN COM11)
// =====================================================================
#define PIN_DO_DIGITAL  4    // D4  -> MQ-2 Digital Out (1: Bersih, 0: Gas)
#define PIN_AO_ANALOG   2    // D2  -> MQ-2 Analog Out (ADC)
#define PIN_DOOR_MC38   5    // D5  -> Sensor Pintu MC-38 (LOW: Tertutup, HIGH: Terbuka)
#define PIN_PANIC_BTN   18   // D18 -> Push Button Panik Fisik ke GND (LOW: Ditekan)

const int           GAS_ANALOG_THRESHOLD = 1500;
const unsigned long PANIC_HOLD_MS        = 300;  // Harus ditekan stabil >= 300ms (bebas noise/bug!)
const unsigned long GAS_HOLD_MS          = 500;  // Gas stabil >= 500ms
const unsigned long DOOR_TRIGGER_HOLD_MS = 800;  // Pintu terbuka stabil >= 800ms
const unsigned long ALARM_COOLDOWN_MS    = 8000;
const unsigned long PING_INTERVAL_MS     = 15000; // Heartbeat aktif setiap 15 detik

// =====================================================================
// 3. STATE & OBJEK WEBSOCKET
// =====================================================================
WebSocketsClient ws;
WiFiUDP          udpDiscover;
String           wsHostAktif = WS_HOST_DEFAULT;
bool             wsTerhubung = false;
bool             isArmed     = true;

// Auto-kalibrasi polaritas tombol panik (mendukung Active-LOW maupun Active-HIGH/NC!)
int  btnIdleState   = HIGH;
int  btnActiveState = LOW;
bool btnAlreadyFired = false;
bool doorAlreadyFired = false;

unsigned long lastAlarmSentTime = 0;
unsigned long lastLogPrintTime  = 0;
unsigned long lastPingSentTime  = 0;
unsigned long btnActiveStartMs  = 0;
unsigned long btnIdleStartMs    = 0;
unsigned long gasActiveStartMs  = 0;
unsigned long doorOpenStartTime = 0;

void onWsEvent(WStype_t type, uint8_t* payload, size_t length);

String buatEventId() {
  uint32_t rnd = esp_random() & 0xFFFFFF;
  char hexBuf[8];
  snprintf(hexBuf, sizeof(hexBuf), "%06X", rnd);
  return String(millis()) + "-APB-" + String(hexBuf);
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
    static unsigned long tLastSwitch = 0;
    if (foundIp.length() > 0 && foundIp != wsHostAktif) {
      wsHostAktif = foundIp;
      Serial.printf("[UDP-DISCOVERY] Server APB ditemukan di %s:%d! Menyambungkan WebSocket...\n",
                    wsHostAktif.c_str(), WS_PORT);
      ws.disconnect();
      ws.begin(wsHostAktif.c_str(), WS_PORT, WS_PATH);
      ws.onEvent(onWsEvent);
      ws.setReconnectInterval(2500);
      ws.enableHeartbeat(15000, 3000, 2);
      tLastSwitch = millis();
    } else if (!wsTerhubung && millis() - tLastSwitch > 6000 && foundIp == wsHostAktif) {
      tLastSwitch = millis();
      Serial.printf("[UDP-DISCOVERY] Server APB siap di %s:%d.\n", wsHostAktif.c_str(), WS_PORT);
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

void prosesPesanWs(const String& text) {
  JsonDocument doc;
  if (deserializeJson(doc, text)) return;
  const char* type = doc["type"] | "";

  // Balas ping 15 detik dari server seketika (mencegah alarm watchdog fisik 15s!)
  if (strcmp(type, "ping") == 0) {
    JsonDocument pong;
    pong["type"]  = "pong";
    pong["ts"]    = doc["ts"] | 0;
    pong["seq"]   = doc["seq"] | 0;
    pong["id"]    = NODE_ID;
    pong["house"] = HOUSE_NUMBER;
    String out;
    serializeJson(pong, out);
    ws.sendTXT(out);
    Serial.printf("[HEARTBEAT-15S] Pong #%d dibalas ke Server Lokal\n", (int)(doc["seq"] | 0));
    return;
  }

  if (strcmp(type, "pong") == 0) return;

  if (strcmp(type, "mode") == 0) {
    String k = String(doc["key"] | "");
    String h = String(doc["house"] | "");
    if ((k == PERUMAHAN_KEY || k == "ALL") && (h == HOUSE_NUMBER || h == "ALL")) {
      String m = String(doc["mode"] | "ARMED");
      isArmed = (m == "ARMED");
      Serial.printf("[MODE] Keamanan rumah %s diubah menjadi: %s\n", HOUSE_NUMBER, isArmed ? "ARMED" : "DISARMED");
    }
    return;
  }
}

void onWsEvent(WStype_t type, uint8_t* payload, size_t length) {
  switch (type) {
    case WStype_CONNECTED:
      wsTerhubung = true;
      Serial.printf("[WS] TERHUBUNG ke Server Lokal ws://%s:%d%s\n", wsHostAktif.c_str(), WS_PORT, WS_PATH);
      kirimHello();
      break;
    case WStype_DISCONNECTED:
      if (wsTerhubung) Serial.println("[WS] Terputus dari Server Lokal, mencoba sambung ulang...");
      wsTerhubung = false;
      break;
    case WStype_TEXT:
      prosesPesanWs(String((char*)payload));
      break;
    default:
      break;
  }
}

// =====================================================================
// 6. KIRIM ALARM SENSOR VIA WEBSOCKET (+ HTTP FALLBACK LOKAL)
// =====================================================================
void kirimAlarmSensor(const char* sensorType, const String& detailMessage, const char* priority, int val = 0) {
  if (millis() - lastAlarmSentTime < ALARM_COOLDOWN_MS) return;
  lastAlarmSentTime = millis();

  String eventId = buatEventId();
  Serial.printf(">>> [ALARM %s] %s [%s]\n", priority, detailMessage.c_str(), eventId.c_str());

  if (wsTerhubung) {
    JsonDocument doc;
    doc["type"]       = "sensor";
    doc["eventId"]    = eventId;
    doc["key"]        = PERUMAHAN_KEY;
    doc["house"]      = HOUSE_NUMBER;
    doc["name"]       = RESIDENT_NAME;
    doc["sensorType"] = sensorType;
    doc["message"]    = detailMessage;
    doc["priority"]   = priority;
    doc["value"]      = val;
    String out;
    serializeJson(doc, out);
    ws.sendTXT(out);
    Serial.printf("[WS] Alarm sensor terkirim: %s\n", out.c_str());
    return;
  }

  // Fallback HTTP cepat ke server lokal bila WS sedang reconnect
  if (WiFi.status() == WL_CONNECTED) {
    HTTPClient http;
    String url = "http://" + wsHostAktif + ":" + String(WS_PORT) + "/api/mobile/panic";
    http.begin(url);
    http.setConnectTimeout(700);
    http.setTimeout(1000);
    http.addHeader("Content-Type", "application/json");
    JsonDocument doc;
    doc["eventId"]     = eventId;
    doc["key"]         = PERUMAHAN_KEY;
    doc["name"]        = RESIDENT_NAME;
    doc["houseNumber"] = HOUSE_NUMBER;
    doc["message"]     = detailMessage;
    doc["priority"]    = priority;
    String body;
    serializeJson(doc, body);
    int code = http.POST(body);
    Serial.printf("[HTTP-FALLBACK] %s -> HTTP %d\n", url.c_str(), code);
    http.end();
  }
}

// =====================================================================
// 7. KONEKSI MULTI-WIFI
// =====================================================================
void taskWiFi() {
  static unsigned long tCek = 0;
  if (WiFi.status() == WL_CONNECTED) return;
  if (tCek != 0 && millis() - tCek < 4000) return;
  tCek = millis();

  wsTerhubung = false;
  for (int i = 0; i < JUMLAH_WIFI; i++) {
    Serial.printf("[WiFi] Mencoba konek ke: %s ...\n", daftarWiFi[i].ssid);
    if (strlen(daftarWiFi[i].password) == 0) WiFi.begin(daftarWiFi[i].ssid);
    else WiFi.begin(daftarWiFi[i].ssid, daftarWiFi[i].password);

    int attempts = 0;
    while (WiFi.status() != WL_CONNECTED && attempts < 15) {
      delay(400);
      Serial.print(".");
      attempts++;
    }
    if (WiFi.status() == WL_CONNECTED) {
      Serial.printf("\n[WiFi] TERHUBUNG ke %s | IP: %s | GW: %s\n",
                    daftarWiFi[i].ssid,
                    WiFi.localIP().toString().c_str(),
                    WiFi.gatewayIP().toString().c_str());
      return;
    }
    Serial.println(" [Gagal]");
    WiFi.disconnect();
    delay(200);
  }
}

// =====================================================================
// 8. SETUP & LOOP UTAMA
// =====================================================================
void setup() {
  Serial.begin(115200);
  delay(800);

  Serial.println("\n==================================================");
  Serial.println("  APB - ESP32 WARGA WEBSOCKET + PING 15 DETIK");
  Serial.println("  Perumahan    : " + String(PERUMAHAN_KEY) + " | Rumah: " + String(HOUSE_NUMBER));
  Serial.println("  Sensor Gas   : D4 (DO) | D2 (AO)");
  Serial.println("  Sensor Pintu : D5 (MC-38 ke GND)");
  Serial.println("  Tombol Panik : D18 (Push Button ke GND)");
  Serial.println("==================================================");

  pinMode(PIN_DO_DIGITAL, INPUT_PULLUP);
  pinMode(PIN_AO_ANALOG, INPUT);
  pinMode(PIN_DOOR_MC38, INPUT_PULLUP);
  pinMode(PIN_PANIC_BTN, INPUT_PULLUP);

  // Auto-kalibrasi polaritas Tombol Panik (D18) saat boot (10 sampel)
  int highCnt = 0;
  for (int i = 0; i < 10; i++) {
    if (digitalRead(PIN_PANIC_BTN) == HIGH) highCnt++;
    delay(10);
  }
  btnIdleState   = (highCnt >= 5) ? HIGH : LOW;
  btnActiveState = (btnIdleState == HIGH) ? LOW : HIGH;
  Serial.printf("[TOMBOL D18] Auto-kalibrasi: Idle=%s, Tekan=%s (Hold >= %lums)\n",
                btnIdleState == HIGH ? "HIGH(1)" : "LOW(0)",
                btnActiveState == HIGH ? "HIGH(1)" : "LOW(0)",
                PANIC_HOLD_MS);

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
    kirimPing15Detik();
    cariServerLokalUdp();
    cekBalasanUdp();
  }

  // Perintah serial cepat ('s' = cetak status koneksi & sensor)
  if (Serial.available()) {
    char c = Serial.read();
    if (c == 's' || c == 'S') {
      Serial.printf("[STATUS] WiFi=%d (%s) SSID=%s WS=%d Host=%s:%d Armed=%d\n",
                    (int)WiFi.status(), WiFi.localIP().toString().c_str(),
                    WiFi.SSID().c_str(), (int)wsTerhubung,
                    wsHostAktif.c_str(), WS_PORT, (int)isArmed);
    }
  }

  // 1. Baca Tombol Panik Fisik (D18): Auto-kalibrasi polaritas + Hold >= 300ms + 1x per tekan!
  int btn_raw = digitalRead(PIN_PANIC_BTN);
  bool btnTriggered = false;
  if (btn_raw == btnActiveState) {
    btnIdleStartMs = 0;
    if (btnActiveStartMs == 0) btnActiveStartMs = millis();
    if (!btnAlreadyFired && (millis() - btnActiveStartMs >= PANIC_HOLD_MS)) {
      btnAlreadyFired = true;
      btnTriggered = true;
    }
  } else {
    btnActiveStartMs = 0;
    if (btnAlreadyFired) {
      if (btnIdleStartMs == 0) btnIdleStartMs = millis();
      if (millis() - btnIdleStartMs >= 200) {
        btnAlreadyFired = false; // Siap ditekan lagi setelah dilepas stabil 200ms
      }
    }
  }

  // 2. Baca Sensor Gas (D4 DO, D2 AO) dengan debounce stabil >= 500ms
  int do_digital = digitalRead(PIN_DO_DIGITAL);
  int ao_analog  = analogRead(PIN_AO_ANALOG);
  bool gasRaw = (do_digital == LOW || ao_analog > GAS_ANALOG_THRESHOLD);
  bool gasTriggered = false;
  if (gasRaw) {
    if (gasActiveStartMs == 0) gasActiveStartMs = millis();
    else if (millis() - gasActiveStartMs >= GAS_HOLD_MS) gasTriggered = true;
  } else {
    gasActiveStartMs = 0;
  }

  // 3. Baca Sensor Pintu MC-38 (D5, HIGH = Terbuka, debounce 800ms, 1x per buka saat ARMED)
  int door_raw = digitalRead(PIN_DOOR_MC38);
  bool doorTriggered = false;
  if (isArmed && door_raw == HIGH) {
    if (doorOpenStartTime == 0) doorOpenStartTime = millis();
    else if (!doorAlreadyFired && (millis() - doorOpenStartTime >= DOOR_TRIGGER_HOLD_MS)) {
      doorAlreadyFired = true;
      doorTriggered = true;
    }
  } else {
    doorOpenStartTime = 0;
    doorAlreadyFired = false;
  }

  if (btnTriggered) {
    kirimAlarmSensor("button", "DARURAT: TOMBOL PANIK FISIK DITEKAN (PIN D18)!", "darurat", 1);
  } else if (gasTriggered) {
    kirimAlarmSensor("gas", "PERINGATAN: KEBOCORAN GAS TERDETEKSI (D4/D2)!", "darurat", ao_analog);
  } else if (doorTriggered) {
    kirimAlarmSensor("door", "PERINGATAN: PINTU / JENDELA TERBUKA (MC-38 PIN D5)!", "penting", 1);
  }

  if (millis() - lastLogPrintTime >= 3000) {
    lastLogPrintTime = millis();
    Serial.printf("[WARGA %s] WS:%s (%s) | BTN(D18):%d (Aktif=%d) | GAS-DO(D4):%d | PINTU(D5):%d\n",
                  HOUSE_NUMBER,
                  wsTerhubung ? "OK" : "OFFLINE",
                  wsHostAktif.c_str(),
                  btn_raw, btnActiveState,
                  do_digital, door_raw);
  }
}
