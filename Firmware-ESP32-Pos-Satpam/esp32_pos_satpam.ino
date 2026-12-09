// =====================================================================
// esp32_pos_satpam.ino — ESP32 Guard Post - Multi-Alarm Carousel (Triple Redundancy)
// Direkonstruksi dari firmware di dalam flash ESP32 (COM6, app0 @ 0x10000)
//
// Fitur Utama:
//   - Layar IPS 240x240 ST7789 (GMT130, tanpa CS) + Buzzer + Relay lampu + LED
//   - Multi-Alarm Carousel (hingga 10 alarm aktif bergantian tiap 3.5 detik)
//   - TRIPLE REDUNDANCY INPUT:
//       1. WebSocket Client Lokal (172.168.10.20:3000/node)
//       2. Firebase Realtime Database Stream (/perumahan/<key>/buzzers/main)
//       3. HTTP Polling REST API (http://78.154.103.39:12212/api/mobile/status)
//
// Library (Arduino Library Manager):
//   - WebSockets                         by Markus Sattler (Links2004)
//   - Firebase Arduino Client Library    by Mobizt (Firebase_ESP_Client)
//   - ArduinoJson                        by Benoit Blanchon (v7.x)
//   - Adafruit ST7735 and ST7789 Library + Adafruit GFX Library
//
// Board: ESP32 Dev Module, Baudrate Serial Monitor: 115200
//
// PIN WIRING:
//   Layar : SCK=18  SDA=23  RES=4  DC=16  BLK=5  VCC=3V3  GND=GND
//   Buzzer: (+)=13  (-)=GND
//   Relay : IN=26   VCC=5V  GND=GND
//   LED   : GPIO2 (onboard LED)
// =====================================================================

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <WiFiUdp.h>
#include <HTTPClient.h>
#include <WebSocketsClient.h>
#include <Firebase_ESP_Client.h>
#include "addons/RTDBHelper.h"
#include <ArduinoJson.h>
#include <SPI.h>
#include <Adafruit_GFX.h>
#include <Adafruit_ST7789.h>
#include <time.h>

// ------------------------- KONFIGURASI WIFI & SERVER -------------------------
struct WiFiCredential {
  const char* ssid;
  const char* password;
};

WiFiCredential daftarWiFi[] = {
  { "WIFI_POS_SATPAM",        "PasswordAPB123" },
  { "Robot Rakitan Lantai 1", "11223345" }
};
const int JUMLAH_WIFI = sizeof(daftarWiFi) / sizeof(daftarWiFi[0]);

// 1. Konfigurasi WebSocket Lokal (Unified Server Port 12212 + Auto-Discovery UDP Tanpa Internet!)
const char*    WS_HOST_DEFAULT = "192.168.20.195"; // Otomatis diperbarui lewat UDP Broadcast APB_DISCOVER!
const uint16_t WS_PORT         = 12212;
const char*    WS_PATH         = "/node";
const char*    NODE_ID         = "pos-satpam";
const char*    NODE_KEY        = "ALL";

// Target Perumahan ("ALL" = pantau semua perumahan, atau spesifik misal "malang")
const char* PERUMAHAN_KEY = "ALL";

// 2. Host aktif & URL Status Server Lokal (otomatis mengikuti IP server lokal yang ditemukan)
String wsHostAktif       = WS_HOST_DEFAULT;
String apiStatusUrlAktif = String("http://") + WS_HOST_DEFAULT + ":12212/api/mobile/status";
String serverLineMode    = "dual"; // "websocket" | "firebase" | "dual"
bool   internetTersedia  = false;
WiFiUDP udpDiscover;

// 3. Konfigurasi Firebase Realtime Database
#define FIREBASE_API_KEY "AIzaSyBBm--wO7eoQYcATHbvSyS1cZQ9nSw4Tow"
#define FIREBASE_URL     "https://panic-button-1796d-2ffb2-default-rtdb.asia-southeast1.firebasedatabase.app"

// ------------------------- PIN & HARDWARE -------------------------
const int TFT_DC  = 16;
const int TFT_RST = 4;
const int TFT_BLK = 5;

const int PIN_BUZZER      = 13;
const int PIN_RELAY       = 26;
const int PIN_LED         = 2;
const int PIN_BTN_SELESAI = 27; // Push Button fisik "Selesai" (ke GND, INPUT_PULLUP, Aktif LOW)

const bool RELAY_AKTIF_HIGH = true;
const bool BUZZER_PASIF     = true;
const bool BUZZER_AKTIF_LOW = false;
const int  NADA_PASIF       = 2500;
const int  LEDC_RES         = 8;
const int  LEDC_CHANNEL     = 0;

// Konfigurasi Layar ST7789
const bool    TFT_INVERT_WARNA = false;
const uint8_t MODE_SPI_LAYAR[] = { SPI_MODE0, SPI_MODE1, SPI_MODE2, SPI_MODE3 };
int idxModeLayar = 3;

// ------------------------- OBJEK -------------------------
Adafruit_ST7789  tft(&SPI, -1, TFT_DC, TFT_RST);
WebSocketsClient ws;
FirebaseData     fbdoStream;
FirebaseAuth     fbAuth;
FirebaseConfig   fbConfig;

// ------------------------- STATE ALARM & CAROUSEL -------------------------
struct AlarmItem {
  String key;
  String perumahan;
  String rumah;
  String sumber;
  String priority;
  String waktu;
};

const int MAX_ALARMS = 10;
AlarmItem daftarAlarm[MAX_ALARMS];
int jumlahAlarmAktif = 0;
int idxCarousel      = 0;
unsigned long tCarousel = 0;

bool wsTerhubung = false;
bool fbTerhubung = false;

bool   alarmOn        = false;
String alarmKeyAktif  = "";
String alarmRumah     = "-";
String alarmSumber    = "-";
String alarmPerumahan = "-";
String alarmEventId   = "-";
unsigned long tAlarmMulai = 0;

