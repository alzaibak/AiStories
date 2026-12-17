/*
 * Code FA (TOTP, RFC 6238) pour le tableau de bord administrateur.
 * Aucune dépendance de lecture de secret : le secret est chiffré AES-256-GCM
 * avant stockage, et le QR code est généré localement (paquet `qrcode`).
 */
const crypto = require('node:crypto');

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const DEFAULT_DIGITS = 6;
const DEFAULT_PERIOD_SECONDS = 30;
const DEFAULT_WINDOW = 1;

function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = ((value << 8) | byte) & 0xffffff;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
      value &= (1 << bits) - 1;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

function base32Decode(input) {
  const normalized = String(input || '').toUpperCase().replace(/[\s=-]/g, '');
  if (!normalized || /[^A-Z2-7]/.test(normalized)) {
    throw new Error('Secret TOTP base32 invalide.');
  }
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const character of normalized) {
    value = ((value << 5) | BASE32_ALPHABET.indexOf(character)) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
      value &= (1 << bits) - 1;
    }
  }
  return Buffer.from(bytes);
}

function generateSecret(size = 20) {
  return base32Encode(crypto.randomBytes(size));
}

function hotp(secret, counter, digits = DEFAULT_DIGITS) {
  const key = Buffer.isBuffer(secret) ? secret : base32Decode(secret);
  const buffer = Buffer.alloc(8);
  let remaining = BigInt(counter);
  for (let index = 7; index >= 0; index -= 1) {
    buffer[index] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
  const digest = crypto.createHmac('sha1', key).update(buffer).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = ((digest[offset] & 0x7f) << 24)
    | ((digest[offset + 1] & 0xff) << 16)
    | ((digest[offset + 2] & 0xff) << 8)
    | (digest[offset + 3] & 0xff);
  return String(binary % (10 ** digits)).padStart(digits, '0');
}

function safeCodeEqual(left, right) {
  const a = Buffer.from(String(left || ''));
  const b = Buffer.from(String(right || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Vérifie un code à 6 chiffres. `lastUsedStep` bloque le rejeu d'un code déjà
 * consommé (un code reste valable 30 s, fenêtre ±1 cran).
 */
function verifyTotp({
  secret,
  token,
  now = Date.now(),
  periodSeconds = DEFAULT_PERIOD_SECONDS,
  window = DEFAULT_WINDOW,
  lastUsedStep = null
} = {}) {
  const normalized = String(token || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(normalized)) return { ok: false, reason: 'format' };
  if (!secret) return { ok: false, reason: 'missing_secret' };
  let key;
  try {
    key = base32Decode(secret);
  } catch {
    return { ok: false, reason: 'invalid_secret' };
  }
  const currentStep = Math.floor(now / 1000 / periodSeconds);
  for (let delta = -window; delta <= window; delta += 1) {
    const step = currentStep + delta;
    if (step < 0) continue;
    const expected = hotp(key, step, DEFAULT_DIGITS);
    if (safeCodeEqual(normalized, expected)) {
      if (lastUsedStep !== null && lastUsedStep !== undefined && Number(lastUsedStep) >= step) {
        return { ok: false, reason: 'replay' };
      }
      return { ok: true, step };
    }
  }
  return { ok: false, reason: 'invalid' };
}

function otpauthUrl({ issuer, accountName, secret }) {
  const label = encodeURIComponent(`${issuer}:${accountName || ''}`);
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: 'SHA1',
    digits: String(DEFAULT_DIGITS),
    period: String(DEFAULT_PERIOD_SECONDS)
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

function encryptionKey() {
  const configured = process.env.TWO_FACTOR_ENCRYPTION_KEY
    || process.env.OTP_HASH_SECRET
    || process.env.JWT_SECRET_KEY
    || '';
  if (!configured) {
    const error = new Error('Clé de chiffrement 2FA absente.');
    error.status = 503;
    throw error;
  }
  return crypto.createHash('sha256').update(configured).digest();
}

function encryptSecret(secret) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(String(secret), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

function decryptSecret(payload) {
  if (typeof payload !== 'string' || !payload.startsWith('v1.')) return null;
  const parts = payload.split('.');
  if (parts.length !== 4) return null;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(parts[1], 'base64url'));
    decipher.setAuthTag(Buffer.from(parts[2], 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(parts[3], 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

async function qrDataUrl(text) {
  const QRCode = require('qrcode');
  return QRCode.toDataURL(text, { errorCorrectionLevel: 'M', margin: 1, width: 240 });
}

module.exports = {
  base32Encode,
  base32Decode,
  generateSecret,
  hotp,
  verifyTotp,
  otpauthUrl,
  encryptSecret,
  decryptSecret,
  qrDataUrl,
  DEFAULT_DIGITS,
  DEFAULT_PERIOD_SECONDS,
  DEFAULT_WINDOW
};
