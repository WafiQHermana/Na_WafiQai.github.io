/* =====================================================================
 *  APB (Aplikasi Panic Button) - FIRMWARE ESP32 NODE POS SATPAM
 *  Kontrol Sirine Pos, Lampu Strobo Rotary, & Tombol Reset Fisik
 * =====================================================================
 *  Board      : ESP32 Dev Module / NodeMCU-32S
 *  Library    : WiFi.h, PubSubClient.h, ArduinoJson.h
 *  Protokol   : MQTT v3.1.1 (Broker Server APB :1883)
 * =====================================================================
 */

#include <WiFi.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>

// =====================================================================
// 1. KONFIGURASI JARINGAN & SERVER APB
// =====================================================================
const char* WIFI_SSID     = "NAMA_WIFI_POS_SATPAM";    // Ganti dengan SSID WiFi Pos Satpam
const char* WIFI_PASSWORD = "PASSWORD_WIFI";          // Ganti dengan Password WiFi

// IP Server APB (Broker MQTT lokal atau VPS)
// Jika di jaringan VLAN 20 Pos Satpam: "192.168.20.10"
// Jika via IP Publik/VPS             : "78.154.103.39"
const char* MQTT_SERVER   = "192.168.20.10";
const int   MQTT_PORT     = 1883;
const char* MQTT_USER     = "admin";
const char* MQTT_PASS     = "JTD2A";

// Identitas Wilayah Perumahan
const char* PERUMAHAN_KEY = "malang";                 // "malang" atau "pasuruan"

// =====================================================================
// 2. DEFINISI PINOUT HARDWARE POS SATPAM
// =====================================================================
#define PIN_RELAY_SIREN    22   // Output Relay Sirine / Klakson Pos (Active LOW)
#define PIN_RELAY_STROBO   23   // Output Relay Lampu Strobo Rotary (Active LOW)
#define PIN_RESET_BUTTON   4    // Tombol Fisik "SELESAI / MATIKAN ALARM" (Active LOW)
#define PIN_DRILL_BUTTON   18   // Tombol Fisik "UJI COBA SIRINE" (Active LOW)
#define PIN_LED_INDICATOR  2    // LED onboard ESP32

// Catatan relay: Modul relay Arduino kebanyakan Active LOW (LOW = ON, HIGH = OFF)
#define RELAY_ON   LOW
#define RELAY_OFF  HIGH

// =====================================================================
// 3. VARIABEL STATE & MQTT CLIENT
// =====================================================================
WiFiClient espClient;
PubSubClient mqttClient(espClient);

bool isAlarmActive = false;
unsigned long lastResetPressTime = 0;

// Topic MQTT
String topicAlarm;
String topicAlarmInfo;
String topicFinish;
String topicStatus;

// =====================================================================
// 4. PROTOTYPE FUNGSI
// =====================================================================
void setupWiFi();
void reconnectMQTT();
void mqttCallback(char* topic, byte* payload, unsigned int length);
void setAlarmRelays(bool active);
void sendFinishSignal();

// =====================================================================
// SETUP & INISIALISASI
// =====================================================================
void setup() {
  Serial.begin(115200);
  delay(500);

  Serial.println("\n==================================================");
  Serial.println("  APB - ESP32 NODE POS SATPAM INITIALIZING...");
  Serial.println("==================================================");

  // Inisialisasi Relay (Pastikan mati saat startup!)
  pinMode(PIN_RELAY_SIREN, OUTPUT);
  pinMode(PIN_RELAY_STROBO, OUTPUT);
  pinMode(PIN_LED_INDICATOR, OUTPUT);
  setAlarmRelays(false);

  // Inisialisasi Tombol Fisik
  pinMode(PIN_RESET_BUTTON, INPUT_PULLUP);
  pinMode(PIN_DRILL_BUTTON, INPUT_PULLUP);

  // Format Topik MQTT
  topicAlarm     = "apb/" + String(PERUMAHAN_KEY) + "/alarm";
  topicAlarmInfo = "apb/" + String(PERUMAHAN_KEY) + "/alarm_info";
  topicFinish    = "apb/" + String(PERUMAHAN_KEY) + "/finish";
  topicStatus    = "apb/" + String(PERUMAHAN_KEY) + "/status/esp32_pos";

  // Koneksi WiFi & MQTT
  setupWiFi();
  mqttClient.setServer(MQTT_SERVER, MQTT_PORT);
  mqttClient.setCallback(mqttCallback);

  Serial.println("[READY] ESP32 Pos Satpam Siaga Menerima Perintah Alarm.");
}

// =====================================================================
// LOOP UTAMA
// =====================================================================
void loop() {
  if (WiFi.status() != WL_CONNECTED) {
    setupWiFi();
  }
  if (!mqttClient.connected()) {
    reconnectMQTT();
  }
  mqttClient.loop();

  unsigned long currentMillis = millis();

  // -------------------------------------------------------------------
  // 1. CEK TOMBOL FISIK SELESAI / RESET DI MEJA SATPAM
  // -------------------------------------------------------------------
  if (digitalRead(PIN_RESET_BUTTON) == LOW) {
    if (currentMillis - lastResetPressTime > 1500) { // Debounce 1.5 detik
      lastResetPressTime = currentMillis;
      Serial.println("[RESET] Tombol Fisik Meja Pos Ditekan -> Matikan Alarm!");
      sendFinishSignal();
      setAlarmRelays(false);
    }
  }

  // -------------------------------------------------------------------
  // 2. CEK TOMBOL FISIK UJI COBA SIRINE (DRILL)
  // -------------------------------------------------------------------
  static unsigned long lastDrillTime = 0;
  if (digitalRead(PIN_DRILL_BUTTON) == LOW) {
    if (currentMillis - lastDrillTime > 5000) {
      lastDrillTime = currentMillis;
      Serial.println("[DRILL] Tombol Uji Coba Sirine Pos Ditekan!");
      setAlarmRelays(true);
      delay(4000); // Nyalakan 4 detik untuk pengujian
      setAlarmRelays(false);
    }
  }
}

