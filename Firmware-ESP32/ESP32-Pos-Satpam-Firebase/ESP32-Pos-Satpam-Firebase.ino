// =====================================================================
// pos-satpam.ino — ESP32 Guard Post Node (Panic Button, Group 2 JTD-2A)
// Layar IPS 240x240 ST7789 (GMT130, tanpa CS) + Buzzer + Relay lampu + LED
// + MULTI-ALARM CAROUSEL QUEUE (Rotasi Otomatis Antrean Rumah Darurat)
// + TRIPLE REDUNDANCY: Firebase RTDB Stream + REST API Fallback + WebSocket
//
// Library (Library Manager):
//   - WebSockets                         by Markus Sattler (Links2004)
//   - Firebase Arduino Client Library    by Mobizt (Firebase_ESP_Client)
//   - ArduinoJson                        by Benoit Blanchon (v7.x)
//   - Adafruit ST7735 and ST7789 Library + Adafruit GFX Library
//
// Board: ESP32 Dev Module, Serial Monitor 115200
//
// PIN:
//   Layar : SCK=18  SDA=23  RES=4  DC=16  BLK=5  VCC=3V3  GND=GND
//   Buzzer: (+)=13  (-)=GND
//   Relay : IN=26   VCC=5V  GND=GND
//   LED   : GPIO2 (onboard LED)
// =====================================================================
#include <WiFi.h>
#include <HTTPClient.h>
#include <WebSocketsClient.h>
#include <Firebase_ESP_Client.h>
#include "addons/RTDBHelper.h"
#include <ArduinoJson.h>
#include <SPI.h>
#include <Adafruit_GFX.h>
#include <Adafruit_ST7789.h>
#include <time.h>

// ------------------------- MODE -------------------------
const bool SIMULASI        = false;   // false = mode asli (WebSocket + Firebase aktif)
const bool PAKAI_IP_STATIS  = false;  // false = DHCP (wajib false jika WiFi terhubung ke internet untuk Firebase)

// ------------------------- KONFIGURASI WIFI & SERVER -------------------------
// Daftar WiFi yang didukung (Auto-Connect Cerdas)
struct WiFiCredential {
  const char* ssid;
  const char* password;
};

WiFiCredential daftarWiFi[] = {
  { "WIFI_POS_SATPAM", "PasswordAPB123" },
  { "Polinema Hotspot", "" },
  { "Robot Rakitan Lantai 1", "11223345" }
};
const int JUMLAH_WIFI = sizeof(daftarWiFi) / sizeof(daftarWiFi[0]);

// Server VPS APB
const char* API_STATUS_URL = "http://78.154.103.39:12212/api/mobile/status";

// Target Perumahan di APB:
// Set "ALL" = Memantau SEMUA perumahan (Nung, Malang, Pasuruan, dll)
// Atau isi "nung" = Khusus pos perumahan Nung saja
const char* PERUMAHAN_KEY = "ALL";

// Konfigurasi Firebase Realtime Database
#define FIREBASE_API_KEY "AIzaSyBBm--wO7eoQYcATHbvSyS1cZQ9nSw4Tow"
#define FIREBASE_URL     "https://panic-button-1796d-2ffb2-default-rtdb.asia-southeast1.firebasedatabase.app" // Tanpa slash di akhir!

// Dipakai hanya jika PAKAI_IP_STATIS = true
IPAddress IP_NODE   (172, 168, 10, 40);
IPAddress IP_GATEWAY(172, 168, 10, 1);
IPAddress IP_SUBNET (255, 255, 255, 0);
IPAddress IP_DNS    (172, 168, 10, 1);

// Konfigurasi WebSocket Lokal
const char* WS_HOST    = "172.168.10.20";
const uint16_t WS_PORT = 3000;
const char* WS_PATH    = "/node";
const char* NODE_ID    = "pos-satpam";
const char* NODE_KEY   = "GANTI_KEY_NODE";

// Parameter simulasi
const int           MQ2_AMBANG    = 1500;
const unsigned long ANTI_SPAM_MS  = 10000;
const unsigned long PING_MS       = 5000;
const int           PONG_HILANG   = 2;
const unsigned long JEDA_AUTO_MS  = 16000;
const unsigned long JEDA_SIAGA_MS = 3000;

