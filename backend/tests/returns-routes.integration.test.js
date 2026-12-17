'use strict';

const fetch = require('./support/localFetch');

/**
 * Intégration HTTP des retours (routes/returns.js, 25 routes).
 *
 * Chaque test vérifie DEUX choses : la réponse HTTP complète (statut, corps,
 * en-têtes) ET l'état réellement écrit en base (demande, lignes, remboursement,
 * événements, audit, commande, client) ou son absence quand l'action est
 * refusée.
 *
 * Isolation :
 * - base MySQL JETABLE et dédiée, dont le nom est unique et se termine par
 *   `_test` ; elle est créée pour ce fichier puis supprimée à la fin ;
 * - aucune connexion à la base du projet, aucun accès réseau prestataire :
 *   Stripe et les e-mails de retour sont simulés (aucun remboursement réel,
 *   aucun e-mail réel) ;
 * - tables vidées avant chaque test : les tests sont indépendants de l'ordre.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const express = require('express');
const mysql = require('mysql2/promise');

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const JWT_SECRET = 'returns-suite-jwt-secret-0123456789abcdef0123456789abcdef';
const DAY_MS = 24 * 60 * 60 * 1000;
const PASSWORD_HASH = 'mot-de-passe-simule-non-verifie';

const TABLES = [
  'audit_logs',
  'books',
  'mystery_box_purchases',
  'mystery_boxes',
  'promo_code_redemptions',
  'return_events',
  'return_items',
  'return_policy_settings',
  'return_refunds',
  'return_requests',
  'store_order_items',
  'store_orders',
  'users'
];

function fromMinor(minor) {
  return (Math.round(Number(minor) || 0) / 100).toFixed(2);
}

function toMinor(value) {
  return Math.round(Number(value) * 100);
}

function daysAgo(days) {
  return new Date(Date.now() - days * DAY_MS);
}

function daysFromNow(date) {
  return Math.round((new Date(date).getTime() - Date.now()) / DAY_MS);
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

  const databaseName = `aistories_returns_${Date.now()}_${process.pid}_test`;
  const admin = await mysql.createConnection(connectionOptions());
  try {
    await admin.query(
      `CREATE DATABASE \`${databaseName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
  } finally {
    await admin.end();
  }

  // Fixé AVANT de charger les modèles : config/database.js résout la base à
  // l'ouverture du module.
  process.env.MYSQL_DATABASE = databaseName;
  process.env.MYSQL_TEST_GUARD = '1';
  process.env.JWT_SECRET_KEY = JWT_SECRET;
  process.env.CLIENT_APP_URL = 'http://localhost:8080';

  // Stripe simulé : aucun remboursement réel. Le service destructure
  // createStripeClient au chargement, donc le remplacement précède le require
  // du routeur.
  const stripe = require('../utils/stripe');
  const refundCalls = [];
  stripe.createStripeClient = () => ({
    refunds: {
      create: async (params, options) => {
        refundCalls.push({ params, options });
        return { id: `re_test_${refundCalls.length}`, status: 'succeeded' };
      }
    }
  });

  // E-mails de retour simulés : aucun SMTP, le contenu est capté.
  const returnsEmails = require('../utils/returns/emails');
  const outbox = [];
  returnsEmails.notifyReturn = async (options) => {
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
      models.StoreOrder,
      models.StoreOrderItem,
      models.MysteryBox,
      models.MysteryBoxPurchase,
      models.PromoCodeRedemption,
      models.ReturnPolicySettings,
      models.ReturnRequest,
      models.ReturnItem,
      models.ReturnRefund,
      models.ReturnEvent,
      models.AuditLog
    ]) {
      await model.sync({ force: true });
    }
  } finally {
    await sequelize.query('SET FOREIGN_KEY_CHECKS = 1');
  }

  // Garde-fou : la base ne contient QUE ces treize tables.
  const tables = (await sequelize.getQueryInterface().showAllTables())
    .map((name) => String(name).toLowerCase())
    .sort();
  assert.deepEqual(tables, TABLES);

  const { createSessionToken } = require('../utils/sessionToken');
  const { apiErrorResponse, requestLanguage } = require('../utils/apiErrors');
  const router = require('../routes/returns');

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
      // JSON parsé pour les routes API, texte brut pour l'export CSV.
      data: text && /json/.test(contentType) ? JSON.parse(text) : text,
      text,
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
    outbox.length = 0;
    refundCalls.length = 0;
  }

  async function createUser(role = 'READER', overrides = {}) {
    return models.User.create({
      firstName: 'Test',
      lastName: role,
      email: `retour-${crypto.randomUUID()}@exemple.test`,
      passwordHash: PASSWORD_HASH,
      role,
      status: 'ACTIVE',
      language: 'fr',
      emailVerifiedAt: new Date(),
      ...overrides
    });
  }

  async function createBook(format = 'print', overrides = {}) {
    return models.Book.create({
      title: overrides.title || `Livre ${crypto.randomUUID().slice(0, 6)}`,
      slug: `livre-${crypto.randomUUID().slice(0, 10)}`,
      format,
      price: overrides.price || '20.00',
      currency: 'EUR',
      isReturnable: true,
      isPublished: true,
      status: 'published',
      ...overrides
    });
  }

  /**
   * Order paid through Stripe with physical books. The delivery fee is stored
   * as a snapshot on each line, exactly like the checkout code does.
   */
  async function createOrder(userId, lines, { deliveredDaysAgo = 5, status = 'paid', shippingFee = 0, discount = 0 } = {}) {
    const subtotalMinor = lines.reduce((sum, line) => sum + toMinor(line.unitPrice) * line.quantity, 0);
    const shippingMinor = toMinor(shippingFee);
    const discountMinor = toMinor(discount);
    const totalMinor = subtotalMinor - discountMinor + shippingMinor;
    const order = await models.StoreOrder.create({
      userId,
      orderNumber: `CMD-${crypto.randomUUID().slice(0, 8)}`,
      status,
      currency: 'EUR',
      subtotal: fromMinor(subtotalMinor),
      discountAmount: fromMinor(discountMinor),
      shippingAmount: fromMinor(shippingMinor),
      total: fromMinor(totalMinor),
      paidAmount: fromMinor(totalMinor),
      stripePaymentIntentId: `pi_test_${crypto.randomUUID()}`,
      shippedAt: deliveredDaysAgo === null ? null : daysAgo(deliveredDaysAgo + 2),
      deliveredAt: deliveredDaysAgo === null ? null : daysAgo(deliveredDaysAgo)
    });
    const items = [];
    for (const line of lines) {
      items.push(await models.StoreOrderItem.create({
        orderId: order.id,
        bookId: line.book.id,
        quantity: line.quantity,
        unitPrice: fromMinor(toMinor(line.unitPrice)),
        titleSnapshot: line.book.title,
        formatSnapshot: 'print',
        definedShippingFee: shippingFee ? fromMinor(shippingMinor) : null,
        shippingFeeCharged: shippingFee ? fromMinor(shippingMinor) : null
      }));
    }
    return { order, items };
  }

  async function createBoxPurchase(userId, { returnPolicy = 'standard', deliveredDaysAgo = 5 } = {}) {
    const box = await models.MysteryBox.create({
      slug: `box-${crypto.randomUUID().slice(0, 10)}`,
      title: 'Coffret mystère',
      returnPolicy,
      currency: 'EUR'
    });
    const purchase = await models.MysteryBoxPurchase.create({
      boxId: box.id,
      userId,
      status: 'paid',
      amountItems: '10.00',
      amountShipping: '0.00',
      amountTotal: '10.00',
      currency: 'EUR',
      returnPolicySnapshot: returnPolicy,
      stripePaymentIntentId: `pi_box_${crypto.randomUUID()}`,
      deliveredAt: daysAgo(deliveredDaysAgo),
      boxSnapshot: {
        items: [{
          itemId: 7001,
          type: 'printed_book',
          isPhysical: true,
          displayName: 'Roman imprimé',
          quantity: 1,
          estimatedValue: '10.00',
          imageUrl: null
        }]
      }
    });
    return { box, purchase };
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
    refundCalls,
    request,
    truncate,
    createReader: (overrides) => createUser('READER', overrides),
    createAdmin: (overrides) => createUser('ADMIN', overrides),
    tokenFor: (user) => createSessionToken(user),
    createBook,
    createOrder,
    createBoxPurchase,
    close,
    databaseName
  };
}