// Ring Buffer Kode Unik Anti-Collision (mencegah input double Firebase + WebSocket)
const int MAX_SEEN_IDS = 16;
String seenEventIds[MAX_SEEN_IDS];
int idxSeenId = 0;

bool sudahDiproses(const String& id) {
  if (id.length() == 0 || id == "-") return false;
  for (int i = 0; i < MAX_SEEN_IDS; i++) {
    if (seenEventIds[i] == id) {
      Serial.printf("[ANTI-COLLISION] Kode unik %s sudah diproses, abaikan input ganda!\n", id.c_str());
      return true;
    }
  }
  seenEventIds[idxSeenId] = id;
  idxSeenId = (idxSeenId + 1) % MAX_SEEN_IDS;
  return false;
}

// Pola buzzer: durasi ON, OFF, ON, OFF ... (ms)
const unsigned int POLA_TOMBOL[]  = { 150, 100 };
const unsigned int POLA_ASAP[]    = { 800, 300 };
const unsigned int POLA_PINTU[]   = { 150, 100, 150, 900 };
const unsigned int POLA_OFFLINE[] = { 100, 1900 };

const unsigned int* pola = POLA_TOMBOL;
int  panjangPola = 2;
int  langkahPola = 0;
unsigned long tPola = 0;
bool polaBaru = true;

bool lampuState = false;
bool ledState   = false;
unsigned long tLampu = 0, tLed = 0, tLayar = 0;
String sigLayar = "";
int lastKedipAlarm = -1;

// Interrupt & auto-kalibrasi polaritas untuk tombol fisik "Selesai" (mendukung tombol Active-LOW maupun Active-HIGH/NC!)
volatile bool btnSelesaiChanged = false;
volatile unsigned long tLastBtnIsr = 0;
int  btnSelesaiIdle   = HIGH;
int  btnSelesaiActive = LOW;

void IRAM_ATTR isrTombolSelesai() {
  unsigned long now = millis();
  if (now - tLastBtnIsr > 40) {
    btnSelesaiChanged = true;
    tLastBtnIsr = now;
  }
}

// Deklarasi awal fungsi
void syncFromApi();

// ------------------------- KONTROL OUTPUT -------------------------
void relay(bool on) {
  digitalWrite(PIN_RELAY, (on == RELAY_AKTIF_HIGH) ? HIGH : LOW);
}

void buzzerInit() {
  if (BUZZER_PASIF) {
#if defined(ESP_ARDUINO_VERSION_MAJOR) && (ESP_ARDUINO_VERSION_MAJOR >= 3)
    ledcAttach(PIN_BUZZER, NADA_PASIF, LEDC_RES);
#else
    ledcSetup(LEDC_CHANNEL, NADA_PASIF, LEDC_RES);
    ledcAttachPin(PIN_BUZZER, LEDC_CHANNEL);
#endif
  } else {
    pinMode(PIN_BUZZER, OUTPUT);
  }
}

void buzzer(bool on) {
  if (BUZZER_PASIF) {
    int hz = on ? NADA_PASIF : 0;
#if defined(ESP_ARDUINO_VERSION_MAJOR) && (ESP_ARDUINO_VERSION_MAJOR >= 3)
    ledcWriteTone(PIN_BUZZER, hz);
#else
    ledcWriteTone(LEDC_CHANNEL, hz);
#endif
  } else {
    digitalWrite(PIN_BUZZER, (on != BUZZER_AKTIF_LOW) ? HIGH : LOW);
  }
}

void inisialisasiLayar() {
  tft.init(240, 240, MODE_SPI_LAYAR[idxModeLayar]);
  tft.setSPISpeed(20000000);
  tft.setRotation(0);
  if (TFT_INVERT_WARNA) tft.invertDisplay(true);
  tft.fillScreen(ST77XX_BLACK);
}

void pilihPola(const String& s) {
  String low = s;
  low.toLowerCase();
  if (low.indexOf("asap") >= 0 || low.indexOf("gas") >= 0) {
    pola = POLA_ASAP;    panjangPola = 2;
  } else if (low.indexOf("pintu") >= 0 || low.indexOf("door") >= 0) {
    pola = POLA_PINTU;   panjangPola = 4;
  } else if (low.indexOf("offline") >= 0) {
    pola = POLA_OFFLINE; panjangPola = 2;
  } else {
    pola = POLA_TOMBOL;  panjangPola = 2;
  }
}

String teksSumber(const String& s) {
  String low = s;
  low.toLowerCase();
  if (low.indexOf("pintu") >= 0 || low.indexOf("door") >= 0)     return "PINTU DIBUKA";
  if (low.indexOf("asap") >= 0 || low.indexOf("gas") >= 0)       return "ASAP / GAS";
  if (low.indexOf("tombol") >= 0 || low.indexOf("button") >= 0)  return "TOMBOL PANIK";
  if (low.indexOf("offline") >= 0)                               return "NODE OFFLINE";
  if (low.indexOf("app") >= 0 || low.indexOf("mobile") >= 0)     return "APLIKASI WARGA";
  if (s.length() > 14) return s.substring(0, 14);
  return s;
}

void nyalakanAlarm(const String& rumah, const String& sumber, const String& perumahan = "-") {
  if (rumah.length() && rumah != "-")         alarmRumah     = rumah;
  if (sumber.length() && sumber != "-")       alarmSumber    = sumber;
  if (perumahan.length() && perumahan != "-") alarmPerumahan = perumahan;

  if (!alarmOn) tAlarmMulai = millis();
  alarmOn     = true;
  pilihPola(alarmSumber);
  polaBaru    = true;
  langkahPola = 0;
  lampuState  = false;
  tLampu      = 0;
  sigLayar    = "";
  lastKedipAlarm = -1;

  Serial.printf("!!! [ALARM ON] RUMAH: %s | PERUMAHAN: %s | SUMBER: %s\n",
                alarmRumah.c_str(), alarmPerumahan.c_str(), teksSumber(alarmSumber).c_str());
}

