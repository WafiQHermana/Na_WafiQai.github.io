# =====================================================================
#  APB (APLIKASI PANIC BUTTON) - MIKROTIK ROUTEROS AUTO SETUP SCRIPT
#  Arsitektur Jaringan IoT: VLAN/Subnet 192.168.20.0/24 (Pos Satpam & Server)
# =====================================================================

/log info message="=== MEMULAI KONFIGURASI MIKROTIK APB ==="

# 1. GANTI NAMA ROUTER
/system identity set name="MikroTik-APB-PosSatpam"

# 2. BUAT BRIDGE LOKAL APB
/interface bridge add name=bridge-apb comment="Bridge Utama Jaringan APB"

# 3. MASUKKAN PORT ETHERNET KE DALAM BRIDGE (ether2 - ether5)
/interface bridge port
add bridge=bridge-apb interface=ether2 comment="Ke Server APB / Laptop (192.168.20.10)"
add bridge=bridge-apb interface=ether3 comment="Ke Komputer Admin / Pos Satpam"
add bridge=bridge-apb interface=ether4 comment="Port Cadangan IoT"
add bridge=bridge-apb interface=ether5 comment="Port Cadangan IoT"

# 4. SET IP ADDRESS GATEWAY APB (192.168.20.1/24)
/ip address add address=192.168.20.1/24 interface=bridge-apb comment="Gateway Jaringan APB"

# 5. AKTIFKAN DHCP CLIENT DI ETHER1 (JALUR INTERNET / WAN)
/ip dhcp-client add interface=ether1 disabled=no comment="Internet WAN dari Modem/ISP/Kampus" use-peer-dns=yes use-peer-ntp=yes add-default-route=yes

# 6. SETUP DHCP SERVER UNTUK ESP32 & LAPTOP (192.168.20.50 - 192.168.20.200)
/ip pool add name=pool-apb ranges=192.168.20.50-192.168.20.200
/ip dhcp-server add name=dhcp-apb interface=bridge-apb address-pool=pool-apb disabled=no lease-time=1d
/ip dhcp-server network add address=192.168.20.0/24 gateway=192.168.20.1 dns-server=192.168.20.1,8.8.8.8 comment="Network APB"

# 7. SETUP DNS CACHE DENGAN GOOGLE & CLOUDFLARE
/ip dns set allow-remote-requests=yes servers=8.8.8.8,1.1.1.1,192.168.20.1

# 8. FIREWALL NAT (MASQUERADE) AGAR SEMUA PERANGKAT BISA AKSES INTERNET & VPS
/ip firewall nat add chain=srcnat action=masquerade out-interface=ether1 comment="NAT Internet APB"

# 9. SETUP WIFI AP UNTUK ESP32 (JIKA MIKROTIK MEMILIKI WIRELESS WLAN1)
/interface wireless security-profiles add name=sec-apb mode=dynamic-keys authentication-types=wpa2-psk unicast-ciphers=aes-ccm group-ciphers=aes-ccm wpa2-pre-shared-key="PasswordAPB123" comment="Keamanan WiFi APB"
/interface wireless set [ find default-name=wlan1 ] ssid="WIFI_POS_SATPAM" mode=ap-bridge band=2ghz-b/g/n channel-width=20mhz frequency=auto security-profile=sec-apb disabled=no comment="WiFi Hotspot untuk ESP32 Warga & Satpam"
/interface bridge port add bridge=bridge-apb interface=wlan1 comment="Bridge WiFi wlan1 ke bridge-apb"

# 10. RESERVASI IP STATIC (DHCP LEASE) UNTUK SERVER APB (192.168.20.10)
/ip dhcp-server lease add address=192.168.20.10 mac-address=00:00:00:00:00:00 comment="Server Backend APB" disabled=yes

/log info message="=== KONFIGURASI MIKROTIK APB SELESAI DENGAN SUKSES! ==="
