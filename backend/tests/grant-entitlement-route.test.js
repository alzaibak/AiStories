'use strict';

/**
 * La route POST /admin/store-orders/:id/entitlements/grant est montée telle
 * quelle sur Express ; seuls les modèles sont des doubles en mémoire, aucune
 * base n'est lue ni écrite. Trois cas HTTP indépendants :
 * - ligne payée sans droit : la route crée le droit avec un compteur neuf ;
 * - droit actif : alreadyActive, sans toucher au downloadCount ;
 * - droit révoqué : rouvert sur place, sans seconde ligne.
 */

process.env.NODE_ENV = 'test';
process.env.MYSQL_DATABASE_TEST = process.env.MYSQL_DATABASE_TEST || 'islamic_stories_test';
process.env.JWT_SECRET_KEY = process.env.JWT_SECRET_KEY || 'j'.repeat(64);

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');

const fetch = require('./support/localFetch');
const express = require('express');
const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET_KEY;
const ADMIN_ID = 7;

const state = {
  orders: new Map(),
  items: [],
  entitlements: [],
  audits: [],
  created: 0,
  sequence: 9
};

// Stub every model *before* the router is required: it and the audit helper
// destructure the models at load time.
const models = require('../models');

models.User = {
  findByPk: async (id) => (Number(id) === ADMIN_ID ? {
    id: ADMIN_ID,
    status: 'ACTIVE',
    role: 'SUPER_ADMIN',
    tokenVersion: 0,
    emailVerifiedAt: new Date('2026-01-01T00:00:00Z'),
    language: 'fr'
  } : null)
};
models.StoreOrder = { findByPk: async (id) => state.orders.get(Number(id)) || null };
models.StoreOrderItem = {
  findOne: async ({ where }) => state.items.find((item) =>
    item.id === Number(where.id) && item.orderId === Number(where.orderId)) || null
};
models.Book = {};
models.Entitlement = {
  findOne: async ({ where }) =>
    state.entitlements.find((row) => row.orderItemId === Number(where.orderItemId)) || null,
  create: async (values) => {
    state.created += 1;
    state.sequence += 1;
    const row = { id: state.sequence, ...values };
    state.entitlements.push(row);
    return row;
  }
};
models.AuditLog = {
  create: async (values) => {
    state.audits.push(values);
    return values;
  }
};

const payments = require('../routes/payments');
const app = express();
app.use(express.json());
app.use('/api/v1', payments.router);
app.use((error, req, res, next) => {
  res.status(error.status || 500).json({ message: error.message, code: error.code });
});

const server = http.createServer(app);
const adminToken = jwt.sign({
  id: ADMIN_ID,
  status: 'ACTIVE',
  role: 'SUPER_ADMIN',
  tokenVersion: 0,
  aud: 'admin',
  jti: 'grant-entitlement-route-admin'
}, JWT_SECRET);
let base;

before(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => {
  // Par précaution : aucune connexion ne doit rester ouverte à la sortie.
  server.closeAllConnections();
  server.close(resolve);
}));

function reset(orders, items) {
  state.orders = new Map(orders);
  state.items = items;
  state.entitlements = [];
  state.audits = [];
  state.created = 0;
  state.sequence = 9;
}

/**
 * Appel HTTP via le client partagé des tests.
 *
 * `tests/support/localFetch.js` ouvre une connexion par requête
 * (`agent: false`) au lieu du pool keep-alive d'undici : ses sockets
 * survivraient à `server.close()` et seraient encore en cours de fermeture
 * quand le lanceur termine (assertion libuv
 * « !(handle->flags & UV_HANDLE_CLOSING) » sous Windows).
 */
async function grant(orderId, orderItemId, reason) {
  const response = await fetch(`${base}/api/v1/admin/store-orders/${orderId}/entitlements/grant`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${adminToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ orderItemId, reason })
  });
  return { status: response.status, data: await response.json() };
}

function ebookLine(id, orderId, language) {
  return {
    id,
    orderId,
    bookId: 2,
    formatSnapshot: 'ebook',
    language,
    book: { id: 2, format: 'ebook' }
  };
}