void matikanAlarm() {
  if (alarmOn) Serial.println("--- [ALARM SELESAI / SEMUA BERSIH]");
  alarmOn          = false;
  jumlahAlarmAktif = 0;
  idxCarousel      = 0;
  alarmKeyAktif    = "";
  alarmRumah       = "-";
  alarmSumber      = "-";
  alarmPerumahan   = "-";
  buzzer(false);
  relay(false);
  lampuState     = false;
  sigLayar       = "";
  lastKedipAlarm = -1;
}

// ------------------------- TES HARDWARE & MODE LAYAR -------------------------
void tesHardware() {
  Serial.println("[TES] layar merah/hijau/biru, LED, buzzer 2 bip, relay klik...");
  digitalWrite(PIN_LED, HIGH);
  relay(true);

  tft.fillScreen(ST77XX_RED);
  buzzer(true);  delay(250);
  buzzer(false); delay(120);
  tft.fillScreen(ST77XX_GREEN);
  buzzer(true);  delay(250);
  buzzer(false); delay(120);
  tft.fillScreen(ST77XX_BLUE);
  delay(250);
  relay(false);

  tft.fillScreen(ST77XX_BLACK);
  tft.setTextColor(ST77XX_WHITE);
  tft.setTextSize(3);
  tft.setCursor(20, 90);  tft.print("TES LAYAR");
  tft.setCursor(20, 130); tft.printf("MODE SPI %d", idxModeLayar);
  delay(800);

  digitalWrite(PIN_LED, LOW);
  sigLayar       = "";
  lastKedipAlarm = -1;
  Serial.println("[TES] selesai");
}

void gantiModeLayar() {
  idxModeLayar = (idxModeLayar + 1) % 4;
  Serial.printf("[LAYAR] mencoba SPI_MODE%d ...\n", idxModeLayar);
  inisialisasiLayar();
  tft.fillScreen(ST77XX_RED);   delay(350);
  tft.fillScreen(ST77XX_GREEN); delay(350);
  tft.fillScreen(ST77XX_BLUE);  delay(350);
  tft.fillScreen(ST77XX_BLACK);
  tft.setTextColor(ST77XX_WHITE);
  tft.setTextSize(4);
  tft.setCursor(20, 90);
  tft.printf("MODE %d", idxModeLayar);
  delay(1200);
  sigLayar       = "";
  lastKedipAlarm = -1;
}

// ======================= AUTO-DISCOVERY SERVER LOKAL VIA UDP (TANPA INTERNET!) =======================
void cariServerLokalUdp() {
  if (WiFi.status() != WL_CONNECTED || wsTerhubung) return;
  static unsigned long tLastDiscover = 0;
  if (tLastDiscover != 0 && millis() - tLastDiscover < 5000) return;
  tLastDiscover = millis();

  udpDiscover.beginPacket(IPAddress(255, 255, 255, 255), WS_PORT);
  udpDiscover.print("APB_DISCOVER");
  udpDiscover.endPacket();

  // Juga kirim ke broadcast subnet lokal (mis. 10.173.144.255 / 192.168.x.255)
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

  String resp = String(buf);
  if (resp.indexOf("APB_SERVER") >= 0) {
    String foundIp = udpDiscover.remoteIP().toString();
    static unsigned long tLastUdpSwitch = 0;
    if (foundIp.length() > 0 && foundIp != wsHostAktif) {
      wsHostAktif       = foundIp;
      apiStatusUrlAktif = "http://" + wsHostAktif + ":" + String(WS_PORT) + "/api/mobile/status";
      Serial.printf("[UDP-DISCOVERY] Server APB Lokal ditemukan di %s:%d! Menyambungkan WebSocket...\n",
                    wsHostAktif.c_str(), WS_PORT);
      ws.disconnect();
      ws.begin(wsHostAktif.c_str(), WS_PORT, WS_PATH);
      ws.onEvent(onWsEvent);
      ws.setReconnectInterval(2500);
      ws.enableHeartbeat(15000, 3000, 2);
      tLastUdpSwitch = millis();
    } else if (!wsTerhubung && millis() - tLastUdpSwitch > 6000 && foundIp == wsHostAktif) {
      tLastUdpSwitch = millis();
      Serial.printf("[UDP-DISCOVERY] Server APB Lokal siap di %s:%d (WebSocket siap terhubung).\n",
                    wsHostAktif.c_str(), WS_PORT);
    }
  }
}

// ======================= INPUT 1: HTTP POLLING STATUS SERVER LOKAL =======================
bool apiLokalTerjangkau = true;

void syncFromApi() {
  if (WiFi.status() != WL_CONNECTED) return;

  HTTPClient http;
  http.begin(apiStatusUrlAktif);
  http.setConnectTimeout(600);
  http.setTimeout(800);
  int httpCode = http.GET();

  if (httpCode == 200) {
    apiLokalTerjangkau = true;
    String payload = http.getString();
    JsonDocument doc;
    if (!deserializeJson(doc, payload)) {
      if (doc["lineMode"].is<const char*>()) {
        serverLineMode = String(doc["lineMode"].as<const char*>());
      }
      internetTersedia = doc["online"] | false;
      JsonArray arr = doc["alarms"].as<JsonArray>();
      int count = 0;

      for (JsonObject obj : arr) {
        String key = String(obj["key"] | "");
        bool cocok = (String(PERUMAHAN_KEY) == "ALL") || (key == String(PERUMAHAN_KEY));

        if (cocok && count < MAX_ALARMS) {
          daftarAlarm[count].key       = key;
          daftarAlarm[count].perumahan = String(obj["perumahanNama"] | key.c_str());
          daftarAlarm[count].rumah     = String(obj["houseNumber"]   | "?");
          daftarAlarm[count].sumber    = String(obj["message"]       | obj["priority"] | "darurat");
          daftarAlarm[count].priority  = String(obj["priority"]      | "darurat");
          daftarAlarm[count].waktu     = String(obj["time"]          | "");
          count++;
        }
      }

      jumlahAlarmAktif = count;
      if (jumlahAlarmAktif > 0) {
        if (idxCarousel >= jumlahAlarmAktif) idxCarousel = 0;
        alarmKeyAktif  = daftarAlarm[idxCarousel].key;
        alarmRumah     = daftarAlarm[idxCarousel].rumah;
        alarmSumber    = daftarAlarm[idxCarousel].sumber;
        alarmPerumahan = daftarAlarm[idxCarousel].perumahan;

        if (!alarmOn) {
          nyalakanAlarm(alarmRumah, alarmSumber, alarmPerumahan);
        }
      } else if (alarmOn) {
        matikanAlarm();
      }
    }
  } else {
    apiLokalTerjangkau = false;
  }
  http.end();
}

