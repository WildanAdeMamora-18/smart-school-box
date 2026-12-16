// Salin file ini menjadi config.h lalu isi. config.h TIDAK boleh di-commit (sudah di .gitignore).
#pragma once

// --- WiFi ---
#define WIFI_SSID     "nama-wifi"
#define WIFI_PASSWORD ""            // kosongkan untuk jaringan terbuka

// --- Broker MQTT ---
// Broker lokal Docker/aedes: isi IP laptop (bukan "localhost"), mis. "192.168.1.10".
#define MQTT_HOST "192.168.1.10"
#define MQTT_PORT 1883
#define MQTT_USER ""                // kosongkan bila broker tanpa login
#define MQTT_PASS ""
#define MQTT_USE_TLS 0              // 1 = pakai TLS (wajib diisi MQTT_CA_CERT)
// #define MQTT_CA_CERT "-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----\n"

// Harus SAMA dengan MQTT_PREFIX dan BOX_ID di server/.env
#define MQTT_PREFIX "parcelbox"
#define BOX_ID      "box1"

// Harus SAMA dengan PIN_HMAC_SECRET di server/.env
#define PIN_HMAC_SECRET "ganti-dengan-rahasia-yang-sama-dengan-server"

#define NTP_SERVER "pool.ntp.org"
