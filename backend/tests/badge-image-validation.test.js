'use strict';

const fetch = require('./support/localFetch');
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');

const { isAllowedBadgeImageUrl } = require('../utils/mediaOrigins');
const { User, BadgeType, AuditLog } = require('../models');
const badgesRouter = require('../routes/badges');

const ADMIN = {
  id: 8,
  role: 'ADMIN',
  status: 'ACTIVE',
  emailVerifiedAt: new Date(),
  tokenVersion: 0,
  mustChangePassword: false,
  language: 'fr'
};

test('les badges acceptent les images raster en data URL et les URLs internes ou autorisées', () => {
  for (const mime of ['png', 'jpeg', 'webp']) {
    assert.equal(
      isAllowedBadgeImageUrl(`data:image/${mime};base64,AAAA`, { allowData: true }),
      true,
      `data:image/${mime} doit être accepté`
    );
  }
  assert.equal(isAllowedBadgeImageUrl('/uploads/public/badges/icon.png', { allowData: true }), true);
  assert.equal(
    isAllowedBadgeImageUrl('https://api.dipahnt.fr/uploads/public/badges/icon.webp', { allowData: true }),
    true
  );
});

test('les badges refusent les SVG et les origines non autorisées', () => {
  for (const value of [
    'data:image/svg+xml;base64,PHN2Zy8+',
    'data:image/svg+xml,%3Csvg%2F%3E',
    'data:text/html;base64,AAAA',
    '/uploads/public/badges/icon.svg',
    '/uploads/public/badges/icon.svg?v=2',
    'https://api.dipahnt.fr/uploads/public/badges/icon.SVG',
    'https://evil.example/icon.png'
  ]) {
    assert.equal(isAllowedBadgeImageUrl(value, { allowData: true }), false, value);
  }
});

test('POST /admin/community/badges refuse une image SVG et accepte une image raster', async (context) => {
  const previousSecret = process.env.JWT_SECRET_KEY;
  process.env.JWT_SECRET_KEY = 'badge-image-validation-secret-0123456789abcdef';
  const originalFindByPk = User.findByPk;
  const originalFindOne = BadgeType.findOne;
  const originalCreate = BadgeType.create;
  const originalAuditCreate = AuditLog.create;
  User.findByPk = async () => ADMIN;

  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/api/v1', badgesRouter);
  app.use((error, _req, res, _next) => {
    res.status(error.status || 500).json({ message: error.message, details: error.details });
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  context.after(async () => {
    User.findByPk = originalFindByPk;
    BadgeType.findOne = originalFindOne;
    BadgeType.create = originalCreate;
    AuditLog.create = originalAuditCreate;
    if (previousSecret === undefined) delete process.env.JWT_SECRET_KEY;
    else process.env.JWT_SECRET_KEY = previousSecret;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });

  const token = jwt.sign({
    id: ADMIN.id,
    role: ADMIN.role,
    status: ADMIN.status,
    aud: 'admin',
    tokenVersion: 0,
    jti: 'badge-image-validation-admin'
  }, process.env.JWT_SECRET_KEY);
  const url = `http://127.0.0.1:${server.address().port}/api/v1/admin/community/badges`;
  const baseBody = {
    code: 'test-badge',
    translations: { ar: { name: 'شارة' } },
    iconType: 'upload'
  };
  const post = (imageUrl) => fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ ...baseBody, imageUrl })
  });

  let createdPayload = null;
  BadgeType.findOne = async () => null;
  BadgeType.create = async (payload) => {
    createdPayload = payload;
    return { id: 77, ...payload };
  };
  AuditLog.create = async () => ({});

  const svg = await post('data:image/svg+xml;base64,PHN2Zy8+');
  assert.equal(svg.status, 400);
  assert.equal(createdPayload, null, 'aucun badge ne doit être créé pour un SVG');
  assert.match((await svg.json()).message, /PNG, JPEG ou WebP/);

  const raster = await post('data:image/png;base64,AAAA');
  assert.equal(raster.status, 201);
  assert.equal(createdPayload.imageUrl, 'data:image/png;base64,AAAA');
});