test('a manual grant creates the missing entitlement of a paid e-book line', async () => {
  reset([[10, { id: 10, userId: 55 }]], [ebookLine(100, 10, 'ar')]);

  const created = await grant(10, 100, 'webhook Stripe arrivé sans droit de téléchargement');
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.alreadyActive, false);
  assert.equal(created.data.orderItemId, 100);
  assert.equal(state.created, 1);

  const entitlement = state.entitlements.find((row) => row.orderItemId === 100);
  assert.ok(entitlement);
  assert.equal(entitlement.userId, 55);
  assert.equal(entitlement.resourceType, 'book');
  assert.equal(entitlement.resourceId, 2);
  assert.equal(entitlement.source, 'purchase');
  assert.ok(!entitlement.revokedAt, 'the created entitlement must not be revoked');
  assert.equal(entitlement.expiresAt, null);
  assert.equal(entitlement.downloadCount, 0);
  assert.equal(entitlement.downloadLimit, 1);
  assert.equal(entitlement.contentLanguage, 'ar');
  assert.ok(entitlement.startsAt instanceof Date);
  assert.equal(state.audits.length, 1);
  assert.equal(state.audits[0].action, 'GRANT_ENTITLEMENT');
  assert.equal(state.audits[0].entityId, String(entitlement.id));
  assert.equal(state.audits[0].metadata.reason, 'webhook Stripe arrivé sans droit de téléchargement');
});

test('an active entitlement answers alreadyActive without touching its download counter', async () => {
  reset([[11, { id: 11, userId: 56 }]], [ebookLine(101, 11, 'en')]);
  const startsAt = new Date('2026-11-20T10:00:00Z');
  const active = {
    id: 9,
    orderItemId: 101,
    userId: 56,
    resourceId: 2,
    revokedAt: null,
    startsAt,
    expiresAt: null,
    downloadCount: 3,
    downloadLimit: 1,
    contentLanguage: 'en',
    updateCalls: 0,
    async update(values) {
      this.updateCalls += 1;
      Object.assign(this, values);
      return this;
    }
  };
  state.entitlements.push(active);

  const noop = await grant(11, 101, 'vérification du no-op sur droit actif');
  assert.equal(noop.status, 200, JSON.stringify(noop.data));
  assert.deepEqual(noop.data, {
    id: 9,
    orderItemId: 101,
    active: true,
    alreadyActive: true,
    downloadCount: 3,
    downloadLimit: 1
  });
  // The row itself is untouched: counter, limit, dates and language survive.
  assert.equal(active.downloadCount, 3);
  assert.equal(active.downloadLimit, 1);
  assert.equal(active.startsAt.getTime(), startsAt.getTime());
  assert.equal(active.revokedAt, null);
  assert.equal(active.contentLanguage, 'en');
  assert.equal(active.updateCalls, 0);
  assert.equal(state.entitlements.length, 1);
  assert.equal(state.created, 0);
  assert.equal(state.audits.length, 0);
});

