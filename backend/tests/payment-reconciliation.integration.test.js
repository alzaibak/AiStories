'use strict';

/**
 * Étape 5 — coupure entre le paiement et le retour navigateur.
 *
 * Le webhook (ou le retour) est perdu ou tardif : la réconciliation planifiée
 * doit récupérer la commande depuis Stripe/PayPal, sans double débit et sans
 * double droit. Le webhook tardif qui arrive ensuite ne doit rien rejouer.
 *
 * Isolation : base MySQL jetable dédiée dont le nom se termine par `_test`,
 * créée pour ce fichier puis supprimée. Aucun accès réseau : les clients
 * Stripe et PayPal sont remplacés par des doubles, la signature Stripe est
 * réellement calculée (HMAC) pour passer par le vrai handler.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const mysql = require('mysql2/promise');

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const STRIPE_WEBHOOK_SECRET = 'whsec_reconciliation_test';
const DAY_MS = 24 * 60 * 60 * 1000;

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

function signedStripeRequest(event) {
  const payload = Buffer.from(JSON.stringify(event));
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = crypto
    .createHmac('sha256', STRIPE_WEBHOOK_SECRET)
    .update(`${timestamp}.${payload.toString('utf8')}`)
    .digest('hex');
  return {
    method: 'POST',
    originalUrl: '/webhooks/stripe',
    ip: '127.0.0.1',
    body: payload,
    headers: { 'stripe-signature': `t=${timestamp},v1=${signature}` },
    get(name) {
      return this.headers[String(name).toLowerCase()] || null;
    }
  };
}

function paypalRequest(event) {
  return {
    method: 'POST',
    originalUrl: '/webhooks/paypal',
    ip: '127.0.0.1',
    body: Buffer.from(JSON.stringify(event)),
    headers: { 'paypal-transmission-id': 'transmission-test' },
    get(name) {
      return this.headers[String(name).toLowerCase()] || null;
    }
  };
}

function fakeResponse() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  };
}

function paidStripeSession(orderId, overrides = {}) {
  return {
    id: `cs_test_${orderId}`,
    object: 'checkout.session',
    mode: 'payment',
    status: 'complete',
    payment_status: 'paid',
    amount_total: 990,
    currency: 'eur',
    payment_intent: `pi_test_${orderId}`,
    client_reference_id: String(orderId),
    metadata: { orderId: String(orderId) },
    url: `https://checkout.example.test/${orderId}`,
    ...overrides
  };
}

function completedCapture(orderId, overrides = {}) {
  return {
    id: `CAP-TEST-${orderId}`,
    status: 'COMPLETED',
    amount: { value: '9.90', currency_code: 'EUR' },
    custom_id: `store-order-${orderId}`,
    supplementary_data: { related_ids: { order_id: `PAY-TEST-${orderId}` } },
    ...overrides
  };
}

async function boot() {
  process.env.NODE_ENV = 'test';
  require('../config/environment').loadEnvironment();
  assertLocalOnly();
  if (!process.env.MYSQL_USER) {
    throw new Error('Tests refusés : MYSQL_USER absent de la configuration.');
  }

  const databaseName = `aistories_recon_${Date.now()}_${process.pid}_test`;
  const admin = await mysql.createConnection(connectionOptions());
  try {
    await admin.query(`CREATE DATABASE \`${databaseName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  } finally {
    await admin.end();
  }

  process.env.MYSQL_DATABASE = databaseName;
  process.env.MYSQL_TEST_GUARD = '1';
  process.env.STRIPE_SECRET_KEY = 'sk_test_reconciliation';
  process.env.STRIPE_WEBHOOK_SECRET = STRIPE_WEBHOOK_SECRET;
  process.env.PAYPAL_CLIENT_ID = 'paypal-client-test';
  process.env.PAYPAL_CLIENT_SECRET = 'paypal-secret-test';
  process.env.PAYPAL_WEBHOOK_ID = 'WH-RECON-TEST';
  process.env.CLIENT_APP_URL = 'http://127.0.0.1:8080';

  // Le routeur destructure `createStripeClient` et `sendTemplateEmail` au
  // chargement : les doubles sont posés AVANT son require.
  const stripeSessions = new Map();
  const stripeCalls = { retrieve: [], create: 0 };
  const stripe = require('../utils/stripe');
  stripe.createStripeClient = () => ({
    checkout: {
      sessions: {
        create: async () => {
          stripeCalls.create += 1;
          throw new Error('Aucune session ne doit être créée pendant une réconciliation.');
        },
        retrieve: async (sessionId) => {
          stripeCalls.retrieve.push(sessionId);
          const session = stripeSessions.get(sessionId);
          if (!session) throw new Error(`No such checkout session: ${sessionId}`);
          return session;
        }
      }
    },
    webhooks: {
      constructEvent: (rawBody, header, secret) => {
        const parts = String(header).split(',').reduce((acc, part) => {
          const [key, value] = part.split('=');
          acc[key] = value;
          return acc;
        }, {});
        const expected = crypto
          .createHmac('sha256', secret)
          .update(`${parts.t}.${rawBody.toString('utf8')}`)
          .digest('hex');
        if (!parts.v1 || !crypto.timingSafeEqual(Buffer.from(parts.v1), Buffer.from(expected))) {
          throw new Error('Signature Stripe invalide.');
        }
        return JSON.parse(rawBody.toString('utf8'));
      }
    }
  });

  const email = require('../utils/email');
  email.sendTemplateEmail = async () => true;

  const sequelize = require('../config/database');
  const models = require('../models');

  await sequelize.query('SET FOREIGN_KEY_CHECKS = 0');
  try {
    for (const model of [
      models.User,
      models.Book,
      models.StoreOrder,
      models.StoreOrderItem,
      models.StoreCart,
      models.StoreCartItem,
      models.StoreOrderEvent,
      models.Entitlement,
      models.ScheduledReminder,
      models.StripeEvent,
      models.ProcessedWebhookEvent,
      models.PaypalEvent,
      models.SecurityEvent,
      models.AuditLog,
      models.Donation,
      models.DonationCampaign
    ]) {
      await model.sync({ force: true });
    }
  } finally {
    await sequelize.query('SET FOREIGN_KEY_CHECKS = 1');
  }

  const paypal = require('../utils/paypal');
  const paypalCalls = { capture: [], verify: 0 };
  let captureResult = null;
  let webhookEvent = null;
  paypal.captureOrder = async (orderId) => {
    paypalCalls.capture.push(orderId);
    if (!captureResult) throw new Error('Aucune capture programmée.');
    return captureResult;
  };
  paypal.verifyWebhook = async () => {
    paypalCalls.verify += 1;
    if (!webhookEvent) throw new Error('Aucun webhook programmé.');
    return webhookEvent;
  };

  const payments = require('../routes/payments');

  async function truncate() {
    const tables = ['entitlements', 'scheduled_reminders', 'store_order_events', 'store_cart_items',
      'store_carts', 'store_order_items', 'store_orders', 'books', 'users',
      'stripe_events', 'processed_webhook_events', 'paypal_events', 'security_events', 'audit_logs',
      'donations', 'donation_campaigns'];
    await sequelize.query('SET FOREIGN_KEY_CHECKS = 0');
    try {
      for (const table of tables) await sequelize.query(`TRUNCATE TABLE \`${table}\``);
    } finally {
      await sequelize.query('SET FOREIGN_KEY_CHECKS = 1');
    }
    stripeSessions.clear();
    stripeCalls.retrieve.length = 0;
    stripeCalls.create = 0;
    paypalCalls.capture.length = 0;
    paypalCalls.verify = 0;
    captureResult = null;
    webhookEvent = null;
  }

  async function createReader() {
    return models.User.create({
      firstName: 'Lecteur',
      lastName: 'Test',
      email: `recon-${crypto.randomUUID()}@exemple.test`,
      passwordHash: 'hash-simule-non-verifie',
      role: 'READER',
      status: 'ACTIVE',
      language: 'fr',
      emailVerifiedAt: new Date()
    });
  }

  async function createEbook() {
    const slug = `livre-${crypto.randomUUID().slice(0, 10)}`;
    return models.Book.create({
      title: 'Livre de test',
      slug,
      format: 'ebook',
      availabilityMode: 'digital_only',
      price: '9.90',
      currency: 'EUR',
      isPublished: true,
      status: 'published',
      bookFiles: { fr: { key: `local/books/${slug}-fr.pdf`, name: null } }
    });
  }

  /** Commande e-book abandonnée en `pending_payment`, créée il y a 30 minutes. */
  async function createPendingOrder(user, book, overrides = {}) {
    const order = await models.StoreOrder.create({
      userId: user.id,
      orderNumber: `CMD-${crypto.randomUUID().slice(0, 8)}`,
      status: 'pending_payment',
      currency: 'EUR',
      subtotal: '9.90',
      total: '9.90',
      totalMinor: 990,
      subtotalMinor: 990,
      createdAt: new Date(Date.now() - 30 * 60 * 1000),
      ...overrides
    });
    await models.StoreOrderItem.create({
      orderId: order.id,
      bookId: book.id,
      quantity: 1,
      unitPrice: '9.90',
      lineTotalMinor: 990,
      formatSnapshot: 'ebook',
      language: 'fr',
      titleSnapshot: book.title
    });
    return order;
  }

  async function close() {
    await sequelize.close();
    const cleanup = await mysql.createConnection(connectionOptions());
    try {
      await cleanup.query(`DROP DATABASE IF EXISTS \`${databaseName}\``);
    } finally {
      await cleanup.end();
    }
  }

  return {
    models,
    payments,
    stripeSessions,
    stripeCalls,
    paypalCalls,
    setCaptureResult: (value) => { captureResult = value; },
    setWebhookEvent: (value) => { webhookEvent = value; },
    truncate,
    createReader,
    createEbook,
    createPendingOrder,
    close
  };
}

