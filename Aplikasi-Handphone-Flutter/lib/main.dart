import 'dart:async';
import 'package:flutter/material.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_database/firebase_database.dart';
import 'package:geolocator/geolocator.dart';
import 'package:vibration/vibration.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:http/http.dart' as http;
import 'dart:convert';

void main() async {
  WidgetsFlutterBinding.ensureInitialized();
  try {
    await Firebase.initializeApp(
      options: const FirebaseOptions(
        apiKey: "AIzaSyBBm--wO7eoQYcATHbvSyS1cZQ9nSw4Tow",
        appId: "1:476091834199:web:ae7fc143afd7e07348a812",
        messagingSenderId: "476091834199",
        projectId: "panic-button-1796d-2ffb2",
        databaseURL: "https://panic-button-1796d-2ffb2-default-rtdb.asia-southeast1.firebasedatabase.app",
      ),
    );
  } catch (e) {
    debugPrint("Firebase init error: $e");
  }
  runApp(const ApbPanicApp());
}

class ApbPanicApp extends StatelessWidget {
  const ApbPanicApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'APB Panic Button',
      debugShowCheckedModeBanner: false,
      theme: ThemeData.dark().copyWith(
        scaffoldBackgroundColor: const Color(0xFF080C15),
        primaryColor: const Color(0xFFEF4444),
        colorScheme: const ColorScheme.dark(
          primary: Color(0xFFEF4444),
          secondary: Color(0xFF3B82F6),
        ),
      ),
      home: const PanicHomeScreen(),
    );
  }
}

class PanicHomeScreen extends StatefulWidget {
  const PanicHomeScreen({super.key});

  @override
  State<PanicHomeScreen> createState() => _PanicHomeScreenState();
}

class _PanicHomeScreenState extends State<PanicHomeScreen> with SingleTickerProviderStateMixin {
  late DatabaseReference _dbRef;
  StreamSubscription<DatabaseEvent>? _buzzerSub;
  StreamSubscription<DatabaseEvent>? _monitorSub;

  String perumahanKey = "malang";
  String perumahanNama = "Malang";
  String residentName = "Budi Santoso";
  String houseNumber = "A-12";
  String role = "user"; // "user" | "satpam"
  String priority = "darurat"; // "darurat" | "penting" | "biasa"
  String emergencyMessage = "Tolong! Ada Maling / Penyusup Masuk Rumah!";
  bool isArmed = true;

  double? latitude;
  double? longitude;

  bool isAlarmActive = false;
  String activePriority = "biasa";
  String activeReporter = "";
  String activeMessage = "";

  late AnimationController _holdController;
  final List<Map<String, dynamic>> _historyList = [];

  @override
  void initState() {
    super.initState();
    _dbRef = FirebaseDatabase.instance.ref();
    _loadPreferences();
    _initGps();
    _setupHoldAnimation();
    _listenFirebase();
  }