const ready = boot();
test.after(async () => (await ready).close());

/** Reader + admin tokens and a paid order with two 20 € printed books. */
async function fixtures(env) {
  const reader = await env.createReader({ email: 'lectrice@exemple.test' });
  const admin = await env.createAdmin({ email: 'admin@exemple.test' });
  const bookA = await env.createBook('print', { title: 'Livre A', price: '20.00' });
  const bookB = await env.createBook('print', { title: 'Livre B', price: '20.00' });
  const { order, items } = await env.createOrder(reader.id, [
    { book: bookA, quantity: 1, unitPrice: 20 },
    { book: bookB, quantity: 1, unitPrice: 20 }
  ]);
  return {
    reader,
    admin,
    readerToken: env.tokenFor(reader),
    adminToken: env.tokenFor(admin),
    bookA,
    bookB,
    order,
    items
  };
}

/** Creates a requested return through the public API and returns its id. */
async function requestedReturn(env, context, overrides = {}) {
  const created = await env.request('POST', '/me/returns', {
    token: context.readerToken,
    body: {
      orderId: context.order.id,
      reason: 'no_longer_needed',
      items: context.items.map((item) => ({ orderItemId: item.id, quantity: 1 })),
      ...overrides
    }
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  return created.data;
}

/* ------------------------------------------------------------------ */
/* Politique publique, motifs, gardes                                   */
/* ------------------------------------------------------------------ */

test('la politique publique expose les réglages par défaut et les motifs traduits', async () => {
  const env = await ready;
  await env.truncate();

  const policy = await env.request('GET', '/returns/policy?lang=fr');
  assert.equal(policy.status, 200);
  assert.equal(policy.data.returnsEnabled, true);
  assert.equal(policy.data.defaultReturnWindowDays, 30);
  assert.equal(policy.data.legalWithdrawalDays, 14);
  assert.equal(policy.data.deliveryDeductionMode, 'defined_fee');
  assert.equal(policy.data.returnShippingPayer, 'customer');
  assert.equal(policy.data.reasons.length, 8);
  assert.deepEqual(
    policy.data.reasons.find((reason) => reason.code === 'damaged'),
    {
      code: 'damaged',
      isSellerFault: true,
      requiresDetails: true,
      requiresPhotos: true,
      label: 'Le livre est arrivé endommagé'
    }
  );
  assert.equal(policy.headers.get('cache-control'), 'public, max-age=300');
  assert.equal(
    policy.data.instructions,
    'Expédiez le colis avec un suivi, à vos frais, puis saisissez le numéro de suivi dans votre espace client.'
  );

  // La lecture a créé LA ligne unique de réglages, sans doublon.
  const rows = await env.models.ReturnPolicySettings.findAll();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 1);
  assert.equal(rows[0].returnsEnabled, true);

  const reader = await env.createReader({ email: 'motifs@exemple.test' });
  const reasons = await env.request('GET', '/me/returns/reasons?lang=en', {
    token: env.tokenFor(reader)
  });
  assert.equal(reasons.status, 200);
  assert.equal(reasons.headers.get('cache-control'), 'private, no-store');
  assert.equal(reasons.data.reasons.length, 8);
  assert.equal(
    reasons.data.reasons.find((reason) => reason.code === 'wrong_item').label,
    'I received the wrong book'
  );
});

test('les routes lecteur et admin exigent le jeton et le bon rôle', async () => {
  const env = await ready;
  await env.truncate();
  const context = await fixtures(env);

  const anonymous = await env.request('GET', '/me/returns');
  assert.equal(anonymous.status, 401);
  assert.deepEqual(anonymous.data, { message: 'Authentification requise.' });

  const adminOnReaderRoute = await env.request('GET', '/me/returns', { token: context.adminToken });
  assert.equal(adminOnReaderRoute.status, 403);
  assert.deepEqual(adminOnReaderRoute.data, { message: 'Cette session est réservée au sous-domaine administrateur.' });

  const readerOnAdminRoute = await env.request('GET', '/admin/returns', { token: context.readerToken });
  assert.equal(readerOnAdminRoute.status, 403);
  assert.deepEqual(readerOnAdminRoute.data, { message: 'Une session administrateur valide est requise.' });
});

/* ------------------------------------------------------------------ */
/* Éligibilité et devis                                                 */
/* ------------------------------------------------------------------ */

test('l’éligibilité expose fenêtre, quantités et motifs de refus', async () => {
  const env = await ready;
  await env.truncate();
  const context = await fixtures(env);

  const eligibility = await env.request('GET', `/me/orders/${context.order.id}/returns/eligibility`, {
    token: context.readerToken
  });
  assert.equal(eligibility.status, 200);
  assert.equal(eligibility.data.orderId, context.order.id);
  assert.equal(eligibility.data.orderStatus, 'paid');
  assert.equal(eligibility.data.items.length, 2);
  assert.equal(eligibility.data.items[0].orderItemId, context.items[0].id);
  assert.equal(eligibility.data.items[0].title, 'Livre A');
  assert.equal(eligibility.data.items[0].quantity, 1);
  assert.equal(eligibility.data.items[0].availableQuantity, 1);
  assert.equal(eligibility.data.items[0].eligible, true);
  assert.deepEqual(eligibility.data.items[0].reasons, []);
  assert.equal(eligibility.data.items[0].windowDays, 30);
  assert.equal(eligibility.data.items[0].daysLeft, 25);
  assert.equal(eligibility.data.totals.amountPaid, '40.00');
  assert.equal(eligibility.data.totals.itemCount, 2);

  const unpaid = await env.createOrder(context.reader.id, [
    { book: context.bookA, quantity: 1, unitPrice: 20 }
  ], { status: 'pending_payment' });
  const unpaidQuote = await env.request('GET', `/me/orders/${unpaid.order.id}/returns/eligibility`, {
    token: context.readerToken
  });
  assert.equal(unpaidQuote.status, 200);
  assert.equal(unpaidQuote.data.items[0].eligible, false);
  assert.ok(unpaidQuote.data.items[0].reasons.includes('order_not_paid'));

  const foreign = await env.createReader({ email: 'autre@exemple.test' });
  const forbidden = await env.request('GET', `/me/orders/${context.order.id}/returns/eligibility`, {
    token: env.tokenFor(foreign)
  });
  assert.equal(forbidden.status, 404);
  assert.deepEqual(forbidden.data, { message: 'Order not found.' });
});

test('le devis chiffre la sélection, la fenêtre légale et la déduction de livraison', async () => {
  const env = await ready;
  await env.truncate();
  const context = await fixtures(env);

  const partial = await env.request('POST', '/me/returns/quote', {
    token: context.readerToken,
    body: {
      orderId: context.order.id,
      items: [{ orderItemId: context.items[0].id, quantity: 1 }]
    }
  });
  assert.equal(partial.status, 200);
  assert.equal(partial.data.orderId, context.order.id);
  assert.equal(partial.data.currency, 'EUR');
  assert.equal(partial.data.items[0].quantity, 1);
  assert.equal(partial.data.items[0].unitPrice, '20.00');
  assert.equal(partial.data.items[0].refund.amount, '20.00');
  assert.equal(partial.data.items[0].refund.legalPeriodApplied, true);
  assert.equal(partial.data.items[0].refund.deduction, '0.00');
  assert.equal(partial.data.items[1].quantity, 0);
  assert.equal(partial.data.items[1].refund, null);
  assert.equal(partial.data.totals.refundAmount, '20.00');
  assert.equal(partial.data.totals.amountPaid, '40.00');
  assert.equal(partial.data.totals.itemCount, 1);

  const full = await env.request('POST', '/me/returns/quote', {
    token: context.readerToken,
    body: { orderId: context.order.id }
  });
  assert.equal(full.status, 200);
  assert.equal(full.data.totals.refundAmount, '40.00');
  assert.equal(full.data.totals.itemCount, 2);

  // Même commande livrée il y a 20 jours : hors période légale (14 jours), la
  // livraison est déduite ; le devis reste possible dans la fenêtre de 30 jours.
  const shipped = await env.createBook('print', { title: 'Livre avec frais', price: '20.00' });
  const late = await env.createOrder(context.reader.id, [
    { book: shipped, quantity: 1, unitPrice: 20 }
  ], { deliveredDaysAgo: 20, shippingFee: 5 });
  const lateQuote = await env.request('POST', '/me/returns/quote', {
    token: context.readerToken,
    body: { orderId: late.order.id }
  });
  assert.equal(lateQuote.status, 200);
  assert.equal(lateQuote.data.daysSinceDelivery, 20);
  assert.equal(lateQuote.data.items[0].daysLeft, 10);
  assert.equal(lateQuote.data.items[0].refund.legalPeriodApplied, false);
  assert.equal(lateQuote.data.items[0].refund.amount, '15.00');
  assert.equal(lateQuote.data.items[0].refund.deduction, '5.00');
  assert.equal(lateQuote.data.totals.amountPaid, '25.00');

  // Box : le devis suit la politique standard du coffret.
  const { purchase } = await env.createBoxPurchase(context.reader.id);
  const box = await env.request('POST', '/me/returns/quote', {
    token: context.readerToken,
    body: { mysteryBoxPurchaseId: purchase.id }
  });
  assert.equal(box.status, 200);
  assert.equal(box.data.mysteryBoxPurchaseId, purchase.id);
  assert.equal(box.data.boxReturnPolicy, 'standard');
  assert.equal(box.data.items[0].mysteryBoxItemId, 7001);
  assert.equal(box.data.totals.refundAmount, '10.00');
});

/* ------------------------------------------------------------------ */
/* Flux lecteur                                                        */
/* ------------------------------------------------------------------ */

test('créer un retour écrit le RMA, les lignes, les événements et l’audit', async () => {
  const env = await ready;
  await env.truncate();
  const context = await fixtures(env);

  const request = await requestedReturn(env, context, {
    items: [{ orderItemId: context.items[0].id, quantity: 1 }]
  });
  assert.match(request.rmaNumber, /^RET-\d{4}-00001$/);
  assert.equal(request.orderId, context.order.id);
  assert.equal(request.userId, context.reader.id);
  assert.equal(request.reason, 'no_longer_needed');
  assert.equal(request.isSellerFault, false);
  assert.equal(request.status, 'requested');
  assert.equal(request.currency, 'EUR');
  assert.equal(request.refundAmount, '20.00');
  assert.equal(request.items.length, 1);
  assert.equal(request.items[0].sourceType, 'order_item');
  assert.equal(request.items[0].orderItemId, context.items[0].id);
  assert.equal(request.items[0].titleSnapshot, 'Livre A');
  assert.equal(request.items[0].refundAmount, '20.00');
  assert.equal(request.events.length, 1);
  assert.equal(request.events[0].eventType, 'requested');
  assert.equal(request.events[0].actorType, 'customer');
  assert.equal(request.events[0].actorId, context.reader.id);

  const row = await env.models.ReturnRequest.findByPk(request.id);
  assert.equal(row.status, 'requested');
  assert.equal(toMinor(row.refundAmount), 2000);
  assert.equal(await env.models.ReturnItem.count({ where: { returnRequestId: row.id } }), 1);
  assert.equal((await env.models.ReturnEvent.findAll({ where: { returnRequestId: row.id } })).length, 1);
  const order = await env.models.StoreOrder.findByPk(context.order.id);
  assert.equal(order.returnStatus, 'requested');
  const audit = await env.models.AuditLog.findOne({ where: { action: 'CREATE_RETURN_REQUEST' } });
  assert.equal(audit.entityType, 'ReturnRequest');
  assert.equal(audit.entityId, String(row.id));
  assert.equal(env.outbox.length, 1);
  assert.equal(env.outbox[0].code, 'return_requested');

  // Le RMA suit le compteur de l'année : le second retour porte l'autre livre.
  const second = await env.request('POST', '/me/returns', {
    token: context.readerToken,
    body: {
      orderId: context.order.id,
      reason: 'no_longer_needed',
      items: [{ orderItemId: context.items[1].id, quantity: 1 }]
    }
  });
  assert.equal(second.status, 201);
  assert.equal(second.data.rmaNumber, `RET-${new Date().getFullYear()}-00002`);
  assert.equal(second.data.refundAmount, '20.00');

  // Tout est déjà retourné : plus aucune ligne sélectionnable.
  const exhausted = await env.request('POST', '/me/returns', {
    token: context.readerToken,
    body: {
      orderId: context.order.id,
      reason: 'no_longer_needed',
      items: [{ orderItemId: context.items[0].id, quantity: 1 }]
    }
  });
  assert.equal(exhausted.status, 400);
  assert.equal(exhausted.data.code, 'NO_RETURNABLE_ITEM');
  assert.equal(await env.models.ReturnRequest.count(), 2);
});

test('les photos de retour acceptent https et les chemins média internes mais refusent les autres schémas', async () => {
  const env = await ready;
  await env.truncate();
  const context = await fixtures(env);
  const base = {
    orderId: context.order.id,
    reason: 'no_longer_needed',
    items: [{ orderItemId: context.items[0].id, quantity: 1 }]
  };

  for (const photo of [
    'javascript:alert(1)',
    'data:image/png;base64,AAAA',
    'http://example.test/photo.jpg',
    '//example.test/photo.jpg',
    'file:///etc/passwd',
    'ftp://example.test/photo.jpg',
    'https://user:pass@example.test/photo.jpg',
    'https://cdn.example.test/photo.jpg',
    '/admin/returns',
    'uploads/public/photo.jpg',
    '/uploads/private/photo.jpg',
    '/uploads/public/../private/photo.jpg',
    '/uploads/public/%2e%2e/private/photo.jpg',
    '/media-assets/12/url',
    '/media-assets/12/file/extra'
  ]) {
    const refused = await env.request('POST', '/me/returns', {
      token: context.readerToken,
      body: { ...base, photos: [photo] }
    });
    assert.equal(refused.status, 422, photo);
    assert.equal(refused.data.code, 'VALIDATION_FAILED', photo);
    assert.ok(
      Object.keys(refused.data.fields || {}).some((field) => field === 'photos' || field.startsWith('photos[')),
      `le champ photos doit être signalé pour ${photo}`
    );
  }
  assert.equal(await env.models.ReturnRequest.count(), 0, 'aucun retour invalide ne doit être créé');

  const tooMany = await env.request('POST', '/me/returns', {
    token: context.readerToken,
    body: {
      ...base,
      photos: Array.from({ length: 9 }, (_, index) => `/uploads/public/covers/retour-${index}.jpg`)
    }
  });
  assert.equal(tooMany.status, 422, 'plus de 8 photos doit être refusé');
  assert.equal(tooMany.data.code, 'VALIDATION_FAILED');

  const photos = [
    'https://api.dipahnt.fr/uploads/public/covers/retour.jpg',
    '  /uploads/public/covers/retour.webp  ',
    '/media-assets/12/file'
  ];
  const accepted = await env.request('POST', '/me/returns', {
    token: context.readerToken,
    body: { ...base, photos }
  });
  assert.equal(accepted.status, 201, JSON.stringify(accepted.data));
  const expectedPhotos = photos.map((photo) => photo.trim());
  assert.deepEqual(accepted.data.photos, expectedPhotos);
  const row = await env.models.ReturnRequest.findByPk(accepted.data.id);
  assert.deepEqual(row.photos, expectedPhotos);
});

test('les réponses lecteur des retours masquent les champs internes et staff', async () => {
  const env = await ready;
  await env.truncate();
  const context = await fixtures(env);
  const request = await requestedReturn(env, context);

  await env.models.ReturnRequest.update({
    internalNotes: 'Note interne de modération',
    inspectionNotes: 'Conclusion interne avant annonce',
    inspectionResult: 'rejected',
    createdByAdminId: context.admin.id,
    trackingNumber: '=1+1'
  }, { where: { id: request.id } });
  await context.reader.update({
    returnsBlocked: true,
    returnsBlockedReason: 'Motif interne de blocage'
  });
  await env.models.ReturnEvent.create({
    returnRequestId: request.id,
    actorType: 'admin',
    actorId: context.admin.id,
    eventType: 'admin_override',
    note: 'Note réservée au staff',
    metadata: { secret: 'interne' }
  });
  await env.models.ReturnEvent.create({
    returnRequestId: request.id,
    actorType: 'admin',
    actorId: context.admin.id,
    eventType: 'approved',
    note: null,
    metadata: { staffOnly: true }
  });

  const detail = await env.request('GET', `/me/returns/${request.id}`, {
    token: context.readerToken
  });
  assert.equal(detail.status, 200);
  assert.equal(detail.data.id, request.id);
  assert.equal(detail.data.internalNotes, undefined);
  assert.equal(detail.data.inspectionNotes, undefined);
  assert.equal(detail.data.inspectionResult, undefined);
  assert.equal(detail.data.createdByAdminId, undefined);
  assert.equal(detail.data.internalNotes, undefined);
  assert.equal(detail.data.user.returnsBlocked, undefined);
  assert.equal(detail.data.user.returnsBlockedReason, undefined);
  assert.equal(detail.data.order.stripePaymentIntentId, undefined);
  assert.equal(detail.data.events.some((event) => event.eventType === 'admin_override'), false);
  const approved = detail.data.events.find((event) => event.eventType === 'approved');
  assert.ok(approved);
  assert.equal(approved.actorId, undefined, 'aucun identifiant staff dans les événements');
  assert.equal(approved.metadata, undefined);
  const requestedEvent = detail.data.events.find((event) => event.eventType === 'requested');
  assert.equal(requestedEvent.actorType, 'customer');
  assert.equal(requestedEvent.actorId, context.reader.id);

  const list = await env.request('GET', '/me/returns', { token: context.readerToken });
  assert.equal(list.status, 200);
  assert.equal(list.data[0].internalNotes, undefined);
  assert.equal(list.data[0].createdByAdminId, undefined);

  const cancelled = await env.request('POST', `/me/returns/${request.id}/cancel`, {
    token: context.readerToken
  });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.internalNotes, undefined);
  assert.equal(cancelled.data.inspectionNotes, undefined);

  const adminDetail = await env.request('GET', `/admin/returns/${request.id}`, {
    token: context.adminToken
  });
  assert.equal(adminDetail.status, 200);
  assert.equal(adminDetail.data.internalNotes, 'Note interne de modération');
  assert.equal(adminDetail.data.inspectionNotes, 'Conclusion interne avant annonce');
  assert.equal(adminDetail.data.createdByAdminId, context.admin.id);
  assert.equal(adminDetail.data.user.returnsBlockedReason, 'Motif interne de blocage');
  assert.equal(
    adminDetail.data.events.some((event) => event.eventType === 'admin_override' && event.actorId === context.admin.id),
    true
  );
});

