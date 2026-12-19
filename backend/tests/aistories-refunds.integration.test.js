'use strict';

const fetch = require('./support/localFetch');

/**
 * Intégration HTTP des remboursements AI stories (routes/refunds.js + service).
 *
 * Isolation : base MySQL jetable `*_test` créée puis supprimée ; aucune
 * connexion à la base du projet ; Stripe, PayPal et les e-mails sont simulés
 * (aucun remboursement réel, aucun e-mail réel). Chaque test vérifie la
 * réponse HTTP ET l'état en base (commande, échéance, abonnement, demande,
 * historique, audit).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const express = require('express');
const mysql = require('mysql2/promise');

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const JWT_SECRET = 'refunds-suite-jwt-secret-0123456789abcdef0123456789abcdef';
const DAY_MS = 24 * 60 * 60 * 1000;
const PASSWORD_HASH = 'mot-de-passe-simule-non-verifie';

const TABLES = [
  'audit_logs',
  'books',
  'email_templates',
  'entitlements',
  'plans',
  'reading_progress',
  'refund_reasons',
  'refund_request_events',
  'refund_requests',
  'security_events',
  'store_order_events',
  'store_order_items',
  'store_orders',
  'subscription_payments',
  'subscriptions',
  'users'
];

function daysAgo(days) {
  return new Date(Date.now() - days * DAY_MS);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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

async function boot() {
  process.env.NODE_ENV = 'test';
  require('../config/environment').loadEnvironment();
  assertLocalOnly();
  if (!process.env.MYSQL_USER) {
    throw new Error('Tests refusés : MYSQL_USER absent de la configuration.');
  }

  const databaseName = `aistories_refunds_${Date.now()}_${process.pid}_test`;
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
  process.env.CLIENT_APP_URL = 'http://localhost:8080';
  process.env.REFUND_BANK_DELAY_DAYS = '7';

  // Stripe simulé : le service destructure createStripeClient au chargement,
  // le remplacement précède donc le require du routeur.
  const stripe = require('../utils/stripe');
  const stripeState = {
    refunds: [],
    refundLists: [],
    providerRefunds: [],
    // Simule le comportement idempotent de Stripe : une clé déjà vue rejoue
    // l'ancienne réponse (ou l'ancienne erreur) et refuse des paramètres
    // différents (montant modifié).
    idempotency: new Map(),
    refundSequence: 0,
    cancellations: [],
    updates: [],
    failNextRefund: false,
    failAfterCreate: false,
    failRefundList: false,
    refundDelayMs: 0,
    onRefundStart: null,
    deferred: null,
    invoicePaymentIntent: null
  };
  const stripeClient = {
    invoices: {
      retrieve: async (id) => ({ id, payment_intent: stripeState.invoicePaymentIntent })
    },
    refunds: {
      create: async (params, options) => {
        stripeState.refunds.push({ params, options });
        const key = options?.idempotencyKey || null;
        const serialized = JSON.stringify(params);
        if (key && stripeState.idempotency.has(key)) {
          const previous = stripeState.idempotency.get(key);
          if (previous.params !== serialized) {
            const error = new Error('stripe simulated idempotency_error: keys for idempotent requests can only be used with the same parameters they were first used with');
            error.type = 'StripeIdempotencyError';
            throw error;
          }
          if (previous.error) throw previous.error;
          return previous.result;
        }
        const rememberFailure = (message) => {
          const error = new Error(message);
          if (key) stripeState.idempotency.set(key, { params: serialized, error });
          return error;
        };
        if (stripeState.onRefundStart) {
          const callback = stripeState.onRefundStart;
          stripeState.onRefundStart = null;
          callback();
        }
        if (stripeState.deferred) {
          const deferred = stripeState.deferred;
          stripeState.deferred = null;
          await deferred.promise;
        }
        if (stripeState.refundDelayMs) await sleep(stripeState.refundDelayMs);
        if (stripeState.failNextRefund) {
          stripeState.failNextRefund = false;
          throw rememberFailure('stripe simulated card_error');
        }
        const providerRefund = {
          id: `re_test_${++stripeState.refundSequence}`,
          status: 'succeeded',
          amount: params.amount,
          payment_intent: params.payment_intent,
          metadata: params.metadata || {}
        };
        stripeState.providerRefunds.push(providerRefund);
        if (stripeState.failAfterCreate) {
          stripeState.failAfterCreate = false;
          throw rememberFailure('stripe simulated timeout after refund');
        }
        const result = { id: providerRefund.id, status: 'succeeded' };
        if (key) stripeState.idempotency.set(key, { params: serialized, result });
        return result;
      },
      list: async (params = {}) => {
        stripeState.refundLists.push(params);
        if (stripeState.failRefundList) throw new Error('stripe simulated list failure');
        const data = stripeState.providerRefunds
          .filter((refund) => !params.payment_intent || refund.payment_intent === params.payment_intent);
        return { data, has_more: false };
      }
    },
    subscriptions: {
      cancel: async (id) => {
        stripeState.cancellations.push(id);
        return { id, status: 'canceled' };
      },
      update: async (id, params) => {
        stripeState.updates.push({ id, params });
        return { id, current_period_end: Math.floor(Date.now() / 1000) + 30 * DAY_MS / 1000 };
      }
    }
  };
  stripe.createStripeClient = () => stripeClient;

  // PayPal simulé : capture, commande (avec remboursements) et remboursement.
  const paypal = require('../utils/paypal');
  const paypalCalls = [];
  const paypalState = {
    captures: new Map(),
    orders: new Map(),
    refunds: [],
    orderReads: 0,
    captureReads: 0,
    failNextRefund: false,
    failAfterCreate: false
  };
  paypal.getOrder = async (orderId) => {
    paypalState.orderReads += 1;
    const order = paypalState.orders.get(orderId);
    const refunds = paypalState.refunds
      .filter((refund) => !order || refund.orderId === orderId)
      .map((refund) => ({
        id: refund.id,
        status: refund.status,
        amount: { currency_code: refund.currency, value: refund.amountValue },
        ...(refund.customId ? { custom_id: refund.customId } : {})
      }));
    return {
      id: orderId,
      purchase_units: [{
        payments: {
          captures: order ? [{ id: order.captureId }] : [],
          refunds
        }
      }]
    };
  };
  paypal.getCapture = async (captureId) => {
    paypalState.captureReads += 1;
    const capture = paypalState.captures.get(captureId);
    return { id: captureId, status: capture?.status || 'COMPLETED' };
  };
  paypal.refundCapture = async (options) => {
    paypalCalls.push(options);
    if (paypalState.failNextRefund) {
      paypalState.failNextRefund = false;
      throw new Error('paypal simulated refund error');
    }
    const capture = paypalState.captures.get(options.captureId);
    const refund = {
      id: `PP-REF-${paypalState.refunds.length + 1}`,
      status: 'COMPLETED',
      orderId: capture?.orderId || null,
      captureId: options.captureId,
      amountMinor: options.amountMinor,
      amountValue: (Number(options.amountMinor) / 100).toFixed(2),
      currency: options.currency || 'EUR',
      customId: options.customId || null
    };
    paypalState.refunds.push(refund);
    if (capture) {
      const refundedMinor = paypalState.refunds
        .filter((row) => row.captureId === options.captureId && row.status === 'COMPLETED')
        .reduce((sum, row) => sum + row.amountMinor, 0);
      capture.status = refundedMinor >= capture.amountMinor ? 'REFUNDED' : 'PARTIALLY_REFUNDED';
    }
    if (paypalState.failAfterCreate) {
      paypalState.failAfterCreate = false;
      throw new Error('paypal simulated timeout after refund');
    }
    return { id: refund.id, status: 'COMPLETED' };
  };

  // E-mails simulés : sendTemplateEmail est remplacé avant le chargement du
  // module refunds/emails (qui le destructure).
  const email = require('../utils/email');
  const outbox = [];
  email.sendTemplateEmail = async (options) => {
    outbox.push(options);
    return true;
  };

  const sequelize = require('../config/database');
  const models = require('../models');

  await sequelize.query('SET FOREIGN_KEY_CHECKS = 0');
  try {
    for (const model of [
      models.User,
      models.Book,
      models.Plan,
      models.Subscription,
      models.SubscriptionPayment,
      models.StoreOrder,
      models.StoreOrderItem,
      models.StoreOrderEvent,
      models.Entitlement,
      models.ReadingProgress,
      models.RefundReason,
      models.RefundRequest,
      models.RefundRequestEvent,
      models.AuditLog,
      models.SecurityEvent,
      models.EmailTemplate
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

  const { createSessionToken } = require('../utils/sessionToken');
  const { apiErrorResponse, requestLanguage } = require('../utils/apiErrors');
  const router = require('../routes/refunds');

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
    const contentType = response.headers.get('content-type') || '';
    return {
      status: response.status,
      data: text && /json/.test(contentType) ? JSON.parse(text) : text,
      text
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
    outbox.length = 0;
    paypalCalls.length = 0;
    paypalState.captures.clear();
    paypalState.orders.clear();
    paypalState.refunds.length = 0;
    paypalState.orderReads = 0;
    paypalState.captureReads = 0;
    paypalState.failNextRefund = false;
    paypalState.failAfterCreate = false;
    stripeState.refunds.length = 0;
    stripeState.refundLists.length = 0;
    stripeState.providerRefunds.length = 0;
    stripeState.idempotency.clear();
    stripeState.refundSequence = 0;
    stripeState.cancellations.length = 0;
    stripeState.updates.length = 0;
    stripeState.failNextRefund = false;
    stripeState.failAfterCreate = false;
    stripeState.failRefundList = false;
    stripeState.refundDelayMs = 0;
    stripeState.onRefundStart = null;
    stripeState.deferred = null;
    stripeState.invoicePaymentIntent = null;
  }

  async function createUser(role = 'READER', overrides = {}) {
    return models.User.create({
      firstName: 'Test',
      lastName: role,
      email: `refund-${crypto.randomUUID()}@exemple.test`,
      passwordHash: PASSWORD_HASH,
      role,
      status: 'ACTIVE',
      language: 'fr',
      emailVerifiedAt: new Date(),
      ...overrides
    });
  }

  async function createOrder(userId, {
    amount = '40.00',
    status = 'paid',
    provider = 'stripe',
    paidDaysAgo = 2,
    digitalConsent = true,
    downloads = 0,
    downloadLimit = 1,
    paidAmount = undefined
  } = {}) {
    const currency = 'EUR';
    const paypalOrderId = provider === 'paypal' ? `PPO-${crypto.randomUUID()}` : null;
    const paypalCaptureId = provider === 'paypal' ? `CAP-${crypto.randomUUID()}` : null;
    const order = await models.StoreOrder.create({
      userId,
      orderNumber: `CMD-${crypto.randomUUID().slice(0, 8)}`,
      status,
      currency,
      subtotal: amount,
      total: amount,
      subtotalMinor: Math.round(Number(amount) * 100),
      totalMinor: Math.round(Number(amount) * 100),
      paidAmount: paidAmount === undefined ? amount : paidAmount,
      paymentProvider: provider,
      stripePaymentIntentId: provider === 'stripe' ? `pi_test_${crypto.randomUUID()}` : null,
      paypalOrderId,
      paypalCaptureId,
      paidAt: daysAgo(paidDaysAgo),
      digitalConsentAt: digitalConsent ? daysAgo(paidDaysAgo) : null,
      customerEmail: 'client@exemple.test'
    });
    if (provider === 'paypal') {
      paypalState.captures.set(paypalCaptureId, {
        id: paypalCaptureId,
        status: 'COMPLETED',
        orderId: paypalOrderId,
        amountMinor: Math.round(Number(amount) * 100),
        currency
      });
      paypalState.orders.set(paypalOrderId, { id: paypalOrderId, captureId: paypalCaptureId });
    }
    const book = await models.Book.create({
      title: 'Histoire numérique',
      slug: `livre-${crypto.randomUUID().slice(0, 10)}`,
      format: 'ebook',
      price: amount,
      currency,
      isReturnable: false,
      isPublished: true,
      status: 'published'
    });
    const item = await models.StoreOrderItem.create({
      orderId: order.id,
      bookId: book.id,
      quantity: 1,
      unitPrice: amount,
      lineTotalMinor: Math.round(Number(amount) * 100),
      formatSnapshot: 'ebook',
      titleSnapshot: 'Histoire numérique',
      pricePaidAfterDiscount: amount
    });
    const entitlement = await models.Entitlement.create({
      userId,
      orderItemId: item.id,
      resourceType: 'ebook',
      resourceId: 9001,
      source: 'purchase',
      downloadCount: downloads,
      downloadLimit
    });
    return { order, item, entitlement, book };
  }

  async function createSubscription(userId, {
    price = '30.00',
    paidDaysAgo = 10,
    interval = 'month',
    status = 'active',
    stripeSubscriptionId = `sub_test_${crypto.randomUUID().slice(0, 10)}`,
    paymentIntentId = undefined
  } = {}) {
    const plan = await models.Plan.create({
      name: 'Formule mensuelle',
      slug: `plan-${crypto.randomUUID().slice(0, 10)}`,
      price,
      currency: 'EUR',
      interval
    });
    const subscription = await models.Subscription.create({
      userId,
      planId: plan.id,
      status,
      startedAt: daysAgo(paidDaysAgo + 1),
      expiresAt: new Date(Date.now() + 20 * DAY_MS),
      date_paiement: daysAgo(paidDaysAgo),
      stripeSubscriptionId
    });
    const payment = await models.SubscriptionPayment.create({
      subscriptionId: subscription.id,
      stripeInvoiceId: `in_test_${crypto.randomUUID().slice(0, 12)}`,
      stripePaymentIntentId: paymentIntentId === null ? null : (paymentIntentId || `pi_sub_${crypto.randomUUID()}`),
      amount: price,
      currency: 'EUR',
      paidAt: daysAgo(paidDaysAgo)
    });
    return { plan, subscription, payment };
  }

  async function seedReasons(adminToken) {
    const response = await request('GET', '/admin/refund-reasons?includeInactive=1', { token: adminToken });
    assert.equal(response.status, 200);
    return response.data.reasons;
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
    models,
    outbox,
    paypalCalls,
    paypalState,
    stripeState,
    request,
    truncate,
    createUser,
    createReader: (overrides) => createUser('READER', overrides),
    createAdmin: (overrides) => createUser('ADMIN', overrides),
    tokenFor: (user) => createSessionToken(user),
    createOrder,
    createSubscription,
    seedReasons,
    close,
    databaseName
  };
}

const ready = boot();
test.after(async () => (await ready).close());

/* ------------------------------------------------------------------ */
/* 1. Rétractation sans usage = remboursement total                    */
/* ------------------------------------------------------------------ */