const ready = boot();
test.after(async () => (await ready).close());

/* ── Stripe : webhook perdu, retourné par la réconciliation ───────────── */

test('Stripe : webhook perdu → la réconciliation planifiée récupère la commande, le webhook tardif ne double rien', async () => {
  const env = await ready;
  await env.truncate();

  const reader = await env.createReader();
  const book = await env.createEbook();
  const order = await env.createPendingOrder(reader, book, {
    stripeCheckoutSessionId: 'cs_test_lost_1'
  });
  const session = paidStripeSession(order.id, { id: 'cs_test_lost_1' });
  env.stripeSessions.set('cs_test_lost_1', session);

  // Aucun retour navigateur ni webhook : seule la tâche planifiée passe.
  const reconciled = await env.payments.reconcileStalePayments({ olderThanMinutes: 10 });
  assert.equal(reconciled.orders, 1);

  const paidOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(paidOrder.status, 'fulfilled');
  assert.equal(paidOrder.stripePaymentIntentId, `pi_test_${order.id}`);
  assert.equal(paidOrder.paidAmount, '9.90');
  assert.equal(env.stripeCalls.create, 0, 'la réconciliation ne crée jamais de paiement');

  let entitlements = await env.models.Entitlement.findAll({ where: { userId: reader.id } });
  assert.equal(entitlements.length, 1);
  assert.equal(entitlements[0].resourceId, book.id);
  assert.equal(entitlements[0].source, 'purchase');

  // Le règlement récupéré enfile la confirmation, exactement comme le webhook.
  const queuedAfterRecovery = await env.models.ScheduledReminder.findAll({
    where: { code: 'order_confirmation' }
  });
  assert.equal(queuedAfterRecovery.length, 1);
  assert.equal(queuedAfterRecovery[0].userId, reader.id);
  assert.equal(queuedAfterRecovery[0].metadata.orderId, order.id);

  // Le webhook `checkout.session.completed` arrive en retard : acquitté, sans
  // nouvel encaissement ni second droit.
  const late = fakeResponse();
  await env.payments.stripeWebhookHandler(
    signedStripeRequest({ id: 'evt_lost_1', type: 'checkout.session.completed', data: { object: session } }),
    late
  );
  assert.equal(late.statusCode, 200);
  assert.deepEqual(late.body, { received: true });

  entitlements = await env.models.Entitlement.findAll({ where: { userId: reader.id } });
  assert.equal(entitlements.length, 1);
  assert.equal(await env.models.StoreOrder.count(), 1);
  assert.equal(await env.models.StoreOrderEvent.count({ where: { type: 'payment_paid' } }), 1);
  assert.equal(await env.models.StoreOrderEvent.count({ where: { type: 'fulfilled' } }), 1);
  assert.equal(
    await env.models.ScheduledReminder.count({ where: { code: 'order_confirmation' } }),
    1,
    'le webhook tardif ne doit pas mettre un second e-mail en file'
  );

  // Rejeu du même événement : doublon reconnu, rien de plus.
  const replay = fakeResponse();
  await env.payments.stripeWebhookHandler(
    signedStripeRequest({ id: 'evt_lost_1', type: 'checkout.session.completed', data: { object: session } }),
    replay
  );
  assert.equal(replay.statusCode, 200);
  assert.deepEqual(replay.body, { received: true, duplicate: true });
  assert.equal(await env.models.Entitlement.count(), 1);

  // Une seconde réconciliation ne retrouve plus la commande (déjà réglée).
  const again = await env.payments.reconcileStalePayments({ olderThanMinutes: 10 });
  assert.equal(again.orders, 0);
  assert.equal(await env.models.Entitlement.count(), 1);
  assert.equal((await env.models.StoreOrder.findByPk(order.id)).status, 'fulfilled');
});

