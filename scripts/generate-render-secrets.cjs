'use strict';

// Generates every random secret the Render service needs and writes them to two
// private files (permissions 0600, never overwritten, never printed):
//   <prefix>.env             -> Render > Environment > "Add from .env"
//   <prefix>-admin-keys.txt  -> plaintext stage-4/5 keys and the Google Authenticator
//                               key. Keep offline; these never go into Render.
// Usage: npm run security:generate -- [output-prefix]   (default ./zentra-render-secrets)
// .gitignore excludes both outputs. Never commit or paste them into source code.
//
// Rotation notes (see deploy/RENDER_ENV.md):
// - A new ADMIN_TOTP_SECRET_BASE32 invalidates the previous authenticator key and
//   every open admin session.
// - Keep the existing STORE_KEY_* values while encrypted stock exists; a new
//   STORE_KEY_ENCRYPTION_SECRET cannot open stock sealed with the old one unless the
//   old secret stays in STORE_KEY_DECRYPTION_KEYS_JSON, and a new
//   STORE_KEY_FINGERPRINT_SECRET needs the old one in
//   STORE_KEY_PREVIOUS_FINGERPRINT_SECRETS.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32(bytes) {
  let carry = 0;
  let bits = 0;
  let output = '';
  for (const byte of bytes) {
    carry = (carry << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      output += BASE32[(carry >>> bits) & 31];
    }
    carry &= (1 << bits) - 1;
  }
  if (bits) output += BASE32[(carry << (5 - bits)) & 31];
  return output;
}

// Same scrypt parameters as server/core/adminGateService.js (N=16384, r=8, p=1).
function gateFactor() {
  const key = crypto.randomBytes(30).toString('base64url');
  const salt = crypto.randomBytes(32);
  const hash = crypto.scryptSync(key.normalize('NFKC'), salt, 32, {
    N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024
  });
  return { key, salt: salt.toString('hex'), hash: hash.toString('hex') };
}

function generate(now = new Date()) {
  const four = gateFactor();
  const five = gateFactor();
  if (four.key === five.key) throw new Error('GATE_KEYS_MUST_DIFFER');
  const totp = base32(crypto.randomBytes(20));
  const stamp = now.toISOString().slice(0, 10).replace(/-/g, '');
  const encryption = crypto.randomBytes(64).toString('hex');
  const fingerprint = crypto.randomBytes(64).toString('hex');
  return {
    four,
    five,
    totp,
    values: {
      ADMIN_GATE_FOUR_SALT_HEX: four.salt,
      ADMIN_GATE_FOUR_HASH_HEX: four.hash,
      ADMIN_GATE_FIVE_SALT_HEX: five.salt,
      ADMIN_GATE_FIVE_HASH_HEX: five.hash,
      ADMIN_GATE_SIGNING_SECRET: crypto.randomBytes(64).toString('hex'),
      ADMIN_TOTP_SECRET_BASE32: totp,
      ADMIN_TOTP_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
      STORE_KEY_ACTIVE_KEY_ID: `vault-${stamp}-${crypto.randomBytes(2).toString('hex')}`,
      STORE_KEY_ENCRYPTION_SECRET: encryption,
      STORE_KEY_FINGERPRINT_SECRET: fingerprint,
      NOTIFICATION_DISPATCH_SECRET: crypto.randomBytes(48).toString('base64url'),
      ACCOUNT_BLOCKLIST_KEY: crypto.randomBytes(32).toString('hex')
    }
  };
}

function otpauthUri(secret, account = 'Yonetici') {
  const label = `ZENTRA STORE:${account}`;
  return `otpauth://totp/${encodeURIComponent(label).replace('%3A', ':')}?secret=${secret}`
    + '&issuer=ZENTRA%20STORE&algorithm=SHA1&digits=6&period=30';
}

function writePrivate(file, content) {
  fs.writeFileSync(file, content, { flag: 'wx', mode: 0o600 });
}

function writeSecrets(prefix, result = generate()) {
  const envFile = `${prefix}.env`;
  const keysFile = `${prefix}-admin-keys.txt`;
  for (const file of [envFile, keysFile])
    if (fs.existsSync(file)) throw new Error(`Çıktı dosyası zaten var: ${file}`);
  const lines = [
    '# ZENTRA STORE - Render gizli değerleri (özel; commit etmeyin).',
    `# Oluşturma: ${new Date().toISOString()}`,
    ...Object.entries(result.values).map(([name, value]) => `${name}=${value}`)
  ];
  const keys = [
    'ZENTRA STORE - yönetici erişim anahtarları (ÇEVRİMDIŞI SAKLAYIN, Render ENV DEĞİLDİR)',
    '',
    `4. aşama güvenlik anahtarı : ${result.four.key}`,
    `5. aşama güvenlik anahtarı : ${result.five.key}`,
    '',
    'Google Authenticator (6. aşama):',
    `  Kurulum anahtarı (elle giriş, "zamana dayalı"): ${result.totp}`,
    `  otpauth URI: ${otpauthUri(result.totp)}`,
    '',
    'ADMIN_TOTP_SECRET_BASE32 değiştirildiğinde eski doğrulayıcı anahtarı ve açık yönetici',
    'oturumları otomatik olarak geçersiz olur.'
  ];
  writePrivate(envFile, lines.join('\n') + '\n');
  writePrivate(keysFile, keys.join('\n') + '\n');
  return { envFile, keysFile };
}

function main(argv = process.argv.slice(2)) {
  const { envFile, keysFile } = writeSecrets(path.resolve(argv[0] || 'zentra-render-secrets'));
  process.stdout.write(`Oluşturuldu (izin 0600):\n  ${envFile}\n  ${keysFile}\n`);
}

if (require.main === module) {
  try { main(); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { base32, gateFactor, generate, otpauthUri, writeSecrets };