test('l’export CSV des retours neutralise les formules saisies par le lecteur', async () => {
  const env = await ready;
  await env.truncate();
  const context = await fixtures(env);
  const request = await requestedReturn(env, context);
  await context.reader.update({ firstName: '=HYPERLINK("http://evil.test","clic")' });
  await env.models.ReturnRequest.update(
    { trackingNumber: '=1+1' },
    { where: { id: request.id } }
  );

  const exported = await env.request('GET', '/admin/returns/export.csv', {
    token: context.adminToken
  });
  assert.equal(exported.status, 200);
  const row = exported.text.replace(/^\uFEFF/, '').split('\n')[1];
  assert.ok(row.includes('"\'=HYPERLINK(""http://evil.test"",""clic"") READER"'), row);
  assert.ok(row.includes('"\'=1+1"'), row);
});

test('le lecteur liste et lit ses retours, jamais ceux d’un autre', async () => {
  const env = await ready;
  await env.truncate();
  const context = await fixtures(env);
  const request = await requestedReturn(env, context);

  const list = await env.request('GET', '/me/returns', { token: context.readerToken });
  assert.equal(list.status, 200);
  assert.equal(list.data.length, 1);
  assert.equal(list.data[0].id, request.id);
  assert.equal(list.data[0].items.length, 2);

  const detail = await env.request('GET', `/me/returns/${request.id}`, { token: context.readerToken });
  assert.equal(detail.status, 200);
  assert.equal(detail.data.id, request.id);
  assert.equal(detail.data.rmaNumber, request.rmaNumber);
  assert.equal(detail.data.order.id, context.order.id);

  const foreign = await env.createReader({ email: 'intrus@exemple.test' });
  const hidden = await env.request('GET', `/me/returns/${request.id}`, { token: env.tokenFor(foreign) });
  assert.equal(hidden.status, 404);
  assert.deepEqual(hidden.data, { message: 'Return request not found.' });

  const invalid = await env.request('GET', '/me/returns/%E2%9C%93', { token: context.readerToken });
  assert.equal(invalid.status, 400);
});

