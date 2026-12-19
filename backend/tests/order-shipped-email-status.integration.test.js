'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fetch = require('./support/localFetch');

process.env.JWT_SECRET_KEY = process.env.JWT_SECRET_KEY || 'order-shipped-status-test-secret-'.repeat(3);

const { app } = require('../index');
const models = require('../models');
const {
  AuditLog,
  Book,
  ScheduledReminder,
  StoreOrder,
  StoreOrderItem,
  User
} = models;
const archiveService = require('../utils/aistoriesArchives');
const { createSessionToken } = require('../utils/sessionToken');
const { shippedEmailDedupeKey } = require('../utils/orderShippedEmail');

let server;
let baseUrl;
let admin;
let reader;
let book;
let order;
let adminToken;
let readerToken;

function tag() {
  return crypto.randomUUID().slice(0, 8);
}

async function request(path, { method = 'GET', token, body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {})
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
  const text = await response.text();
  let payload = null;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = text; }
  return { response, payload };
}

test.before(async () => {
  const suffix = tag();
  admin = await User.create({
    email: `shipped-status-admin-${suffix}@example.test`,
    firstName: 'Admin',
    lastName: 'Status',
    passwordHash: 'test-hash',
    role: 'ADMIN',
    status: 'ACTIVE',
    language: 'fr',
    emailVerifiedAt: new Date()
  });
  reader = await User.create({
    email: `shipped-status-reader-${suffix}@example.test`,
    firstName: 'Yasmine',
    lastName: 'Client',
    passwordHash: 'test-hash',
    role: 'READER',
    status: 'ACTIVE',
    language: 'fr',
    emailVerifiedAt: new Date()
  });
  book = await Book.create({
    title: 'Livre expédition statut',
    slug: `shipped-status-book-${suffix}`,
    description: 'Livre de test.',
    format: 'print',
    availabilityMode: 'print_only',
    price: '20.00',
    currency: 'EUR',
    status: 'published',
    isPublished: true
  });
  order = await StoreOrder.create({
    userId: reader.id,
    orderNumber: `SHP-${suffix}`,
    status: 'paid',
    fulfillmentStatus: 'processing',
    currency: 'EUR',
    subtotal: '20.00',
    shippingAmount: '5.00',
    total: '25.00',
    trackingNumber: 'SUIVI-1',
    shippingAddress: {
      name: 'Yasmine Client',
      line1: '12 rue des Tests',
      postalCode: '75011',
      city: 'Paris',
      country: 'France'
    }
  });
  await StoreOrderItem.create({
    orderId: order.id,
    bookId: book.id,
    quantity: 1,
    unitPrice: '20.00',
    formatSnapshot: 'print',
    titleSnapshot: 'Livre expédition statut'
  });
  adminToken = createSessionToken(admin);
  readerToken = createSessionToken(reader);

  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;
});

test.after(async () => {
  if (order) {
    await ScheduledReminder.destroy({ where: { code: 'order_shipped', userId: reader.id } });
    // Commande payée protégée : passer par le retrait source prévu par l'archivage
    // (drapeau de session + options.aistoriesArchiveMove), qui laisse la base
    // supprimer en cascade les lignes de commande.
    await models.sequelize.transaction(async (transaction) => {
      await archiveService.deleteSourceOrder(order.id, transaction);
    });
  }
  if (book) await Book.destroy({ where: { id: book.id } });
  for (const user of [admin, reader]) {
    if (!user) continue;
    await AuditLog.destroy({ where: { userId: user.id } });
    await User.destroy({ where: { id: user.id } });
  }
  if (server) await new Promise((resolve) => server.close(resolve));
});

test('le suivi et le renvoi de l’e-mail d’expédition sont réservés aux admins', async () => {
  const anonymous = await request(`/admin/store-orders/shipped-email-statuses?orderIds=${order.id}`);
  assert.equal(anonymous.response.status, 401);
  const forbiddenStatuses = await request(`/admin/store-orders/shipped-email-statuses?orderIds=${order.id}`, {
    token: readerToken
  });
  assert.equal(forbiddenStatuses.response.status, 403);
  const forbiddenResend = await request(`/admin/store-orders/${order.id}/resend-shipped-email`, {
    token: readerToken,
    method: 'POST',
    body: {}
  });
  assert.equal(forbiddenResend.response.status, 403);
});