test('rétractation sans usage : remboursement total, commande remboursée, e-mail et audit', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const readerToken = env.tokenFor(reader);
  const adminToken = env.tokenFor(admin);
  const reasons = await env.seedReasons(adminToken);
  assert.ok(reasons.length >= 4, 'les 4 motifs par défaut sont créés');
  const { order } = await env.createOrder(reader.id, { amount: '40.00', paidDaysAgo: 2, downloads: 0 });

  const created = await env.request('POST', '/me/refund-requests', {
    token: readerToken,
    body: { orderId: order.id, reasonCode: 'withdrawal_14d' }
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.status, 'pending');
  assert.equal(created.data.proposal.proposedAmount, '40.00');
  assert.equal(created.data.proposal.deductionAmount, '0.00');
  assert.equal(created.data.usage.hasUsage, false);
  assert.equal(created.data.usage.storiesGenerated, null);
  assert.equal(created.data.usage.creditsUsed, null);

  const validated = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: {}
  });
  assert.equal(validated.status, 200);
  assert.equal(validated.data.status, 'refunded');
  assert.equal(validated.data.finalAmount, '40.00');
  assert.equal(validated.data.providerCalled, true);
  assert.equal(validated.data.providerRefundId, 're_test_1');
  assert.equal(validated.data.emailSent, true);

  // Prestataire : remboursement Stripe sur le payment_intent d'origine, avec idempotence.
  assert.equal(env.stripeState.refunds.length, 1);
  const [refundCall] = env.stripeState.refunds;
  assert.equal(refundCall.params.payment_intent, order.stripePaymentIntentId);
  assert.equal(refundCall.params.amount, 4000);
  assert.equal(refundCall.params.metadata.refundRequestId, String(created.data.id));
  assert.equal(refundCall.options.idempotencyKey, `aistories-refund-${created.data.id}`);

  // Commande : statut changé, prix total inchangé, jamais supprimée.
  const storedOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.ok(storedOrder, 'la commande remboursée existe toujours');
  assert.equal(storedOrder.status, 'refunded');
  assert.equal(String(storedOrder.refundedAmount), '40.00');
  assert.equal(String(storedOrder.total), '40.00');
  assert.equal(String(storedOrder.paidAmount), '40.00');
  assert.equal(String(storedOrder.subtotal), '40.00');

  // Demande + historique conservés avec la commande.
  const storedRequest = await env.models.RefundRequest.findByPk(created.data.id);
  assert.equal(storedRequest.status, 'refunded');
  assert.equal(String(storedRequest.finalAmount), '40.00');
  assert.equal(storedRequest.orderId, order.id);
  const events = await env.models.RefundRequestEvent.findAll({ where: { refundRequestId: created.data.id }, order: [['id', 'ASC']] });
  assert.deepEqual(events.map((event) => event.type), ['requested', 'validated', 'refunded']);
  assert.equal(events[2].metadata.providerRefundId, 're_test_1');
  assert.equal(events[2].actorId, admin.id);
  const orderEvents = await env.models.StoreOrderEvent.findAll({ where: { orderId: order.id } });
  assert.equal(orderEvents.length, 1);
  assert.equal(orderEvents[0].type, 'refund_request_refunded');

  // E-mail client : commande, motif, montant, détail, délai bancaire.
  assert.equal(env.outbox.length, 1);
  const mail = env.outbox[0];
  assert.equal(mail.templateCode, 'refund_request_processed');
  assert.equal(mail.to, reader.email);
  assert.equal(mail.variables.refundAmount, '40.00');
  assert.equal(mail.variables.orderReference, order.orderNumber);
  assert.match(mail.variables.reasonLabel, /Rétractation/);
  assert.match(mail.variables.refundBreakdown, /Montant déduit/);
  assert.equal(mail.variables.bankDelayDays, '7');

  // Audit : demande, calcul, remboursement, admin, date, IP.
  const audits = await env.models.AuditLog.findAll({ order: [['id', 'ASC']] });
  const actions = audits.map((row) => row.action);
  assert.ok(actions.includes('REFUND_REQUEST_CREATED'));
  assert.ok(actions.includes('REFUND_REQUEST_REFUNDED'));
  const refundAudit = audits.find((row) => row.action === 'REFUND_REQUEST_REFUNDED');
  assert.equal(refundAudit.userId, admin.id);
  assert.ok(refundAudit.ipAddress);
  assert.ok(refundAudit.createdAt);
  assert.equal(String(refundAudit.metadata.proposedAmount), '40.00');
  assert.equal(String(refundAudit.metadata.finalAmount), '40.00');
  assert.equal(refundAudit.metadata.providerRefundId, 're_test_1');
  assert.equal(refundAudit.metadata.orderId, order.id);
});

/* ------------------------------------------------------------------ */
/* 9. Statut « remboursé » seulement après confirmation du prestataire */
/* ------------------------------------------------------------------ */