test('le suivi puis la réception font avancer le retour', async () => {
  const env = await ready;
  await env.truncate();
  const context = await fixtures(env);
  const request = await requestedReturn(env, context);

  // Le suivi exige une demande approuvée.
  const early = await env.request('POST', `/me/returns/${request.id}/tracking`, {
    token: context.readerToken,
    body: { trackingNumber: 'SUIVI-123', carrier: 'Colissimo' }
  });
  assert.equal(early.status, 409);
  assert.equal(early.data.code, 'RETURN_STATUS_INVALID');

  const approved = await env.request('POST', `/admin/returns/${request.id}/approve`, {
    token: context.adminToken
  });
  assert.equal(approved.status, 200);

  const short = await env.request('POST', `/me/returns/${request.id}/tracking`, {
    token: context.readerToken,
    body: { trackingNumber: 'AB' }
  });
  assert.equal(short.status, 422);

  const tracked = await env.request('POST', `/me/returns/${request.id}/tracking`, {
    token: context.readerToken,
    body: { trackingNumber: 'SUIVI-123', carrier: 'Colissimo' }
  });
  assert.equal(tracked.status, 200);
  assert.equal(tracked.data.status, 'shipped_back');
  assert.equal(tracked.data.trackingNumber, 'SUIVI-123');
  assert.equal(tracked.data.carrier, 'Colissimo');
  assert.ok(tracked.data.shippedBackAt);

  const stored = await env.models.ReturnRequest.findByPk(request.id);
  assert.equal(stored.status, 'shipped_back');
  assert.equal(stored.trackingNumber, 'SUIVI-123');
  assert.ok(stored.shippedBackAt);
  const events = await env.models.ReturnEvent.findAll({ where: { returnRequestId: request.id } });
  assert.deepEqual(events.map((event) => event.eventType), ['requested', 'approved', 'shipped_back']);

  const received = await env.request('POST', `/admin/returns/${request.id}/received`, {
    token: context.adminToken,
    body: { note: 'Colis reçu au dépôt' }
  });
  assert.equal(received.status, 200);
  assert.equal(received.data.status, 'received');
  assert.ok(received.data.receivedAt);
  const receivedRow = await env.models.ReturnRequest.findByPk(request.id);
  assert.equal(receivedRow.status, 'received');
  assert.equal(env.outbox.some((entry) => entry.code === 'return_received'), true);
  const audit = await env.models.AuditLog.findOne({ where: { action: 'RECEIVE_RETURN' } });
  assert.equal(audit.entityId, String(request.id));
});

test('l’annulation ferme le retour et interdit la suite', async () => {
  const env = await ready;
  await env.truncate();
  const context = await fixtures(env);
  const request = await requestedReturn(env, context);

  const cancelled = await env.request('POST', `/me/returns/${request.id}/cancel`, {
    token: context.readerToken
  });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.status, 'cancelled');
  assert.ok(cancelled.data.cancelledAt);
  const row = await env.models.ReturnRequest.findByPk(request.id);
  assert.equal(row.status, 'cancelled');
  const event = await env.models.ReturnEvent.findOne({
    where: { returnRequestId: request.id, eventType: 'cancelled' }
  });
  assert.equal(event.actorId, context.reader.id);

  const again = await env.request('POST', `/me/returns/${request.id}/cancel`, {
    token: context.readerToken
  });
  assert.equal(again.status, 409);
  assert.equal(again.data.code, 'RETURN_STATUS_INVALID');

  const adminOnReaderRoute = await env.request('POST', `/me/returns/${request.id}/cancel`, {
    token: context.adminToken
  });
  assert.equal(adminOnReaderRoute.status, 403);
});

