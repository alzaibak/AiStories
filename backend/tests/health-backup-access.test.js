const fetch = require('./support/localFetch');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const jwt = require('jsonwebtoken');

const { app } = require('../index');
const { User } = require('../models');

const SECRET = 'test-secret-health-backup-access-0123456789';

test('health/backup exige une session administrateur', async (context) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'health-backup-access-'));
  const statusFile = path.join(tempDir, 'backup-status.json');
  fs.writeFileSync(statusFile, JSON.stringify({ ok: true, at: new Date().toISOString() }));

  const previousSecret = process.env.JWT_SECRET_KEY;
  const previousStatusFile = process.env.BACKUP_STATUS_FILE;
  process.env.JWT_SECRET_KEY = SECRET;
  process.env.BACKUP_STATUS_FILE = statusFile;

  const originalFindUser = User.findByPk;
  let currentUser = null;
  User.findByPk = async () => currentUser;

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  context.after(async () => {
    User.findByPk = originalFindUser;
    if (previousSecret === undefined) delete process.env.JWT_SECRET_KEY;
    else process.env.JWT_SECRET_KEY = previousSecret;
    if (previousStatusFile === undefined) delete process.env.BACKUP_STATUS_FILE;
    else process.env.BACKUP_STATUS_FILE = previousStatusFile;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const tokenFor = (id, role, aud) => jwt.sign({
    id,
    role,
    status: 'ACTIVE',
    aud,
    tokenVersion: 0,
    jti: `backup-access-${role}-${Math.random()}`
  }, SECRET);

  const health = await fetch(`${baseUrl}/api/v1/health`);
  assert.equal(health.status, 200, 'la route de santé générale reste publique');

  const anonymous = await fetch(`${baseUrl}/api/v1/health/backup`);
  assert.equal(anonymous.status, 401);

  currentUser = {
    id: 42,
    role: 'READER',
    status: 'ACTIVE',
    emailVerifiedAt: new Date(),
    tokenVersion: 0,
    mustChangePassword: false,
    language: 'fr'
  };
  const reader = await fetch(`${baseUrl}/api/v1/health/backup`, {
    headers: { authorization: `Bearer ${tokenFor(42, 'READER', 'client')}` }
  });
  assert.equal(reader.status, 403);

  currentUser = { ...currentUser, id: 7, role: 'EDITOR' };
  const editor = await fetch(`${baseUrl}/api/v1/health/backup`, {
    headers: { authorization: `Bearer ${tokenFor(7, 'EDITOR', 'admin')}` }
  });
  assert.equal(editor.status, 403);

  currentUser = { ...currentUser, id: 8, role: 'ADMIN' };
  const admin = await fetch(`${baseUrl}/api/v1/health/backup`, {
    headers: { authorization: `Bearer ${tokenFor(8, 'ADMIN', 'admin')}` }
  });
  assert.equal(admin.status, 200);
  const body = await admin.json();
  assert.equal(body.status, 'ok');
  assert.equal(admin.headers.get('cache-control'), 'private, no-store');
});