// ======================= LINE 1: FIREBASE RTDB STREAM =======================
void streamCallback(FirebaseStream data) {
  fbTerhubung = true;
  Serial.printf("[FIREBASE STREAM] Path: %s | Tipe: %s\n",
                data.dataPath().c_str(), data.dataType().c_str());

  String st      = "";
  String prio    = "darurat";
  String eventId = "";
  String keyFb   = "";
  String rumahFb = "";
  String perumFb = "";
  String msgFb   = "";

  if (data.dataTypeEnum() == fb_esp_rtdb_data_type_json) {
    FirebaseJson &json = data.jsonObject();
    FirebaseJsonData res;
    if (json.get(res, "state"))         st      = res.stringValue;
    if (json.get(res, "priority"))      prio    = res.stringValue;
    if (json.get(res, "eventId"))       eventId = res.stringValue;
    if (json.get(res, "key"))           keyFb   = res.stringValue;
    if (json.get(res, "houseNumber"))   rumahFb = res.stringValue;
    if (json.get(res, "perumahanNama")) perumFb = res.stringValue;
    if (json.get(res, "message"))       msgFb   = res.stringValue;
    if (eventId.length() == 0 && json.get(res, "actionId")) eventId = res.stringValue;
  } else if (data.dataTypeEnum() == fb_esp_rtdb_data_type_string) {
    st = data.stringData();
  }

  st.toLowerCase();
  if (st == "on" || st == "1") {
    if (sudahDiproses(eventId)) return;
    alarmEventId = eventId;
    if (keyFb.length())   alarmKeyAktif  = keyFb;
    if (rumahFb.length()) alarmRumah     = rumahFb;
    if (perumFb.length()) alarmPerumahan = perumFb;
    syncFromApi();
    if (!alarmOn) {
      nyalakanAlarm(alarmRumah, msgFb.length() ? msgFb : prio, alarmPerumahan);
    }
  } else if (st == "off" || st == "0") {
    if (sudahDiproses(eventId)) return;
    matikanAlarm();
  }
}

void streamTimeoutCallback(bool timeout) {
  if (timeout) {
    Serial.println("[FIREBASE] Stream keep-alive...");
  }
  fbTerhubung = (WiFi.status() == WL_CONNECTED && internetTersedia && serverLineMode != "websocket");
}

// Sinkronkan Pengaturan Server dari Firebase Cloud (server_settings/config) bila internet tersedia!
void syncServerSettingsFromFirebase() {
  if (WiFi.status() != WL_CONNECTED || !internetTersedia) return;
  WiFiClientSecure secClient;
  secClient.setInsecure();
  HTTPClient http;
  String url = String(FIREBASE_URL) + "/server_settings/config.json";
  http.begin(secClient, url);
  http.setConnectTimeout(1500);
  http.setTimeout(2000);
  if (http.GET() == 200) {
    JsonDocument doc;
    if (!deserializeJson(doc, http.getString())) {
      if (doc["lineMode"].is<const char*>()) {
        serverLineMode = String(doc["lineMode"].as<const char*>());
      }
      String cloudHost = String(doc["serverHost"] | "");
      uint16_t cloudPort = doc["serverPort"] | WS_PORT;
      if (!wsTerhubung && cloudHost.length() > 0 && cloudHost != "localhost" && cloudHost != wsHostAktif) {
        wsHostAktif = cloudHost;
        apiStatusUrlAktif = "http://" + wsHostAktif + ":" + String(cloudPort) + "/api/mobile/status";
        Serial.printf("[FIREBASE-SYNC] Auto-Discovery IP Server dari Cloud: %s:%d (mode=%s)\n",
                      wsHostAktif.c_str(), cloudPort, serverLineMode.c_str());
        ws.disconnect();
        ws.begin(wsHostAktif.c_str(), cloudPort, WS_PATH);
        ws.onEvent(onWsEvent);
      }
    }
  } else {
    apiLokalTerjangkau = false;
  }
  http.end();
}

bool fbSudahInit = false;

void setupFirebase() {
  if (WiFi.status() != WL_CONNECTED || fbSudahInit) return;
  if (serverLineMode == "websocket") return; // Mode lokal saja: jangan blokir loop dengan DNS internet!

  // Cek DNS host Firebase RTDB yang sebenarnya (memiliki A-record IPv4 valid)
  IPAddress testIp;
  if (!WiFi.hostByName("panic-button-1796d-2ffb2-default-rtdb.asia-southeast1.firebasedatabase.app", testIp)) {
    internetTersedia = false;
    fbTerhubung = false;
    Serial.println("[OFFLINE-LAN] Tidak ada internet/DNS Firebase: fokus ke WebSocket Lokal!");
    return;
  }
  internetTersedia = true;
  fbSudahInit = true;

  Serial.printf("[FIREBASE] DNS OK (%s), inisialisasi Firebase Client...\n", testIp.toString().c_str());
  configTime(7 * 3600, 0, "pool.ntp.org", "time.google.com");

  fbConfig.api_key           = FIREBASE_API_KEY;
  fbConfig.database_url      = FIREBASE_URL;
  fbConfig.signer.test_mode  = true;
  fbConfig.cert.data         = NULL;

  fbdoStream.setBSSLBufferSize(2048, 1024);
  fbdoStream.setResponseSize(1024);

  Firebase.begin(&fbConfig, &fbAuth);
  Firebase.reconnectWiFi(true);
  delay(500);

  String streamPath = (String(PERUMAHAN_KEY) == "ALL")
                        ? String("/server_settings/active_alarm")
                        : ("/perumahan/" + String(PERUMAHAN_KEY) + "/buzzers/main");
  Serial.printf("[FIREBASE] Membuka stream ke: %s\n", streamPath.c_str());

  if (!Firebase.RTDB.beginStream(&fbdoStream, streamPath.c_str())) {
    Serial.printf("[FIREBASE GAGAL] %s\n", fbdoStream.errorReason().c_str());
  } else {
    fbTerhubung = true;
    Serial.println("[FIREBASE SUKSES] Stream buzzer aktif!");
  }

  Firebase.RTDB.setStreamCallback(&fbdoStream, streamCallback, streamTimeoutCallback);
}