test('le statut remboursé n’est écrit qu’après la confirmation du prestataire', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { order } = await env.createOrder(reader.id, { amount: '40.00', downloads: 0 });
  const created = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: { targetType: 'order', orderId: order.id, reasonCode: 'commercial_gesture' }
  });
  assert.equal(created.status, 201);

  let release;
  env.stripeState.deferred = { promise: new Promise((resolve) => { release = resolve; }) };
  let started;
  const startedPromise = new Promise((resolve) => { started = resolve; });
  env.stripeState.onRefundStart = started;

  const pendingValidation = env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 40 }
  });
  await startedPromise;
  // Pendant l'appel prestataire : demande en cours, commande et demande pas encore remboursées.
  let midRequest = await env.models.RefundRequest.findByPk(created.data.id);
  let midOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(midRequest.status, 'processing');
  assert.equal(midOrder.status, 'paid');
  assert.equal(String(midOrder.refundedAmount), '0.00');

  release();
  const response = await pendingValidation;
  assert.equal(response.status, 200);
  assert.equal(response.data.status, 'refunded');
  midRequest = await env.models.RefundRequest.findByPk(created.data.id);
  midOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(midRequest.status, 'refunded');
  assert.equal(midOrder.status, 'refunded');
});

/* ------------------------------------------------------------------ */
/* 2 + 10. Abonnement : prorata et rétractation totale                 */
/* ------------------------------------------------------------------ */

test('rétractation abonnement avec usage : prorata par jours, remboursement partiel sans toucher l’abonnement', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { subscription, payment } = await env.createSubscription(reader.id, {
    price: '30.00',
    paidDaysAgo: 10,
    interval: 'month'
  });

  const created = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: { targetType: 'subscription_payment', subscriptionPaymentId: payment.id, reasonCode: 'withdrawal_14d' }
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.usage.periodDays, 30);
  assert.equal(created.data.usage.daysElapsed, 10);
  assert.equal(created.data.proposal.deductionAmount, '10.00');
  assert.equal(created.data.proposal.proposedAmount, '20.00');
  assert.equal(created.data.proposal.basis, 'days');

  const validated = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: {}
  });
  assert.equal(validated.status, 200);
  assert.equal(validated.data.status, 'partially_refunded');
  assert.equal(validated.data.finalAmount, '20.00');
  assert.equal(env.stripeState.refunds.length, 1);
  assert.equal(env.stripeState.refunds[0].params.payment_intent, payment.stripePaymentIntentId);
  assert.equal(env.stripeState.refunds[0].params.amount, 2000);
  assert.equal(env.stripeState.cancellations.length, 0, 'un remboursement partiel ne résilie pas l’abonnement');

  const storedPayment = await env.models.SubscriptionPayment.findByPk(payment.id);
  assert.equal(String(storedPayment.amount), '30.00', 'le prix de l’échéance est inchangé');
  assert.equal(String(storedPayment.refundedAmount), '20.00');
  const storedSub = await env.models.Subscription.findByPk(subscription.id);
  assert.equal(storedSub.status, 'active');
  assert.equal(storedSub.cancelAtPeriodEnd, false);
  assert.equal(storedSub.withdrawnAt, null);

  assert.equal(env.outbox.length, 1);
  assert.equal(env.outbox[0].variables.refundAmount, '20.00');
  assert.match(env.outbox[0].variables.refundBreakdown, /Part consommée/);
});

test('rétractation totale d’un abonnement : abonnement rétracté, accès terminé, aucun prélèvement futur', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { subscription, payment } = await env.createSubscription(reader.id, {
    price: '30.00',
    paidDaysAgo: 2,
    interval: 'month',
    stripeSubscriptionId: 'sub_withdraw_001'
  });

  const created = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: { targetType: 'subscription_payment', subscriptionPaymentId: payment.id, reasonCode: 'withdrawal_14d' }
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.proposal.proposedAmount, '28.00'); // 2 jours / 30 = 2,00 déduits

  // L'admin remet le prix total payé (sans déduction) : rétractation totale.
  const validated = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 30, adjustmentReason: 'Rétractation totale, remboursement intégral' }
  });
  assert.equal(validated.status, 200);
  assert.equal(validated.data.status, 'refunded');
  assert.equal(validated.data.finalAmount, '30.00');
  assert.deepEqual(env.stripeState.cancellations, ['sub_withdraw_001'], 'abonnement Stripe annulé immédiatement');
  assert.equal(env.stripeState.refunds.length, 1);
  assert.equal(env.stripeState.refunds[0].params.amount, 3000);
  assert.equal(env.stripeState.updates.length, 0);

  const storedSub = await env.models.Subscription.findByPk(subscription.id);
  assert.equal(storedSub.status, 'canceled');
  assert.equal(storedSub.cancelAtPeriodEnd, false);
  assert.ok(storedSub.withdrawnAt, 'abonnement marqué rétracté');
  assert.ok(new Date(storedSub.expiresAt).getTime() <= Date.now() + 1000, 'accès terminé immédiatement');
  const storedPayment = await env.models.SubscriptionPayment.findByPk(payment.id);
  assert.equal(String(storedPayment.amount), '30.00');
  assert.equal(String(storedPayment.refundedAmount), '30.00');

  const detail = await env.request('GET', `/admin/refund-requests/${created.data.id}`, { token: adminToken });
  assert.equal(detail.status, 200);
  assert.equal(detail.data.target.withdrawn, true);
  assert.equal(detail.data.effects.subscriptionWithdrawn, true);
  assert.equal(detail.data.status, 'refunded');
});

test('remboursement partiel d’une échéance : case « résilier l’abonnement » utilise le mécanisme existant', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { subscription, payment } = await env.createSubscription(reader.id, {
    price: '30.00',
    paidDaysAgo: 5,
    interval: 'month',
    stripeSubscriptionId: 'sub_cancel_002'
  });

  const created = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: { targetType: 'subscription_payment', subscriptionPaymentId: payment.id, reasonCode: 'withdrawal_14d' }
  });
  assert.equal(created.data.proposal.proposedAmount, '25.00');

  const validated = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { cancelSubscription: true }
  });
  assert.equal(validated.status, 200);
  assert.equal(validated.data.status, 'partially_refunded');
  assert.equal(env.stripeState.cancellations.length, 0);
  assert.equal(env.stripeState.updates.length, 1);
  assert.deepEqual(env.stripeState.updates[0], {
    id: 'sub_cancel_002',
    params: { cancel_at_period_end: true }
  });
  const storedSub = await env.models.Subscription.findByPk(subscription.id);
  assert.equal(storedSub.status, 'active');
  assert.equal(storedSub.cancelAtPeriodEnd, true);
  assert.equal(storedSub.withdrawnAt, null);
  assert.equal(validated.data.effects.subscriptionCanceled, true);
});

/* ------------------------------------------------------------------ */
/* 3. Achat ponctuel avec usage (téléchargements)                      */
/* ------------------------------------------------------------------ */

test('rétractation achat ponctuel avec usage : prorata par téléchargements', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { order, entitlement } = await env.createOrder(reader.id, {
    amount: '40.00',
    downloads: 1,
    downloadLimit: 2
  });

  const created = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: { targetType: 'order', orderId: order.id, reasonCode: 'withdrawal_14d' }
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.proposal.basis, 'downloads');
  assert.equal(created.data.proposal.deductionAmount, '20.00');
  assert.equal(created.data.proposal.proposedAmount, '20.00');
  assert.equal(created.data.usage.downloadsUsed, 1);
  assert.equal(created.data.usage.downloadLimit, 2);

  const validated = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: {}
  });
  assert.equal(validated.status, 200);
  assert.equal(validated.data.status, 'partially_refunded');
  const storedOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(storedOrder.status, 'partially_refunded');
  assert.equal(String(storedOrder.refundedAmount), '20.00');
  assert.equal(String(storedOrder.total), '40.00');
  const storedEntitlement = await env.models.Entitlement.findByPk(entitlement.id);
  assert.equal(storedEntitlement.revokedAt, null, 'l’accès n’est retiré que si l’admin coche l’option');
});

test('achat ponctuel : option « retirer l’accès au contenu acheté » révoque le droit existant', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { order, entitlement } = await env.createOrder(reader.id, { amount: '40.00', downloads: 0 });

  const created = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: { targetType: 'order', orderId: order.id, reasonCode: 'service_failure' }
  });
  const validated = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { revokeAccess: true }
  });
  assert.equal(validated.status, 200);
  assert.equal(validated.data.status, 'refunded');
  const storedEntitlement = await env.models.Entitlement.findByPk(entitlement.id);
  assert.ok(storedEntitlement.revokedAt, 'accès révoqué');
  assert.equal(validated.data.effects.accessRevoked, true);
});

/* ------------------------------------------------------------------ */
/* 4. Montant modifié par l’admin avec raison                          */
/* ------------------------------------------------------------------ */