/* ── Stripe : webhook reçu, retour navigateur perdu ───────────────────── */

test('Stripe : webhook reçu avant le retour → la réconciliation suivante ne crée aucun second droit ni second e-mail', async () => {
  const env = await ready;
  await env.truncate();

  const reader = await env.createReader();
  const book = await env.createEbook();
  const order = await env.createPendingOrder(reader, book, {
    stripeCheckoutSessionId: 'cs_test_first_1'
  });
  const session = paidStripeSession(order.id, { id: 'cs_test_first_1' });
  env.stripeSessions.set('cs_test_first_1', session);

  const response = fakeResponse();
  await env.payments.stripeWebhookHandler(
    signedStripeRequest({ id: 'evt_first_1', type: 'checkout.session.completed', data: { object: session } }),
    response
  );
  assert.equal(response.statusCode, 200);
  assert.equal((await env.models.Entitlement.count()), 1);
  const queued = await env.models.ScheduledReminder.count({ where: { code: 'order_confirmation' } });
  assert.equal(queued, 1);

  // Le retour navigateur (et sa réconciliation) arrive après : aucun effet.
  const reconciled = await env.payments.reconcileStalePayments({ olderThanMinutes: 10 });
  assert.equal(reconciled.orders, 0);
  assert.equal(await env.models.Entitlement.count(), 1);
  assert.equal(await env.models.ScheduledReminder.count({ where: { code: 'order_confirmation' } }), 1);
  assert.equal(await env.models.StoreOrderEvent.count({ where: { type: 'payment_paid' } }), 1);
});