// ======================= LINE 2: WEBSOCKET CLIENT LOKAL (/node) =======================
void prosesPesan(const String& json) {
  Serial.printf("[WS PESAN] %s\n", json.c_str());
  JsonDocument doc;
  if (deserializeJson(doc, json)) {
    Serial.println("JSON tidak valid");
    return;
  }

  const char* type = doc["type"] | "";
  if (strcmp(type, "ping") == 0) {
    JsonDocument pong;
    pong["type"] = "pong";
    pong["ts"]   = doc["ts"] | 0;
    pong["seq"]  = doc["seq"] | 0;
    pong["id"]   = NODE_ID;
    String out;
    serializeJson(pong, out);
    ws.sendTXT(out);
    return;
  }
  if (strcmp(type, "pong") == 0) return;
  if (strcmp(type, "welcome") == 0 || strcmp(type, "line_mode") == 0 || strcmp(type, "server_settings") == 0) {
    if (doc["lineMode"].is<const char*>()) {
      serverLineMode = String(doc["lineMode"].as<const char*>());
      Serial.printf("[WS] Mode jalur aktif di server: %s\n", serverLineMode.c_str());
    } else if (doc["settings"]["lineMode"].is<const char*>()) {
      serverLineMode = String(doc["settings"]["lineMode"].as<const char*>());
      Serial.printf("[WS-SYNC] Pengaturan server diterima: lineMode=%s\n", serverLineMode.c_str());
    }
    return;
  }
  if (strcmp(type, "alarm") != 0) return;

  String eventId = String(doc["eventId"] | doc["actionId"] | "");
  String state = String(doc["state"] | "");
  if (state == "ON" || state == "on" || state == "1") {
    if (sudahDiproses(eventId)) return;
    alarmEventId = eventId;
    String k = String(doc["key"]       | "");
    String r = String(doc["rumah"]     | doc["houseNumber"]   | "-");
    String s = String(doc["sumber"]    | doc["message"]       | doc["source"] | "tombol");
    String p = String(doc["perumahan"] | doc["perumahanNama"] | PERUMAHAN_KEY);
    if (k.length() && k != "ALL") alarmKeyAktif = k;
    nyalakanAlarm(r, s, p);
  } else {
    if (sudahDiproses(eventId)) return;
    matikanAlarm();
  }
}

void kirimHello() {
  JsonDocument doc;
  doc["type"] = "hello";
  doc["role"] = "pos";
  doc["id"]   = NODE_ID;
  doc["key"]  = NODE_KEY;
  String out;
  serializeJson(doc, out);
  ws.sendTXT(out);
  Serial.printf("[WS] kirim %s\n", out.c_str());
}

void onWsEvent(WStype_t type, uint8_t* payload, size_t length) {
  switch (type) {
    case WStype_CONNECTED:
      wsTerhubung = true;
      Serial.println("[WS] terhubung ke server");
      kirimHello();
      break;
    case WStype_DISCONNECTED:
      if (wsTerhubung) Serial.println("[WS] terputus, mencoba lagi...");
      wsTerhubung = false;
      break;
    case WStype_TEXT:
      prosesPesan(String((char*)payload));
      break;
    default:
      break;
  }
}

// ------------------------- KONEKSI MULTI-WIFI -------------------------
void taskWiFi() {
  static unsigned long tCek = 0;
  if (millis() - tCek < 4000) return;
  tCek = millis();

  wl_status_t st = WiFi.status();
  if (st == WL_CONNECTED) return;

  wsTerhubung = false;
  fbTerhubung = false;
  Serial.printf("[WiFi] belum tersambung (status %d), mencoba koneksi ulang...\n", (int)st);

  for (int i = 0; i < JUMLAH_WIFI; i++) {
    Serial.printf("[WiFi] Mencoba: %s ...\n", daftarWiFi[i].ssid);
    if (strlen(daftarWiFi[i].password) == 0) {
      WiFi.begin(daftarWiFi[i].ssid);
    } else {
      WiFi.begin(daftarWiFi[i].ssid, daftarWiFi[i].password);
    }

    int attempts = 0;
    while (WiFi.status() != WL_CONNECTED && attempts < 15) {
      delay(400);
      Serial.print(".");
      attempts++;
    }

    if (WiFi.status() == WL_CONNECTED) {
      Serial.printf("\n[WiFi] Berhasil konek ke %s (IP: %s)!\n",
                    daftarWiFi[i].ssid, WiFi.localIP().toString().c_str());
      return;
    }

    Serial.println(" [Gagal/Lewati]");
    WiFi.disconnect();
    delay(200);
  }
}

// ------------------------- TASK OUTPUT & TAMPILAN LAYAR -------------------------
void taskLampu() {
  if (!alarmOn) return;
  if (tLampu == 0 || millis() - tLampu >= 400) {
    tLampu = millis();
    lampuState = !lampuState;
    relay(lampuState);
  }
}