test('montant modifié par l’admin : montant final, raison et ancien/nouveau conservés', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { order } = await env.createOrder(reader.id, { amount: '40.00', downloads: 1, downloadLimit: 2 });

  const created = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: { targetType: 'order', orderId: order.id, reasonCode: 'withdrawal_14d' }
  });
  assert.equal(created.data.proposal.proposedAmount, '20.00');

  const validated = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 35, adjustmentReason: 'Geste commercial après échange avec le client' }
  });
  assert.equal(validated.status, 200);
  assert.equal(validated.data.finalAmount, '35.00');
  assert.equal(validated.data.adjustmentReason, 'Geste commercial après échange avec le client');
  assert.equal(validated.data.status, 'partially_refunded');
  assert.equal(env.stripeState.refunds[0].params.amount, 3500);

  const storedOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(String(storedOrder.refundedAmount), '35.00');
  assert.equal(String(storedOrder.total), '40.00');

  const storedRequest = await env.models.RefundRequest.findByPk(created.data.id);
  assert.equal(String(storedRequest.finalAmount), '35.00');
  assert.equal(storedRequest.adjustmentReason, 'Geste commercial après échange avec le client');

  const history = await env.request('GET', `/admin/refund-requests/${created.data.id}`, { token: adminToken });
  const validatedEvent = history.data.history.find((event) => event.type === 'validated');
  assert.equal(validatedEvent.metadata.oldAmount, '20.00');
  assert.equal(validatedEvent.metadata.newAmount, '35.00');
  assert.equal(validatedEvent.metadata.adjustmentReason, 'Geste commercial après échange avec le client');
  assert.equal(validatedEvent.metadata.amountModified, true);
  assert.equal(validatedEvent.admin.id, admin.id);

  const audit = await env.models.AuditLog.findOne({ where: { action: 'REFUND_REQUEST_REFUNDED' } });
  assert.equal(audit.metadata.oldAmount, '20.00');
  assert.equal(audit.metadata.newAmount, '35.00');
  assert.equal(audit.metadata.adjustmentReason, 'Geste commercial après échange avec le client');
  assert.equal(audit.metadata.amountModified, true);
});

/* ------------------------------------------------------------------ */
/* 5. Montant négatif ou nul                                           */
/* ------------------------------------------------------------------ */

test('montant négatif refusé côté serveur, montant nul sans appel au prestataire', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { order } = await env.createOrder(reader.id, { amount: '40.00', downloads: 0 });

  const created = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: { targetType: 'order', orderId: order.id, reasonCode: 'commercial_gesture' }
  });

  const negative = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: -5 }
  });
  assert.equal(negative.status, 422);
  assert.equal(env.stripeState.refunds.length, 0);
  let storedRequest = await env.models.RefundRequest.findByPk(created.data.id);
  assert.equal(storedRequest.status, 'pending');

  const zero = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 0, adjustmentReason: 'Aucun montant à rembourser' }
  });
  assert.equal(zero.status, 200);
  assert.equal(zero.data.zeroAmount, true);
  assert.equal(zero.data.providerCalled, false);
  assert.equal(zero.data.status, 'zero_amount');
  assert.equal(zero.data.finalAmount, '0.00');
  assert.match(zero.data.message, /prestataire/i);
  assert.equal(env.stripeState.refunds.length, 0, 'aucun appel prestataire pour un montant nul');
  assert.equal(env.outbox.length, 0);

  storedRequest = await env.models.RefundRequest.findByPk(created.data.id);
  assert.equal(storedRequest.status, 'zero_amount');
  assert.equal(storedRequest.finalMinor, 0);
  assert.equal(storedRequest.effects.providerCalled, false);
  const storedOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(storedOrder.status, 'paid');
  assert.equal(String(storedOrder.refundedAmount), '0.00');

  const zeroAudit = await env.models.AuditLog.findOne({ where: { action: 'REFUND_REQUEST_VALIDATED_ZERO_AMOUNT' } });
  assert.ok(zeroAudit);
  assert.equal(zeroAudit.metadata.providerCalled, false);

  // Une demande déjà validée à zéro ne peut pas être rejouée.
  const again = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 0 }
  });
  assert.equal(again.status, 409);
  assert.equal(env.stripeState.refunds.length, 0);
});

/* ------------------------------------------------------------------ */
/* 6. Dépassement du total payé, y compris en cumul                    */
/* ------------------------------------------------------------------ */

test('dépassement du total payé bloqué côté serveur, y compris en cumulant les remboursements partiels', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { order } = await env.createOrder(reader.id, { amount: '40.00', downloads: 0 });

  // Premier remboursement partiel : 25,00.
  const first = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: { targetType: 'order', orderId: order.id, reasonCode: 'commercial_gesture' }
  });
  const firstValidated = await env.request('POST', `/admin/refund-requests/${first.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 25 }
  });
  assert.equal(firstValidated.status, 200);
  assert.equal(firstValidated.data.status, 'partially_refunded');
  assert.equal(env.stripeState.refunds.length, 1);

  // Deuxième demande : le solde restant est 15,00.
  const second = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: { targetType: 'order', orderId: order.id, reasonCode: 'withdrawal_14d' }
  });
  assert.equal(second.status, 201);
  assert.equal(second.data.proposal.remainingAmount, '15.00');
  assert.equal(second.data.proposal.proposedAmount, '15.00');
  assert.equal(second.data.proposal.cappedByRemaining, true);

  const tooHigh = await env.request('POST', `/admin/refund-requests/${second.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 15.01 }
  });
  assert.equal(tooHigh.status, 409);
  assert.equal(tooHigh.data.code, 'REFUND_AMOUNT_TOO_HIGH');
  assert.equal(env.stripeState.refunds.length, 1, 'aucun appel prestataire pour un montant trop élevé');
  let storedOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(String(storedOrder.refundedAmount), '25.00');
  assert.equal(storedOrder.status, 'partially_refunded');

  // Un montant supérieur au prix total est aussi refusé.
  const overTotal = await env.request('POST', `/admin/refund-requests/${second.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 40.01 }
  });
  assert.equal(overTotal.status, 409);
  assert.equal(env.stripeState.refunds.length, 1);

  // Le solde exact (15,00) termine le remboursement.
  const secondValidated = await env.request('POST', `/admin/refund-requests/${second.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 15 }
  });
  assert.equal(secondValidated.status, 200);
  assert.equal(secondValidated.data.status, 'refunded');
  assert.equal(env.stripeState.refunds.length, 2);
  assert.equal(env.stripeState.refunds[1].params.amount, 1500);
  storedOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(storedOrder.status, 'refunded');
  assert.equal(String(storedOrder.refundedAmount), '40.00');
  assert.equal(String(storedOrder.total), '40.00');

  // Troisième demande sur une commande entièrement remboursée : refusée.
  const third = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: { targetType: 'order', orderId: order.id, reasonCode: 'commercial_gesture' }
  });
  assert.equal(third.status, 409);
  assert.equal(third.data.code, 'ORDER_ALREADY_REFUNDED');
  assert.equal(env.stripeState.refunds.length, 2);
});

/* ------------------------------------------------------------------ */
/* 7. Double clic sans double remboursement                            */
/* ------------------------------------------------------------------ */

test('double clic sur « Valider et rembourser » : un seul appel prestataire', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { order } = await env.createOrder(reader.id, { amount: '40.00', downloads: 0 });
  const created = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: { targetType: 'order', orderId: order.id, reasonCode: 'withdrawal_14d' }
  });
  env.stripeState.refundDelayMs = 60;

  const [first, second] = await Promise.all([
    env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, { token: adminToken, body: {} }),
    env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, { token: adminToken, body: {} })
  ]);
  const statuses = [first.status, second.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 409]);
  const conflict = first.status === 409 ? first : second;
  assert.ok(['REFUND_IN_PROGRESS', 'REFUND_REQUEST_ALREADY_REFUNDED'].includes(conflict.data.code));
  assert.equal(env.stripeState.refunds.length, 1, 'un seul remboursement envoyé au prestataire');
  assert.equal(env.outbox.length, 1, 'un seul e-mail client');
  const storedOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(String(storedOrder.refundedAmount), '40.00');
  assert.equal(storedOrder.status, 'refunded');

  // Rejeu séquentiel après succès : refusé, aucun nouvel appel.
  const replay = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: {}
  });
  assert.equal(replay.status, 409);
  assert.equal(replay.data.code, 'REFUND_REQUEST_ALREADY_REFUNDED');
  assert.equal(env.stripeState.refunds.length, 1);
});

/* ------------------------------------------------------------------ */
/* 8. Échec du prestataire et relance                                  */
/* ------------------------------------------------------------------ */

test('échec du prestataire : statut échec, commande inchangée, relance avec une nouvelle clé d’idempotence', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { order } = await env.createOrder(reader.id, { amount: '40.00', downloads: 0 });
  const created = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: { targetType: 'order', orderId: order.id, reasonCode: 'service_failure' }
  });
  env.stripeState.failNextRefund = true;

  const failed = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 40 }
  });
  assert.equal(failed.status, 502);
  assert.equal(failed.data.code, 'REFUND_FAILED');
  let storedRequest = await env.models.RefundRequest.findByPk(created.data.id);
  assert.equal(storedRequest.status, 'refund_failed');
  assert.match(storedRequest.failureReason, /stripe simulated/);
  let storedOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(storedOrder.status, 'paid', 'jamais remboursé sans confirmation');
  assert.equal(String(storedOrder.refundedAmount), '0.00');
  assert.equal(env.stripeState.refunds.length, 1);
  assert.equal(env.outbox.length, 0);
  const failureAudit = await env.models.AuditLog.findOne({ where: { action: 'REFUND_REQUEST_FAILED' } });
  assert.ok(failureAudit);
  assert.equal(failureAudit.userId, admin.id);

  const detail = await env.request('GET', `/admin/refund-requests/${created.data.id}`, { token: adminToken });
  assert.equal(detail.data.status, 'refund_failed');
  assert.equal(detail.data.canRetry, true);
  assert.equal(detail.data.canValidate, true);

  // Relance : l'état réel chez Stripe est vérifié (aucun remboursement),
  // puis une nouvelle clé d'idempotence est utilisée pour ne pas rejouer
  // l'ancienne erreur mémorisée par Stripe.
  const retry = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 40 }
  });
  assert.equal(retry.status, 200);
  assert.equal(retry.data.status, 'refunded');
  assert.equal(retry.data.providerRefundAdopted, false);
  assert.equal(env.stripeState.refundLists.length, 1, 'état Stripe lu avant la relance');
  assert.equal(env.stripeState.refundLists[0].payment_intent, order.stripePaymentIntentId);
  assert.equal(env.stripeState.refunds.length, 2);
  assert.equal(env.stripeState.refunds[0].options.idempotencyKey, `aistories-refund-${created.data.id}`);
  assert.equal(env.stripeState.refunds[1].options.idempotencyKey, `aistories-refund-${created.data.id}-r2`);
  assert.notEqual(env.stripeState.refunds[0].options.idempotencyKey, env.stripeState.refunds[1].options.idempotencyKey);
  storedRequest = await env.models.RefundRequest.findByPk(created.data.id);
  assert.equal(storedRequest.status, 'refunded');
  assert.equal(storedRequest.attempts, 2);
  assert.equal(storedRequest.idempotencyKey, `aistories-refund-${created.data.id}-r2`);
  assert.equal(storedRequest.effects.providerRefundAdopted, false);
  storedOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(storedOrder.status, 'refunded');
  assert.equal(String(storedOrder.refundedAmount), '40.00');
  assert.equal(env.outbox.length, 1);
});