test('l’état d’envoi suit la file et le renvoi remet la même ligne en attente', async () => {
  const before = await request(`/admin/store-orders/shipped-email-statuses?orderIds=${order.id}`, { token: adminToken });
  assert.equal(before.response.status, 200);
  assert.equal(before.payload.statuses[order.id], null);

  const tooEarly = await request(`/admin/store-orders/${order.id}/resend-shipped-email`, {
    token: adminToken,
    method: 'POST',
    body: {}
  });
  assert.equal(tooEarly.response.status, 409);
  assert.equal(tooEarly.payload.code, 'ORDER_NOT_SHIPPED');

  await order.update({ fulfillmentStatus: 'shipped', shippedAt: new Date() });

  const queued = await request(`/admin/store-orders/${order.id}/resend-shipped-email`, {
    token: adminToken,
    method: 'POST',
    body: {}
  });
  assert.equal(queued.response.status, 200);
  assert.equal(queued.payload.queued, true);
  assert.equal(queued.payload.shippedEmail.status, 'pending');

  const row = await ScheduledReminder.findOne({
    where: { code: 'order_shipped', dedupeKey: shippedEmailDedupeKey(order) }
  });
  assert.ok(row);
  assert.equal(row.status, 'pending');
  assert.equal(row.attempts, 0);
  assert.equal(row.metadata.orderId, order.id);
  assert.equal(row.metadata.trackingNumber, 'SUIVI-1');
  assert.equal(row.metadata.attachInvoice, true);

  const afterQueue = await request(`/admin/store-orders/shipped-email-statuses?orderIds=${order.id}`, { token: adminToken });
  assert.equal(afterQueue.payload.statuses[order.id].status, 'pending');

  await row.update({ status: 'sent', sentAt: new Date() });
  const afterSent = await request(`/admin/store-orders/shipped-email-statuses?orderIds=${order.id}`, { token: adminToken });
  assert.equal(afterSent.payload.statuses[order.id].status, 'sent');
  assert.ok(afterSent.payload.statuses[order.id].sentAt);

  await order.update({ trackingNumber: 'SUIVI-2' });
  const sentResend = await request(`/admin/store-orders/${order.id}/resend-shipped-email`, {
    token: adminToken,
    method: 'POST',
    body: {}
  });
  assert.equal(sentResend.response.status, 200);
  assert.equal(sentResend.payload.shippedEmail.status, 'pending');
  assert.equal(sentResend.payload.shippedEmail.attempts, 0);
  assert.equal(sentResend.payload.shippedEmail.sentAt, null);
  await row.reload();
  assert.equal(row.status, 'pending');
  assert.equal(row.metadata.trackingNumber, 'SUIVI-2');
  assert.equal(await ScheduledReminder.count({ where: { code: 'order_shipped', userId: reader.id } }), 1);

  await row.update({ status: 'failed', attempts: 5 });
  const afterFailed = await request(`/admin/store-orders/shipped-email-statuses?orderIds=${order.id}`, { token: adminToken });
  assert.equal(afterFailed.payload.statuses[order.id].status, 'failed');
  assert.equal(afterFailed.payload.statuses[order.id].attempts, 5);

  const failedResend = await request(`/admin/store-orders/${order.id}/resend-shipped-email`, {
    token: adminToken,
    method: 'POST',
    body: {}
  });
  assert.equal(failedResend.response.status, 200);
  assert.equal(failedResend.payload.shippedEmail.status, 'pending');
  await row.reload();
  assert.equal(row.status, 'pending');
  assert.equal(row.attempts, 0);

  const audit = await AuditLog.findOne({ where: { userId: admin.id, action: 'RESEND_ORDER_SHIPPED_EMAIL', entityId: String(order.id) } });
  assert.ok(audit);
  const missing = await request('/admin/store-orders/99999999/resend-shipped-email', {
    token: adminToken,
    method: 'POST',
    body: {}
  });
  assert.equal(missing.response.status, 404);
});
