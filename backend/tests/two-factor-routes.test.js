'use strict';

/**
 * Code FA administrateur (TOTP) : configuration, activation, vérification en
 * attente, expiration d'une heure et désactivation. Les modèles sont des
 * doubles en mémoire ; les routes et le middleware d'autorisation réels sont
 * montés sur Express.
 */
process.env.NODE_ENV = 'test';
process.env.MYSQL_DATABASE_TEST = process.env.MYSQL_DATABASE_TEST || 'islamic_stories_test';
process.env.JWT_SECRET_KEY = process.env.JWT_SECRET_KEY || 'two-factor-route-secret-0123456789abcdef0123456789abcdef';
process.env.TWO_FACTOR_ENCRYPTION_KEY = process.env.TWO_FACTOR_ENCRYPTION_KEY || 'two-factor-encryption-key-0123456789';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const fetch = require('./support/localFetch');
const express = require('express');
const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET_KEY;
const ADMIN_ID = 7;
const state = { record: null, audits: [], securityEvents: [] };

const models = require('../models');
const security = require('../utils/security');

const user = {
  id: ADMIN_ID,
  email: 'admin@example.test',
  role: 'ADMIN',
  status: 'ACTIVE',
  language: 'fr',
  tokenVersion: 0,
  passwordHash: '',
  emailVerifiedAt: new Date('2026-01-01T00:00:00Z'),
  async save() { return this; },
  toJSON() {
    return {
      id: this.id, email: this.email, role: this.role, status: this.status,
      language: this.language, tokenVersion: this.tokenVersion, passwordHash: this.passwordHash
    };
  }
};

models.User = {
  findByPk: async (id) => (Number(id) === ADMIN_ID ? user : null),
  findAll: async () => []
};
function makeRecord(values = {}) {
  const record = {
    userId: ADMIN_ID,
    secretEncrypted: null,
    enabled: false,
    lastUsedStep: null,
    enabledAt: null,
    ...values,
    async update(next) { Object.assign(this, next); return this; }
  };
  return record;
}
models.AdminTwoFactor = {
  findByPk: async (id) => (Number(id) === ADMIN_ID ? state.record : null),
  create: async (values) => {
    state.record = makeRecord(values);
    return state.record;
  }
};
models.AuditLog = { create: async (values) => { state.audits.push(values); return values; } };
models.SecurityEvent = { create: async (values) => { state.securityEvents.push(values); return { ...values, createdAt: new Date() }; } };

const twoFactorRouter = require('../routes/twoFactor');
const { authenticate } = require('../middleware/authorization');
const { hotp } = require('../utils/totp');

const app = express();
app.use(express.json());
app.use('/api/v1', twoFactorRouter);
app.get('/api/v1/admin/probe', authenticate, (req, res) => res.json({ ok: true, user: req.user.id }));
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  res.status(error.status || 500).json({ message: error.message, code: error.code });
});

let server;
let base;

function tokenFor(extra = {}) {
  return jwt.sign({
    id: ADMIN_ID,
    role: 'ADMIN',
    status: 'ACTIVE',
    aud: 'admin',
    tokenVersion: user.tokenVersion,
    jti: `two-factor-test-${Math.random()}`,
    ...extra
  }, JWT_SECRET, { expiresIn: '3h' });
}

async function call(method, path, { token, body } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const data = response.status === 204 ? null : await response.json().catch(() => null);
  return { status: response.status, data, headers: response.headers };
}

function sessionCookie(headers) {
  const raw = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [headers.get('set-cookie') || ''];
  const cookie = raw.find((value) => value.startsWith('stories_sid='));
  if (!cookie) return null;
  return decodeURIComponent(cookie.split(';')[0].slice('stories_sid='.length));
}