test('relance après échec avec un montant modifié : nouvelle clé, aucun rejeu de l’ancienne erreur', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { order } = await env.createOrder(reader.id, { amount: '40.00', downloads: 0 });
  const created = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: { targetType: 'order', orderId: order.id, reasonCode: 'commercial_gesture' }
  });
  env.stripeState.failNextRefund = true;

  const failed = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 40 }
  });
  assert.equal(failed.status, 502);
  assert.equal(env.stripeState.refunds.length, 1);
  let storedRequest = await env.models.RefundRequest.findByPk(created.data.id);
  assert.equal(storedRequest.status, 'refund_failed');

  const retry = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 25, adjustmentReason: 'Montant ajusté après vérification' }
  });
  assert.equal(retry.status, 200);
  assert.equal(retry.data.status, 'partially_refunded');
  assert.equal(retry.data.finalAmount, '25.00');
  assert.equal(env.stripeState.refunds.length, 2);
  assert.equal(env.stripeState.refunds[1].params.amount, 2500);
  assert.equal(env.stripeState.refunds[1].options.idempotencyKey, `aistories-refund-${created.data.id}-r2`);
  assert.notEqual(env.stripeState.refunds[0].options.idempotencyKey, env.stripeState.refunds[1].options.idempotencyKey);
  assert.equal(env.stripeState.providerRefunds.length, 1);
  assert.equal(env.stripeState.providerRefunds[0].amount, 2500);
  storedRequest = await env.models.RefundRequest.findByPk(created.data.id);
  assert.equal(storedRequest.status, 'partially_refunded');
  assert.equal(String(storedRequest.finalAmount), '25.00');
  assert.equal(storedRequest.attempts, 2);
  assert.equal(storedRequest.failureReason, null);
  const storedOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(storedOrder.status, 'partially_refunded');
  assert.equal(String(storedOrder.refundedAmount), '25.00');
  assert.equal(env.outbox.length, 1);
});

test('relance après un remboursement déjà créé chez Stripe : repris sans second appel ni double remboursement', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { order } = await env.createOrder(reader.id, { amount: '40.00', downloads: 0 });
  const created = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: { targetType: 'order', orderId: order.id, reasonCode: 'service_failure' }
  });
  env.stripeState.failAfterCreate = true;

  const failed = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 40 }
  });
  assert.equal(failed.status, 502);
  assert.equal(failed.data.code, 'REFUND_FAILED');
  assert.equal(env.stripeState.refunds.length, 1);
  assert.equal(env.stripeState.providerRefunds.length, 1, 'Stripe a créé le remboursement malgré l’erreur renvoyée');
  let storedRequest = await env.models.RefundRequest.findByPk(created.data.id);
  assert.equal(storedRequest.status, 'refund_failed');
  assert.equal(storedRequest.providerRefundId, null);
  let storedOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(storedOrder.status, 'paid');
  assert.equal(String(storedOrder.refundedAmount), '0.00');

  // Relance avec un autre montant : l'état réel chez Stripe prime, le
  // remboursement existant de 40,00 est repris sans nouvel appel.
  const retry = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 10 }
  });
  assert.equal(retry.status, 200);
  assert.equal(retry.data.status, 'refunded');
  assert.equal(retry.data.finalAmount, '40.00');
  assert.equal(retry.data.providerRefundId, 're_test_1');
  assert.equal(retry.data.providerRefundAdopted, true);
  assert.equal(retry.data.effects.providerRefundAdopted, true);
  assert.equal(env.stripeState.refunds.length, 1, 'aucun nouvel appel refunds.create');
  assert.equal(env.stripeState.providerRefunds.length, 1, 'un seul remboursement chez Stripe');
  assert.equal(env.stripeState.refundLists.length, 1);
  assert.equal(env.outbox.length, 1);
  storedRequest = await env.models.RefundRequest.findByPk(created.data.id);
  assert.equal(storedRequest.status, 'refunded');
  assert.equal(storedRequest.providerRefundId, 're_test_1');
  assert.equal(storedRequest.attempts, 2);
  assert.equal(String(storedRequest.finalAmount), '40.00');
  storedOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(storedOrder.status, 'refunded');
  assert.equal(String(storedOrder.refundedAmount), '40.00');
  const orderEvents = await env.models.StoreOrderEvent.findAll({ where: { orderId: order.id } });
  assert.equal(orderEvents.length, 1, 'un seul événement de remboursement');
});

test('confirmation prestataire déjà connue (écriture locale interrompue) : finalisée sans nouvel appel', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { order } = await env.createOrder(reader.id, { amount: '40.00', downloads: 0 });
  const created = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: { targetType: 'order', orderId: order.id, reasonCode: 'service_failure' }
  });
  const first = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 40 }
  });
  assert.equal(first.status, 200);
  assert.equal(env.stripeState.refunds.length, 1);

  // Simule un incident d'écriture locale après confirmation Stripe : la
  // référence prestataire est conservée, la commande n'a pas été finalisée.
  await env.models.RefundRequest.update(
    {
      status: 'refund_failed',
      providerRefundId: 're_test_1',
      failureReason: 'Provider confirmed refund re_test_1, but the local update failed. Retry to finish recording it.',
      effects: { providerCalled: true, providerConfirmed: true, provider: 'stripe', providerRefundId: 're_test_1' }
    },
    { where: { id: created.data.id } }
  );
  await env.models.StoreOrder.update(
    { status: 'paid', refundedAmount: '0.00' },
    { where: { id: order.id } }
  );
  env.outbox.length = 0;

  const retry = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 40 }
  });
  assert.equal(retry.status, 200);
  assert.equal(retry.data.status, 'refunded');
  assert.equal(retry.data.providerRefundId, 're_test_1');
  assert.equal(retry.data.providerRefundAdopted, true);
  assert.equal(env.stripeState.refunds.length, 1, 'aucun nouvel appel refunds.create');
  assert.equal(env.stripeState.refundLists.length, 0, 'référence déjà connue : pas de relecture nécessaire');
  assert.equal(env.outbox.length, 1);
  const storedRequest = await env.models.RefundRequest.findByPk(created.data.id);
  assert.equal(storedRequest.status, 'refunded');
  assert.equal(storedRequest.failureReason, null);
  const storedOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(storedOrder.status, 'refunded');
  assert.equal(String(storedOrder.refundedAmount), '40.00');
});

test('relance bloquée si l’état réel chez Stripe ne peut pas être vérifié : aucun second remboursement', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { order } = await env.createOrder(reader.id, { amount: '40.00', downloads: 0 });
  const created = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: { targetType: 'order', orderId: order.id, reasonCode: 'service_failure' }
  });
  env.stripeState.failNextRefund = true;

  const failed = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 40 }
  });
  assert.equal(failed.status, 502);
  assert.equal(env.stripeState.refunds.length, 1);

  env.stripeState.failRefundList = true;
  const blocked = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 40 }
  });
  assert.equal(blocked.status, 502);
  assert.equal(blocked.data.code, 'REFUND_FAILED');
  assert.equal(env.stripeState.refunds.length, 1, 'aucun appel refunds.create sans vérification');
  let storedRequest = await env.models.RefundRequest.findByPk(created.data.id);
  assert.equal(storedRequest.status, 'refund_failed');
  assert.match(storedRequest.failureReason, /stripe simulated list failure/);
  assert.equal(storedRequest.attempts, 1);
  const storedOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(storedOrder.status, 'paid');
  assert.equal(String(storedOrder.refundedAmount), '0.00');
  const failureEvents = await env.models.RefundRequestEvent.findAll({
    where: { refundRequestId: created.data.id, type: 'refund_failed' },
    order: [['id', 'ASC']]
  });
  assert.ok(failureEvents.some((event) => event.metadata?.providerStateUnchecked === true));

  // Une fois Stripe de nouveau joignable, la relance aboutit avec une nouvelle clé.
  env.stripeState.failRefundList = false;
  const retry = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 40 }
  });
  assert.equal(retry.status, 200);
  assert.equal(retry.data.status, 'refunded');
  assert.equal(env.stripeState.refunds.length, 2);
  assert.equal(env.stripeState.refunds[1].options.idempotencyKey, `aistories-refund-${created.data.id}-r2`);
  storedRequest = await env.models.RefundRequest.findByPk(created.data.id);
  assert.equal(storedRequest.status, 'refunded');
  assert.equal(storedRequest.attempts, 2);
});

