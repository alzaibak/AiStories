'use strict';

/**
 * Réglages du site : nom de boutique et mentions légales stockés dans un
 * fichier JSON local (jamais en base). Routes réelles montées sur Express.
 */
process.env.NODE_ENV = 'test';
process.env.MYSQL_DATABASE_TEST = process.env.MYSQL_DATABASE_TEST || 'islamic_stories_test';
process.env.JWT_SECRET_KEY = process.env.JWT_SECRET_KEY || 'site-settings-secret-0123456789abcdef0123456789abcdef';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const fetch = require('./support/localFetch');
const express = require('express');
const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET_KEY;
const ADMIN_ID = 3;
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'site-settings-route-'));
process.env.SITE_SETTINGS_FILE = path.join(tempDir, 'data', 'site-settings.json');

const models = require('../models');
const state = { audits: [] };
models.User = {
  findByPk: async (id) => (Number(id) === ADMIN_ID ? {
    id: ADMIN_ID, role: 'ADMIN', status: 'ACTIVE', emailVerifiedAt: new Date('2026-01-01T00:00:00Z'), tokenVersion: 0
  } : null)
};
models.AuditLog = { create: async (values) => { state.audits.push(values); return values; } };

const siteSettingsRouter = require('../routes/siteSettings');
const app = express();
app.use(express.json());
app.use('/api/v1', siteSettingsRouter);
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  res.status(error.status || 500).json({ message: error.message, code: error.code });
});

let server;
let base;
const adminToken = jwt.sign({
  id: ADMIN_ID, role: 'ADMIN', status: 'ACTIVE', aud: 'admin', tokenVersion: 0, jti: 'site-settings-admin'
}, JWT_SECRET);

async function call(method, url, { token, body } = {}) {
  const response = await fetch(`${base}${url}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const data = await response.json().catch(() => null);
  return { status: response.status, data };
}

const legal = {
  publisherName: 'Société Test',
  legalForm: 'SARL',
  capital: '1 000 EUR',
  address: '1 rue de Test, Paris',
  siret: '123 456 789 00012',
  phone: '+33 1 00 00 00 00',
  publicationManager: 'Amina Test',
  hostName: 'Hébergeur Test',
  hostAddress: '2 rue de l’Hébergeur',
  hostPhone: '+33 1 11 11 11 11',
  mediator: 'Médiateur Test'
};
const payload = {
  siteName: { ar: 'متجر الحكايات', en: 'Stories Shop', fr: 'Boutique des histoires' },
  contactEmail: 'contact@example.test',
  legal
};

before(async () => {
  server = http.createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => {
  server.closeAllConnections();
  server.close(resolve);
  fs.rmSync(tempDir, { recursive: true, force: true });
}));

test('les réglages du site sont modifiables par un admin et écrits dans le fichier local', async () => {
  const anonymous = await call('PUT', '/api/v1/admin/system/site-settings', { body: payload });
  assert.equal(anonymous.status, 401);

  const saved = await call('PUT', '/api/v1/admin/system/site-settings', { token: adminToken, body: payload });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(fs.existsSync(process.env.SITE_SETTINGS_FILE), true);
  const raw = JSON.parse(fs.readFileSync(process.env.SITE_SETTINGS_FILE, 'utf8'));
  assert.equal(raw.siteName.fr, 'Boutique des histoires');
  assert.equal(raw.legal.publisherName, 'Société Test');
  assert.equal(raw.contactEmail, 'contact@example.test');
  assert.equal(state.audits.some((entry) => entry.action === 'UPDATE_SITE_SETTINGS'), true);

  const publicRead = await call('GET', '/api/v1/site-settings');
  assert.equal(publicRead.status, 200);
  assert.equal(publicRead.data.siteName.en, 'Stories Shop');
  assert.equal(publicRead.data.legal.siret, '123 456 789 00012');
  assert.equal(publicRead.data.legalDocuments, undefined, 'le fichier complet n’est pas exposé publiquement');

  const adminRead = await call('GET', '/api/v1/admin/system/site-settings', { token: adminToken });
  assert.equal(adminRead.status, 200);
  assert.equal(adminRead.data.siteName.ar, 'متجر الحكايات');
});

test('les champs inconnus et les valeurs invalides sont refusés', async () => {
  const extra = await call('PUT', '/api/v1/admin/system/site-settings', {
    token: adminToken,
    body: { ...payload, role: 'SUPER_ADMIN' }
  });
  assert.equal(extra.status, 422);

  const nestedExtra = await call('PUT', '/api/v1/admin/system/site-settings', {
    token: adminToken,
    body: { ...payload, legal: { ...legal, extra: 'x' } }
  });
  assert.equal(nestedExtra.status, 422);

  const badEmail = await call('PUT', '/api/v1/admin/system/site-settings', {
    token: adminToken,
    body: { ...payload, contactEmail: 'not-an-email' }
  });
  assert.equal(badEmail.status, 422);
});