test('une Mystery Box ne se retourne que selon sa politique', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader({ email: 'coffret@exemple.test' });
  const token = env.tokenFor(reader);

  const standard = await env.createBoxPurchase(reader.id, { returnPolicy: 'standard' });
  const created = await env.request('POST', '/me/returns', {
    token,
    body: {
      mysteryBoxPurchaseId: standard.purchase.id,
      reason: 'no_longer_needed',
      items: [{ mysteryBoxItemId: 7001, quantity: 1 }]
    }
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.equal(created.data.orderId, null);
  assert.equal(created.data.mysteryBoxPurchaseId, standard.purchase.id);
  assert.equal(created.data.items[0].sourceType, 'mystery_box_item');
  assert.equal(created.data.items[0].mysteryBoxItemId, 7001);
  assert.equal(created.data.refundAmount, '10.00');

  const excluded = await env.createBoxPurchase(reader.id, { returnPolicy: 'none' });
  const refused = await env.request('POST', '/me/returns', {
    token,
    body: {
      mysteryBoxPurchaseId: excluded.purchase.id,
      reason: 'no_longer_needed',
      items: [{ mysteryBoxItemId: 7001, quantity: 1 }]
    }
  });
  assert.equal(refused.status, 409);
  assert.equal(refused.data.code, 'BOX_NOT_RETURNABLE');
});

/* ------------------------------------------------------------------ */
/* Administration du retour                                            */
/* ------------------------------------------------------------------ */

test('l’approbation arme l’expédition et notifie le client', async () => {
  const env = await ready;
  await env.truncate();
  const context = await fixtures(env);
  const request = await requestedReturn(env, context);

  const approved = await env.request('POST', `/admin/returns/${request.id}/approve`, {
    token: context.adminToken
  });
  assert.equal(approved.status, 200);
  assert.equal(approved.data.status, 'awaiting_shipment');
  assert.ok(approved.data.approvedAt);
  assert.equal(daysFromNow(approved.data.shipBackDeadline), 14);

  const row = await env.models.ReturnRequest.findByPk(request.id);
  assert.equal(row.status, 'awaiting_shipment');
  assert.equal(daysFromNow(row.shipBackDeadline), 14);
  const event = await env.models.ReturnEvent.findOne({
    where: { returnRequestId: request.id, eventType: 'approved' }
  });
  assert.equal(event.actorType, 'admin');
  assert.equal(event.actorId, context.admin.id);
  assert.equal(env.outbox.some((entry) => entry.code === 'return_approved'), true);
  const audit = await env.models.AuditLog.findOne({ where: { action: 'APPROVE_RETURN' } });
  assert.equal(audit.entityId, String(request.id));

  const twice = await env.request('POST', `/admin/returns/${request.id}/approve`, {
    token: context.adminToken
  });
  assert.equal(twice.status, 409);
  assert.equal(twice.data.code, 'RETURN_STATUS_INVALID');
});

test('le refus exige un motif écrit et notifie le client', async () => {
  const env = await ready;
  await env.truncate();
  const context = await fixtures(env);
  const request = await requestedReturn(env, context);

  const tooShort = await env.request('POST', `/admin/returns/${request.id}/reject`, {
    token: context.adminToken,
    body: { reason: 'no' }
  });
  assert.equal(tooShort.status, 422);
  assert.equal((await env.models.ReturnRequest.findByPk(request.id)).status, 'requested');

  const rejected = await env.request('POST', `/admin/returns/${request.id}/reject`, {
    token: context.adminToken,
    body: { reason: 'Fenêtre de retour expirée.' }
  });
  assert.equal(rejected.status, 200);
  assert.equal(rejected.data.status, 'rejected');
  assert.equal(rejected.data.rejectionReason, 'Fenêtre de retour expirée.');
  const row = await env.models.ReturnRequest.findByPk(request.id);
  assert.equal(row.status, 'rejected');
  assert.ok(row.rejectedAt);
  const event = await env.models.ReturnEvent.findOne({
    where: { returnRequestId: request.id, eventType: 'rejected' }
  });
  assert.equal(event.note, 'Fenêtre de retour expirée.');
  assert.equal(env.outbox.some((entry) => entry.code === 'return_rejected'), true);
  const audit = await env.models.AuditLog.findOne({ where: { action: 'REJECT_RETURN' } });
  assert.equal(audit.metadata.reason, 'Fenêtre de retour expirée.');
});

test('l’inspection acceptée calcule le remboursement total sans rembourser', async () => {
  const env = await ready;
  await env.truncate();
  const context = await fixtures(env);
  const request = await requestedReturn(env, context);
  await env.request('POST', `/admin/returns/${request.id}/approve`, { token: context.adminToken });
  await env.request('POST', `/admin/returns/${request.id}/received`, { token: context.adminToken });

  const missingNotes = await env.request('POST', `/admin/returns/${request.id}/inspect`, {
    token: context.adminToken,
    body: { result: 'rejected' }
  });
  assert.equal(missingNotes.status, 400);
  assert.equal(missingNotes.data.code, 'RETURN_NOTES_REQUIRED');

  const inspected = await env.request('POST', `/admin/returns/${request.id}/inspect`, {
    token: context.adminToken,
    body: { result: 'accepted', notes: 'Livres en parfait état.' }
  });
  assert.equal(inspected.status, 200);
  assert.equal(inspected.data.status, 'inspected');
  assert.equal(inspected.data.inspectionResult, 'accepted');
  assert.equal(inspected.data.refundAmount, '40.00');
  assert.equal(inspected.data.refunds.length, 0);

  const row = await env.models.ReturnRequest.findByPk(request.id);
  assert.equal(row.status, 'inspected');
  assert.equal(toMinor(row.refundAmount), 4000);
  assert.equal(row.inspectionNotes, 'Livres en parfait état.');
  const event = await env.models.ReturnEvent.findOne({
    where: { returnRequestId: request.id, eventType: 'inspected' }
  });
  assert.equal(event.metadata.result, 'accepted');
  assert.equal(env.outbox.some((entry) => entry.code === 'return_inspection_accepted'), true);
  const audit = await env.models.AuditLog.findOne({ where: { action: 'INSPECT_RETURN' } });
  assert.equal(audit.metadata.result, 'accepted');
});

test('l’inspection partielle répartit le montant sur les articles', async () => {
  const env = await ready;
  await env.truncate();
  const reader = await env.createReader({ email: 'partiel@exemple.test' });
  const admin = await env.createAdmin({ email: 'admin-partiel@exemple.test' });
  const bookA = await env.createBook('print', { title: 'Livre cher', price: '20.00' });
  const bookB = await env.createBook('print', { title: 'Livre bon marché', price: '10.00' });
  const { order, items } = await env.createOrder(reader.id, [
    { book: bookA, quantity: 1, unitPrice: 20 },
    { book: bookB, quantity: 1, unitPrice: 10 }
  ]);
  const created = await env.request('POST', '/me/returns', {
    token: env.tokenFor(reader),
    body: {
      orderId: order.id,
      reason: 'not_as_described',
      reasonDetails: 'La couverture du second livre est abîmée.',
      items: items.map((item) => ({ orderItemId: item.id, quantity: 1 }))
    }
  });
  assert.equal(created.status, 201);
  const id = created.data.id;
  await env.request('POST', `/admin/returns/${id}/approve`, { token: env.tokenFor(admin) });
  await env.request('POST', `/admin/returns/${id}/received`, { token: env.tokenFor(admin) });

  const tooHigh = await env.request('POST', `/admin/returns/${id}/inspect`, {
    token: env.tokenFor(admin),
    body: { result: 'partial', notes: 'Un livre sur deux est revendable.', refundAmount: 30 }
  });
  assert.equal(tooHigh.status, 400);
  assert.equal(tooHigh.data.code, 'RETURN_PARTIAL_AMOUNT_INVALID');

  const partial = await env.request('POST', `/admin/returns/${id}/inspect`, {
    token: env.tokenFor(admin),
    body: { result: 'partial', notes: 'Un livre sur deux est revendable.', refundAmount: 20 }
  });
  assert.equal(partial.status, 200);
  assert.equal(partial.data.status, 'inspected');
  assert.equal(partial.data.inspectionResult, 'partial');
  assert.equal(partial.data.refundAmount, '20.00');

  const row = await env.models.ReturnRequest.findByPk(id);
  assert.equal(row.status, 'inspected');
  assert.equal(toMinor(row.refundAmount), 2000);
  const rows = await env.models.ReturnItem.findAll({
    where: { returnRequestId: id },
    order: [['id', 'ASC']]
  });
  assert.deepEqual(rows.map((item) => item.refundAmount), ['13.33', '6.67']);
  assert.equal(rows[0].calculationBreakdown.manualPartialTotalMinor, 2000);
  assert.equal(rows[0].calculationBreakdown.finalRefundMinor, 1333);
  assert.equal(rows[1].calculationBreakdown.finalRefundMinor, 667);
  assert.equal(env.outbox.some((entry) => entry.code === 'return_inspection_partial'), true);
});

test('le remboursement passe par Stripe, clôt la commande et refuse le doublon', async () => {
  const env = await ready;
  await env.truncate();
  const context = await fixtures(env);
  const request = await requestedReturn(env, context);
  await env.request('POST', `/admin/returns/${request.id}/approve`, { token: context.adminToken });
  await env.request('POST', `/admin/returns/${request.id}/received`, { token: context.adminToken });
  await env.request('POST', `/admin/returns/${request.id}/inspect`, {
    token: context.adminToken,
    body: { result: 'accepted', notes: 'Tout est conforme.' }
  });

  const refunded = await env.request('POST', `/admin/returns/${request.id}/refund`, {
    token: context.adminToken
  });
  assert.equal(refunded.status, 200, JSON.stringify(refunded.data));
  assert.equal(refunded.data.status, 'refunded');
  assert.equal(refunded.data.refundAmount, '40.00');
  assert.ok(refunded.data.refundedAt);
  assert.equal(refunded.data.refunds.length, 1);
  assert.equal(refunded.data.refunds[0].amount, '40.00');
  assert.equal(refunded.data.refunds[0].status, 'succeeded');
  assert.equal(refunded.data.refunds[0].stripeRefundId, 're_test_1');

  assert.equal(env.refundCalls.length, 1);
  assert.equal(env.refundCalls[0].params.amount, 4000);
  assert.equal(env.refundCalls[0].params.payment_intent, context.order.stripePaymentIntentId);
  assert.equal(env.refundCalls[0].options.idempotencyKey, `return-refund-${request.id}`);

  const order = await env.models.StoreOrder.findByPk(context.order.id);
  assert.equal(order.returnStatus, 'completed');
  const refundRow = await env.models.ReturnRefund.findOne({ where: { returnRequestId: request.id } });
  assert.equal(refundRow.amount, '40.00');
  assert.equal(refundRow.status, 'succeeded');
  assert.equal(refundRow.paymentIntentId, context.order.stripePaymentIntentId);
  const events = await env.models.ReturnEvent.findAll({
    where: { returnRequestId: request.id },
    order: [['id', 'ASC']]
  });
  assert.deepEqual(
    events.map((event) => event.eventType),
    ['requested', 'approved', 'received', 'inspected', 'refund_pending', 'refunded']
  );
  assert.equal(env.outbox.some((entry) => entry.code === 'return_refunded'), true);
  const audit = await env.models.AuditLog.findOne({ where: { action: 'ISSUE_RETURN_REFUND' } });
  assert.equal(audit.metadata.refundAmount, '40.00');

  const twice = await env.request('POST', `/admin/returns/${request.id}/refund`, {
    token: context.adminToken
  });
  assert.equal(twice.status, 409);
  assert.equal(twice.data.code, 'RETURN_STATUS_INVALID');
  assert.equal(env.refundCalls.length, 1);
});

test('un remboursement déjà enregistré est refusé par le garde-fou anti-doublon', async () => {
  const env = await ready;
  await env.truncate();
  const context = await fixtures(env);
  const request = await requestedReturn(env, context);
  await env.request('POST', `/admin/returns/${request.id}/approve`, { token: context.adminToken });
  await env.request('POST', `/admin/returns/${request.id}/received`, { token: context.adminToken });
  const inspected = await env.request('POST', `/admin/returns/${request.id}/inspect`, {
    token: context.adminToken,
    body: { result: 'accepted', notes: 'Tout est conforme.' }
  });
  assert.equal(inspected.status, 200);
  assert.equal(inspected.data.status, 'inspected');

  // La demande reste en 'inspected' (donc le contrôle de statut laisse passer)
  // et un remboursement 'pending' existe déjà : seul le garde-fou anti-doublon
  // peut refuser l'appel.
  const pending = await env.models.ReturnRefund.create({
    returnRequestId: request.id,
    amount: '40.00',
    currency: 'EUR',
    paymentIntentId: context.order.stripePaymentIntentId,
    idempotencyKey: `return-refund-${request.id}`,
    status: 'pending',
    createdByAdminId: context.admin.id
  });
  assert.equal((await env.models.ReturnRequest.findByPk(request.id)).status, 'inspected');

  const refused = await env.request('POST', `/admin/returns/${request.id}/refund`, {
    token: context.adminToken
  });
  assert.equal(refused.status, 409);
  assert.deepEqual(refused.data, {
    message: 'A refund was already issued for this return.',
    code: 'REFUND_ALREADY_ISSUED'
  });

  // Rien n'a bougé : ni second remboursement, ni appel Stripe, ni événement,
  // ni clôture de la commande, ni e-mail.
  const refunds = await env.models.ReturnRefund.findAll();
  assert.equal(refunds.length, 1);
  assert.equal(refunds[0].id, pending.id);
  assert.equal(refunds[0].status, 'pending');
  assert.equal(refunds[0].stripeRefundId, null);
  assert.equal(toMinor(refunds[0].amount), 4000);
  assert.equal(env.refundCalls.length, 0);
  assert.equal((await env.models.ReturnRequest.findByPk(request.id)).status, 'inspected');
  const events = await env.models.ReturnEvent.findAll({
    where: { returnRequestId: request.id },
    order: [['id', 'ASC']]
  });
  assert.deepEqual(
    events.map((event) => event.eventType),
    ['requested', 'approved', 'received', 'inspected']
  );
  const order = await env.models.StoreOrder.findByPk(context.order.id);
  assert.notEqual(order.returnStatus, 'completed');
  assert.equal(env.outbox.some((entry) => entry.code === 'return_refunded'), false);
});

test('la clôture fige la demande et l’override trace son motif', async () => {
  const env = await ready;
  await env.truncate();
  const context = await fixtures(env);
  const request = await requestedReturn(env, context);

  const tooShort = await env.request('POST', `/admin/returns/${request.id}/override`, {
    token: context.adminToken,
    body: { note: 'court' }
  });
  assert.equal(tooShort.status, 422);

  const empty = await env.request('POST', `/admin/returns/${request.id}/override`, {
    token: context.adminToken,
    body: { note: 'Aucune valeur à remplacer.' }
  });
  assert.equal(empty.status, 400);
  assert.equal(empty.data.code, 'RETURN_OVERRIDE_EMPTY');

  const windowStartAt = new Date(Math.floor(daysAgo(3).getTime() / 1000) * 1000).toISOString();
  const overridden = await env.request('POST', `/admin/returns/${request.id}/override`, {
    token: context.adminToken,
    body: {
      note: 'Geste commercial validé par la direction.',
      status: 'approved',
      refundAmount: 12.5,
      windowStartAt
    }
  });
  assert.equal(overridden.status, 200, JSON.stringify(overridden.data));
  assert.equal(overridden.data.status, 'approved');
  assert.equal(overridden.data.refundAmount, '12.50');
  assert.equal(new Date(overridden.data.windowStartAt).toISOString(), windowStartAt);

  const row = await env.models.ReturnRequest.findByPk(request.id);
  assert.equal(row.status, 'approved');
  assert.equal(toMinor(row.refundAmount), 1250);
  const event = await env.models.ReturnEvent.findOne({
    where: { returnRequestId: request.id, eventType: 'admin_override' }
  });
  assert.equal(event.note, 'Geste commercial validé par la direction.');
  assert.equal(event.metadata.values.status, 'approved');
  const audit = await env.models.AuditLog.findOne({ where: { action: 'OVERRIDE_RETURN' } });
  assert.equal(audit.metadata.note, 'Geste commercial validé par la direction.');

  const closed = await env.request('POST', `/admin/returns/${request.id}/close`, {
    token: context.adminToken,
    body: { note: 'Dossier clos après accord.' }
  });
  assert.equal(closed.status, 200);
  assert.equal(closed.data.status, 'closed');
  assert.ok(closed.data.closedAt);
  assert.equal(closed.data.internalNotes, 'Dossier clos après accord.');
  const closedRow = await env.models.ReturnRequest.findByPk(request.id);
  assert.equal(closedRow.status, 'closed');
  const auditClose = await env.models.AuditLog.findOne({ where: { action: 'CLOSE_RETURN' } });
  assert.equal(auditClose.entityId, String(request.id));

  const twice = await env.request('POST', `/admin/returns/${request.id}/close`, {
    token: context.adminToken
  });
  assert.equal(twice.status, 409);
  assert.equal(twice.data.code, 'RETURN_STATUS_INVALID');
});

/* ------------------------------------------------------------------ */
/* Écrans administrateur                                               */
/* ------------------------------------------------------------------ */

test('l’admin liste, filtre, détaille, annote et exporte les retours', async () => {
  const env = await ready;
  await env.truncate();
  const context = await fixtures(env);
  const first = await requestedReturn(env, context);
  const extraBook = await env.createBook('print', { title: 'Livre C', price: '15.00' });
  const extra = await env.createOrder(context.reader.id, [
    { book: extraBook, quantity: 1, unitPrice: 15 }
  ]);
  const second = await env.request('POST', '/me/returns', {
    token: context.readerToken,
    body: {
      orderId: extra.order.id,
      reason: 'ordered_by_mistake',
      items: [{ orderItemId: extra.items[0].id, quantity: 1 }]
    }
  });
  assert.equal(second.status, 201, JSON.stringify(second.data));
  const secondId = second.data.id;
  // MySQL stocke requestedAt à la seconde : deux créations dans la même
  // seconde donneraient un ordre indéterminé. On date explicitement la
  // seconde demande pour que le tri DESC soit déterministe.
  await env.models.ReturnRequest.update(
    { requestedAt: daysAgo(1) },
    { where: { id: secondId } }
  );
  await env.request('POST', `/admin/returns/${secondId}/reject`, {
    token: context.adminToken,
    body: { reason: 'Article déjà remboursé.' }
  });

  const all = await env.request('GET', '/admin/returns', { token: context.adminToken });
  assert.equal(all.status, 200);
  assert.equal(all.data.total, 2);
  assert.equal(all.data.returns.length, 2);
  assert.equal(all.data.returns[0].user.email, 'lectrice@exemple.test');

  const requested = await env.request('GET', '/admin/returns?status=requested', {
    token: context.adminToken
  });
  assert.equal(requested.data.total, 1);
  assert.equal(requested.data.returns[0].id, first.id);

  const rejected = await env.request('GET', '/admin/returns?status=rejected&q=00002', {
    token: context.adminToken
  });
  assert.equal(rejected.data.total, 1);
  assert.equal(rejected.data.returns[0].id, secondId);

  const byReason = await env.request('GET', '/admin/returns?reason=no_longer_needed', {
    token: context.adminToken
  });
  assert.equal(byReason.data.total, 1);
  assert.equal(byReason.data.returns[0].id, first.id);

  const sellerFault = await env.request('GET', '/admin/returns?sellerFault=true', {
    token: context.adminToken
  });
  assert.equal(sellerFault.data.total, 0);

  const detail = await env.request('GET', `/admin/returns/${first.id}`, { token: context.adminToken });
  assert.equal(detail.status, 200);
  assert.equal(detail.data.id, first.id);
  assert.equal(detail.data.items.length, 2);
  assert.equal(detail.data.policy.defaultReturnWindowDays, 30);
  assert.equal(detail.data.policy.reasons.length, 8);

  const notes = await env.request('PATCH', `/admin/returns/${first.id}/notes`, {
    token: context.adminToken,
    body: { internalNotes: 'Client de confiance, à traiter en priorité.' }
  });
  assert.equal(notes.status, 200);
  assert.deepEqual(notes.data, {
    id: first.id,
    internalNotes: 'Client de confiance, à traiter en priorité.'
  });
  const stored = await env.models.ReturnRequest.findByPk(first.id);
  assert.equal(stored.internalNotes, 'Client de confiance, à traiter en priorité.');
  const audit = await env.models.AuditLog.findOne({
    where: { action: 'UPDATE_RETURN_NOTES', entityId: String(first.id) }
  });
  assert.ok(audit);

  const exported = await env.request('GET', '/admin/returns/export.csv', { token: context.adminToken });
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get('content-type'), /text\/csv/);
  assert.match(exported.headers.get('content-disposition'), /attachment; filename="returns-/);
  const [header, firstRow, secondRow] = exported.text.replace(/^\uFEFF/, '').split('\n');
  assert.equal(
    header,
    '"RMA","Commande","Client","E-mail","Livres","Motif","Statut","Demandé le","Date limite expédition","Montant remboursé","Devise","Suivi"'
  );
  assert.ok(firstRow.startsWith(`"${first.rmaNumber}","${context.order.id}","Test READER","lectrice@exemple.test"`));
  assert.ok(firstRow.includes('"Demandée"'));
  assert.ok(secondRow.includes('"Refusée"'));

  const filtered = await env.request('GET', '/admin/returns/export.csv?status=requested', {
    token: context.adminToken
  });
  const filteredLines = filtered.text.replace(/^\uFEFF/, '').trim().split('\n');
  assert.equal(filteredLines.length, 2);
  assert.ok(filteredLines[1].includes(`"${first.rmaNumber}"`));
});

test('les réglages admin se mettent à jour, s’auditent et valident la fenêtre', async () => {
  const env = await ready;
  await env.truncate();
  const context = await fixtures(env);

  const initial = await env.request('GET', '/admin/returns/settings', { token: context.adminToken });
  assert.equal(initial.status, 200);
  assert.equal(initial.data.defaultReturnWindowDays, 30);
  assert.equal(initial.data.reasons.length, 8);

  const invalidWindow = await env.request('PUT', '/admin/returns/settings', {
    token: context.adminToken,
    body: {
      returnsEnabled: true,
      defaultReturnWindowDays: 45,
      legalWithdrawalDays: 14,
      applyLegalWithdrawalRules: true,
      deliveryDeductionMode: 'defined_fee',
      returnShippingPayer: 'customer',
      shipBackDeadlineDays: 14,
      refundDeadlineDays: 14,
      autoApproveRequests: false,
      autoRefundAfterAcceptance: false,
      requirePhotosForDefects: true,
      defaultDeliveryEstimateDays: 7
    }
  });
  assert.equal(invalidWindow.status, 422);

  const payload = {
    returnsEnabled: true,
    defaultReturnWindowDays: 60,
    legalWithdrawalDays: 14,
    applyLegalWithdrawalRules: true,
    deliveryDeductionMode: 'fee_paid',
    returnShippingPayer: 'prepaid_label',
    returnAddress: { name: 'Studio', line1: '12 rue des Livres', postalCode: '75001', city: 'Paris', country: 'France' },
    shipBackDeadlineDays: 21,
    refundDeadlineDays: 10,
    autoApproveRequests: true,
    autoRefundAfterAcceptance: false,
    requirePhotosForDefects: false,
    maxReturnsPerUserPerYear: 4,
    defaultDeliveryEstimateDays: 5,
    reasons: [
      {
        code: 'damaged',
        isSellerFault: true,
        requiresDetails: true,
        requiresPhotos: false,
        translations: { ar: 'تالف', en: 'Damaged', fr: 'Endommagé' }
      },
      {
        code: 'no_longer_needed',
        isSellerFault: false,
        requiresDetails: false,
        requiresPhotos: false,
        translations: { ar: 'غير مطلوب', en: 'No longer needed', fr: 'Plus nécessaire' }
      }
    ],
    policyText: { fr: 'Nouvelle politique de retour.' },
    conditionText: { fr: 'État d’origine exigé.' }
  };
  const updated = await env.request('PUT', '/admin/returns/settings', {
    token: context.adminToken,
    body: payload
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.data));
  assert.equal(updated.data.defaultReturnWindowDays, 60);
  assert.equal(updated.data.deliveryDeductionMode, 'fee_paid');
  assert.equal(updated.data.returnShippingPayer, 'prepaid_label');
  assert.equal(updated.data.shipBackDeadlineDays, 21);
  assert.equal(updated.data.autoApproveRequests, true);
  assert.equal(updated.data.requirePhotosForDefects, false);
  assert.equal(updated.data.maxReturnsPerUserPerYear, 4);
  assert.equal(updated.data.reasons.length, 2);
  assert.equal(updated.data.reasons[0].label ?? updated.data.reasons[0].code, 'damaged');

  const row = await env.models.ReturnPolicySettings.findByPk(1);
  assert.equal(row.defaultReturnWindowDays, 60);
  assert.equal(row.deliveryDeductionMode, 'fee_paid');
  assert.equal(row.autoApproveRequests, true);
  assert.equal(row.updatedBy, context.admin.id);
  assert.equal(row.reasons.length, 2);
  const audit = await env.models.AuditLog.findOne({ where: { action: 'UPDATE_RETURN_POLICY' } });
  assert.equal(audit.metadata.deliveryDeductionMode, 'fee_paid');

  // La politique publique et les retours suivent immédiatement le nouveau délai.
  const publicPolicy = await env.request('GET', '/returns/policy?lang=fr');
  assert.equal(publicPolicy.data.defaultReturnWindowDays, 60);
  const quote = await env.request('GET', `/me/orders/${context.order.id}/returns/eligibility`, {
    token: context.readerToken
  });
  assert.equal(quote.data.items[0].windowDays, 60);
  assert.equal(quote.data.items[0].daysLeft, 55);
});

test('le tableau de bord agrège retours, taux et motifs du mois', async () => {
  const env = await ready;
  await env.truncate();
  const context = await fixtures(env);
  const request = await requestedReturn(env, context);

  const refundedRequest = await env.models.ReturnRequest.create({
    rmaNumber: `RET-${new Date().getFullYear()}-00009`,
    orderId: null,
    userId: context.reader.id,
    reason: 'damaged',
    isSellerFault: true,
    status: 'refunded',
    currency: 'EUR',
    refundAmount: '20.00',
    refundedAt: new Date()
  });
  await env.models.ReturnRefund.create({
    returnRequestId: refundedRequest.id,
    amount: '20.00',
    currency: 'EUR',
    idempotencyKey: `tableau-${refundedRequest.id}`,
    status: 'succeeded',
    issuedAt: new Date()
  });
  await env.createOrder(context.reader.id, [{ book: context.bookA, quantity: 1, unitPrice: 20 }]);

  const dashboard = await env.request('GET', '/admin/returns/dashboard', {
    token: context.adminToken
  });
  assert.equal(dashboard.status, 200);
  assert.equal(dashboard.data.openReturns, 1);
  assert.equal(dashboard.data.returnsThisMonth, 2);
  assert.equal(dashboard.data.refundsThisMonth, 1);
  assert.equal(dashboard.data.ordersThisMonth, 2);
  assert.equal(dashboard.data.returnRate, 100);
  assert.equal(dashboard.data.averageRefundDays, 0);
  assert.deepEqual(
    dashboard.data.topReasons.slice().sort((a, b) => a.code.localeCompare(b.code)),
    [{ code: 'damaged', count: 1 }, { code: 'no_longer_needed', count: 1 }]
  );
  assert.equal(dashboard.data.returnsThisMonth, 2);
  assert.equal(
    (await env.models.ReturnRequest.findAll({ where: { status: 'requested' } })).length,
    1
  );
  assert.equal(request.orderId, context.order.id);
});

/* ------------------------------------------------------------------ */
/* Outils administrateur hors retour                                   */
/* ------------------------------------------------------------------ */

test('l’admin corrige la date de livraison, bloque et débloque un client', async () => {
  const env = await ready;
  await env.truncate();
  const context = await fixtures(env);
  const shipped = await env.createOrder(context.reader.id, [
    { book: context.bookA, quantity: 1, unitPrice: 20 }
  ], { deliveredDaysAgo: null });

  const missingNote = await env.request('PATCH', `/admin/orders/${shipped.order.id}/delivery-date`, {
    token: context.adminToken,
    body: { deliveredAt: daysAgo(2).toISOString() }
  });
  assert.equal(missingNote.status, 422);

  // MySQL DATETIME garde la seconde : la valeur attendue est arrondie.
  const deliveredAt = new Date(Math.floor(daysAgo(2).getTime() / 1000) * 1000).toISOString();
  const updated = await env.request('PATCH', `/admin/orders/${shipped.order.id}/delivery-date`, {
    token: context.adminToken,
    body: { deliveredAt, note: 'Livraison confirmée par le transporteur.' }
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.data));
  assert.equal(updated.data.id, shipped.order.id);
  assert.equal(new Date(updated.data.deliveredAt).toISOString(), deliveredAt);
  assert.equal(updated.data.fulfillmentStatus, 'unfulfilled');

  const order = await env.models.StoreOrder.findByPk(shipped.order.id);
  assert.equal(new Date(order.deliveredAt).toISOString(), deliveredAt);
  const audit = await env.models.AuditLog.findOne({
    where: { action: 'OVERRIDE_ORDER_DELIVERY_DATE' }
  });
  assert.equal(audit.entityId, String(shipped.order.id));
  assert.equal(audit.metadata.reason, 'Livraison confirmée par le transporteur.');
  assert.equal(audit.metadata.deliveredAt, deliveredAt);
  assert.equal(audit.metadata.previous, null);

  const blocked = await env.request('PATCH', `/admin/readers/${context.reader.id}/returns-flag`, {
    token: context.adminToken,
    body: { blocked: true, reason: 'Trois retours abusifs ce trimestre.' }
  });
  assert.equal(blocked.status, 200);
  assert.deepEqual(blocked.data, {
    id: context.reader.id,
    returnsBlocked: true,
    returnsBlockedReason: 'Trois retours abusifs ce trimestre.'
  });
  const reader = await env.models.User.findByPk(context.reader.id);
  assert.equal(reader.returnsBlocked, true);
  assert.equal(reader.returnsBlockedReason, 'Trois retours abusifs ce trimestre.');
  const flagAudit = await env.models.AuditLog.findOne({ where: { action: 'UPDATE_RETURNS_FLAG' } });
  assert.equal(flagAudit.metadata.blocked, true);

  // Un client bloqué ne peut plus créer de retour.
  const refused = await env.request('POST', '/me/returns', {
    token: context.readerToken,
    body: {
      orderId: context.order.id,
      reason: 'no_longer_needed',
      items: [{ orderItemId: context.items[0].id, quantity: 1 }]
    }
  });
  assert.equal(refused.status, 403);
  assert.equal(refused.data.code, 'RETURNS_BLOCKED');
  assert.equal(await env.models.ReturnRequest.count(), 0);

  const unblocked = await env.request('PATCH', `/admin/readers/${context.reader.id}/returns-flag`, {
    token: context.adminToken,
    body: { blocked: false }
  });
  assert.equal(unblocked.status, 200);
  assert.equal(unblocked.data.returnsBlocked, false);
  assert.equal(unblocked.data.returnsBlockedReason, null);

  const unblockedRow = await env.models.User.findByPk(context.reader.id);
  assert.equal(unblockedRow.returnsBlocked, false);
  assert.equal(unblockedRow.returnsBlockedReason, null);

  const allowed = await env.request('POST', '/me/returns', {
    token: context.readerToken,
    body: {
      orderId: context.order.id,
      reason: 'no_longer_needed',
      items: [{ orderItemId: context.items[0].id, quantity: 1 }]
    }
  });
  assert.equal(allowed.status, 201);

  const noReason = await env.request('PATCH', `/admin/readers/${context.reader.id}/returns-flag`, {
    token: context.adminToken,
    body: { blocked: true }
  });
  assert.equal(noReason.status, 422);
});