// ------------------------- PIN -------------------------
const int TFT_DC  = 16;
const int TFT_RST = 4;
const int TFT_BLK = 5;

const int PIN_BUZZER = 13;
const int PIN_RELAY  = 26;
const int PIN_LED    = 2;

const bool RELAY_AKTIF_HIGH = true;
const bool BUZZER_PASIF     = true;
const bool BUZZER_AKTIF_LOW = false;
const int  NADA_PASIF       = 2500;
const int  LEDC_RES         = 8;
const int  LEDC_CHANNEL     = 0;

// Layar
const bool TFT_INVERT_WARNA = false;
const uint8_t MODE_SPI_LAYAR[] = { SPI_MODE0, SPI_MODE1, SPI_MODE2, SPI_MODE3 };
int idxModeLayar = 3;

// ------------------------- OBJEK -------------------------
Adafruit_ST7789 tft(&SPI, -1, TFT_DC, TFT_RST);
WebSocketsClient ws;
FirebaseData fbdoStream;
FirebaseAuth fbAuth;
FirebaseConfig fbConfig;

// ------------------------- STRUKTUR MULTI-ALARM CAROUSEL -------------------------
struct ActiveAlarmItem {
  String perumahan;
  String rumah;
  String sumber;
  String prioritas;
  String waktu;
};

const int MAX_ACTIVE_ALARMS = 10;
ActiveAlarmItem daftarAlarmAktif[MAX_ACTIVE_ALARMS];
int totalAlarmAktif = 0;
int idxRotasiAlarm = 0;
unsigned long tTerakhirRotasi = 0;
const unsigned long INTERVAL_ROTASI_MS = 3500; // Rotasi tampilan tiap 3.5 detik

// ------------------------- STATE ALARM & KONEKSI -------------------------
bool wsTerhubung = false;
bool fbTerhubung = false;

bool alarmOn = false;
String alarmRumah = "-", alarmSumber = "-", alarmPerumahan = "-";
unsigned long tAlarmMulai = 0;

// pola buzzer: durasi ON, OFF, ON, OFF ... (ms)
const unsigned int POLA_TOMBOL[]  = {150, 100};
const unsigned int POLA_ASAP[]    = {800, 300};
const unsigned int POLA_PINTU[]   = {150, 100, 150, 900};
const unsigned int POLA_OFFLINE[] = {100, 1900};
const unsigned int* pola = POLA_TOMBOL;
int panjangPola = 2;
int langkahPola = 0;
unsigned long tPola = 0;
bool polaBaru = true;

bool lampuState = false;
unsigned long tLampu = 0, tLed = 0, tLayar = 0;
bool ledState = false;
String sigLayar = "";
int lastKedipAlarm = -1;

// ------------------------- STATE SIMULASI -------------------------
enum Sumber { S_TOMBOL = 0, S_ASAP = 1, S_PINTU = 2 };

struct NodeDummy {
  char rumah;
  bool tombolDitekan;
  bool pintuTerbuka;
  unsigned long tPintu;
  int  mq2;
  bool asapAktif;
  unsigned long tAsap;
  bool online;
  int  pongHilang;
  bool offlineTerlapor;
  unsigned long tAlert[3];
};
NodeDummy node[2];

bool modeKeamanan = true;

struct Laporan { int id; String rumah; String sumber; };
const int MAX_LAPORAN = 8;
Laporan laporan[MAX_LAPORAN];
int jumlahLaporan = 0;
int idLaporan = 0;

bool modeAuto = true;
int  autoIdx = 0;
int  autoFase = 0;
unsigned long tAuto = 0;
bool autoBaru = true;

unsigned long tSensor = 0, tPing = 0;

// ------------------------- OUTPUT -------------------------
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
  tft.setSPISpeed(40000000);
  tft.setRotation(0);
  if (TFT_INVERT_WARNA) tft.invertDisplay(true);
  tft.fillScreen(ST77XX_BLACK);
}

void pilihPola(const String& s) {
  String low = s; low.toLowerCase();
  if (low.indexOf("asap") >= 0 || low.indexOf("gas") >= 0)        { pola = POLA_ASAP;    panjangPola = 2; }
  else if (low.indexOf("pintu") >= 0 || low.indexOf("door") >= 0) { pola = POLA_PINTU;   panjangPola = 4; }
  else if (low.indexOf("offline") >= 0)                           { pola = POLA_OFFLINE; panjangPola = 2; }
  else                                                            { pola = POLA_TOMBOL;  panjangPola = 2; }
}

