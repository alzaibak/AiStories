'use strict';

/**
 * Intégration HTTP de la vie privée du lecteur (routes/privacy.js) :
 * - GET /me/export-data : export réel depuis MySQL, sans secret ni identifiant
 *   de paiement, limité au compte connecté ;
 * - DELETE /me/account : vérification réelle de l'anonymisation en base, de
 *   l'annulation Stripe et de la révocation des droits (entitlements, jetons,
 *   panier, progression, notifications), y compris en cas d'échec Stripe.
 *
 * Isolation : base MySQL jetable dédiée (nom en `_test`), supprimée à la fin.
 * Stripe est remplacé par un double local : aucun appel réseau réel.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const express = require('express');
const mysql = require('mysql2/promise');
const fetch = require('./support/localFetch');

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const JWT_SECRET = 'privacy-suite-jwt-secret-0123456789abcdef0123456789abcdef';
const READER_PASSWORD = 'Lectrice2026!';
const TABLES = [
  'audit_logs',
  'badge_awards',
  'books',
  'certificates',
  'collections',
  'donations',
  'download_tokens',
  'entitlements',
  'mystery_box_purchases',
  'mystery_boxes',
  'notifications',
  'plans',
  'reading_progress',
  'recurring_donations',
  'return_requests',
  'security_events',
  'store_carts',
  'store_order_items',
  'store_orders',
  'stories',
  'story_reviews',
  'subscriptions',
  'users'
];

function connectionOptions(database) {
  return {
    host: process.env.MYSQL_HOST || 'localhost',
    port: Number(process.env.MYSQL_PORT) || 3306,
    user: process.env.MYSQL_USER,
    password: process.env.MYSQL_PASSWORD,
    ...(database ? { database } : {}),
    connectTimeout: 5000
  };
}

function assertLocalOnly() {
  const host = process.env.MYSQL_HOST || 'localhost';
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error(`Tests refusés : MySQL doit être local (hôte reçu : ${host}).`);
  }
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => resolve(server));
    server.once('error', reject);
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.close(resolve);
    server.closeIdleConnections?.();
    setTimeout(() => server.closeAllConnections?.(), 50);
  });
}

function unique(prefix) {
  return `${prefix}-${crypto.randomUUID().slice(0, 12)}`;
}

async function boot() {
  process.env.NODE_ENV = 'test';
  require('../config/environment').loadEnvironment();
  assertLocalOnly();
  if (!process.env.MYSQL_USER) {
    throw new Error('Tests refusés : MYSQL_USER absent de la configuration.');
  }

  const databaseName = `aistories_privacy_${Date.now()}_${process.pid}_test`;
  const admin = await mysql.createConnection(connectionOptions());
  try {
    await admin.query(
      `CREATE DATABASE \`${databaseName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
  } finally {
    await admin.end();
  }

  process.env.MYSQL_DATABASE = databaseName;
  process.env.MYSQL_TEST_GUARD = '1';
  process.env.JWT_SECRET_KEY = JWT_SECRET;
  process.env.STRIPE_SECRET_KEY = 'sk_test_privacy_route';
  process.env.CLIENT_APP_URL = 'http://localhost:8080';

  // Stripe simulé : le routeur destructure createStripeClient au chargement,
  // le remplacement est donc posé avant require('../routes/privacy').
  const stripeState = { calls: [], failOn: null };
  const stripe = require('../utils/stripe');
  stripe.createStripeClient = () => ({
    subscriptions: {
      cancel: async (subscriptionId) => {
        stripeState.calls.push(subscriptionId);
        if (stripeState.failOn && subscriptionId === stripeState.failOn) {
          throw new Error('Stripe indisponible pour ce test.');
        }
        return { id: subscriptionId, status: 'canceled' };
      }
    }
  });

  const sequelize = require('../config/database');
  const models = require('../models');

  await sequelize.query('SET FOREIGN_KEY_CHECKS = 0');
  try {
    for (const model of [
      models.Collection,
      models.User,
      models.Plan,
      models.Book,
      models.Story,
      models.StoreCart,
      models.StoreOrder,
      models.StoreOrderItem,
      models.Subscription,
      models.Entitlement,
      models.Donation,
      models.RecurringDonation,
      models.StoryReview,
      models.ReadingProgress,
      models.ReturnRequest,
      models.MysteryBox,
      models.MysteryBoxPurchase,
      models.BadgeAward,
      models.Certificate,
      models.DownloadToken,
      models.Notification,
      models.AuditLog,
      models.SecurityEvent
    ]) {
      await model.sync({ force: true });
    }
  } finally {
    await sequelize.query('SET FOREIGN_KEY_CHECKS = 1');
  }

  const tables = (await sequelize.getQueryInterface().showAllTables())
    .map((name) => String(name).toLowerCase())
    .sort();
  assert.deepEqual(tables, TABLES);

  const { hashPassword, verifyPassword } = require('../utils/security');
  const { createSessionToken } = require('../utils/sessionToken');
  const { apiErrorResponse, requestLanguage } = require('../utils/apiErrors');
  const router = require('../routes/privacy');

  const app = express();
  app.use(express.json());
  app.use('/api/v1', router);
  app.use('/api/v1', (req, res) => res.status(404).json({ message: 'Route API introuvable.' }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const response = apiErrorResponse(error, requestLanguage(req));
    res.status(response.status).json(response.body);
  });

  const server = await listen(http.createServer(app));
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

  async function request(method, path, { token, body } = {}) {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Accept-Language': 'fr',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000)
    });
    const text = await response.text();
    return {
      status: response.status,
      data: text ? JSON.parse(text) : null,
      headers: response.headers
    };
  }

  async function truncate() {
    await sequelize.query('SET FOREIGN_KEY_CHECKS = 0');
    try {
      for (const table of TABLES) {
        await sequelize.query(`TRUNCATE TABLE \`${table}\``);
      }
    } finally {
      await sequelize.query('SET FOREIGN_KEY_CHECKS = 1');
    }
    stripeState.calls.length = 0;
    stripeState.failOn = null;
  }

  let yieldedHash = null;
  async function createReader(overrides = {}) {
    if (!yieldedHash) yieldedHash = await hashPassword(READER_PASSWORD);
    return models.User.create({
      firstName: 'Amina',
      lastName: 'Test',
      email: `lectrice-${crypto.randomUUID()}@exemple.test`,
      passwordHash: yieldedHash,
      role: 'READER',
      status: 'ACTIVE',
      language: 'fr',
      emailVerifiedAt: new Date(),
      emailPreferences: { marketing: true, reminders: true },
      shippingAddress: { street: '1 rue du Secret', city: 'Paris', postalCode: '75001', country: 'FR' },
      stripeCustomerId: `cus_${crypto.randomUUID().slice(0, 10)}`,
      avatarUrl: 'https://cdn.example.test/avatar.png',
      twoFactorEnabled: true,
      tokenVersion: 0,
      ...overrides
    });
  }

  async function createCatalog() {
    const collection = await models.Collection.create({
      title: 'Collection test',
      slug: unique('collection')
    });
    const story = await models.Story.create({
      collectionId: collection.id,
      title: 'Histoire test',
      slug: unique('histoire'),
      summary: 'Résumé de test',
      type: 'history',
      sourceBadge: 'inspired_story',
      status: 'published'
    });
    const book = await models.Book.create({
      title: 'Livre test',
      slug: unique('livre'),
      format: 'ebook',
      price: '20.00',
      currency: 'EUR',
      isPublished: true,
      status: 'published'
    });
    return { collection, story, book };
  }

  /** Crée un jeu complet de données personnelles pour un lecteur. */
  async function seedReaderData(reader, other, catalog, { withStripe = true, withOldSubscription = false } = {}) {
    const { book, story } = catalog;
    const plan = await models.Plan.create({
      name: 'Abonnement test',
      slug: unique('plan'),
      price: '9.90',
      interval: 'month'
    });

    const order = await models.StoreOrder.create({
      userId: reader.id,
      orderNumber: unique('CMD'),
      status: 'paid',
      currency: 'EUR',
      subtotal: '20.00',
      total: '20.00',
      paidAmount: '20.00',
      customerEmail: reader.email,
      idempotencyKey: unique('idem'),
      shippingAddress: { street: '1 rue du Secret', city: 'Paris', postalCode: '75001', country: 'FR' },
      stripeCheckoutSessionId: unique('cs'),
      stripePaymentIntentId: unique('pi'),
      paypalOrderId: unique('pp_order_store'),
      paypalCaptureId: unique('pp_capture_store'),
      paypalRefundId: unique('pp_refund_store'),
      lastStripeSyncAt: new Date()
    });
    const orderItem = await models.StoreOrderItem.create({
      orderId: order.id,
      bookId: book.id,
      quantity: 1,
      unitPrice: '20.00',
      lineTotalMinor: 2000,
      formatSnapshot: 'ebook',
      titleSnapshot: book.title
    });

    const donation = await models.Donation.create({
      userId: reader.id,
      amount: '15.00',
      currency: 'EUR',
      status: 'paid',
      source: 'stripe',
      displayName: 'Amina Test',
      message: 'Un message personnel',
      isAnonymous: false,
      stripeCheckoutSessionId: unique('cs_don'),
      stripeInvoiceId: unique('in_don'),
      stripePaymentIntentId: unique('pi_don'),
      paypalOrderId: unique('pp_order'),
      paypalCaptureId: unique('pp_capture')
    });

    const recurringDonation = await models.RecurringDonation.create({
      userId: reader.id,
      amount: '10.00',
      currency: 'EUR',
      status: 'active',
      stripeCheckoutSessionId: unique('cs_recurring'),
      stripeSubscriptionId: withStripe ? unique('sub_recurring') : null,
      stripeCustomerId: reader.stripeCustomerId
    });
    const oldRecurringDonation = await models.RecurringDonation.create({
      userId: reader.id,
      amount: '10.00',
      currency: 'EUR',
      status: 'canceled',
      cancelAtPeriodEnd: false,
      stripeSubscriptionId: unique('sub_old_recurring')
    });

    const subscription = await models.Subscription.create({
      userId: reader.id,
      planId: plan.id,
      status: 'active',
      startedAt: new Date(),
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      stripeSubscriptionId: withStripe ? unique('sub_active') : null,
      stripeCustomerId: reader.stripeCustomerId,
      stripeCheckoutSessionId: unique('cs_sub')
    });
    const activeNonStripeSubscription = await models.Subscription.create({
      userId: reader.id,
      planId: plan.id,
      status: 'active',
      startedAt: new Date()
    });
    let oldSubscription = null;
    if (withOldSubscription) {
      oldSubscription = await models.Subscription.create({
        userId: reader.id,
        planId: plan.id,
        status: 'canceled',
        cancelAtPeriodEnd: false,
        stripeSubscriptionId: unique('sub_old_active')
      });
    }

    const activeEntitlement = await models.Entitlement.create({
      userId: reader.id,
      orderItemId: orderItem.id,
      resourceType: 'book',
      resourceId: book.id,
      source: 'purchase'
    });
    const revokedAt = new Date('2026-11-01T10:00:00.000Z');
    const alreadyRevoked = await models.Entitlement.create({
      userId: reader.id,
      resourceType: 'book',
      resourceId: book.id,
      source: 'admin',
      revokedAt
    });

    const review = await models.StoryReview.create({
      bookId: book.id,
      userId: reader.id,
      rating: 5,
      title: 'Très bien',
      body: 'Une lecture utile.',
      status: 'approved',
      moderationNote: 'Note interne de modération'
    });

    const readingProgress = await models.ReadingProgress.create({
      userId: reader.id,
      storyId: story.id,
      completedParts: [],
      lastReadAt: new Date()
    });

    const returnRequest = await models.ReturnRequest.create({
      rmaNumber: unique('RMA'),
      orderId: order.id,
      userId: reader.id,
      reason: 'changed_mind',
      internalNotes: 'Note interne retour',
      createdByAdminId: other.id
    });

    const box = await models.MysteryBox.create({
      slug: unique('box'),
      title: 'Coffret test',
      price: '25.00',
      currency: 'EUR'
    });
    const boxPurchase = await models.MysteryBoxPurchase.create({
      boxId: box.id,
      userId: reader.id,
      status: 'paid',
      stripeCheckoutSessionId: unique('cs_box'),
      stripePaymentIntentId: unique('pi_box'),
      amountItems: '25.00',
      amountShipping: '0.00',
      amountTotal: '25.00',
      currency: 'EUR',
      shippingAddress: { street: '1 rue du Secret', city: 'Paris', postalCode: '75001', country: 'FR' }
    });

    const certificate = await models.Certificate.create({
      userId: reader.id,
      title: 'Certificat de lecture',
      verificationCode: unique('CERT')
    });

    const cart = await models.StoreCart.create({ userId: reader.id });
    const downloadToken = await models.DownloadToken.create({
      tokenHash: crypto.randomBytes(32).toString('hex'),
      userId: reader.id,
      entitlementId: activeEntitlement.id,
      bookId: book.id,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000)
    });
    const notification = await models.Notification.create({
      userId: reader.id,
      type: 'order',
      title: 'Commande confirmée'
    });

    return {
      plan, order, orderItem, donation, recurringDonation, oldRecurringDonation,
      subscription, activeNonStripeSubscription, oldSubscription,
      activeEntitlement, alreadyRevoked, revokedAt, review, readingProgress,
      returnRequest, box, boxPurchase, certificate, cart, downloadToken, notification
    };
  }

  /** Données d'un autre lecteur : elles ne doivent jamais être touchées. */
  async function seedOtherData(other, catalog) {
    const { book, story } = catalog;
    const plan = await models.Plan.create({
      name: 'Abonnement autre',
      slug: unique('plan_other'),
      price: '9.90',
      interval: 'month'
    });
    const order = await models.StoreOrder.create({
      userId: other.id,
      orderNumber: unique('CMD_AUTRE'),
      status: 'paid',
      currency: 'EUR',
      subtotal: '20.00',
      total: '20.00',
      customerEmail: other.email,
      shippingAddress: { street: '2 rue Autre', city: 'Lyon', postalCode: '69001', country: 'FR' }
    });
    const entitlement = await models.Entitlement.create({
      userId: other.id,
      resourceType: 'book',
      resourceId: book.id,
      source: 'purchase'
    });
    const subscription = await models.Subscription.create({
      userId: other.id,
      planId: plan.id,
      status: 'active',
      stripeSubscriptionId: unique('sub_other')
    });
    const recurring = await models.RecurringDonation.create({
      userId: other.id,
      amount: '5.00',
      currency: 'EUR',
      status: 'active',
      stripeSubscriptionId: unique('sub_recurring_other')
    });
    const donation = await models.Donation.create({
      userId: other.id,
      amount: '8.00',
      currency: 'EUR',
      status: 'paid',
      displayName: 'Autre Lecteur',
      message: 'Message autre'
    });
    const cart = await models.StoreCart.create({ userId: other.id });
    const token = await models.DownloadToken.create({
      tokenHash: crypto.randomBytes(32).toString('hex'),
      userId: other.id,
      entitlementId: entitlement.id,
      bookId: book.id,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000)
    });
    const progress = await models.ReadingProgress.create({
      userId: other.id,
      storyId: story.id,
      completedParts: [],
      lastReadAt: new Date()
    });
    const notification = await models.Notification.create({
      userId: other.id,
      type: 'order',
      title: 'Commande autre'
    });
    return { plan, order, entitlement, subscription, recurring, donation, cart, token, progress, notification };
  }

  async function close() {
    await closeServer(server);
    await sequelize.close();
    const cleanup = await mysql.createConnection(connectionOptions());
    try {
      await cleanup.query(`DROP DATABASE IF EXISTS \`${databaseName}\``);
    } finally {
      await cleanup.end();
    }
  }

  return {
    models, sequelize, request, truncate, createReader, createCatalog,
    seedReaderData, seedOtherData, close, stripeState, verifyPassword,
    tokenFor: (user) => createSessionToken(user)
  };
}

