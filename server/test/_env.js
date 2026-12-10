// Dimuat paling awal oleh setiap tes: memaksa mode demo (memori) tanpa MQTT dan tanpa Firebase.
// Nilai yang sudah terisi tidak ditimpa oleh dotenv, jadi .env asli tidak ikut terpakai.
process.env.GOOGLE_APPLICATION_CREDENTIALS = '';
process.env.MQTT_URL = '';
process.env.PIN_HMAC_SECRET = 'rahasia-uji-123';
process.env.TRUST_PROXY = '1';
process.env.BOX_ID = 'box1';
