const fetch = require('./support/localFetch');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const sharp = require('sharp');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stories-image-route-'));
process.env.PUBLIC_IMAGE_DIRECTORY = directory;
process.env.PUBLIC_MEDIA_BASE_URL = '';
process.env.JWT_SECRET_KEY = 'test-secret-for-public-image-route-0123456789abcdef';

// L'audit écrit en base : la route d'envoi n'en a pas besoin pour ce test.
require('../utils/audit').recordAudit = async () => {};

const { app } = require('../index');
const { User } = require('../models');

const admin = {
  id: 7,
  role: 'ADMIN',
  status: 'ACTIVE',
  emailVerifiedAt: new Date(),
  tokenVersion: 0,
  mustChangePassword: false,
  language: 'fr'
};

test.after(() => {
  try {
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {
    // Windows may briefly lock generated files; the temp folder is disposable.
  }
});

test('l’envoi admin range l’image sous covers/<entité>/<id>/', async (context) => {
  const originalFindUser = User.findByPk;
  User.findByPk = async () => admin;

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  context.after(async () => {
    User.findByPk = originalFindUser;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });

  const token = jwt.sign(
    { id: admin.id, role: 'ADMIN', status: 'ACTIVE', aud: 'admin', tokenVersion: 0, jti: 'public-image-upload-admin' },
    process.env.JWT_SECRET_KEY
  );
  const png = await sharp({
    create: { width: 1200, height: 1200, channels: 3, background: '#123456' }
  }).png().toBuffer();
  const form = new FormData();
  form.append('role', 'cover');
  form.append('entity', 'stories');
  form.append('entityId', '42');
  form.append('file', new Blob([png], { type: 'image/png' }), 'cover.png');

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/admin/content/images`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Accept-Language': 'fr' },
    body: form
  });
  const body = await response.json();

  assert.equal(response.status, 201, JSON.stringify(body));
  assert.ok(body.url.startsWith('/uploads/public/covers/stories/42/'), body.url);
  for (const variant of body.variants) {
    assert.ok(variant.url.includes('/uploads/public/covers/stories/42/'), variant.url);
    const fileName = variant.url.split('/').pop();
    const stored = path.join(directory, 'stories', '42', fileName);
    assert.equal(fs.existsSync(stored), true, `${fileName} doit exister sous stories/42`);
    const metadata = await sharp(stored).metadata();
    assert.equal(metadata.format, 'webp');
    assert.equal(metadata.width, variant.width);
  }
  assert.equal(fs.readdirSync(directory).filter((name) => name.endsWith('.webp')).length, 0);
});

test('sans identifiant, l’envoi garde le rangement à plat', async (context) => {
  const originalFindUser = User.findByPk;
  User.findByPk = async () => admin;

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  context.after(async () => {
    User.findByPk = originalFindUser;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });

  const token = jwt.sign(
    { id: admin.id, role: 'ADMIN', status: 'ACTIVE', aud: 'admin', tokenVersion: 0, jti: 'public-image-upload-admin' },
    process.env.JWT_SECRET_KEY
  );
  const png = await sharp({
    create: { width: 1200, height: 1200, channels: 3, background: '#654321' }
  }).png().toBuffer();
  const form = new FormData();
  form.append('role', 'cover');
  form.append('file', new Blob([png], { type: 'image/png' }), 'cover.png');

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/admin/content/images`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Accept-Language': 'fr' },
    body: form
  });
  const body = await response.json();

  assert.equal(response.status, 201, JSON.stringify(body));
  assert.ok(body.url.includes('/uploads/public/covers/'), body.url);
  assert.ok(!body.url.includes('/covers/stories/'), body.url);
  const fileName = body.url.split('/').pop();
  assert.equal(fs.existsSync(path.join(directory, fileName)), true);
});