String teksSumber(const String& s) {
  String low = s; low.toLowerCase();
  if (low.indexOf("pintu") >= 0 || low.indexOf("door") >= 0)     return "PINTU DIBUKA";
  if (low.indexOf("asap") >= 0 || low.indexOf("gas") >= 0)       return "ASAP / GAS";
  if (low.indexOf("tombol") >= 0 || low.indexOf("button") >= 0) return "TOMBOL PANIK";
  if (low.indexOf("offline") >= 0) return "NODE OFFLINE";
  if (low.indexOf("app") >= 0 || low.indexOf("mobile") >= 0)    return "APLIKASI WARGA";
  if (s.length() > 14) return s.substring(0, 14);
  return s;
}

void nyalakanAlarm(const String& rumah, const String& sumber, const String& perumahan = "") {
  if (rumah.length() > 0 && rumah != "-") alarmRumah = rumah;
  if (sumber.length() > 0 && sumber != "-") alarmSumber = sumber;
  if (perumahan.length() > 0 && perumahan != "-") alarmPerumahan = perumahan;
  
  if (!alarmOn) tAlarmMulai = millis();
  alarmOn = true;
  pilihPola(alarmSumber);
  polaBaru = true; langkahPola = 0;
  lampuState = false; tLampu = 0;
  sigLayar = "";
  lastKedipAlarm = -1;
  Serial.printf("!!! [ALARM ON] RUMAH: %s | PERUMAHAN: %s | SUMBER: %s\n", 
                alarmRumah.c_str(), alarmPerumahan.c_str(), teksSumber(alarmSumber).c_str());
}

void matikanAlarm() {
  if (alarmOn) {
    Serial.println("--- [ALARM SELESAI / SEMUA BERSIH]");
  }
  alarmOn = false;
  totalAlarmAktif = 0;
  idxRotasiAlarm = 0;
  alarmRumah = "-";
  alarmSumber = "-";
  alarmPerumahan = "-";
  buzzer(false);
  relay(false);
  lampuState = false;
  sigLayar = "";
  lastKedipAlarm = -1;
}

// ------------------------- SINKRONISASI MULTI-ALARM DARI SERVER -------------------------
void ambilDetailAlarmDariServer() {
  if (WiFi.status() != WL_CONNECTED) return;
  HTTPClient http;
  http.begin(API_STATUS_URL);
  http.setTimeout(2500);
  int httpCode = http.GET();

  if (httpCode == HTTP_CODE_OK) {
    String payload = http.getString();
    JsonDocument doc;
    DeserializationError err = deserializeJson(doc, payload);
    if (!err) {
      JsonArray alarms = doc["alarms"];
      int count = 0;

      for (JsonObject a : alarms) {
        String k = a["key"] | "";
        bool cocok = (strlen(PERUMAHAN_KEY) == 0 || 
                      String(PERUMAHAN_KEY).equalsIgnoreCase("ALL") || 
                      k.equalsIgnoreCase(PERUMAHAN_KEY));

        if (cocok && count < MAX_ACTIVE_ALARMS) {
          daftarAlarmAktif[count].perumahan = a["perumahanNama"] | k;
          daftarAlarmAktif[count].rumah      = a["houseNumber"] | "?";
          daftarAlarmAktif[count].sumber     = a["message"] | (a["priority"] | "darurat");
          daftarAlarmAktif[count].prioritas  = a["priority"] | "darurat";
          daftarAlarmAktif[count].waktu      = a["time"] | "";
          count++;
        }
      }

      totalAlarmAktif = count;

      if (totalAlarmAktif > 0) {
        // Jika ada alarm aktif, pilih alarm sesuai index rotasi
        if (idxRotasiAlarm >= totalAlarmAktif) idxRotasiAlarm = 0;
        alarmRumah     = daftarAlarmAktif[idxRotasiAlarm].rumah;
        alarmSumber    = daftarAlarmAktif[idxRotasiAlarm].sumber;
        alarmPerumahan = daftarAlarmAktif[idxRotasiAlarm].perumahan;

        if (!alarmOn) {
          nyalakanAlarm(alarmRumah, alarmSumber, alarmPerumahan);
        }
      } else {
        // Jika semua alarm sudah beres/selesai di server, matikan alarm
        if (alarmOn) {
          matikanAlarm();
        }
      }
    }
  }
  http.end();
}