test('relance après webhook Stripe complet arrivé avant : la demande est finalisée sans double comptage', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { order } = await env.createOrder(reader.id, { amount: '40.00', downloads: 0 });
  const created = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: { targetType: 'order', orderId: order.id, reasonCode: 'service_failure' }
  });
  env.stripeState.failAfterCreate = true;
  const failed = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 40 }
  });
  assert.equal(failed.status, 502);

  // Le webhook Stripe `charge.refunded` arrive avant la relance et marque la
  // commande remboursée (refundStoreOrder).
  const freshOrder = await env.models.StoreOrder.findByPk(order.id);
  await freshOrder.update({ status: 'refunded' });
  await env.models.StoreOrderEvent.create({
    orderId: order.id,
    type: 'payment_refunded',
    fromStatus: 'paid',
    toStatus: 'refunded',
    metadata: { refundedMinor: 4000, chargedMinor: 4000, chargeId: 'ch_test_refund' }
  });

  const detail = await env.request('GET', `/admin/refund-requests/${created.data.id}`, { token: adminToken });
  assert.equal(detail.data.status, 'refund_failed');
  assert.equal(detail.data.canRetry, true);
  assert.equal(detail.data.canValidate, true, 'la relance reste possible dans l’interface');

  const retry = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 40 }
  });
  assert.equal(retry.status, 200);
  assert.equal(retry.data.status, 'refunded');
  assert.equal(retry.data.providerRefundAdopted, true);
  assert.equal(retry.data.providerRefundId, 're_test_1');
  assert.equal(env.stripeState.refunds.length, 1, 'aucun nouvel appel refunds.create');
  assert.equal(env.outbox.length, 1);
  const storedRequest = await env.models.RefundRequest.findByPk(created.data.id);
  assert.equal(storedRequest.status, 'refunded');
  const storedOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(storedOrder.status, 'refunded');
  assert.equal(String(storedOrder.refundedAmount), '40.00');
  const orderEvents = await env.models.StoreOrderEvent.findAll({ where: { orderId: order.id } });
  assert.equal(orderEvents.length, 1, 'pas de second événement de remboursement');
  assert.equal(orderEvents[0].type, 'payment_refunded');
});

test('relance après webhook Stripe partiel arrivé avant : montant exact, un seul événement', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { order } = await env.createOrder(reader.id, { amount: '40.00', downloads: 0 });
  const created = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: { targetType: 'order', orderId: order.id, reasonCode: 'commercial_gesture' }
  });
  env.stripeState.failAfterCreate = true;
  const failed = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 10 }
  });
  assert.equal(failed.status, 502);

  const freshOrder = await env.models.StoreOrder.findByPk(order.id);
  await freshOrder.update({ status: 'partially_refunded' });
  await env.models.StoreOrderEvent.create({
    orderId: order.id,
    type: 'payment_partially_refunded',
    fromStatus: 'paid',
    toStatus: 'partially_refunded',
    metadata: { refundedMinor: 1000, chargedMinor: 4000, chargeId: 'ch_test_partial' }
  });

  const retry = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 10 }
  });
  assert.equal(retry.status, 200);
  assert.equal(retry.data.status, 'partially_refunded');
  assert.equal(retry.data.finalAmount, '10.00');
  assert.equal(retry.data.providerRefundAdopted, true);
  assert.equal(env.stripeState.refunds.length, 1, 'aucun nouvel appel refunds.create');
  const storedRequest = await env.models.RefundRequest.findByPk(created.data.id);
  assert.equal(storedRequest.status, 'partially_refunded');
  const storedOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(storedOrder.status, 'partially_refunded');
  assert.equal(String(storedOrder.refundedAmount), '10.00');
  const orderEvents = await env.models.StoreOrderEvent.findAll({ where: { orderId: order.id } });
  assert.equal(orderEvents.length, 1, 'pas de second événement de remboursement');
});

/* ------------------------------------------------------------------ */
/* Prestataire d’origine : PayPal                                      */
/* ------------------------------------------------------------------ */

test('commande payée via PayPal : remboursement envoyé à PayPal sur la capture d’origine', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { order } = await env.createOrder(reader.id, {
    amount: '25.00',
    provider: 'paypal',
    downloads: 0
  });
  const created = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: { targetType: 'order', orderId: order.id, reasonCode: 'commercial_gesture' }
  });
  const validated = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 25 }
  });
  assert.equal(validated.status, 200);
  assert.equal(validated.data.status, 'refunded');
  assert.equal(validated.data.provider, 'paypal');
  assert.equal(validated.data.providerRefundId, 'PP-REF-1');
  assert.equal(env.stripeState.refunds.length, 0);
  assert.equal(env.paypalCalls.length, 1);
  assert.equal(env.paypalCalls[0].captureId, order.paypalCaptureId);
  assert.equal(env.paypalCalls[0].amountMinor, 2500);
  assert.equal(env.paypalCalls[0].requestId, `aistories-refund-${created.data.id}`);
  assert.equal(env.paypalCalls[0].customId, `aistories-refund-${created.data.id}`);
  const storedOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(storedOrder.status, 'refunded');
  assert.equal(String(storedOrder.refundedAmount), '25.00');
});

test('PayPal : échec puis relance après vérification de la capture, avec une nouvelle clé', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { order } = await env.createOrder(reader.id, {
    amount: '25.00',
    provider: 'paypal',
    downloads: 0
  });
  const created = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: { targetType: 'order', orderId: order.id, reasonCode: 'commercial_gesture' }
  });
  env.paypalState.failNextRefund = true;

  const failed = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 25 }
  });
  assert.equal(failed.status, 502);
  assert.equal(failed.data.code, 'REFUND_FAILED');
  assert.equal(env.paypalCalls.length, 1);
  assert.equal(env.paypalState.refunds.length, 0);
  let storedRequest = await env.models.RefundRequest.findByPk(created.data.id);
  assert.equal(storedRequest.status, 'refund_failed');

  const retry = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 25 }
  });
  assert.equal(retry.status, 200);
  assert.equal(retry.data.status, 'refunded');
  assert.equal(retry.data.providerRefundAdopted, false);
  assert.ok(env.paypalState.orderReads >= 1, 'commande PayPal relue');
  assert.ok(env.paypalState.captureReads >= 1, 'capture PayPal relue');
  assert.equal(env.paypalCalls.length, 2);
  assert.equal(env.paypalCalls[0].requestId, `aistories-refund-${created.data.id}`);
  assert.equal(env.paypalCalls[1].requestId, `aistories-refund-${created.data.id}-r2`);
  assert.equal(env.paypalCalls[1].customId, `aistories-refund-${created.data.id}`);
  assert.equal(env.paypalCalls[1].amountMinor, 2500);
  assert.equal(env.paypalState.refunds.length, 1);
  storedRequest = await env.models.RefundRequest.findByPk(created.data.id);
  assert.equal(storedRequest.status, 'refunded');
  assert.equal(storedRequest.attempts, 2);
  assert.equal(storedRequest.idempotencyKey, `aistories-refund-${created.data.id}-r2`);
  const storedOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(storedOrder.status, 'refunded');
  assert.equal(String(storedOrder.refundedAmount), '25.00');
  assert.equal(env.outbox.length, 1);
});

test('PayPal : remboursement déjà créé malgré l’erreur : repris sans second remboursement', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { order } = await env.createOrder(reader.id, {
    amount: '25.00',
    provider: 'paypal',
    downloads: 0
  });
  const created = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: { targetType: 'order', orderId: order.id, reasonCode: 'commercial_gesture' }
  });
  env.paypalState.failAfterCreate = true;

  const failed = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 25 }
  });
  assert.equal(failed.status, 502);
  assert.equal(env.paypalCalls.length, 1);
  assert.equal(env.paypalState.refunds.length, 1, 'PayPal a créé le remboursement malgré l’erreur renvoyée');
  const capture = env.paypalState.captures.get(order.paypalCaptureId);
  assert.equal(capture.status, 'REFUNDED');
  let storedOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(storedOrder.status, 'paid');
  assert.equal(String(storedOrder.refundedAmount), '0.00');

  // Relance avec un montant modifié : le remboursement réel chez PayPal
  // (25,00) est repris, aucun second appel refundCapture.
  const retry = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 10 }
  });
  assert.equal(retry.status, 200);
  assert.equal(retry.data.status, 'refunded');
  assert.equal(retry.data.finalAmount, '25.00');
  assert.equal(retry.data.providerRefundId, 'PP-REF-1');
  assert.equal(retry.data.providerRefundAdopted, true);
  assert.equal(env.paypalCalls.length, 1, 'aucun second appel refundCapture');
  assert.equal(env.paypalState.refunds.length, 1, 'un seul remboursement chez PayPal');
  assert.equal(env.outbox.length, 1);
  const storedRequest = await env.models.RefundRequest.findByPk(created.data.id);
  assert.equal(storedRequest.status, 'refunded');
  assert.equal(storedRequest.providerRefundId, 'PP-REF-1');
  assert.equal(storedRequest.attempts, 2);
  assert.equal(storedRequest.effects.providerRefundAdopted, true);
  storedOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(storedOrder.status, 'refunded');
  assert.equal(String(storedOrder.refundedAmount), '25.00');
  const orderEvents = await env.models.StoreOrderEvent.findAll({ where: { orderId: order.id } });
  assert.equal(orderEvents.length, 1, 'un seul événement de remboursement');
});

test('PayPal : remboursement présent sur la capture mais non rattachable : relance refusée sans nouvel appel', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { order } = await env.createOrder(reader.id, {
    amount: '25.00',
    provider: 'paypal',
    downloads: 0
  });
  const created = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: { targetType: 'order', orderId: order.id, reasonCode: 'commercial_gesture' }
  });
  env.paypalState.failNextRefund = true;
  const failed = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 25 }
  });
  assert.equal(failed.status, 502);
  assert.equal(env.paypalCalls.length, 1);

  // La capture est déjà remboursée côté PayPal (remboursement ancien sans
  // marque de cette demande) : la relance doit s'arrêter.
  env.paypalState.captures.get(order.paypalCaptureId).status = 'PARTIALLY_REFUNDED';
  const blocked = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 25 }
  });
  assert.equal(blocked.status, 502);
  assert.equal(blocked.data.code, 'REFUND_FAILED');
  assert.equal(env.paypalCalls.length, 1, 'aucun nouvel appel refundCapture');
  assert.equal(env.paypalState.refunds.length, 0);
  const storedRequest = await env.models.RefundRequest.findByPk(created.data.id);
  assert.equal(storedRequest.status, 'refund_failed');
  assert.match(storedRequest.failureReason, /cannot be matched/);
  const storedOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(storedOrder.status, 'paid');
  assert.equal(String(storedOrder.refundedAmount), '0.00');
});