const ready = boot();

test.beforeEach(async () => {
  const env = await ready;
  await env.truncate();
});

test.after(async () => {
  const env = await ready;
  await env.close();
});

test('GET /me/export-data renvoie les données réelles du compte sans secret ni identifiant de paiement', async () => {
  const env = await ready;
  const reader = await env.createReader();
  const other = await env.createReader();
  const catalog = await env.createCatalog();
  const data = await env.seedReaderData(reader, other, catalog);
  await env.seedOtherData(other, catalog);

  const anonymous = await env.request('GET', '/me/export-data');
  assert.equal(anonymous.status, 401);

  const response = await env.request('GET', '/me/export-data', { token: env.tokenFor(reader) });
  assert.equal(response.status, 200, JSON.stringify(response.data));
  assert.match(response.headers.get('cache-control') || '', /private/);
  assert.match(response.headers.get('cache-control') || '', /no-store/);
  assert.match(response.headers.get('content-disposition') || '', /attachment; filename="mes-donnees-/);
  const payload = response.data;
  const serialized = JSON.stringify(payload);

  assert.equal(payload.profile.id, reader.id);
  assert.equal(payload.profile.email, reader.email);
  assert.equal(payload.profile.passwordHash, undefined);
  assert.equal(payload.profile.tokenVersion, undefined);
  assert.equal(payload.profile.revokedSessions, undefined);
  assert.equal(payload.profile.stripeCustomerId, undefined);
  assert.equal(payload.profile.loginFailedAttempts, undefined);
  assert.equal(payload.profile.loginLockedUntil, undefined);

  assert.equal(payload.orders.length, 1);
  assert.equal(payload.orders[0].id, data.order.id);
  assert.equal(payload.orders[0].customerEmail, reader.email);
  for (const field of ['idempotencyKey', 'stripeCheckoutSessionId', 'stripePaymentIntentId',
    'lastStripeSyncAt', 'taxMinor', 'stripeCustomerId', 'stripeInvoiceId',
    'paypalOrderId', 'paypalCaptureId', 'paypalRefundId']) {
    assert.equal(payload.orders[0][field], undefined, `champ ${field} retiré de l’export`);
  }
  assert.equal(payload.orders[0].items.length, 1);
  assert.equal(payload.orders[0].items[0].id, data.orderItem.id);

  assert.equal(payload.donations.length, 1);
  assert.equal(payload.donations[0].id, data.donation.id);
  for (const field of ['stripeCheckoutSessionId', 'stripeInvoiceId', 'stripePaymentIntentId', 'paypalOrderId', 'paypalCaptureId']) {
    assert.equal(payload.donations[0][field], undefined, `champ ${field} retiré du don`);
  }
  assert.equal(payload.recurringDonations.length, 2);
  for (const row of payload.recurringDonations) {
    for (const field of ['stripeSubscriptionId', 'stripeCustomerId', 'stripeCheckoutSessionId']) {
      assert.equal(row[field], undefined, `champ ${field} retiré du don récurrent`);
    }
  }
  assert.equal(payload.subscriptions.length, 2);
  for (const row of payload.subscriptions) {
    for (const field of ['stripeSubscriptionId', 'stripeCustomerId', 'stripeCheckoutSessionId', 'stripeInvoiceId', 'stripePriceId']) {
      assert.equal(row[field], undefined, `champ ${field} retiré de l’abonnement`);
    }
  }

  assert.equal(payload.reviews.length, 1);
  assert.equal(payload.reviews[0].id, data.review.id);
  assert.equal(payload.reviews[0].moderationNote, undefined);
  assert.equal(payload.returns.length, 1);
  assert.equal(payload.returns[0].id, data.returnRequest.id);
  for (const field of ['internalNotes', 'createdByAdminId', 'stripeRefundId', 'paypalRefundId', 'stripePaymentIntentId']) {
    assert.equal(payload.returns[0][field], undefined, `champ ${field} retiré du retour`);
  }

  assert.equal(payload.entitlements.length, 2);
  assert.equal(payload.readingProgress.length, 1);
  assert.equal(payload.readingProgress[0].id, data.readingProgress.id);
  assert.equal(payload.mysteryBoxPurchases.length, 1);
  assert.equal(payload.mysteryBoxPurchases[0].id, data.boxPurchase.id);
  for (const field of ['stripeCheckoutSessionId', 'stripePaymentIntentId', 'paypalOrderId', 'paypalCaptureId', 'paypalRefundId']) {
    assert.equal(payload.mysteryBoxPurchases[0][field], undefined, `champ ${field} retiré du coffret`);
  }
  assert.equal(payload.certificates.length, 1);
  assert.equal(payload.badges.length, 0);
  assert.equal(serialized.includes(other.email), false, 'aucune donnée de l’autre lecteur');

  const sensitiveIds = [
    reader.stripeCustomerId,
    data.order.stripeCheckoutSessionId, data.order.stripePaymentIntentId,
    data.order.paypalOrderId, data.order.paypalCaptureId, data.order.paypalRefundId,
    data.donation.stripeCheckoutSessionId, data.donation.stripeInvoiceId,
    data.donation.stripePaymentIntentId, data.donation.paypalOrderId, data.donation.paypalCaptureId,
    data.recurringDonation.stripeSubscriptionId, data.recurringDonation.stripeCustomerId,
    data.recurringDonation.stripeCheckoutSessionId,
    data.subscription.stripeSubscriptionId, data.subscription.stripeCustomerId,
    data.subscription.stripeCheckoutSessionId,
    data.boxPurchase.stripeCheckoutSessionId, data.boxPurchase.stripePaymentIntentId
  ].filter(Boolean);
  for (const identifier of sensitiveIds) {
    assert.equal(serialized.includes(identifier), false, `identifiant de paiement présent dans l’export : ${identifier}`);
  }

  const audit = await env.models.AuditLog.findOne({ where: { action: 'EXPORT_PERSONAL_DATA' } });
  assert.ok(audit);
  assert.equal(audit.userId, reader.id);
  assert.equal(audit.entityId, String(reader.id));
  assert.deepEqual(audit.metadata, { orders: 1, donations: 1, reviews: 1 });
});

test('DELETE /me/account refuse une confirmation invalide et un échec Stripe sans rien modifier', async () => {
  const env = await ready;
  const reader = await env.createReader();
  const other = await env.createReader();
  const catalog = await env.createCatalog();
  const data = await env.seedReaderData(reader, other, catalog);
  const token = env.tokenFor(reader);
  const originalHash = reader.passwordHash;

  const anonymous = await env.request('DELETE', '/me/account', {
    body: { password: READER_PASSWORD, acceptDeletion: true }
  });
  assert.equal(anonymous.status, 401);

  const missingConsent = await env.request('DELETE', '/me/account', {
    token, body: { password: READER_PASSWORD }
  });
  assert.equal(missingConsent.status, 422);
  const extraField = await env.request('DELETE', '/me/account', {
    token, body: { password: READER_PASSWORD, acceptDeletion: true, role: 'ADMIN' }
  });
  assert.equal(extraField.status, 422);

  const wrongPassword = await env.request('DELETE', '/me/account', {
    token, body: { password: 'MauvaisMotDePasse2026!', acceptDeletion: true }
  });
  assert.equal(wrongPassword.status, 401);
  assert.equal(await env.models.SecurityEvent.count({ where: { type: 'account_deletion_failed' } }), 1);

  // Stripe tombe : la suppression doit échouer avant toute anonymisation.
  env.stripeState.failOn = data.subscription.stripeSubscriptionId;
  const failed = await env.request('DELETE', '/me/account', {
    token, body: { password: READER_PASSWORD, acceptDeletion: true }
  });
  assert.equal(failed.status, 502);
  assert.deepEqual(env.stripeState.calls, [data.subscription.stripeSubscriptionId]);

  const fresh = await env.models.User.findByPk(reader.id);
  assert.equal(fresh.email, reader.email);
  assert.equal(fresh.status, 'ACTIVE');
  assert.equal(fresh.passwordHash, originalHash);
  assert.equal(fresh.tokenVersion, 0);
  assert.equal(fresh.stripeCustomerId, reader.stripeCustomerId);
  assert.equal(fresh.firstName, 'Amina');
  assert.equal(fresh.shippingAddress.street, '1 rue du Secret');

  const order = await env.models.StoreOrder.findByPk(data.order.id);
  assert.equal(order.customerEmail, reader.email);
  assert.equal(order.shippingAddress.street, '1 rue du Secret');
  const donation = await env.models.Donation.findByPk(data.donation.id);
  assert.equal(donation.displayName, 'Amina Test');
  assert.equal(donation.message, 'Un message personnel');
  assert.equal(donation.isAnonymous, false);
  const purchase = await env.models.MysteryBoxPurchase.findByPk(data.boxPurchase.id);
  assert.equal(purchase.shippingAddress.street, '1 rue du Secret');

  const activeEntitlement = await env.models.Entitlement.findByPk(data.activeEntitlement.id);
  assert.equal(activeEntitlement.revokedAt, null);
  const alreadyRevoked = await env.models.Entitlement.findByPk(data.alreadyRevoked.id);
  assert.equal(alreadyRevoked.revokedAt.getTime(), data.revokedAt.getTime());
  assert.equal((await env.models.Entitlement.findOne({ where: { id: data.alreadyRevoked.id } })).revokedAt.getTime(), data.revokedAt.getTime());
  const subscription = await env.models.Subscription.findByPk(data.subscription.id);
  assert.equal(subscription.status, 'active');
  assert.equal(subscription.cancelAtPeriodEnd, false);
  const recurring = await env.models.RecurringDonation.findByPk(data.recurringDonation.id);
  assert.equal(recurring.status, 'active');

  assert.equal(await env.models.DownloadToken.count({ where: { userId: reader.id } }), 1);
  assert.ok(await env.models.StoreCart.findOne({ where: { userId: reader.id } }));
  assert.equal(await env.models.ReadingProgress.count({ where: { userId: reader.id } }), 1);
  assert.ok(await env.models.Notification.findOne({ where: { userId: reader.id } }));
  assert.equal(await env.models.AuditLog.count({ where: { action: 'DELETE_ACCOUNT' } }), 0);
  assert.equal(await env.models.SecurityEvent.count({ where: { type: 'account_deleted' } }), 0);

  // Un jeton expiré/invalide reste sans effet : rien n'est supprimé.
  const stale = await env.request('DELETE', '/me/account', {
    body: { password: READER_PASSWORD, acceptDeletion: true }
  });
  assert.equal(stale.status, 401);
});

test('DELETE /me/account anonymise le compte, annule Stripe et révoque réellement les droits', async () => {
  const env = await ready;
  const reader = await env.createReader();
  const other = await env.createReader();
  const catalog = await env.createCatalog();
  const data = await env.seedReaderData(reader, other, catalog, { withStripe: true, withOldSubscription: true });
  const otherData = await env.seedOtherData(other, catalog);
  const token = env.tokenFor(reader);
  const oldPasswordHash = reader.passwordHash;

  const deleted = await env.request('DELETE', '/me/account', {
    token, body: { password: READER_PASSWORD, acceptDeletion: true }
  });
  assert.equal(deleted.status, 200, JSON.stringify(deleted.data));
  assert.deepEqual(deleted.data, { deleted: true });

  // Stripe : seuls les abonnements actifs ET gérés par Stripe sont annulés.
  assert.deepEqual(env.stripeState.calls, [
    data.subscription.stripeSubscriptionId,
    data.recurringDonation.stripeSubscriptionId
  ]);
  assert.equal(env.stripeState.calls.includes(data.oldSubscription.stripeSubscriptionId), false);
  assert.equal(env.stripeState.calls.includes(data.oldRecurringDonation.stripeSubscriptionId), false);
  assert.equal(env.stripeState.calls.includes(otherData.subscription.stripeSubscriptionId), false);
  assert.equal(env.stripeState.calls.includes(otherData.recurring.stripeSubscriptionId), false);

  // Cookies de session effacés par la réponse.
  const setCookie = deleted.headers.get('set-cookie') || '';
  assert.match(setCookie, /stories_sid=;/);
  assert.match(setCookie, /stories_csrf=;/);

  // Compte anonymisé : plus aucune donnée personnelle d'origine.
  const user = await env.models.User.findByPk(reader.id);
  assert.equal(user.firstName, 'Compte');
  assert.equal(user.lastName, 'Supprimé');
  assert.match(user.email, new RegExp(`^deleted-${reader.id}-[a-f0-9]+@anonymized\\.invalid$`));
  assert.equal(user.status, 'SUSPENDED');
  assert.equal(user.emailVerifiedAt, null);
  assert.equal(user.avatarUrl, null);
  assert.equal(user.shippingAddress, null);
  assert.equal(user.stripeCustomerId, null);
  assert.equal(user.twoFactorEnabled, false);
  assert.equal(user.mustChangePassword, false);
  assert.equal(user.loginFailedAttempts, 0);
  assert.equal(user.loginLockedUntil, null);
  assert.equal(user.adminLoginFailedAttempts, 0);
  assert.equal(user.adminLockedUntil, null);
  assert.deepEqual(user.revokedSessions, []);
  assert.equal(user.tokenVersion, 1);
  assert.notEqual(user.passwordHash, oldPasswordHash);
  assert.equal(await env.verifyPassword(READER_PASSWORD, user.passwordHash), false);
  assert.equal(await env.models.User.findOne({ where: { email: reader.email } }), null);
  assert.equal(user.emailPreferences.marketing, false);
  assert.equal(user.emailPreferences.reminders, false);
  assert.deepEqual(user.emailPreferences.inApp, { orders: false, donations: false, returns: false, badges: false, content: false });

  // L'ancienne session ne donne plus accès à rien.
  const oldSession = await env.request('GET', '/me/export-data', { token });
  assert.equal(oldSession.status, 401);

  // Commandes, dons et coffrets : données conservées pour la comptabilité, PII effacée.
  const order = await env.models.StoreOrder.findByPk(data.order.id);
  assert.equal(order.customerEmail, null);
  assert.equal(order.shippingAddress, null);
  assert.equal(order.status, 'paid');
  assert.equal(Number(order.total), 20);

  const donation = await env.models.Donation.findByPk(data.donation.id);
  assert.equal(donation.displayName, null);
  assert.equal(donation.message, null);
  assert.equal(donation.isAnonymous, true);
  assert.equal(Number(donation.amount), 15);

  const purchase = await env.models.MysteryBoxPurchase.findByPk(data.boxPurchase.id);
  assert.equal(purchase.shippingAddress, null);
  assert.equal(purchase.status, 'paid');

  // Abonnements et dons récurrents : annulés en base pour tous les actifs.
  const subscription = await env.models.Subscription.findByPk(data.subscription.id);
  assert.equal(subscription.status, 'canceled');
  assert.equal(subscription.cancelAtPeriodEnd, true);
  const nonStripeSubscription = await env.models.Subscription.findByPk(data.activeNonStripeSubscription.id);
  assert.equal(nonStripeSubscription.status, 'canceled');
  assert.equal(nonStripeSubscription.cancelAtPeriodEnd, true);
  const oldSubscription = await env.models.Subscription.findByPk(data.oldSubscription.id);
  assert.equal(oldSubscription.status, 'canceled');
  assert.equal(oldSubscription.cancelAtPeriodEnd, false);

  const recurring = await env.models.RecurringDonation.findByPk(data.recurringDonation.id);
  assert.equal(recurring.status, 'canceled');
  assert.equal(recurring.cancelAtPeriodEnd, true);
  const oldRecurring = await env.models.RecurringDonation.findByPk(data.oldRecurringDonation.id);
  assert.equal(oldRecurring.status, 'canceled');
  assert.equal(oldRecurring.cancelAtPeriodEnd, false);

  // Droits : révoqués maintenant, date d'une révocation antérieure conservée.
  const activeEntitlement = await env.models.Entitlement.findByPk(data.activeEntitlement.id);
  assert.ok(activeEntitlement.revokedAt instanceof Date);
  assert.ok(activeEntitlement.revokedAt.getTime() >= Date.now() - 60000);
  const alreadyRevoked = await env.models.Entitlement.findByPk(data.alreadyRevoked.id);
  assert.equal(alreadyRevoked.revokedAt.getTime(), data.revokedAt.getTime());

  // Jetons de téléchargement, panier, progression, notifications purgés.
  assert.equal(await env.models.DownloadToken.count({ where: { userId: reader.id } }), 0);
  assert.equal(await env.models.StoreCart.findOne({ where: { userId: reader.id } }), null);
  assert.equal(await env.models.ReadingProgress.count({ where: { userId: reader.id } }), 0);
  assert.equal(await env.models.Notification.count({ where: { userId: reader.id } }), 0);

  // Les données de l'autre lecteur restent intactes.
  const otherOrder = await env.models.StoreOrder.findByPk(otherData.order.id);
  assert.equal(otherOrder.customerEmail, other.email);
  assert.equal(otherOrder.shippingAddress.street, '2 rue Autre');
  const otherDonation = await env.models.Donation.findByPk(otherData.donation.id);
  assert.equal(otherDonation.displayName, 'Autre Lecteur');
  assert.equal(otherDonation.message, 'Message autre');
  const otherEntitlement = await env.models.Entitlement.findByPk(otherData.entitlement.id);
  assert.equal(otherEntitlement.revokedAt, null);
  const otherSubscription = await env.models.Subscription.findByPk(otherData.subscription.id);
  assert.equal(otherSubscription.status, 'active');
  assert.equal(otherSubscription.cancelAtPeriodEnd, false);
  const otherRecurring = await env.models.RecurringDonation.findByPk(otherData.recurring.id);
  assert.equal(otherRecurring.status, 'active');
  assert.equal(await env.models.DownloadToken.count({ where: { userId: other.id } }), 1);
  assert.ok(await env.models.StoreCart.findOne({ where: { userId: other.id } }));
  assert.equal(await env.models.ReadingProgress.count({ where: { userId: other.id } }), 1);
  assert.equal(await env.models.Notification.count({ where: { userId: other.id } }), 1);

  // Traces d'audit et de sécurité (sans secret).
  const audit = await env.models.AuditLog.findOne({ where: { action: 'DELETE_ACCOUNT' } });
  assert.ok(audit);
  assert.equal(audit.userId, reader.id);
  assert.equal(audit.entityId, String(reader.id));
  assert.deepEqual(audit.metadata, {
    ordersAnonymized: true,
    subscriptionsCanceled: 2,
    recurringDonationsCanceled: 1
  });
  const event = await env.models.SecurityEvent.findOne({ where: { type: 'account_deleted' } });
  assert.ok(event);
  assert.equal(event.severity, 'info');
  assert.equal(event.userId, reader.id);
  assert.equal(event.reason, 'reader_requested_deletion');
  assert.deepEqual(event.metadata, { subscriptionsCanceled: 2, recurringDonationsCanceled: 1 });
});