  void _setupHoldAnimation() {
    _holdController = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 1500),
    );
    _holdController.addStatusListener((status) {
      if (status == AnimationStatus.completed) {
        _triggerPanic();
        _holdController.reset();
      }
    });
  }

  Future<void> _loadPreferences() async {
    final prefs = await SharedPreferences.getInstance();
    setState(() {
      perumahanKey = prefs.getString("apb_key") ?? "malang";
      perumahanNama = prefs.getString("apb_nama") ?? "Malang";
      residentName = prefs.getString("apb_name") ?? "Budi Santoso";
      houseNumber = prefs.getString("apb_house") ?? "A-12";
      role = prefs.getString("apb_role") ?? "user";
      isArmed = prefs.getBool("apb_armed") ?? true;
    });
  }

  Future<void> _initGps() async {
    try {
      LocationPermission permission = await Geolocator.checkPermission();
      if (permission == LocationPermission.denied) {
        permission = await Geolocator.requestPermission();
      }
      if (permission == LocationPermission.whileInUse || permission == LocationPermission.always) {
        Position pos = await Geolocator.getCurrentPosition(desiredAccuracy: LocationAccuracy.high);
        setState(() {
          latitude = pos.latitude;
          longitude = pos.longitude;
        });
      }
    } catch (e) {
      debugPrint("GPS error: $e");
    }
  }

  void _listenFirebase() {
    _buzzerSub = _dbRef.child("perumahan/$perumahanKey/buzzers/main").onValue.listen((event) {
      final val = event.snapshot.value as Map?;
      if (val != null) {
        setState(() {
          isAlarmActive = (val["state"]?.toString().toLowerCase() == "on");
          activePriority = val["priority"]?.toString().toLowerCase() ?? "biasa";
        });
      }
    });

    _monitorSub = _dbRef.child("perumahan/$perumahanKey/monitor").onValue.listen((event) {
      final data = event.snapshot.value as Map?;
      if (data != null) {
        final List<Map<String, dynamic>> items = [];
        data.forEach((k, v) {
          if (v is Map) {
            items.add(Map<String, dynamic>.from(v));
          }
        });
        items.sort((a, b) => (b["time"] ?? "").toString().compareTo((a["time"] ?? "").toString()));
        setState(() {
          _historyList.clear();
          _historyList.addAll(items.take(10));
          if (_historyList.isNotEmpty && isAlarmActive) {
            final latest = _historyList.first;
            activeReporter = "${latest["name"]} (Rumah ${latest["houseNumber"]})";
            activeMessage = latest["message"] ?? "-";
          }
        });
      }
    });
  }

  @override
  void dispose() {
    _buzzerSub?.cancel();
    _monitorSub?.cancel();
    _holdController.dispose();
    super.dispose();
  }

  Future<void> _triggerPanic() async {
    if (await Vibration.hasVibrator() ?? false) {
      Vibration.vibrate(pattern: [0, 300, 100, 300, 100, 500]);
    }

    final id = DateTime.now().millisecondsSinceEpoch.toString();
    final now = DateTime.now();
    final timeStr = "${now.day.toString().padLeft(2, '0')}/${now.month.toString().padLeft(2, '0')}/${now.year} ${now.hour.toString().padLeft(2, '0')}:${now.minute.toString().padLeft(2, '0')}:${now.second.toString().padLeft(2, '0')}";

    final payload = {
      "name": residentName,
      "houseNumber": houseNumber,
      "message": emergencyMessage,
      "priority": priority,
      "status": "proses",
      "time": timeStr,
      "latitude": latitude,
      "longitude": longitude,
    };

    // Tulis ke Firebase
    try {
      await _dbRef.update({
        "perumahan/$perumahanKey/monitor/$id": payload,
        "perumahan/$perumahanKey/buzzers/main": {"state": "on", "priority": priority},
        "perumahan/$perumahanKey/buzzers/buzzer_utama": {"state": "on", "priority": priority},
      });
    } catch (e) {
      debugPrint("Firebase write error: $e");
    }

    if (mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text("🚨 PERINGATAN DARURAT TERKIRIM KE POS SATPAM!"),
          backgroundColor: Colors.red,
          duration: Duration(seconds: 4),
        ),
      );
    }
  }

  Future<void> _finishAlarm() async {
    try {
      await _dbRef.update({
        "perumahan/$perumahanKey/buzzers/main": {"state": "off", "priority": "off"},
        "perumahan/$perumahanKey/buzzers/buzzer_utama": {"state": "off", "priority": "off"},
      });
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text("✅ Alarm berhasil dimatikan"), backgroundColor: Colors.green),
        );
      }
    } catch (e) {
      debugPrint("Finish error: $e");
    }
  }

  @override
  Widget build(BuildContext context) {
    Color prioColor = priority == "darurat"
        ? const Color(0xFFEF4444)
        : priority == "penting"
            ? const Color(0xFFF59E0B)
            : const Color(0xFF3B82F6);

    return Scaffold(
      appBar: AppBar(
        backgroundColor: const Color(0xFF0F172A),
        title: Row(
          children: [
            Container(
              padding: const EdgeInsets.all(6),
              decoration: BoxDecoration(
                color: Colors.red,
                borderRadius: BorderRadius.circular(8),
              ),
              child: const Icon(Icons.shield, size: 20, color: Colors.white),
            ),
            const SizedBox(width: 10),
            Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text("APB Mobile", style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold)),
                Text("Firebase Online · $perumahanNama", style: const TextStyle(fontSize: 11, color: Colors.grey)),
              ],
            ),
          ],
        ),
      ),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(16),
        child: Column(
          children: [
            // User Header
            Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: const Color(0xFF131D33),
                borderRadius: BorderRadius.circular(14),
                border: Border.all(color: Colors.white10),
              ),
              child: Row(
                children: [
                  CircleAvatar(
                    backgroundColor: Colors.blue.shade700,
                    child: Text(residentName.isNotEmpty ? residentName[0].toUpperCase() : "W"),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(residentName, style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 15)),
                        Text("Rumah $houseNumber · $perumahanNama", style: const TextStyle(color: Colors.grey, fontSize: 12)),
                      ],
                    ),
                  ),
                  Chip(
                    label: Text(role == "satpam" ? "Satpam" : "Warga", style: const TextStyle(fontSize: 11)),
                    backgroundColor: role == "satpam" ? Colors.amber.withOpacity(0.2) : Colors.blue.withOpacity(0.2),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 16),

            // Active Siren Alert Banner
            if (isAlarmActive)
              Container(
                margin: const EdgeInsets.only(bottom: 16),
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  gradient: const LinearGradient(colors: [Color(0xFFDC2626), Color(0xFF991B1B)]),
                  borderRadius: BorderRadius.circular(16),
                  boxShadow: [
                    BoxShadow(color: Colors.red.withOpacity(0.5), blurRadius: 15, spreadRadius: 2),
                  ],
                ),
                child: Column(
                  children: [
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        const Row(
                          children: [
                            Text("🚨 ", style: TextStyle(fontSize: 18)),
                            Text("ALARM AKTIF", style: TextStyle(fontWeight: FontWeight.bold, color: Colors.white)),
                          ],
                        ),
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                          decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(6)),
                          child: Text(activePriority.toUpperCase(), style: const TextStyle(color: Colors.red, fontWeight: FontWeight.bold, fontSize: 11)),
                        ),
                      ],
                    ),
                    const SizedBox(height: 6),
                    Text(
                      activeReporter.isNotEmpty ? "Pelapor: $activeReporter" : "Peringatan darurat berbunyi!",
                      style: const TextStyle(color: Colors.white70, fontSize: 13),
                    ),
                    if (role == "satpam") ...[
                      const SizedBox(height: 10),
                      ElevatedButton.icon(
                        onPressed: _finishAlarm,
                        icon: const Icon(Icons.check_circle, color: Colors.white),
                        label: const Text("Matikan Alarm (Satpam)"),
                        style: ElevatedButton.styleFrom(backgroundColor: Colors.green),
                      ),
                    ],
                  ],
                ),
              ),

            // Giant Panic Button
            const SizedBox(height: 10),
            Center(
              child: GestureDetector(
                onTapDown: (_) {
                  _holdController.forward();
                  Vibration.vibrate(duration: 50);
                },
                onTapUp: (_) => _holdController.reverse(),
                onTapCancel: () => _holdController.reverse(),
                child: Stack(
                  alignment: Alignment.center,
                  children: [
                    // Outer Ring
                    SizedBox(
                      width: 220,
                      height: 220,
                      child: AnimatedBuilder(
                        animation: _holdController,
                        builder: (context, child) {
                          return CircularProgressIndicator(
                            value: _holdController.value,
                            strokeWidth: 8,
                            color: Colors.white,
                            backgroundColor: Colors.white12,
                          );
                        },
                      ),
                    ),
                    // Inner Button
                    Container(
                      width: 190,
                      height: 190,
                      decoration: BoxDecoration(
                        shape: BoxShape.circle,
                        color: prioColor,
                        boxShadow: [
                          BoxShadow(color: prioColor.withOpacity(0.5), blurRadius: 25, spreadRadius: 4),
                        ],
                      ),
                      child: const Column(
                        mainAxisAlignment: MainAxisAlignment.center,
                        children: [
                          Icon(Icons.warning_amber_rounded, size: 54, color: Colors.white),
                          SizedBox(height: 4),
                          Text(
                            "PANIC",
                            style: TextStyle(fontSize: 22, fontWeight: FontWeight.w900, color: Colors.white, letterSpacing: 2),
                          ),
                          Text("TAHAN 1.5 DTIK", style: TextStyle(fontSize: 10, color: Colors.white70)),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 14),
            const Text("Tekan dan tahan tombol untuk memicu alarm", style: TextStyle(color: Colors.grey, fontSize: 12)),
            const SizedBox(height: 20),

            // Priority Selector
            Row(
              children: [
                _buildPrioBtn("darurat", "🚨 Darurat", Colors.red),
                const SizedBox(width: 8),
                _buildPrioBtn("penting", "⚠️ Penting", Colors.amber),
                const SizedBox(width: 8),
                _buildPrioBtn("biasa", "ℹ️ Biasa", Colors.blue),
              ],
            ),
            const SizedBox(height: 16),

            // Quick Message Chips
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                _buildMsgChip("🚨 Maling / Penyusup Masuk"),
                _buildMsgChip("🔥 Kebakaran / Gas Bocor"),
                _buildMsgChip("🚑 Butuh Ambulans Medis"),
                _buildMsgChip("⚠️ Orang Mencurigakan"),
              ],
            ),
            const SizedBox(height: 14),

            // Location Bar
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
              decoration: BoxDecoration(
                color: const Color(0xFF131D33),
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: Colors.white10),
              ),
              child: Row(
                children: [
                  const Icon(Icons.location_on, color: Colors.blue, size: 18),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      latitude != null ? "GPS: ${latitude!.toStringAsFixed(4)}, ${longitude!.toStringAsFixed(4)}" : "Mencari GPS...",
                      style: const TextStyle(fontSize: 12, color: Colors.white70),
                    ),
                  ),
                  TextButton(onPressed: _initGps, child: const Text("Refresh", style: TextStyle(fontSize: 12))),
                ],
              ),
            ),
            const SizedBox(height: 20),

            // History Feed
            Align(
              alignment: Alignment.centerLeft,
              child: Text("Riwayat Kejadian ($perumahanNama)", style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 14)),
            ),
            const SizedBox(height: 8),
            ListView.builder(
              shrinkWrap: true,
              physics: const NeverScrollableScrollPhysics(),
              itemCount: _historyList.length,
              itemBuilder: (context, idx) {
                final item = _historyList[idx];
                final bool isProses = item["status"] == "proses";
                return Card(
                  color: const Color(0xFF101726),
                  margin: const EdgeInsets.only(bottom: 8),
                  child: ListTile(
                    title: Text("${item["name"]} (Rumah ${item["houseNumber"]})", style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 13)),
                    subtitle: Text("${item["message"]}\n${item["time"]}", style: const TextStyle(fontSize: 11, color: Colors.grey)),
                    trailing: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                      decoration: BoxDecoration(
                        color: isProses ? Colors.red.withOpacity(0.2) : Colors.green.withOpacity(0.2),
                        borderRadius: BorderRadius.circular(6),
                      ),
                      child: Text(
                        isProses ? "PROSES" : "SELESAI",
                        style: TextStyle(color: isProses ? Colors.red : Colors.green, fontSize: 10, fontWeight: FontWeight.bold),
                      ),
                    ),
                  ),
                );
              },
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildPrioBtn(String p, String label, Color color) {
    bool active = priority == p;
    return Expanded(
      child: GestureDetector(
        onTap: () => setState(() => priority = p),
        child: Container(
          padding: const EdgeInsets.symmetric(vertical: 10),
          decoration: BoxDecoration(
            color: active ? color.withOpacity(0.25) : Colors.white.withOpacity(0.04),
            border: Border.all(color: active ? color : Colors.white12),
            borderRadius: BorderRadius.circular(10),
          ),
          alignment: Alignment.center,
          child: Text(label, style: TextStyle(color: active ? Colors.white : Colors.grey, fontWeight: FontWeight.bold, fontSize: 12)),
        ),
      ),
    );
  }

  Widget _buildMsgChip(String text) {
    bool active = emergencyMessage == text;
    return ChoiceChip(
      label: Text(text, style: const TextStyle(fontSize: 11)),
      selected: active,
      selectedColor: Colors.red.shade900,
      onSelected: (_) => setState(() => emergencyMessage = text),
    );
  }
}