test('PayPal : webhook complet arrivé avant la relance : demande finalisée, cumul non doublé', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { order } = await env.createOrder(reader.id, {
    amount: '25.00',
    provider: 'paypal',
    downloads: 0
  });
  const created = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: { targetType: 'order', orderId: order.id, reasonCode: 'commercial_gesture' }
  });
  env.paypalState.failAfterCreate = true;
  const failed = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 25 }
  });
  assert.equal(failed.status, 502);

  // Le webhook PayPal arrive avant la relance et enregistre le remboursement.
  const { refundPaypalStoreOrder } = require('../routes/payments');
  const freshOrder = await env.models.StoreOrder.findByPk(order.id);
  const webhookResult = await refundPaypalStoreOrder(freshOrder, {
    id: 'PP-REF-1',
    amount: { value: '25.00', currency_code: 'EUR' }
  }, undefined);
  assert.equal(webhookResult.updated, true);
  let storedOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(storedOrder.status, 'refunded');
  assert.equal(String(storedOrder.refundedAmount), '25.00');
  assert.equal(storedOrder.paypalRefundId, 'PP-REF-1');

  const detail = await env.request('GET', `/admin/refund-requests/${created.data.id}`, { token: adminToken });
  assert.equal(detail.data.canRetry, true);
  assert.equal(detail.data.canValidate, true, 'la relance reste possible dans l’interface');

  const retry = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 25 }
  });
  assert.equal(retry.status, 200);
  assert.equal(retry.data.status, 'refunded');
  assert.equal(retry.data.providerRefundAdopted, true);
  assert.equal(retry.data.finalAmount, '25.00');
  assert.equal(env.paypalCalls.length, 1, 'aucun second appel refundCapture');
  assert.equal(env.outbox.length, 1);
  const storedRequest = await env.models.RefundRequest.findByPk(created.data.id);
  assert.equal(storedRequest.status, 'refunded');
  storedOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(storedOrder.status, 'refunded');
  assert.equal(String(storedOrder.refundedAmount), '25.00', 'le remboursement n’est pas compté deux fois');
  const orderEvents = await env.models.StoreOrderEvent.findAll({ where: { orderId: order.id } });
  assert.equal(orderEvents.length, 1, 'pas de second événement de remboursement');
});

test('PayPal : webhook partiel arrivé avant la relance : cumul exact, pas de double comptage', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { order } = await env.createOrder(reader.id, {
    amount: '40.00',
    provider: 'paypal',
    downloads: 0
  });
  const created = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: { targetType: 'order', orderId: order.id, reasonCode: 'commercial_gesture' }
  });
  env.paypalState.failAfterCreate = true;
  const failed = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 10 }
  });
  assert.equal(failed.status, 502);

  const { refundPaypalStoreOrder } = require('../routes/payments');
  const freshOrder = await env.models.StoreOrder.findByPk(order.id);
  const webhookResult = await refundPaypalStoreOrder(freshOrder, {
    id: 'PP-REF-1',
    amount: { value: '10.00', currency_code: 'EUR' }
  }, undefined);
  assert.equal(webhookResult.updated, true);
  let storedOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(storedOrder.status, 'partially_refunded');
  assert.equal(String(storedOrder.refundedAmount), '10.00');
  assert.equal(storedOrder.paypalRefundId, 'PP-REF-1');

  const retry = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 10 }
  });
  assert.equal(retry.status, 200);
  assert.equal(retry.data.status, 'partially_refunded');
  assert.equal(retry.data.finalAmount, '10.00');
  assert.equal(retry.data.providerRefundAdopted, true);
  assert.equal(env.paypalCalls.length, 1, 'aucun second appel refundCapture');
  assert.equal(env.outbox.length, 1);
  const storedRequest = await env.models.RefundRequest.findByPk(created.data.id);
  assert.equal(storedRequest.status, 'partially_refunded');
  storedOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(storedOrder.status, 'partially_refunded');
  assert.equal(String(storedOrder.refundedAmount), '10.00', 'le remboursement n’est pas compté deux fois');
  const orderEvents = await env.models.StoreOrderEvent.findAll({ where: { orderId: order.id } });
  assert.equal(orderEvents.length, 1, 'pas de second événement de remboursement');
});

/* ------------------------------------------------------------------ */
/* 11. Seul un admin authentifié et autorisé peut valider              */
/* ------------------------------------------------------------------ */

test('seul un administrateur authentifié et autorisé peut valider un remboursement', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const editor = await env.createUser('EDITOR');
  const admin = await env.createAdmin();
  const readerToken = env.tokenFor(reader);
  const editorToken = env.tokenFor(editor);
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { order } = await env.createOrder(reader.id, { amount: '40.00', downloads: 0 });
  const created = await env.request('POST', '/me/refund-requests', {
    token: readerToken,
    body: { orderId: order.id, reasonCode: 'withdrawal_14d' }
  });
  assert.equal(created.status, 201);

  const anonymous = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, { body: {} });
  assert.equal(anonymous.status, 401);
  const asReader = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: readerToken,
    body: {}
  });
  assert.equal(asReader.status, 403);
  const asEditor = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: editorToken,
    body: {}
  });
  assert.equal(asEditor.status, 403);
  const readerReject = await env.request('POST', `/admin/refund-requests/${created.data.id}/reject`, {
    token: readerToken,
    body: { reason: 'tentative' }
  });
  assert.equal(readerReject.status, 403);

  // Rien n'a bougé côté base ni prestataire.
  assert.equal(env.stripeState.refunds.length, 0);
  const storedRequest = await env.models.RefundRequest.findByPk(created.data.id);
  assert.equal(storedRequest.status, 'pending');
  const storedOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(storedOrder.status, 'paid');
  assert.equal(String(storedOrder.refundedAmount), '0.00');

  // Un lecteur ne voit ni ne crée de demande pour la commande d'un autre.
  const otherReader = await env.createReader();
  const otherToken = env.tokenFor(otherReader);
  const foreign = await env.request('POST', '/me/refund-requests', {
    token: otherToken,
    body: { orderId: order.id, reasonCode: 'withdrawal_14d' }
  });
  assert.equal(foreign.status, 403);
  const list = await env.request('GET', '/me/refund-requests', { token: otherToken });
  assert.equal(list.status, 200);
  assert.equal(list.data.items.length, 0);
});

/* ------------------------------------------------------------------ */
/* 12 + 13. Commande jamais supprimée, prix total identique partout    */
/* ------------------------------------------------------------------ */

test('commande jamais supprimée et prix total identique partout après remboursement', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { order, item } = await env.createOrder(reader.id, { amount: '40.00', downloads: 0 });
  const created = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: { targetType: 'order', orderId: order.id, reasonCode: 'commercial_gesture' }
  });
  await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 20 }
  });

  const storedOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.ok(storedOrder);
  assert.equal(String(storedOrder.total), '40.00');
  assert.equal(String(storedOrder.paidAmount), '40.00');
  assert.equal(storedOrder.totalMinor, 4000);
  assert.equal(String(storedOrder.subtotal), '40.00');
  assert.equal(String(storedOrder.discountAmount), '0.00');
  assert.equal(String(storedOrder.shippingAmount), '0.00');
  const storedItem = await env.models.StoreOrderItem.findByPk(item.id);
  assert.equal(String(storedItem.unitPrice), '40.00');
  assert.equal(storedItem.lineTotalMinor, 4000);
  const storedRequest = await env.models.RefundRequest.findByPk(created.data.id);
  assert.equal(String(storedRequest.paidAmount), '40.00');
  assert.equal(storedRequest.orderId, order.id);
  assert.equal(await env.models.StoreOrder.count({ where: { id: order.id } }), 1);
  const detail = await env.request('GET', `/admin/refund-requests/${created.data.id}`, { token: adminToken });
  assert.equal(detail.data.paidAmount, '40.00');
  assert.equal(detail.data.target.paidAmount, '40.00');
  assert.equal(detail.data.target.total, undefined, 'pas de champ TVA ni de ventilation ajoutée');
});

/* ------------------------------------------------------------------ */
/* A. Motifs modifiables par l’admin (non codés en dur)                */
/* ------------------------------------------------------------------ */