void taskBuzzer() {
  if (!alarmOn) return;
  if (polaBaru || millis() - tPola >= pola[langkahPola]) {
    if (!polaBaru) langkahPola = (langkahPola + 1) % panjangPola;
    polaBaru = false;
    tPola = millis();
    buzzer(langkahPola % 2 == 0);
  }
}

void taskLedStatus() {
  unsigned long periode = (wsTerhubung || fbTerhubung) ? 1000 : 200;
  if (millis() - tLed >= periode) {
    tLed = millis();
    ledState = !ledState;
    digitalWrite(PIN_LED, ledState);
  }
}

void taskLayar() {
  if (millis() - tLayar < 50) return;
  tLayar = millis();

  bool wifiOk = (WiFi.status() == WL_CONNECTED);

  if (alarmOn) {
    // Rotasi carousel setiap 3.5 detik jika ada >= 2 alarm aktif
    if (jumlahAlarmAktif >= 2 && millis() - tCarousel >= 3500) {
      tCarousel      = millis();
      idxCarousel    = (idxCarousel + 1) % jumlahAlarmAktif;
      alarmKeyAktif  = daftarAlarm[idxCarousel].key;
      alarmRumah     = daftarAlarm[idxCarousel].rumah;
      alarmSumber    = daftarAlarm[idxCarousel].sumber;
      alarmPerumahan = daftarAlarm[idxCarousel].perumahan;
      sigLayar       = "";
      lastKedipAlarm = -1;
    }

    int kedip = (millis() / 400) % 2;
    unsigned long dtk = (millis() - tAlarmMulai) / 1000;

    String sigUtama = "A|" + alarmRumah + "|" + alarmSumber + "|" + alarmPerumahan + "|" + String(idxCarousel);
    if (sigUtama != sigLayar) {
      sigLayar       = sigUtama;
      lastKedipAlarm = -1;
      tft.fillScreen(ST77XX_BLACK);

      tft.setTextSize(alarmRumah.length() < 6 ? 5 : 4);
      tft.setTextColor(ST77XX_YELLOW, ST77XX_BLACK);
      tft.setCursor(10, 65);
      tft.printf("RUMAH %s", alarmRumah.c_str());

      tft.setTextSize(2);
      tft.setTextColor(ST77XX_CYAN);
      tft.setCursor(10, 115);
      tft.printf("Perum: %s", alarmPerumahan.c_str());

      String teks = teksSumber(alarmSumber);
      tft.setTextColor(ST77XX_WHITE);
      tft.setTextSize(teks.length() <= 12 ? 3 : 2);
      tft.setCursor(10, 145);
      tft.print(teks);
    }

    if (kedip != lastKedipAlarm) {
      lastKedipAlarm = kedip;
      tft.fillRect(0, 0, 240, 52, kedip ? ST77XX_RED : ST77XX_BLACK);
      tft.setTextSize(3);
      tft.setTextColor(ST77XX_WHITE);
      tft.setCursor(10, 14);
      if (jumlahAlarmAktif >= 2) {
        tft.printf("DARURAT! [%d/%d]", idxCarousel + 1, jumlahAlarmAktif);
      } else {
        tft.print("DARURAT!");
      }
    }

    tft.setTextSize(3);
    tft.setTextColor(ST77XX_WHITE, ST77XX_BLACK);
    tft.setCursor(10, 180);
    tft.printf("%02lu:%02lu", dtk / 60, dtk % 60);

    tft.setTextSize(2);
    tft.setCursor(10, 215);
    tft.printf("WS:%s FB:%s   ", wsTerhubung ? "OK" : "--", fbTerhubung ? "OK" : "--");
  } else {
    String sig = "S|" + String((int)wifiOk) + String((int)wsTerhubung) + String((int)fbTerhubung)
                 + (wifiOk ? WiFi.localIP().toString() : String("-"));
    if (sig == sigLayar) return;
    sigLayar = sig;

    tft.fillScreen(ST77XX_BLACK);
    tft.setTextSize(3);
    tft.setTextColor(ST77XX_CYAN, ST77XX_BLACK);
    tft.setCursor(10, 10);
    tft.print("POS SATPAM");

    tft.setTextSize(4);
    tft.setTextColor(ST77XX_GREEN, ST77XX_BLACK);
    tft.setCursor(10, 55);
    tft.print("SIAGA");

    tft.setTextSize(2);
    tft.setTextColor(ST77XX_WHITE);
    tft.setCursor(10, 115); tft.printf("WiFi    : %s", wifiOk ? "OK" : "PUTUS");
    tft.setCursor(10, 145); tft.printf("WS      : %s", wsTerhubung ? "OK" : "OFFLINE");
    tft.setCursor(10, 175); tft.printf("Firebase: %s", fbTerhubung ? "OK" : "OFFLINE");
    tft.setCursor(10, 208); tft.print(wifiOk ? WiFi.localIP().toString() : String("-"));
  }
}

// ------------------------- KIRIM SINYAL SELESAI DARI TOMBOL FISIK -------------------------
String buatActionIdFin() {
  uint32_t rnd = esp_random() & 0xFFFFFF;
  char hexBuf[8];
  snprintf(hexBuf, sizeof(hexBuf), "%06X", rnd);
  return String("FIN-") + String(millis()) + "-" + String(hexBuf);
}

