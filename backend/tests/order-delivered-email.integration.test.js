'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const express = require('express');
const fetch = require('./support/localFetch');

process.env.JWT_SECRET_KEY = process.env.JWT_SECRET_KEY || 'delivered-email-test-secret-'.repeat(3);

const models = require('../models');
const { templateCopy, escapeHtml } = require('../utils/emailLayout');
const { composeTemplateMessage } = require('../utils/email');
const policy = require('../utils/returns/policy');
const deliveredMigration = require('../migrations/072-order-delivered-email');

const {
  User,
  Book,
  StoreOrder,
  StoreOrderItem,
  StoreOrderEvent,
  OrderInvoice,
  ScheduledReminder,
  EmailDelivery,
  AuditLog
} = models;

function suffix() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

async function cleanupRow(row, admin) {
  if (row?.order) {
    await EmailDelivery.destroy({ where: { userId: row.order.userId } }).catch(() => {});
    await OrderInvoice.destroy({ where: { orderId: row.order.id } }).catch(() => {});
    await ScheduledReminder.destroy({ where: { userId: row.order.userId } }).catch(() => {});
    await StoreOrderEvent.destroy({ where: { orderId: row.order.id } }).catch(() => {});
    await StoreOrderItem.destroy({ where: { orderId: row.order.id } }).catch(() => {});
    await StoreOrder.destroy({ where: { id: row.order.id } }).catch(() => {});
  }
  if (row?.book) await Book.destroy({ where: { id: row.book.id } }).catch(() => {});
  if (row?.user) await User.destroy({ where: { id: row.user.id } }).catch(() => {});
  if (admin) {
    await AuditLog.destroy({ where: { userId: admin.id } }).catch(() => {});
    await User.destroy({ where: { id: admin.id } }).catch(() => {});
  }
}

test('le modèle d’e-mail de livraison contient le lien de retour et la politique de retour', () => {
  const entry = deliveredMigration.ADDITIONS.find(([code]) => code === 'order_delivered');
  assert.ok(entry);
  for (const language of ['ar', 'en', 'fr']) {
    const content = entry[1][language];
    assert.ok(content.subject.trim().length > 0, `objet ${language}`);
    for (const variable of ['orderId', 'returnWindowDays', 'returnUrl', 'returnPolicy', 'returnConditions', 'returnPolicyUrl', 'actionUrl']) {
      assert.match(content.body, new RegExp(`\\{\\{\\s*${variable}\\s*\\}\\}`), `${language} : ${variable}`);
    }
  }
  assert.equal(templateCopy('order_delivered', 'fr').title, 'Commande livrée');
  assert.equal(templateCopy('order_delivered', 'fr').action, 'Demander un retour');
  assert.equal(templateCopy('order_delivered', 'ar').action, 'طلب إرجاع');
});