before(async () => {
  user.passwordHash = await security.hashPassword('Correct-Horse-Battery-42!');
  server = http.createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(() => {
  state.record = null;
  state.audits = [];
  state.securityEvents = [];
  user.tokenVersion = 0;
});

after(() => new Promise((resolve) => {
  server.closeAllConnections();
  server.close(resolve);
}));

test('la configuration renvoie un secret et un QR code, sans activer le code FA', async () => {
  const token = tokenFor();
  const status = await call('GET', '/api/v1/admin/2fa/status', { token });
  assert.equal(status.status, 200);
  assert.equal(status.data.enabled, false);

  const setup = await call('POST', '/api/v1/admin/2fa/setup', { token, body: {} });
  assert.equal(setup.status, 200, JSON.stringify(setup.data));
  assert.match(setup.data.secret, /^[A-Z2-7]+$/);
  assert.match(setup.data.otpauthUrl, /^otpauth:\/\/totp\//);
  assert.match(setup.data.qrCodeDataUrl, /^data:image\/png;base64,/);
  assert.equal(state.record.enabled, false);
  assert.notEqual(state.record.secretEncrypted, setup.data.secret);
  assert.equal(state.audits.some((entry) => entry.action === 'ADMIN_2FA_SETUP'), true);

  const disabledProbe = await call('GET', '/api/v1/admin/probe', { token });
  assert.equal(disabledProbe.status, 200);
});

test('l’activation exige un code TOTP valide puis la session reste vérifiée une heure', async () => {
  const token = tokenFor();
  const setup = await call('POST', '/api/v1/admin/2fa/setup', { token, body: {} });
  const secret = setup.data.secret;
  const step = Math.floor(Date.now() / 1000 / 30);
  const code = hotp(secret, step, 6);

  const wrong = await call('POST', '/api/v1/admin/2fa/enable', { token, body: { code: '000000' } });
  assert.equal(wrong.status, 400);
  assert.equal(state.record.enabled, false);
  assert.equal(state.securityEvents.some((event) => event.type === 'admin_2fa_failed'), true);

  const enabled = await call('POST', '/api/v1/admin/2fa/enable', { token, body: { code } });
  assert.equal(enabled.status, 200, JSON.stringify(enabled.data));
  assert.equal(enabled.data.enabled, true);
  assert.equal(enabled.data.verified, true);
  assert.ok(enabled.data.remainingSeconds > 3500 && enabled.data.remainingSeconds <= 3600);
  assert.equal(state.record.enabled, true);

  const cookieToken = sessionCookie(enabled.headers);
  assert.ok(cookieToken);
  const claims = jwt.verify(cookieToken, JWT_SECRET);
  assert.ok(claims.twoFactorUntil > Math.floor(Date.now() / 1000) + 3500);
  assert.equal(claims.twoFactorPending, undefined);

  const probe = await call('GET', '/api/v1/admin/probe', { token: cookieToken });
  assert.equal(probe.status, 200);
});

test('un jeton en attente de code FA est bloqué sur l’admin et accepte le code suivant', async () => {
  const token = tokenFor();
  const setup = await call('POST', '/api/v1/admin/2fa/setup', { token, body: {} });
  const secret = setup.data.secret;
  const step = Math.floor(Date.now() / 1000 / 30);
  await call('POST', '/api/v1/admin/2fa/enable', { token, body: { code: hotp(secret, step, 6) } });

  const pending = tokenFor({ twoFactorPending: true });
  const blocked = await call('GET', '/api/v1/admin/probe', { token: pending });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.code, 'TWO_FACTOR_REQUIRED');

  const pendingStatus = await call('GET', '/api/v1/admin/2fa/status', { token: pending });
  assert.equal(pendingStatus.status, 200);
  assert.equal(pendingStatus.data.enabled, true);
  assert.equal(pendingStatus.data.verified, false);

  // Code du cran suivant (fenêtre +1) : accepté même juste après l'activation.
  const nextCode = hotp(secret, step + 1, 6);
  const verified = await call('POST', '/api/v1/admin/auth/2fa/verify', { token: pending, body: { code: nextCode } });
  assert.equal(verified.status, 200, JSON.stringify(verified.data));
  assert.equal(verified.data.verified, true);
  assert.ok(verified.data.remainingSeconds > 3500);
  assert.equal(verified.data.user.passwordHash, undefined);
  const freshToken = sessionCookie(verified.headers);
  const freshClaims = jwt.verify(freshToken, JWT_SECRET);
  assert.ok(freshClaims.twoFactorUntil > Math.floor(Date.now() / 1000) + 3500);

  // Rejeu du même code refusé.
  state.record.lastUsedStep = step + 1;
  const replay = await call('POST', '/api/v1/admin/auth/2fa/verify', { token: pending, body: { code: nextCode } });
  assert.equal(replay.status, 400);
  assert.equal(state.securityEvents.some((event) => event.type === 'admin_2fa_failed' && event.reason === 'code_replay'), true);
});

test('une vérification 2FA de plus d’une heure redemande un code', async () => {
  const expired = tokenFor({ twoFactorUntil: Math.floor(Date.now() / 1000) - 5 });
  const blocked = await call('GET', '/api/v1/admin/probe', { token: expired });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.code, 'TWO_FACTOR_REQUIRED');
  assert.equal(blocked.data.expired, true);

  const valid = tokenFor({ twoFactorUntil: Math.floor(Date.now() / 1000) + 600 });
  const allowed = await call('GET', '/api/v1/admin/probe', { token: valid });
  assert.equal(allowed.status, 200);

  const pending = tokenFor({ twoFactorPending: true });
  const status = await call('GET', '/api/v1/admin/2fa/status', { token: pending });
  assert.equal(status.status, 200);
});

test('la désactivation exige le mot de passe et un code valide, puis retire le code FA', async () => {
  const token = tokenFor();
  const setup = await call('POST', '/api/v1/admin/2fa/setup', { token, body: {} });
  const secret = setup.data.secret;
  const step = Math.floor(Date.now() / 1000 / 30);
  const enabled = await call('POST', '/api/v1/admin/2fa/enable', { token, body: { code: hotp(secret, step, 6) } });
  const sessionToken = sessionCookie(enabled.headers);
  state.record.lastUsedStep = null; // simule une connexion ultérieure

  const wrongPassword = await call('POST', '/api/v1/admin/2fa/disable', {
    token: sessionToken,
    body: { password: 'mauvais', code: hotp(secret, step, 6) }
  });
  assert.equal(wrongPassword.status, 400);
  assert.equal(state.record.enabled, true);

  const disabled = await call('POST', '/api/v1/admin/2fa/disable', {
    token: sessionToken,
    body: { password: 'Correct-Horse-Battery-42!', code: hotp(secret, step, 6) }
  });
  assert.equal(disabled.status, 200, JSON.stringify(disabled.data));
  assert.equal(disabled.data.enabled, false);
  assert.equal(state.record.enabled, false);
  assert.equal(state.record.secretEncrypted, null);
  assert.equal(state.audits.some((entry) => entry.action === 'ADMIN_2FA_DISABLED'), true);
});