// ------------------------- TES HARDWARE -------------------------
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
  sigLayar = "";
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
  sigLayar = "";
  lastKedipAlarm = -1;
}

// ------------------------- PESAN JSON -------------------------
void prosesPesan(const String& json) {
  Serial.printf("[PESAN] %s\n", json.c_str());
  JsonDocument doc;
  if (deserializeJson(doc, json)) { Serial.println("JSON tidak valid"); return; }

  const char* type = doc["type"] | "";
  if (strcmp(type, "alarm") != 0) return;

  const char* state = doc["state"] | "";
  if (strcmp(state, "ON") == 0 || strcmp(state, "on") == 0 || strcmp(state, "1") == 0) {
    nyalakanAlarm(String(doc["rumah"] | doc["houseNumber"] | ""), 
                  String(doc["sumber"] | doc["source"] | ""),
                  String(doc["perumahan"] | ""));
  } else {
    matikanAlarm();
  }
}

void kirimAlarmOn(const String& rumah, const String& sumber) {
  JsonDocument doc;
  doc["type"] = "alarm"; doc["state"] = "ON";
  doc["rumah"] = rumah;  doc["sumber"] = sumber;
  String out; serializeJson(doc, out);
  prosesPesan(out);
}

void kirimAlarmOff() {
  prosesPesan("{\"type\":\"alarm\",\"state\":\"OFF\"}");
}

// ======================= INPUT 1: FIREBASE RTDB STREAM =======================
void streamCallback(FirebaseStream data) {
  fbTerhubung = true;
  String path = data.dataPath();
  Serial.printf("[FIREBASE STREAM] Path: %s | Tipe: %s\n", path.c_str(), data.dataType().c_str());

  String st = "";
  String prio = "darurat";

  if (data.dataTypeEnum() == fb_esp_rtdb_data_type_json) {
    FirebaseJson &json = data.jsonObject();
    FirebaseJsonData res;
    if (json.get(res, "state"))    st = res.stringValue;
    if (json.get(res, "priority")) prio = res.stringValue;
  } else if (data.dataTypeEnum() == fb_esp_rtdb_data_type_string) {
    st = data.stringData();
  }

  st.toLowerCase();

  if (st == "on" || st == "1") {
    ambilDetailAlarmDariServer(); // Tarik seluruh antrean alarm dari server
  } else if (st == "off" || st == "0") {
    matikanAlarm();
  }
}

void streamTimeoutCallback(bool timeout) {
  if (timeout) {
    fbTerhubung = false;
    Serial.println("[FIREBASE] Stream keep-alive...");
  }
}

void setupFirebase() {
  if (WiFi.status() != WL_CONNECTED) return;

  Serial.println("[FIREBASE] Inisialisasi Firebase Client...");
  configTime(7 * 3600, 0, "pool.ntp.org", "time.google.com");

  fbConfig.api_key      = FIREBASE_API_KEY;
  fbConfig.database_url = FIREBASE_URL;
  fbConfig.signer.test_mode = true;
  fbConfig.cert.data    = NULL;

  fbdoStream.setBSSLBufferSize(2048, 1024);
  fbdoStream.setResponseSize(1024);

  Firebase.begin(&fbConfig, &fbAuth);
  Firebase.reconnectNetwork(true);
  delay(500);

  // Dengarkan buzzer perumahan nung (atau path perumahan yang aktif)
  String targetKey = String(PERUMAHAN_KEY).equalsIgnoreCase("ALL") ? "nung" : String(PERUMAHAN_KEY);
  String streamPath = "/perumahan/" + targetKey + "/buzzers/main";
  Serial.printf("[FIREBASE] Membuka stream ke: %s\n", streamPath.c_str());

  if (!Firebase.RTDB.beginStream(&fbdoStream, streamPath.c_str())) {
    Serial.printf("[FIREBASE GAGAL] %s\n", fbdoStream.errorReason().c_str());
  } else {
    fbTerhubung = true;
    Serial.println("[FIREBASE SUKSES] Stream buzzer aktif!");
  }

  Firebase.RTDB.setStreamCallback(&fbdoStream, streamCallback, streamTimeoutCallback);
}