test('le passage au statut delivered met en file l’e-mail avec lien de retour et politique', async (t) => {
  const tag = suffix();
  const user = await User.create({
    email: `delivered-${tag}@example.test`,
    firstName: 'Yasmine',
    lastName: 'Livrée',
    passwordHash: 'delivered-test-hash',
    role: 'READER',
    status: 'ACTIVE',
    language: 'fr',
    emailVerifiedAt: new Date()
  });
  const book = await Book.create({
    title: 'Livre livraison test',
    slug: `delivered-book-${tag}`,
    description: 'Livre de test pour l’e-mail de livraison.',
    format: 'print',
    availabilityMode: 'print_only',
    price: '20.00',
    currency: 'EUR',
    status: 'published',
    isPublished: true
  });
  const order = await StoreOrder.create({
    userId: user.id,
    orderNumber: `DEL-${tag}`,
    status: 'paid',
    paymentProvider: 'stripe',
    fulfillmentStatus: 'processing',
    currency: 'EUR',
    subtotal: '20.00',
    shippingAmount: '5.00',
    total: '25.00',
    paidAt: new Date(),
    trackingNumber: 'SUIVI-INITIAL',
    shippingAddress: {
      name: 'Yasmine Livrée',
      line1: '4 rue de la Livraison',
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
    language: 'fr',
    titleSnapshot: 'Livre livraison test'
  });
  const admin = await User.create({
    email: `delivered-admin-${tag}@example.test`,
    firstName: 'Admin',
    lastName: 'Test',
    passwordHash: 'delivered-test-hash',
    role: 'ADMIN',
    status: 'ACTIVE',
    language: 'fr',
    emailVerifiedAt: new Date()
  });
  const row = { user, book, order };
  t.after(() => cleanupRow(row, admin));

  const { router: paymentsRouter } = require('../routes/payments');
  const { createSessionToken } = require('../utils/sessionToken');
  const { apiErrorResponse, requestLanguage } = require('../utils/apiErrors');
  const app = express();
  app.use(express.json());
  app.use('/api/v1', paymentsRouter);
  app.use('/api/v1', (req, res) => res.status(404).json({ message: 'Route API introuvable.' }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const response = apiErrorResponse(error, requestLanguage(req));
    res.status(response.status).json(response.body);
  });
  const server = http.createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeIdleConnections?.();
    setTimeout(() => server.closeAllConnections?.(), 50);
  }));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const token = createSessionToken(admin);
  const patchFulfillment = (body) => fetch(`${base}/admin/store-orders/${order.id}/fulfillment`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'Accept-Language': 'fr',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000)
  });

  const shipped = await patchFulfillment({ fulfillmentStatus: 'shipped', trackingNumber: 'SUIVI-DELIV-42' });
  assert.equal(shipped.status, 200);
  assert.equal(await ScheduledReminder.count({
    where: { code: 'order_delivered', userId: user.id }
  }), 0, 'aucun e-mail de livraison avant le statut delivered');

  const delivered = await patchFulfillment({ fulfillmentStatus: 'delivered' });
  assert.equal(delivered.status, 200);
  const deliveredOrder = await delivered.json();
  assert.equal(deliveredOrder.fulfillmentStatus, 'delivered');
  assert.ok(deliveredOrder.deliveredAt);
  assert.equal(deliveredOrder.status, 'fulfilled');

  const reminder = await ScheduledReminder.findOne({
    where: { code: 'order_delivered', dedupeKey: `order-delivered:${order.id}:${user.id}` }
  });
  assert.ok(reminder, 'l’e-mail de livraison est dans la file');
  assert.equal(reminder.status, 'pending');
  assert.equal(reminder.preferenceCategory, 'transactional');
  assert.equal(reminder.metadata.orderId, order.id);
  assert.equal(reminder.metadata.orderNumber, order.orderNumber);
  assert.equal(reminder.metadata.trackingNumber, 'SUIVI-DELIV-42');
  assert.equal(reminder.metadata.attachInvoice, true);
  assert.equal(reminder.metadata.actionUrl, reminder.metadata.returnUrl);
  assert.match(reminder.metadata.returnUrl, new RegExp(`/fr/account\\?tab=orders&returnOrder=${order.id}$`));
  assert.match(reminder.metadata.returnPolicyUrl, /\/fr\/policy\/returns$/);
  assert.match(reminder.metadata.items, /Livre livraison test/);
  assert.match(reminder.metadata.shippingAddress, /4 rue de la Livraison/);

  const settings = await policy.getReturnPolicy();
  assert.equal(reminder.metadata.returnPolicy, policy.localizedValue(settings.policyText, 'fr'));
  assert.equal(reminder.metadata.returnConditions, policy.localizedValue(settings.conditionText, 'fr'));
  assert.equal(reminder.metadata.returnWindowDays, String(settings.defaultReturnWindowDays));

  const repeated = await patchFulfillment({ fulfillmentStatus: 'delivered', trackingNumber: 'SUIVI-DELIV-43' });
  assert.equal(repeated.status, 200);
  assert.equal(await ScheduledReminder.count({
    where: { code: 'order_delivered', userId: user.id }
  }), 1, 'une seule mise en file pour la même livraison');

  const entry = deliveredMigration.ADDITIONS.find(([code]) => code === 'order_delivered');
  const message = composeTemplateMessage({
    template: { translations: entry[1] },
    templateCode: 'order_delivered',
    language: 'fr',
    variables: { ...reminder.metadata, firstName: user.firstName }
  });
  assert.ok(message);
  assert.equal(message.subject, `Votre commande ${order.id} a été livrée`);
  assert.ok(message.text.includes(reminder.metadata.returnUrl));
  assert.ok(message.text.includes(reminder.metadata.returnPolicyUrl));
  assert.ok(message.text.includes(reminder.metadata.returnPolicy.slice(0, 80)));
  assert.ok(message.text.includes(reminder.metadata.returnConditions.slice(0, 50)));
  assert.ok(message.text.includes('SUIVI-DELIV-42'));
  assert.ok(message.text.includes('facture'));
  assert.ok(message.html.includes(`href="${escapeHtml(reminder.metadata.returnUrl)}"`), 'le bouton pointe vers la demande de retour');
  assert.ok(message.html.includes(escapeHtml(reminder.metadata.returnPolicyUrl)), 'l’URL de la politique est dans le HTML');
});