// =====================================================================
// KONTROL FISIK RELAY SIRINE & STROBO
// =====================================================================
void setAlarmRelays(bool active) {
  isAlarmActive = active;
  if (active) {
    digitalWrite(PIN_RELAY_SIREN, RELAY_ON);
    digitalWrite(PIN_RELAY_STROBO, RELAY_ON);
    digitalWrite(PIN_LED_INDICATOR, HIGH);
    Serial.println(">>> [RELAY] SIRINE & LAMPU STROBO POS: MENYALA (ON) <<<");
  } else {
    digitalWrite(PIN_RELAY_SIREN, RELAY_OFF);
    digitalWrite(PIN_RELAY_STROBO, RELAY_OFF);
    digitalWrite(PIN_LED_INDICATOR, LOW);
    Serial.println("--- [RELAY] SIRINE & LAMPU STROBO POS: MATI (OFF) ---");
  }
}

// =====================================================================
// TERIMA PESAN ALARM DARI BROKER (SUBSCRIPTION CALLBACK)
// =====================================================================
void mqttCallback(char* topic, byte* payload, unsigned int length) {
  String msg = "";
  for (unsigned int i = 0; i < length; i++) {
    msg += (char)payload[i];
  }
  msg.trim();

  Serial.printf("[MQTT SUB] Topik: %s | Pesan: %s\n", topic, msg.c_str());

  // 1. Perintah Status Alarm ON / OFF
  if (String(topic) == topicAlarm) {
    if (msg.equalsIgnoreCase("ON")) {
      Serial.println("🚨 PERINGATAN DARURAT DITERIMA DARI SERVER!");
      setAlarmRelays(true);
    } else if (msg.equalsIgnoreCase("OFF")) {
      Serial.println("✅ STATUS AMAN DITERIMA DARI SERVER.");
      setAlarmRelays(false);
    }
  }

  // 2. Detail Data Insiden
  if (String(topic) == topicAlarmInfo) {
    StaticJsonDocument<512> doc;
    DeserializationError err = deserializeJson(doc, msg);
    if (!err) {
      const char* name    = doc["name"];
      const char* house   = doc["houseNumber"];
      const char* message = doc["message"];
      const char* time    = doc["time"];
      const char* prio    = doc["priority"];

      Serial.println("==================================================");
      Serial.println("         RINCIAN PANGGILAN DARURAT WARGA          ");
      Serial.println("==================================================");
      Serial.printf(" Pelapor  : %s (Rumah %s)\n", name, house);
      Serial.printf(" Prioritas: %s\n", prio);
      Serial.printf(" Insiden  : %s\n", message);
      Serial.printf(" Waktu    : %s\n", time);
      Serial.println("==================================================");
    }
  }
}

// =====================================================================
// KIRIM SINYAL SELESAI / MATIKAN ALARM DARI MEJA SATPAM
// =====================================================================
void sendFinishSignal() {
  if (!mqttClient.connected()) return;

  StaticJsonDocument<128> doc;
  doc["by"] = "Tombol Fisik Meja Pos Satpam";

  char buffer[128];
  serializeJson(doc, buffer);

  mqttClient.publish(topicFinish.c_str(), buffer, false);
  Serial.printf("[MQTT PUB] Sinyal Selesai terkirim ke: %s\n", topicFinish.c_str());
}

// =====================================================================
// KONEKSI WIFI
// =====================================================================
void setupWiFi() {
  delay(10);
  Serial.print("\n[WIFI] Menghubungkan ke ");
  Serial.println(WIFI_SSID);

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  int attempts = 0;
  while (WiFi.status() != WL_CONNECTED && attempts < 30) {
    delay(500);
    Serial.print(".");
    digitalWrite(PIN_LED_INDICATOR, !digitalRead(PIN_LED_INDICATOR));
    attempts++;
  }

  if (WiFi.status() == WL_CONNECTED) {
    digitalWrite(PIN_LED_INDICATOR, HIGH);
    Serial.println("\n[WIFI] TERHUBUNG!");
    Serial.print("[WIFI] IP Pos Satpam: ");
    Serial.println(WiFi.localIP());
  } else {
    Serial.println("\n[WIFI] Gagal terhubung ke WiFi Pos!");
  }
}

// =====================================================================
// KONEKSI / REKONEKSI MQTT BROKER
// =====================================================================
void reconnectMQTT() {
  while (!mqttClient.connected() && WiFi.status() == WL_CONNECTED) {
    Serial.print("[MQTT] Menghubungkan ke broker ");
    Serial.print(MQTT_SERVER);
    Serial.print("...");

    String clientId = "ESP32_Pos_Satpam_" + String(random(0xffff), HEX);

    // LWT status
    if (mqttClient.connect(clientId.c_str(), MQTT_USER, MQTT_PASS, topicStatus.c_str(), 1, true, "offline")) {
      Serial.println(" TERHUBUNG!");

      mqttClient.publish(topicStatus.c_str(), "online", true);

      // Subscribe ke topic alarm & alarm_info
      mqttClient.subscribe(topicAlarm.c_str());
      mqttClient.subscribe(topicAlarmInfo.c_str());
      Serial.printf("[MQTT] Berlangganan: %s & %s\n", topicAlarm.c_str(), topicAlarmInfo.c_str());
    } else {
      Serial.printf(" GAGAL, rc=%d. Coba lagi dalam 3 detik...\n", mqttClient.state());
      delay(3000);
    }
  }
}