// ======================= INPUT 2: WEBSOCKET CLIENT =======================
void kirimHello() {
  JsonDocument doc;
  doc["type"] = "hello";
  doc["id"]   = NODE_ID;
  doc["key"]  = NODE_KEY;
  String out; serializeJson(doc, out);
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
    default: break;
  }
}

void taskWiFi() {
  static unsigned long tCek = 0;
  if (millis() - tCek < 4000) return;
  tCek = millis();

  wl_status_t st = WiFi.status();
  if (st == WL_CONNECTED) return;

  wsTerhubung = false;
  fbTerhubung = false;
  Serial.printf("[WiFi] belum tersambung (status %d), mencoba koneksi ulang...\n", (int)st);

  // Auto connect multi-SSID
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
      Serial.printf("\n[WiFi] Berhasil konek ke %s (IP: %s)!\n", daftarWiFi[i].ssid, WiFi.localIP().toString().c_str());
      return;
    }
    Serial.println(" [Gagal/Lewati]");
    WiFi.disconnect();
    delay(200);
  }
}

// ======================= SIMULASI (OPSIONAL) =======================
void serverTerimaAlert(const String& json) {
  JsonDocument doc;
  if (deserializeJson(doc, json)) return;
  String rumah  = String(doc["rumah"]  | "");
  String sumber = String(doc["sumber"] | "");

  Laporan l = { ++idLaporan, rumah, sumber };
  if (jumlahLaporan < MAX_LAPORAN) laporan[jumlahLaporan++] = l;
  else laporan[MAX_LAPORAN - 1] = l;
  kirimAlarmOn(rumah, sumber);
}

void serverDone() {
  if (jumlahLaporan == 0) { matikanAlarm(); return; }
  jumlahLaporan--;
  if (jumlahLaporan == 0) kirimAlarmOff();
  else kirimAlarmOn(laporan[jumlahLaporan - 1].rumah, laporan[jumlahLaporan - 1].sumber);
}

void serverCekPing() {
  for (int i = 0; i < 2; i++) {
    NodeDummy& n = node[i];
    if (n.online) { n.pongHilang = 0; n.offlineTerlapor = false; continue; }
    n.pongHilang++;
    if (n.pongHilang >= PONG_HILANG && !n.offlineTerlapor) {
      n.offlineTerlapor = true;
      String j = String("{\"type\":\"alert\",\"rumah\":\"") + String(n.rumah) + "\",\"sumber\":\"offline\"}";
      serverTerimaAlert(j);
    }
  }
}

void nodeKirimAlert(int i, Sumber src, int nilai) {
  NodeDummy& n = node[i];
  if (n.tAlert[src] != 0 && millis() - n.tAlert[src] < ANTI_SPAM_MS) return;
  n.tAlert[src] = millis();

  const char* nama[] = { "tombol", "asap", "pintu" };
  JsonDocument doc;
  doc["type"] = "alert";
  doc["rumah"] = String(n.rumah);
  doc["sumber"] = nama[src];
  if (src == S_ASAP) doc["nilai"] = nilai;
  String out; serializeJson(doc, out);
  serverTerimaAlert(out);
}

void initNodeDummy() {
  for (int i = 0; i < 2; i++) {
    node[i] = NodeDummy{};
    node[i].rumah = 'A' + i;
    node[i].mq2 = 400;
    node[i].online = true;
  }
}

void taskSensorDummy() {
  if (millis() - tSensor < 200) return;
  tSensor = millis();

  for (int i = 0; i < 2; i++) {
    NodeDummy& n = node[i];
    if (!n.online) continue;
    if (n.asapAktif && millis() - n.tAsap > 4000) n.asapAktif = false;
    n.mq2 = n.asapAktif ? 2100 + (int)random(-100, 100) : 400 + (int)random(-50, 50);
    if (n.pintuTerbuka && millis() - n.tPintu > 3000) n.pintuTerbuka = false;
    if (n.tombolDitekan) { n.tombolDitekan = false; nodeKirimAlert(i, S_TOMBOL, 0); }
    if (n.mq2 > MQ2_AMBANG) nodeKirimAlert(i, S_ASAP, n.mq2);
    if (n.pintuTerbuka && modeKeamanan) nodeKirimAlert(i, S_PINTU, 0);
  }
  if (millis() - tPing >= PING_MS) { tPing = millis(); serverCekPing(); }
}

