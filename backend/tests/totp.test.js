const test = require('node:test');
const assert = require('node:assert/strict');
const {
  base32Decode,
  base32Encode,
  generateSecret,
  hotp,
  verifyTotp,
  otpauthUrl,
  encryptSecret,
  decryptSecret,
  qrDataUrl
} = require('../utils/totp');

process.env.TWO_FACTOR_ENCRYPTION_KEY = process.env.TWO_FACTOR_ENCRYPTION_KEY
  || 'test-two-factor-encryption-key-0123456789';

test('TOTP suit le vecteur de test RFC 6238 (SHA-1, 8 chiffres)', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // "12345678901234567890"
  assert.equal(hotp(secret, Math.floor(59 / 30), 8), '94287082');
  assert.equal(base32Encode(Buffer.from('12345678901234567890')), secret);
  assert.equal(base32Decode(secret).toString('utf8'), '12345678901234567890');
});

test('un secret généré est en base32 et un code valide est accepté puis bloqué au rejeu', () => {
  const secret = generateSecret();
  assert.match(secret, /^[A-Z2-7]{32}$/);
  const now = 1_800_000_000_000;
  const step = Math.floor(now / 1000 / 30);
  const token = hotp(secret, step, 6);
  assert.equal(verifyTotp({ secret, token, now }).ok, true);
  assert.equal(verifyTotp({ secret, token, now }).step, step);
  const replay = verifyTotp({ secret, token, now, lastUsedStep: step });
  assert.equal(replay.ok, false);
  assert.equal(replay.reason, 'replay');
});

test('la fenêtre accepte le cran précédent et refuse un code invalide', () => {
  const secret = generateSecret();
  const now = 1_800_000_000_000;
  const step = Math.floor(now / 1000 / 30);
  const previous = hotp(secret, step - 1, 6);
  assert.equal(verifyTotp({ secret, token: previous, now }).ok, true);
  const farAway = hotp(secret, step + 5, 6);
  assert.equal(verifyTotp({ secret, token: farAway, now, window: 0 }).ok, false);
  const bad = verifyTotp({ secret, token: 'abc', now });
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, 'format');
});

test('l’URI otpauth contient l’émetteur, le compte et la période de 30 secondes', () => {
  const secret = generateSecret();
  const url = otpauthUrl({ issuer: 'Islamic Stories', accountName: 'admin@example.test', secret });
  assert.match(url, /^otpauth:\/\/totp\//);
  assert.match(url, /secret=/);
  assert.match(url, /issuer=Islamic/);
  assert.match(url, /period=30/);
  assert.match(url, /digits=6/);
});

test('le secret est chiffré AES-256-GCM et indéchiffrable s’il est altéré', () => {
  const secret = generateSecret();
  const encrypted = encryptSecret(secret);
  assert.notEqual(encrypted, secret);
  assert.equal(encrypted.startsWith('v1.'), true);
  assert.equal(decryptSecret(encrypted), secret);
  assert.equal(decryptSecret(`${encrypted.slice(0, -2)}xx`), null);
  assert.equal(decryptSecret('v1.invalid'), null);
});

test('le QR code est généré localement en image PNG data URL', async () => {
  const dataUrl = await qrDataUrl(otpauthUrl({
    issuer: 'Islamic Stories',
    accountName: 'admin@example.test',
    secret: generateSecret()
  }));
  assert.match(dataUrl, /^data:image\/png;base64,[A-Za-z0-9+/=]+$/);
  assert.ok(dataUrl.length > 500);
});