test('a revoked entitlement is reopened in place with a fresh counter and an audit', async () => {
  reset([[12, { id: 12, userId: 57 }]], [ebookLine(102, 12, 'ar'), ebookLine(103, 12, 'fr')]);
  const revoked = {
    id: 8,
    orderItemId: 102,
    userId: 57,
    resourceId: 2,
    revokedAt: new Date('2026-12-01T09:00:00Z'),
    startsAt: new Date('2026-11-20T10:00:00Z'),
    expiresAt: null,
    downloadCount: 2,
    downloadLimit: 1,
    contentLanguage: 'fr',
    updateCalls: 0,
    async update(values) {
      this.updateCalls += 1;
      Object.assign(this, values);
      return this;
    }
  };
  state.entitlements.push(revoked);
  const neighbourStartsAt = new Date('2026-11-10T10:00:00Z');
  const neighbour = {
    id: 10,
    orderItemId: 103,
    userId: 57,
    resourceId: 2,
    revokedAt: null,
    startsAt: neighbourStartsAt,
    expiresAt: null,
    downloadCount: 3,
    downloadLimit: 1,
    contentLanguage: 'fr',
    updateCalls: 0,
    async update(values) {
      this.updateCalls += 1;
      Object.assign(this, values);
      return this;
    }
  };
  state.entitlements.push(neighbour);

  const reopened = await grant(12, 102, 'droit révoqué par erreur, rouvert à la main');
  assert.equal(reopened.status, 200, JSON.stringify(reopened.data));
  assert.equal(reopened.data.alreadyActive, false);
  assert.equal(reopened.data.id, 8);
  assert.equal(revoked.updateCalls, 1);
  assert.equal(revoked.revokedAt, null);
  assert.equal(revoked.downloadCount, 0);
  assert.equal(revoked.downloadLimit, 1);
  assert.equal(revoked.contentLanguage, 'ar');
  assert.ok(revoked.startsAt > new Date('2026-11-20T10:00:00Z'));
  assert.equal(state.created, 0);
  assert.equal(state.entitlements.length, 2);
  assert.equal(state.audits.length, 1);
  assert.equal(state.audits[0].action, 'GRANT_ENTITLEMENT');
  assert.equal(state.audits[0].entityId, '8');
  assert.equal(state.audits[0].metadata.reason, 'droit révoqué par erreur, rouvert à la main');
  // The other line of the order keeps its own right untouched.
  assert.equal(neighbour.updateCalls, 0);
  assert.equal(neighbour.downloadCount, 3);
  assert.equal(neighbour.startsAt.getTime(), neighbourStartsAt.getTime());
});

test('an expired entitlement is reopened with a fresh counter, a new start date and an audit', async () => {
  reset([[13, { id: 13, userId: 58 }]], [ebookLine(105, 13, 'ar'), ebookLine(106, 13, 'ar')]);
  const expiredStartsAt = new Date('2026-11-01T00:00:00Z');
  const expired = {
    id: 6,
    orderItemId: 105,
    userId: 58,
    resourceId: 2,
    revokedAt: null,
    startsAt: expiredStartsAt,
    expiresAt: new Date('2026-12-01T00:00:00Z'),
    downloadCount: 2,
    downloadLimit: 1,
    contentLanguage: null,
    updateCalls: 0,
    async update(values) {
      this.updateCalls += 1;
      Object.assign(this, values);
      return this;
    }
  };
  const neighbourStartsAt = new Date('2026-11-10T10:00:00Z');
  const neighbour = {
    id: 11,
    orderItemId: 106,
    userId: 58,
    resourceId: 2,
    revokedAt: null,
    startsAt: neighbourStartsAt,
    expiresAt: null,
    downloadCount: 4,
    downloadLimit: 1,
    contentLanguage: 'ar',
    updateCalls: 0,
    async update(values) {
      this.updateCalls += 1;
      Object.assign(this, values);
      return this;
    }
  };
  state.entitlements.push(expired, neighbour);

  const reopened = await grant(13, 105, 'droit expiré rouvert à la main');
  assert.equal(reopened.status, 200, JSON.stringify(reopened.data));
  assert.equal(reopened.data.alreadyActive, false);
  assert.equal(reopened.data.id, 6);
  assert.equal(expired.updateCalls, 1);
  assert.equal(expired.revokedAt, null);
  assert.equal(expired.downloadCount, 0);
  assert.equal(expired.downloadLimit, 1);
  assert.equal(expired.contentLanguage, 'ar');
  assert.equal(expired.expiresAt, null, 'the past end date must be cleared');
  assert.ok(expired.startsAt > expiredStartsAt);
  assert.equal(state.created, 0);
  assert.equal(state.entitlements.length, 2);
  assert.equal(state.audits.length, 1);
  assert.equal(state.audits[0].action, 'GRANT_ENTITLEMENT');
  assert.equal(state.audits[0].entityId, '6');
  assert.equal(state.audits[0].metadata.reason, 'droit expiré rouvert à la main');
  // The other line of the order keeps its own right untouched.
  assert.equal(neighbour.updateCalls, 0);
  assert.equal(neighbour.downloadCount, 4);
  assert.equal(neighbour.startsAt.getTime(), neighbourStartsAt.getTime());
});