void kirimSelesaiDarurat() {
  String targetKey = alarmKeyAktif;
  if (targetKey.length() == 0 || targetKey == "ALL") {
    if (jumlahAlarmAktif > 0 && daftarAlarm[idxCarousel].key.length() > 0) {
      targetKey = daftarAlarm[idxCarousel].key;
    } else if (alarmPerumahan.length() > 0 && alarmPerumahan != "-") {
      targetKey = alarmPerumahan;
      targetKey.toLowerCase();
      targetKey.replace(" ", "_");
    } else {
      targetKey = "malang";
    }
  }

  String actionId = buatActionIdFin();
  sudahDiproses(actionId);

  Serial.printf("[TOMBOL FISIK SELESAI] Mematikan alarm perumahan '%s' [%s]...\n",
                targetKey.c_str(), actionId.c_str());

  // 1. Matikan sirine & relay lokal seketika + bunyi bip konfirmasi singkat
  matikanAlarm();
  buzzer(true);  delay(80);
  buzzer(false);

  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("[TOMBOL SELESAI] WiFi terputus: alarm lokal sudah dimatikan.");
    return;
  }

  bool terkirim = false;

  // 2. Jalur WebSocket Lokal (/node) bila aktif & bukan mode Firebase-only
  if (serverLineMode != "firebase" && wsTerhubung) {
    JsonDocument doc;
    doc["type"]     = "finish";
    doc["key"]      = targetKey;
    doc["actionId"] = actionId;
    doc["by"]       = "Tombol Fisik Pos Satpam";
    String out;
    serializeJson(doc, out);
    ws.sendTXT(out);
    terkirim = true;
    Serial.printf("[WS] Sinyal finish terkirim: %s\n", out.c_str());
  }

  // 3. Fallback HTTP REST Lokal jika WebSocket sedang putus (dan mode bukan Firebase-only)
  if (!terkirim && serverLineMode != "firebase" && apiLokalTerjangkau) {
    HTTPClient http;
    String finishUrl = "http://" + wsHostAktif + ":" + String(WS_PORT) + "/api/mobile/finish";
    http.begin(finishUrl);
    http.setConnectTimeout(800);
    http.setTimeout(1500);
    http.addHeader("Content-Type", "application/json");
    JsonDocument body;
    body["key"]      = targetKey;
    body["actionId"] = actionId;
    body["by"]       = "Tombol Fisik Pos Satpam";
    String payload;
    serializeJson(body, payload);
    int code = http.POST(payload);
    if (code >= 200 && code < 300) {
      terkirim = true;
      Serial.printf("[HTTP] Sinyal finish terkirim ke server lokal (%d)\n", code);
    }
    http.end();
  }

  // 4. Jalur Firebase Cloud langsung (memakai WiFiClientSecure + setInsecure agar HTTPS RTDB sukses 100%!)
  if ((!terkirim || serverLineMode == "firebase" || serverLineMode == "dual") && internetTersedia) {
    WiFiClientSecure secClient;
    secClient.setInsecure();
    HTTPClient httpFb;
    String bodyOff = "{\"state\":\"off\",\"priority\":\"off\",\"actionId\":\"" + actionId + "\",\"by\":\"Tombol Fisik Pos Satpam\"}";

    String fbBuzzerUrl = String(FIREBASE_URL) + "/perumahan/" + targetKey + "/buzzers/main.json";
    httpFb.begin(secClient, fbBuzzerUrl);
    httpFb.setConnectTimeout(1500);
    httpFb.setTimeout(2500);
    httpFb.addHeader("Content-Type", "application/json");
    int c1 = httpFb.PUT(bodyOff);
    httpFb.end();

    String fbUtamaUrl = String(FIREBASE_URL) + "/perumahan/" + targetKey + "/buzzers/buzzer_utama.json";
    httpFb.begin(secClient, fbUtamaUrl);
    httpFb.setConnectTimeout(1500);
    httpFb.setTimeout(2500);
    httpFb.addHeader("Content-Type", "application/json");
    httpFb.PUT(bodyOff);
    httpFb.end();

    String fbGlobalUrl = String(FIREBASE_URL) + "/server_settings/active_alarm.json";
    httpFb.begin(secClient, fbGlobalUrl);
    httpFb.setConnectTimeout(1500);
    httpFb.setTimeout(2500);
    httpFb.addHeader("Content-Type", "application/json");
    int c3 = httpFb.PUT(bodyOff);
    httpFb.end();

    Serial.printf("[FIREBASE] Sinyal finish terkirim ke Cloud (buzzer=%d, global=%d)\n", c1, c3);
  }
}

void taskTombolSelesai() {
  static int           lastLoggedVal = -1;
  static unsigned long activeSinceMs = 0;
  static unsigned long idleSinceMs   = 0;
  static bool          alreadyFired  = false;

  int cur = digitalRead(PIN_BTN_SELESAI);
  if (cur != lastLoggedVal) {
    lastLoggedVal = cur;
    Serial.printf("[TOMBOL-27] Perubahan level: %d (Aktif=%d, Alarm=%d)\n", cur, btnSelesaiActive, (int)alarmOn);
  }

  // Jika ISR menangkap perubahan cepat saat sempat sibuk, langsung proses bila tidak dalam cooldown
  bool isrTriggered = false;
  if (btnSelesaiChanged) {
    btnSelesaiChanged = false;
    if (cur == btnSelesaiActive) isrTriggered = true;
  }

  if (cur == btnSelesaiActive || isrTriggered) {
    idleSinceMs = 0;
    if (activeSinceMs == 0) activeSinceMs = millis();

    // Debounce cepat 35ms, lalu eksekusi SATU KALI per tekanan
    if (!alreadyFired && (isrTriggered || (millis() - activeSinceMs >= 35))) {
      alreadyFired = true;
      if (alarmOn) {
        kirimSelesaiDarurat();
      } else {
        Serial.printf("[TOMBOL FISIK SELESAI] GPIO 27 ditekan (Aktif=%d, SIAGA - tombol OK!).\n", cur);
        buzzer(true); delay(40); buzzer(false);
      }
    }
  } else {
    activeSinceMs = 0;
    if (alreadyFired) {
      if (idleSinceMs == 0) idleSinceMs = millis();
      if (millis() - idleSinceMs >= 100) {
        alreadyFired = false;
      }
    }
  }
}