void aksiSimulasi(char c) {
  switch (c) {
    case '1': node[0].tombolDitekan = true; break;
    case '2': node[1].asapAktif = true; node[1].tAsap = millis(); break;
    case '3': node[0].pintuTerbuka = true; node[0].tPintu = millis(); break;
    case '4': node[1].online = false; node[1].pongHilang = 0; node[1].offlineTerlapor = false; break;
    case '5': for (int i = 0; i < 2; i++) { node[i].online = true; node[i].pongHilang = 0; node[i].offlineTerlapor = false; } break;
    case 'm': case 'M': modeKeamanan = !modeKeamanan; break;
    case '0': serverDone(); break;
    case 'a': case 'A': modeAuto = !modeAuto; autoBaru = true; autoIdx = 0; autoFase = 0; break;
    default: break;
  }
}

void taskAuto() {
  if (!SIMULASI || !modeAuto) return;
  const char langkah[] = { '1', '2', '3', '4' };
  unsigned long jeda = (autoFase == 0) ? JEDA_AUTO_MS : JEDA_SIAGA_MS;
  if (!autoBaru && millis() - tAuto < jeda) return;
  autoBaru = false;
  tAuto = millis();

  if (autoFase == 0) {
    if (langkah[autoIdx] == '3') modeKeamanan = true;
    aksiSimulasi(langkah[autoIdx]);
    autoFase = 1;
  } else {
    aksiSimulasi('0');
    if (langkah[autoIdx] == '4') aksiSimulasi('5');
    autoIdx = (autoIdx + 1) % 4;
    autoFase = 0;
  }
}

// ------------------------- TASK OUTPUT & LAYAR -------------------------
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
  unsigned long periode = SIMULASI ? 500 : ((wsTerhubung || fbTerhubung) ? 1000 : 200);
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
    // Rotasi otomatis antar-alarm tiap 3.5 detik jika ada lebih dari 1 alarm
    if (totalAlarmAktif > 1 && millis() - tTerakhirRotasi >= INTERVAL_ROTASI_MS) {
      tTerakhirRotasi = millis();
      idxRotasiAlarm = (idxRotasiAlarm + 1) % totalAlarmAktif;
      alarmRumah      = daftarAlarmAktif[idxRotasiAlarm].rumah;
      alarmSumber     = daftarAlarmAktif[idxRotasiAlarm].sumber;
      alarmPerumahan  = daftarAlarmAktif[idxRotasiAlarm].perumahan;
      sigLayar        = ""; // Paksa redraw layar
      lastKedipAlarm  = -1;
    }

    int kedip = (millis() / 400) % 2;
    unsigned long dtk = (millis() - tAlarmMulai) / 1000;

    String sigUtama = String("A|") + alarmRumah + "|" + alarmSumber + "|" + alarmPerumahan + "|" + idxRotasiAlarm;
    if (sigUtama != sigLayar) {
      sigLayar = sigUtama;
      lastKedipAlarm = -1;
      tft.fillScreen(ST77XX_BLACK);

      // Baris 1: Nomor Rumah
      tft.setTextSize(alarmRumah.length() <= 5 ? 5 : 4);
      tft.setTextColor(ST77XX_YELLOW, ST77XX_BLACK);
      tft.setCursor(10, 65);
      tft.printf("RUMAH %s", alarmRumah.c_str());

      // Baris 2: Nama Perumahan
      tft.setTextSize(2);
      tft.setTextColor(ST77XX_CYAN, ST77XX_BLACK);
      tft.setCursor(10, 115);
      tft.printf("Perum: %s", alarmPerumahan.c_str());

      // Baris 3: Jenis Alarm / Sumber
      String teks = teksSumber(alarmSumber);
      tft.setTextColor(ST77XX_WHITE, ST77XX_BLACK);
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

      if (totalAlarmAktif > 1) {
        tft.printf("DARURAT! [%d/%d]", idxRotasiAlarm + 1, totalAlarmAktif);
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
    if (SIMULASI) {
      tft.print("SIMULASI        ");
    } else {
      tft.printf("WS:%s FB:%s   ", wsTerhubung ? "OK" : "--", fbTerhubung ? "OK" : "--");
    }
  } else {
    String sig;
    if (SIMULASI) sig = String("S|SIM|") + (int)modeKeamanan + (int)node[0].online + (int)node[1].online + "|" + jumlahLaporan;
    else          sig = String("S|") + (int)wifiOk + (int)wsTerhubung + (int)fbTerhubung + (wifiOk ? WiFi.localIP().toString() : String("-"));
    if (sig == sigLayar) return;
    sigLayar = sig;

    tft.fillScreen(ST77XX_BLACK);
    tft.setTextSize(3);
    tft.setTextColor(ST77XX_CYAN);
    tft.setCursor(10, 10);
    tft.print("POS SATPAM");
    tft.setTextSize(4);
    tft.setTextColor(ST77XX_GREEN);
    tft.setCursor(10, 55);
    tft.print("SIAGA");
    tft.setTextSize(2);
    tft.setTextColor(ST77XX_WHITE);

    if (SIMULASI) {
      tft.setCursor(10, 120); tft.print("Mode: SIMULASI");
      tft.setCursor(10, 150); tft.printf("Keamanan: %s", modeKeamanan ? "ON" : "OFF");
      tft.setCursor(10, 180); tft.printf("A:%s  B:%s", node[0].online ? "OK" : "OFF", node[1].online ? "OK" : "OFF");
      tft.setCursor(10, 210); tft.printf("Laporan: %d", jumlahLaporan);
    } else {
      tft.setCursor(10, 115); tft.printf("WiFi    : %s", wifiOk ? "OK" : "PUTUS");
      tft.setCursor(10, 145); tft.printf("WS      : %s", wsTerhubung ? "OK" : "OFFLINE");
      tft.setCursor(10, 175); tft.printf("Firebase: %s", fbTerhubung ? "OK" : "OFFLINE");
      tft.setCursor(10, 208); tft.print(wifiOk ? WiFi.localIP().toString() : String("-"));
    }
  }
}