/* ── PayPal : capture perdue, puis webhook tardif ─────────────────────── */

test('PayPal : retour et webhook perdus → capture unique par la réconciliation, webhook tardif sans double droit', async () => {
  const env = await ready;
  await env.truncate();

  const reader = await env.createReader();
  const book = await env.createEbook();
  const order = await env.createPendingOrder(reader, book, {
    paymentProvider: 'paypal',
    paypalOrderId: `PAY-TEST-${1}`
  });
  const capture = completedCapture(order.id);
  env.setCaptureResult({ order: { id: capture.supplementary_data.related_ids.order_id }, capture });

  const reconciled = await env.payments.reconcileStalePayments({ olderThanMinutes: 10 });
  assert.equal(reconciled.orders, 1);
  assert.deepEqual(env.paypalCalls.capture, [`PAY-TEST-${1}`]);

  const paidOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(paidOrder.status, 'fulfilled');
  assert.equal(paidOrder.paypalCaptureId, capture.id);
  assert.equal(await env.models.Entitlement.count(), 1);

  // La confirmation PayPal est mise en file dans la transaction du règlement,
  // comme pour Stripe : elle survit à un arrêt juste après le commit.
  const queued = await env.models.ScheduledReminder.findAll({
    where: { code: 'order_confirmation' }
  });
  assert.equal(queued.length, 1);
  assert.equal(queued[0].userId, reader.id);
  assert.equal(queued[0].metadata.orderId, order.id);

  // Deuxième passage : la commande n'est plus en attente, aucune nouvelle
  // capture (donc aucun double débit).
  const again = await env.payments.reconcileStalePayments({ olderThanMinutes: 10 });
  assert.equal(again.orders, 0);
  assert.equal(env.paypalCalls.capture.length, 1);

  // Le webhook `PAYMENT.CAPTURE.COMPLETED` arrive en retard : acquitté.
  env.setWebhookEvent({
    id: 'WH-LOST-1',
    event_type: 'PAYMENT.CAPTURE.COMPLETED',
    resource: capture
  });
  const late = fakeResponse();
  await env.payments.paypalWebhookHandler(paypalRequest({
    id: 'WH-LOST-1',
    event_type: 'PAYMENT.CAPTURE.COMPLETED',
    resource: capture
  }), late);
  assert.equal(late.statusCode, 200, JSON.stringify(late.body));
  assert.equal(await env.models.Entitlement.count(), 1);
  assert.equal(await env.models.StoreOrderEvent.count({ where: { type: 'payment_paid' } }), 1);
  assert.equal(await env.models.StoreOrder.count(), 1);
  assert.equal(
    await env.models.ScheduledReminder.count({ where: { code: 'order_confirmation' } }),
    1,
    'le webhook tardif ne doit pas mettre un second e-mail en file'
  );
  assert.equal(env.paypalCalls.capture.length, 1, 'le webhook ne recapitule jamais');
});

/* ── Garde-fou : le planificateur n'invente rien sans configuration ───── */

test('sans configuration Stripe ni PayPal, la réconciliation est explicitement ignorée', async () => {
  const env = await ready;
  await env.truncate();
  const savedKey = process.env.STRIPE_SECRET_KEY;
  const savedId = process.env.PAYPAL_CLIENT_ID;
  const savedSecret = process.env.PAYPAL_CLIENT_SECRET;
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.PAYPAL_CLIENT_ID;
  delete process.env.PAYPAL_CLIENT_SECRET;
  try {
    const result = await env.payments.reconcileStalePayments({ olderThanMinutes: 10 });
    assert.deepEqual(result, { skipped: 'payments_not_configured', orders: 0, donations: 0 });
  } finally {
    process.env.STRIPE_SECRET_KEY = savedKey;
    process.env.PAYPAL_CLIENT_ID = savedId;
    process.env.PAYPAL_CLIENT_SECRET = savedSecret;
  }
});