void taskSerial() {
  if (!Serial.available()) return;
  char c = Serial.read();

  if (c == 't' || c == 'T') { matikanAlarm(); tesHardware(); return; }
  if (c == 'd' || c == 'D') { gantiModeLayar(); return; }
  if (c == 'f' || c == 'F') {
    if (alarmOn) kirimSelesaiDarurat();
    else Serial.println("[SERIAL] Tidak ada alarm aktif untuk diselesaikan.");
    return;
  }
  if (c == 's' || c == 'S') {
    Serial.printf("[STATUS] WiFi=%d (%s) WS=%d FB=%d Mode=%s Internet=%d BTN27=%d Alarm=%d Key=%s\n",
                  (int)WiFi.status(), WiFi.localIP().toString().c_str(),
                  (int)wsTerhubung, (int)fbTerhubung, serverLineMode.c_str(),
                  (int)internetTersedia, (int)digitalRead(PIN_BTN_SELESAI),
                  (int)alarmOn, alarmKeyAktif.c_str());
    return;
  }

  switch (c) {
    case '1': prosesPesan("{\"type\":\"alarm\",\"state\":\"ON\",\"rumah\":\"A\",\"sumber\":\"tombol\"}"); break;
    case '2': prosesPesan("{\"type\":\"alarm\",\"state\":\"ON\",\"rumah\":\"B\",\"sumber\":\"asap\"}"); break;
    case '3': prosesPesan("{\"type\":\"alarm\",\"state\":\"ON\",\"rumah\":\"A\",\"sumber\":\"pintu\"}"); break;
    case '4': prosesPesan("{\"type\":\"alarm\",\"state\":\"ON\",\"rumah\":\"B\",\"sumber\":\"offline\"}"); break;
    case '0': matikanAlarm(); break;
    default: break;
  }
}

// ------------------------- SETUP & LOOP -------------------------
void setup() {
  Serial.begin(115200);
  delay(1000);
  Serial.println("\n=== ESP32 Guard Post - Multi-Alarm Carousel (Triple Redundancy) ===");

  pinMode(PIN_LED, OUTPUT);
  pinMode(PIN_RELAY, OUTPUT);
  pinMode(PIN_BTN_SELESAI, INPUT_PULLUP);
  // Auto-kalibrasi polaritas tombol selesai saat boot (10 sampel)
  int highCnt = 0;
  for (int i = 0; i < 10; i++) {
    if (digitalRead(PIN_BTN_SELESAI) == HIGH) highCnt++;
    delay(10);
  }
  btnSelesaiIdle   = (highCnt >= 5) ? HIGH : LOW;
  btnSelesaiActive = (btnSelesaiIdle == HIGH) ? LOW : HIGH;
  Serial.printf("[TOMBOL SELESAI] Auto-kalibrasi GPIO 27: Idle=%s, Tekan=%s\n",
                btnSelesaiIdle == HIGH ? "HIGH(1)" : "LOW(0)",
                btnSelesaiActive == HIGH ? "HIGH(1)" : "LOW(0)");
  attachInterrupt(digitalPinToInterrupt(PIN_BTN_SELESAI), isrTombolSelesai, CHANGE);
  relay(false);
  buzzerInit();
  buzzer(false);

  // Inisialisasi Layar ST7789 240x240
  pinMode(TFT_BLK, OUTPUT);
  digitalWrite(TFT_BLK, HIGH);
  inisialisasiLayar();
  tesHardware();

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);

  taskWiFi();

  // Mulai listener UDP untuk auto-discovery IP server lokal tanpa internet
  udpDiscover.begin(WS_PORT + 1);

  // 1. WebSocket Client Lokal (Prioritas Utama - Berjalan Tanpa Internet!)
  ws.begin(wsHostAktif.c_str(), WS_PORT, WS_PATH);
  ws.onEvent(onWsEvent);
  ws.setReconnectInterval(2500);
  ws.enableHeartbeat(10000, 3000, 2);
  cariServerLokalUdp();

  // 2. Firebase Realtime Database Stream (aktif bila ada internet atau setelah DNS pulih, kecuali mode websocket-only)
  setupFirebase();
  // Kirim 'd' (atau cek log status) lewat serial atau pastikan setupFirebase di loop tidak terhalang DNS sementara
}

// Heartbeat aktif setiap 15 detik dari ESP32 Pos Satpam ke Server Lokal
void kirimPingPos15s() {
  if (!wsTerhubung) return;
  static unsigned long tLastPing = 0;
  if (millis() - tLastPing < 15000) return;
  tLastPing = millis();
  JsonDocument doc;
  doc["type"] = "ping";
  doc["id"]   = NODE_ID;
  doc["ts"]   = millis();
  String out;
  serializeJson(doc, out);
  ws.sendTXT(out);
}

void loop() {
  static unsigned long tPoll = 0;
  static unsigned long tCekFb = 0;

  taskWiFi();
  if (WiFi.status() == WL_CONNECTED) {
    ws.loop();
    kirimPingPos15s();
    cariServerLokalUdp();
    cekBalasanUdp();

    // Jalankan Firebase init/sync hanya bila diperlukan (saat WS sudah terhubung, pengaturan server masuk real-time via WS tanpa blokir TLS!)
    if (millis() - tCekFb >= 15000) {
      tCekFb = millis();
      if (serverLineMode != "websocket") setupFirebase();
      if (!wsTerhubung) syncServerSettingsFromFirebase();
    }
    if (serverLineMode != "websocket" && fbSudahInit && internetTersedia) {
      Firebase.ready();
      if (fbdoStream.httpConnected()) fbTerhubung = true;
    } else if (serverLineMode == "websocket") {
      fbTerhubung = false;
    }

    // Polling HTTP cadangan hanya saat WS belum terhubung (saat WS aktif, alarm & reset sudah real-time via WS!)
    unsigned long pollInterval = wsTerhubung ? 30000 : (apiLokalTerjangkau ? 4000 : 15000);
    if (millis() - tPoll >= pollInterval) {
      tPoll = millis();
      syncFromApi();
    }
  }

  taskTombolSelesai();
  taskSerial();
  taskLampu();
  taskBuzzer();
  taskLedStatus();
  taskLayar();
}