void taskSerial() {
  if (!Serial.available()) return;
  char c = Serial.read();

  if (c == 't' || c == 'T') { matikanAlarm(); tesHardware(); return; }
  if (c == 'd' || c == 'D') { gantiModeLayar(); return; }

  if (SIMULASI) { aksiSimulasi(c); return; }

  // Tes manual lewat Serial Monitor tetap bisa dipakai kapan saja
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
  relay(false);
  buzzerInit();
  buzzer(false);

  // Layar ST7789 240x240
  pinMode(TFT_BLK, OUTPUT);
  digitalWrite(TFT_BLK, HIGH);
  inisialisasiLayar();
  tesHardware();

  if (SIMULASI) {
    initNodeDummy();
    randomSeed(micros());
  } else {
    WiFi.mode(WIFI_STA);
    WiFi.setAutoReconnect(true);

    if (PAKAI_IP_STATIS) {
      if (!WiFi.config(IP_NODE, IP_GATEWAY, IP_SUBNET, IP_DNS)) Serial.println("Gagal set IP statis");
    }

    // Sambungkan WiFi
    taskWiFi();

    // 1. Jalankan WebSocket Client
    ws.begin(WS_HOST, WS_PORT, WS_PATH);
    ws.onEvent(onWsEvent);
    ws.setReconnectInterval(3000);
    ws.enableHeartbeat(10000, 3000, 2);

    // 2. Jalankan Firebase Realtime Database Stream
    setupFirebase();
  }
}

void loop() {
  if (SIMULASI) {
    taskSensorDummy();
    taskAuto();
  } else {
    taskWiFi();
    if (WiFi.status() == WL_CONNECTED) {
      if (!fbTerhubung) {
        static unsigned long tFbRetry = 0;
        if (millis() - tFbRetry > 4000) {
          tFbRetry = millis();
          setupFirebase();
        }
      }
      ws.loop();

      // Jaga loop Firebase Client agar buffer SSL dan stream handler tetap hidup
      if (Firebase.ready()) {
        // Stream callback diproses secara otomatis oleh library Mobizt
      }

      // Sync periodik seluruh antrean alarm dari server tiap 2.5 detik
      static unsigned long tRestSync = 0;
      if (millis() - tRestSync > 2500) {
        tRestSync = millis();
        ambilDetailAlarmDariServer();
      }
    }
  }
  taskSerial();
  taskLampu();
  taskBuzzer();
  taskLedStatus();
  taskLayar();
}