test('motifs modifiables par l’admin : édition, fenêtre légale, activation, création', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const readerToken = env.tokenFor(reader);
  const adminToken = env.tokenFor(admin);
  const reasons = await env.seedReasons(adminToken);
  const withdrawal = reasons.find((reason) => reason.code === 'withdrawal_14d');
  assert.ok(withdrawal);
  assert.equal(withdrawal.legalWindowDays, 14);
  assert.equal(withdrawal.isActive, true);

  // L'admin réduit la fenêtre de rétractation à 7 jours : plus codé en dur.
  const updated = await env.request('PATCH', `/admin/refund-reasons/${withdrawal.id}`, {
    token: adminToken,
    body: {
      translations: { ar: 'عدول 7 أيام', en: '7-day withdrawal', fr: 'Rétractation 7 jours' },
      legalWindowDays: 7,
      prorationBasis: 'days'
    }
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.data.reason.legalWindowDays, 7);
  assert.equal(updated.data.reason.translations.fr, 'Rétractation 7 jours');
  const stored = await env.models.RefundReason.findByPk(withdrawal.id);
  assert.equal(stored.legalWindowDays, 7);
  assert.equal(stored.prorationBasis, 'days');

  // Commande payée il y a 10 jours : hors fenêtre -> refus pour un lecteur.
  const { order } = await env.createOrder(reader.id, { amount: '40.00', paidDaysAgo: 10, downloads: 0 });
  const outside = await env.request('POST', '/me/refund-requests', {
    token: readerToken,
    body: { orderId: order.id, reasonCode: 'withdrawal_14d' }
  });
  assert.equal(outside.status, 409);
  assert.equal(outside.data.code, 'OUTSIDE_WITHDRAWAL_WINDOW');

  // Création d'un nouveau motif par l'admin.
  const custom = await env.request('POST', '/admin/refund-reasons', {
    token: adminToken,
    body: {
      code: 'goodwill_half',
      category: 'commercial_gesture',
      translations: { ar: 'بادرة تجارية', en: 'Goodwill gesture', fr: 'Geste commercial personnalisé' },
      prorationBasis: 'days',
      legalWindowDays: null,
      sortOrder: 9
    }
  });
  assert.equal(custom.status, 201);
  assert.equal(custom.data.reason.code, 'goodwill_half');
  const duplicate = await env.request('POST', '/admin/refund-reasons', {
    token: adminToken,
    body: {
      code: 'goodwill_half',
      category: 'commercial_gesture',
      translations: { ar: 'x', en: 'x', fr: 'x' },
      prorationBasis: 'none'
    }
  });
  assert.equal(duplicate.status, 409);

  // Désactivation : le motif n'est plus sélectionnable pour une nouvelle demande.
  const deactivated = await env.request('PATCH', `/admin/refund-reasons/${custom.data.reason.id}`, {
    token: adminToken,
    body: { isActive: false }
  });
  assert.equal(deactivated.status, 200);
  assert.equal(deactivated.data.reason.isActive, false);
  const inactive = await env.request('POST', '/me/refund-requests', {
    token: readerToken,
    body: { orderId: order.id, reasonCode: 'goodwill_half' }
  });
  assert.equal(inactive.status, 409);
  assert.equal(inactive.data.code, 'REFUND_REASON_INACTIVE');

  const auditActions = (await env.models.AuditLog.findAll()).map((row) => row.action);
  assert.ok(auditActions.includes('REFUND_REASON_CREATED'));
  assert.ok(auditActions.includes('REFUND_REASON_UPDATED'));
});

/* ------------------------------------------------------------------ */
/* Sécurité : validation stricte, champs inconnus rejetés, audit       */
/* ------------------------------------------------------------------ */

test('validation stricte : champs inconnus rejetés, montants recalculés serveur', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { order } = await env.createOrder(reader.id, { amount: '40.00', downloads: 0 });

  const tamperedCreate = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: {
      targetType: 'order',
      orderId: order.id,
      reasonCode: 'commercial_gesture',
      proposedAmount: '999.00',
      status: 'refunded'
    }
  });
  assert.equal(tamperedCreate.status, 422);

  const created = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: { targetType: 'order', orderId: order.id, reasonCode: 'withdrawal_14d' }
  });
  assert.equal(created.status, 201);

  const tamperedValidate = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 10, paidAmount: 9999, proposedMinor: 999999 }
  });
  assert.equal(tamperedValidate.status, 422);
  assert.equal(env.stripeState.refunds.length, 0);

  const negativeString = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: '10' }
  });
  assert.equal(negativeString.status, 422);

  // Un montant nul reste possible et ne touche pas au prestataire ; l'audit garde l'admin et l'IP.
  const zero = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 0 }
  });
  assert.equal(zero.status, 200);
  const audits = await env.models.AuditLog.findAll({ order: [['id', 'ASC']] });
  assert.ok(audits.every((row) => row.ipAddress));
  assert.ok(audits.some((row) => row.action === 'REFUND_REQUEST_CREATED' && row.userId === admin.id));
});

/* ------------------------------------------------------------------ */
/* Consentement d’accès immédiat, facture Stripe, webhook PayPal      */
/* ------------------------------------------------------------------ */

test('achat ponctuel sans consentement d’accès immédiat : remboursement total malgré téléchargement', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { order } = await env.createOrder(reader.id, {
    amount: '40.00',
    digitalConsent: false,
    downloads: 1,
    downloadLimit: 2
  });
  const created = await env.request('POST', '/me/refund-requests', {
    token: env.tokenFor(reader),
    body: { orderId: order.id, reasonCode: 'withdrawal_14d' }
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.usage.immediateAccessConsent, false);
  assert.equal(created.data.proposal.deductionAmount, '0.00');
  assert.equal(created.data.proposal.proposedAmount, '40.00');
  const deductionLine = created.data.proposal.lines.find((line) => line.code === 'usage_deduction');
  assert.equal(deductionLine.detailCode, 'no_immediate_consent');
});

test('échéance historique sans payment_intent : référence retrouvée via la facture Stripe', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { payment } = await env.createSubscription(reader.id, {
    price: '30.00',
    paidDaysAgo: 1,
    paymentIntentId: null
  });
  env.stripeState.invoicePaymentIntent = 'pi_resolved_from_invoice';
  const created = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: { targetType: 'subscription_payment', subscriptionPaymentId: payment.id, reasonCode: 'service_failure' }
  });
  assert.equal(created.status, 201);
  const validated = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 30 }
  });
  assert.equal(validated.status, 200);
  assert.equal(validated.data.status, 'refunded');
  assert.equal(env.stripeState.refunds.length, 1);
  assert.equal(env.stripeState.refunds[0].params.payment_intent, 'pi_resolved_from_invoice');
  const storedPayment = await env.models.SubscriptionPayment.findByPk(payment.id);
  assert.equal(storedPayment.stripePaymentIntentId, 'pi_resolved_from_invoice');
});

test('webhook PayPal postérieur à un remboursement partiel : cumul non compté deux fois', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { order } = await env.createOrder(reader.id, {
    amount: '40.00',
    provider: 'paypal',
    downloads: 0
  });
  const created = await env.request('POST', '/admin/refund-requests', {
    token: adminToken,
    body: { targetType: 'order', orderId: order.id, reasonCode: 'commercial_gesture' }
  });
  const validated = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: { finalAmount: 10 }
  });
  assert.equal(validated.status, 200);
  assert.equal(validated.data.status, 'partially_refunded');
  assert.equal(env.paypalCalls.length, 1);

  const { refundPaypalStoreOrder } = require('../routes/payments');
  const freshOrder = await env.models.StoreOrder.findByPk(order.id);
  const result = await refundPaypalStoreOrder(freshOrder, {
    id: validated.data.providerRefundId,
    amount: { value: '10.00', currency_code: 'EUR' }
  }, undefined);
  assert.equal(result.alreadyRecorded, true);
  assert.equal(result.updated, false);

  const storedOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(String(storedOrder.refundedAmount), '10.00', 'le webhook n’ajoute pas une seconde fois le remboursement');
  assert.equal(storedOrder.status, 'partially_refunded');
  const orderEvents = await env.models.StoreOrderEvent.findAll({ where: { orderId: order.id } });
  assert.equal(orderEvents.length, 1, 'aucun événement de remboursement dupliqué');

  // Sans paypalRefundId sur la commande, la garde retrouve la demande par sa référence.
  await storedOrder.update({ paypalRefundId: null });
  const fallbackOrder = await env.models.StoreOrder.findByPk(order.id);
  const fallbackResult = await refundPaypalStoreOrder(fallbackOrder, {
    id: validated.data.providerRefundId,
    amount: { value: '10.00', currency_code: 'EUR' }
  }, undefined);
  assert.equal(fallbackResult.alreadyRecorded, true);
  assert.equal(fallbackResult.updated, false);

  // Confirmation prestataire dont l'écriture locale a échoué (refund_failed) :
  // la référence conservée sur la demande suffit à ne pas recompter.
  await env.models.RefundRequest.update(
    { status: 'refund_failed', providerRefundId: validated.data.providerRefundId },
    { where: { id: created.data.id } }
  );
  const failedOrder = await env.models.StoreOrder.findByPk(order.id);
  const failedResult = await refundPaypalStoreOrder(failedOrder, {
    id: validated.data.providerRefundId,
    amount: { value: '10.00', currency_code: 'EUR' }
  }, undefined);
  assert.equal(failedResult.alreadyRecorded, true);
  assert.equal(failedResult.updated, false);
  const storedAfterFallback = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(String(storedAfterFallback.refundedAmount), '10.00');
  const eventsAfterFallback = await env.models.StoreOrderEvent.findAll({ where: { orderId: order.id } });
  assert.equal(eventsAfterFallback.length, 1);
});

/* ------------------------------------------------------------------ */
/* Rejet par l’admin                                                   */
/* ------------------------------------------------------------------ */

test('refus d’une demande par l’admin : statut refusé, aucun appel prestataire', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader();
  const admin = await env.createAdmin();
  const readerToken = env.tokenFor(reader);
  const adminToken = env.tokenFor(admin);
  await env.seedReasons(adminToken);
  const { order } = await env.createOrder(reader.id, { amount: '40.00', downloads: 0 });
  const created = await env.request('POST', '/me/refund-requests', {
    token: readerToken,
    body: { orderId: order.id, reasonCode: 'withdrawal_14d' }
  });
  const rejected = await env.request('POST', `/admin/refund-requests/${created.data.id}/reject`, {
    token: adminToken,
    body: { reason: 'Demande hors délai contractuel' }
  });
  assert.equal(rejected.status, 200);
  assert.equal(rejected.data.status, 'rejected');
  assert.equal(rejected.data.effects.rejectionReason, 'Demande hors délai contractuel');
  assert.equal(env.stripeState.refunds.length, 0);
  const storedOrder = await env.models.StoreOrder.findByPk(order.id);
  assert.equal(storedOrder.status, 'paid');
  const validateAfter = await env.request('POST', `/admin/refund-requests/${created.data.id}/validate`, {
    token: adminToken,
    body: {}
  });
  assert.equal(validateAfter.status, 409);
  assert.ok(await env.models.AuditLog.findOne({ where: { action: 'REFUND_REQUEST_REJECTED' } }));
});
