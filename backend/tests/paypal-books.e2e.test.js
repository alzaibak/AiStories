'use strict';

/**
 * Parcours PayPal du panier de livres, sans MySQL ni vrai PayPal.
 *
 * - Le routeur Express des paiements est monté pour de vrai et interrogé en HTTP.
 * - Le client PayPal REST (utils/paypal.js) parle à un faux serveur local via
 *   PAYPAL_API_BASE : ordre, capture, vérification de webhook, remboursement.
 * - Les modèles sont des doubles en mémoire : ce test ne touche jamais la base
 *   MySQL du site et ne dépend d'aucune donnée de production.
 *
 * Parcours : création d'ordre PayPal pour un livre, capture au retour, webhook
 * signé idempotent, montant incohérent, remboursement admin.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const express = require('express');
const jwt = require('jsonwebtoken');
const { Op } = require('sequelize');

const JWT_SECRET = 'b'.repeat(64);
const PAYPAL_WEBHOOK_ID = 'WH-BOOK-E2E';
const READER_ID = 5;
const ADMIN_ID = 9;

/* ── Faux serveur PayPal local (PAYPAL_API_BASE) ────────────────────────── */

function orderPayload(order) {
  const purchaseUnit = {
    reference_id: order.referenceId,
    custom_id: order.customId,
    amount: order.amount
  };
  if (order.capture) purchaseUnit.payments = { captures: [order.capture] };
  return {
    id: order.id,
    status: order.status,
    purchase_units: [purchaseUnit],
    links: order.links || []
  };
}

function startFakePaypal() {
  let orderSequence = 0;
  let captureSequence = 0;
  let refundSequence = 0;
  const orders = new Map();
  const refunds = [];
  let port = 0;

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const method = req.method || 'GET';
      const url = req.url || '';
      const parse = () => {
        try { return raw ? JSON.parse(raw) : {}; } catch { return {}; }
      };
      const send = (status, payload) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(payload));
      };

      if (url === '/v1/oauth2/token' && method === 'POST') {
        return send(200, { access_token: 'A21.books', token_type: 'Bearer', expires_in: 3600 });
      }

      if (url === '/v2/checkout/orders' && method === 'POST') {
        const payload = parse();
        const unit = payload.purchase_units?.[0] || {};
        orderSequence += 1;
        const order = {
          id: `PAY-BOOK-${orderSequence}`,
          status: 'CREATED',
          referenceId: unit.reference_id || null,
          customId: unit.custom_id || null,
          amount: unit.amount || { currency_code: 'EUR', value: '0.00' },
          capture: null,
          links: []
        };
        order.links = [{
          rel: 'approve',
          href: `http://127.0.0.1:${port}/checkoutnow?token=${order.id}`
        }];
        orders.set(order.id, order);
        return send(201, orderPayload(order));
      }

      const captureMatch = url.match(/^\/v2\/checkout\/orders\/([^/]+)\/capture$/);
      if (captureMatch && method === 'POST') {
        const order = orders.get(decodeURIComponent(captureMatch[1]));
        if (!order) return send(404, { name: 'RESOURCE_NOT_FOUND' });
        if (order.status === 'COMPLETED') return send(200, orderPayload(order));
        if (order.status !== 'APPROVED') return send(422, { name: 'ORDER_NOT_APPROVED' });
        captureSequence += 1;
        order.capture = {
          id: `CAP-BOOK-${captureSequence}`,
          status: 'COMPLETED',
          amount: order.amount,
          custom_id: order.customId,
          supplementary_data: { related_ids: { order_id: order.id } }
        };
        order.status = 'COMPLETED';
        return send(201, orderPayload(order));
      }

      const orderMatch = url.match(/^\/v2\/checkout\/orders\/([^/]+)$/);
      if (orderMatch && method === 'GET') {
        const order = orders.get(decodeURIComponent(orderMatch[1]));
        if (!order) return send(404, { name: 'RESOURCE_NOT_FOUND' });
        return send(200, orderPayload(order));
      }

      if (url === '/v1/notifications/verify-webhook-signature' && method === 'POST') {
        const payload = parse();
        const event = payload.webhook_event;
        const valid = Boolean(
          payload.auth_algo && payload.cert_url && payload.transmission_sig &&
          payload.transmission_time && payload.webhook_id === PAYPAL_WEBHOOK_ID &&
          event && event.id && !String(payload.transmission_id || '').startsWith('forged')
        );
        return send(200, { verification_status: valid ? 'SUCCESS' : 'FAILURE' });
      }

      const refundMatch = url.match(/^\/v2\/payments\/captures\/([^/]+)\/refund$/);
      if (refundMatch && method === 'POST') {
        refundSequence += 1;
        const payload = parse();
        const refund = {
          id: `REFUND-BOOK-${refundSequence}`,
          status: 'COMPLETED',
          captureId: decodeURIComponent(refundMatch[1]),
          amount: payload.amount || null,
          note: payload.note_to_payer || null
        };
        refunds.push(refund);
        return send(201, refund);
      }

      const approveMatch = url.match(/^\/__test\/approve\/([^/]+)$/);
      if (approveMatch && method === 'POST') {
        const order = orders.get(decodeURIComponent(approveMatch[1]));
        if (!order) return send(404, { name: 'RESOURCE_NOT_FOUND' });
        order.status = 'APPROVED';
        return send(200, orderPayload(order));
      }

      return send(404, { name: 'RESOURCE_NOT_FOUND', url });
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      port = server.address().port;
      resolve({ server, orders, refunds, port });
    });
  });
}

/* ── Modèles en mémoire (aucun MySQL) ───────────────────────────────────── */

function decorate(row) {
  row.update = async (values) => {
    Object.assign(row, values);
    return row;
  };
  row.save = async () => row;
  return row;
}

function matchesWhere(row, where) {
  return Object.entries(where || {}).every(([key, value]) => {
    if (value && typeof value === 'object' && Array.isArray(value[Op.in])) {
      return value[Op.in].includes(row[key]);
    }
    return row[key] === value;
  });
}

function createMemoryModels() {
  const users = new Map([
    [READER_ID, decorate({
      id: READER_ID, status: 'ACTIVE', role: 'READER', tokenVersion: 0,
      emailVerifiedAt: new Date('2026-01-01T00:00:00Z'), email: 'reader@books.test',
      firstName: 'Amina', language: 'fr'
    })],
    [ADMIN_ID, decorate({
      id: ADMIN_ID, status: 'ACTIVE', role: 'ADMIN', tokenVersion: 0,
      emailVerifiedAt: new Date('2026-01-01T00:00:00Z'), email: 'admin@books.test',
      firstName: 'Admin', language: 'fr'
    })]
  ]);

  const book = decorate({
    id: 1,
    slug: 'livre-paypal',
    title: 'Livre PayPal',
    description: 'Un livre numérique de test.',
    cover: null,
    currency: 'EUR',
    price: 10,
    digitalPrice: 10,
    format: 'ebook',
    availabilityMode: 'digital_only',
    stockQuantity: null,
    bookFiles: { ar: { key: 'private/books/paypal.ar.pdf', name: 'paypal.ar.pdf' } },
    status: 'published',
    isPublished: true
  });

  const orders = [];
  const orderItems = [];
  const events = [];
  let orderSequence = 0;
  let itemSequence = 0;

  const withItems = (order) => {
    order.items = orderItems.filter((item) => item.orderId === order.id);
    return order;
  };

  const storeOrders = {
    rows: orders,
    async create(values) {
      orderSequence += 1;
      const row = decorate({
        id: orderSequence,
        createdAt: new Date(),
        orderNumber: `IS-20261203-${String(orderSequence).padStart(6, '0')}`,
        ...values
      });
      orders.push(row);
      return row;
    },
    async findByPk(id, options = {}) {
      const row = orders.find((order) => order.id === Number(id)) || null;
      return row && options.include ? withItems(row) : row;
    },
    async findOne({ where } = {}) {
      const row = orders.find((order) => matchesWhere(order, where)) || null;
      return row ? withItems(row) : null;
    },
    async findAll({ where } = {}) {
      return orders.filter((order) => matchesWhere(order, where)).map(withItems);
    }
  };

  const storeOrderItems = {
    rows: orderItems,
    async bulkCreate(rows) {
      for (const values of rows) {
        itemSequence += 1;
        orderItems.push(decorate({ id: itemSequence, book, ...values }));
      }
      return orderItems;
    },
    async findAll({ where } = {}) {
      return orderItems
        .filter((item) => matchesWhere(item, where))
        .map((item) => ({ ...item, book }));
    }
  };

  const entitlements = [];
  const entitlementsModel = {
    rows: entitlements,
    async findOne({ where } = {}) {
      return entitlements.find((row) => matchesWhere(row, where)) || null;
    },
    async create(values) {
      const row = decorate({ id: entitlements.length + 1, revokedAt: null, ...values });
      entitlements.push(row);
      return row;
    },
    async update(values, { where } = {}) {
      const rows = entitlements.filter((row) => matchesWhere(row, where));
      for (const row of rows) Object.assign(row, values);
      return rows.length;
    }
  };

  const storeOrderEvents = {
    rows: events,
    async create(values) {
      const row = { id: events.length + 1, createdAt: new Date(), ...values };
      events.push(row);
      return row;
    }
  };

  const paypalEvents = [];
  let paypalEventSequence = 0;
  const paypalEventsModel = {
    rows: paypalEvents,
    async findOrCreate({ where, defaults }) {
      const existing = paypalEvents.find((row) => row.paypalEventId === where.paypalEventId);
      if (existing) return [existing, false];
      paypalEventSequence += 1;
      const row = decorate({ id: paypalEventSequence, ...defaults });
      paypalEvents.push(row);
      return [row, true];
    },
    async update(values, { where } = {}) {
      const rows = paypalEvents.filter((row) => matchesWhere(row, where));
      for (const row of rows) Object.assign(row, values);
      return rows.length;
    },
    async findAll() {
      return paypalEvents;
    }
  };

  const securityEvents = [];
  const securityEventsModel = {
    rows: securityEvents,
    async create(values) {
      const row = decorate({ id: securityEvents.length + 1, createdAt: new Date(), ...values });
      securityEvents.push(row);
      return row;
    },
    async findAll() {
      return securityEvents;
    }
  };

  const auditLogs = [];
  const auditLogsModel = {
    rows: auditLogs,
    async create(values) {
      const row = { id: auditLogs.length + 1, ...values };
      auditLogs.push(row);
      return row;
    }
  };

  const fakeTransaction = () => ({
    LOCK: { UPDATE: 'UPDATE' },
    finished: false,
    async commit() { this.finished = true; },
    async rollback() { this.finished = true; }
  });

  return {
    users,
    book,
    storeOrders,
    storeOrderItems,
    entitlements,
    entitlementsModel,
    storeOrderEvents,
    paypalEvents,
    paypalEventsModel,
    securityEvents,
    securityEventsModel,
    auditLogs,
    auditLogsModel,
    fakeTransaction,
    returnPolicy: {
      async findOrCreate() {
        return [{
          id: 1,
          toJSON: () => ({
            returnsEnabled: true,
            defaultReturnWindowDays: 30,
            legalWithdrawalDays: 14,
            applyLegalWithdrawalRules: true,
            deliveryDeductionMode: 'defined_fee',
            returnShippingPayer: 'customer',
            shipBackDeadlineDays: 14,
            refundDeadlineDays: 14,
            requirePhotosForDefects: true
          })
        }, true];
      }
    }
  };
}

/* ── Application HTTP de test ────────────────────────────────────────────── */

function buildTestApi(payments) {
  const app = express();
  app.post(
    '/api/v1/payments/paypal/webhook',
    express.raw({ type: 'application/json' }),
    payments.paypalWebhookHandler
  );
  app.use(express.json());
  app.use('/api/v1', payments.router);
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    res.status(error.status || 500).json({ message: error.message, code: error.code });
  });
  return app;
}

/* ── Le parcours ────────────────────────────────────────────────────────── */

test('PayPal books: order, capture on return, signed webhook, mismatch and refund', async (t) => {
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET_KEY = JWT_SECRET;
  process.env.CLIENT_APP_URL = 'http://127.0.0.1:8080';
  process.env.PAYPAL_CLIENT_ID = 'paypal-books-client';
  process.env.PAYPAL_CLIENT_SECRET = 'paypal-books-secret';
  process.env.PAYPAL_WEBHOOK_ID = PAYPAL_WEBHOOK_ID;
  process.env.SECURITY_ALERT_EMAIL = 'security@books.test';
  process.env.REFUND_APPROVAL_THRESHOLD = '100';

  const fakePaypal = await startFakePaypal();
  process.env.PAYPAL_API_BASE = `http://127.0.0.1:${fakePaypal.port}`;

  const memory = createMemoryModels();
  const models = require('../models');
  models.User = {
    findByPk: async (id) => memory.users.get(Number(id)) || null,
    findAll: async () => []
  };
  models.Book = {
    findAll: async () => [memory.book],
    findByPk: async () => memory.book
  };
  models.StoreOrder = memory.storeOrders;
  models.StoreOrderItem = memory.storeOrderItems;
  models.StoreOrderEvent = memory.storeOrderEvents;
  models.Entitlement = memory.entitlementsModel;
  models.PaypalEvent = memory.paypalEventsModel;
  models.SecurityEvent = memory.securityEventsModel;
  models.AuditLog = memory.auditLogsModel;
  models.ReturnPolicySettings = memory.returnPolicy;
  models.StoreCart = { findOne: async () => null };
  models.StoreCartItem = { destroy: async () => 0 };
  models.sequelize.transaction = async () => memory.fakeTransaction();

  const email = require('../utils/email');
  const sentEmails = [];
  email.sendTemplateEmail = async (options) => {
    sentEmails.push(options);
    return true;
  };

  const payments = require('../routes/payments');
  const app = buildTestApi(payments);
  const apiServer = http.createServer(app);
  apiServer.listen(0, '127.0.0.1');
  await once(apiServer, 'listening');
  const base = `http://127.0.0.1:${apiServer.address().port}`;

  t.after(async () => {
    await new Promise((resolve) => apiServer.close(resolve));
    await new Promise((resolve) => fakePaypal.server.close(resolve));
  });

  const bearer = (userId, audience) => {
    const user = memory.users.get(userId);
    const token = jwt.sign({
      id: user.id,
      status: user.status,
      role: user.role,
      tokenVersion: 0,
      ...(audience ? { aud: audience } : {})
    }, JWT_SECRET);
    return { Authorization: `Bearer ${token}` };
  };
  const readerHeaders = bearer(READER_ID);
  const adminHeaders = bearer(ADMIN_ID, 'admin');

  const request = async (path, { method = 'GET', body, rawBody, headers = {} } = {}) => {
    const finalHeaders = { ...headers };
    let payload;
    if (rawBody !== undefined) {
      payload = rawBody;
    } else if (body !== undefined) {
      finalHeaders['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const response = await fetch(`${base}${path}`, { method, headers: finalHeaders, body: payload });
    const text = await response.text();
    let data = text;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: response.status, data };
  };

  const webhookHeaders = (transmissionId) => ({
    'Content-Type': 'application/json',
    'paypal-auth-algo': 'SHA256withRSA',
    'paypal-cert-url': 'https://sandbox.paypal.test/cert.pem',
    'paypal-transmission-id': transmissionId,
    'paypal-transmission-sig': 'signature',
    'paypal-transmission-time': new Date().toISOString()
  });

  const sendWebhook = (event, transmissionId) => request('/api/v1/payments/paypal/webhook', {
    method: 'POST',
    rawBody: JSON.stringify(event),
    headers: webhookHeaders(transmissionId)
  });

  const checkoutBook = async (idempotencyKey) => request('/api/v1/payments/books/checkout', {
    method: 'POST',
    headers: { ...readerHeaders, 'Idempotency-Key': idempotencyKey },
    body: {
      items: [{ bookId: memory.book.id, quantity: 1, format: 'ebook', language: 'ar' }],
      language: 'ar',
      method: 'paypal',
      digitalConsent: true
    }
  });

  const captureEvent = (order, overrides = {}) => ({
    id: `WH-BOOK-${order.id}`,
    event_type: 'PAYMENT.CAPTURE.COMPLETED',
    resource: {
      id: `CAP-WH-${order.id}`,
      status: 'COMPLETED',
      custom_id: `store-order-${order.id}`,
      amount: { value: '10.00', currency_code: 'EUR' },
      supplementary_data: { related_ids: { order_id: order.paypalOrderId } }
    },
    ...overrides
  });

  let firstOrder;

  await t.test('a book checkout creates a PayPal order, not a Stripe session', async () => {
    const checkout = await checkoutBook('book-paypal-return');
    assert.equal(checkout.status, 201, JSON.stringify(checkout.data));
    assert.equal(checkout.data.paymentProvider, 'paypal');
    assert.match(checkout.data.checkoutUrl, /checkoutnow\?token=PAY-BOOK-1/);
    assert.equal(checkout.data.orderId, 1);

    firstOrder = memory.storeOrders.rows.find((order) => order.id === checkout.data.orderId);
    assert.ok(firstOrder);
    assert.equal(firstOrder.status, 'pending_payment');
    assert.equal(firstOrder.paymentProvider, 'paypal');
    assert.equal(firstOrder.total, '10.00');
    assert.equal(firstOrder.totalMinor, 1000);
    assert.equal(firstOrder.paypalOrderId, 'PAY-BOOK-1');
    assert.equal(memory.storeOrderItems.rows.length, 1);
    assert.equal(memory.storeOrderItems.rows[0].bookId, memory.book.id);
    assert.equal(memory.storeOrderItems.rows[0].formatSnapshot, 'ebook');
    assert.equal(memory.storeOrderItems.rows[0].language, 'ar');

    const paypalOrder = fakePaypal.orders.get('PAY-BOOK-1');
    assert.equal(paypalOrder.customId, 'store-order-1');
    assert.equal(paypalOrder.amount.value, '10.00');
    assert.equal(paypalOrder.amount.currency_code, 'EUR');
  });

  await t.test('the return captures the approved order and grants the ebook', async () => {
    const approved = await fetch(`http://127.0.0.1:${fakePaypal.port}/__test/approve/PAY-BOOK-1`, { method: 'POST' });
    assert.equal(approved.status, 200);

    const status = await request(`/api/v1/orders/${firstOrder.id}/status`, { headers: readerHeaders });
    assert.equal(status.status, 200, JSON.stringify(status.data));
    assert.equal(status.data.order.status, 'fulfilled');
    assert.equal(status.data.order.paymentProvider, 'paypal');
    assert.equal(status.data.reconciliation.settled, true);

    assert.match(firstOrder.paypalCaptureId, /^CAP-BOOK-/);
    assert.equal(firstOrder.paidAmount, '10.00');
    assert.ok(firstOrder.paidAt);
    assert.equal(memory.entitlements.length, 1);
    assert.equal(memory.entitlements[0].resourceId, memory.book.id);
    assert.equal(memory.entitlements[0].contentLanguage, 'ar');
    assert.equal(memory.storeOrderEvents.rows.some((event) => event.type === 'payment_paid'), true);
    assert.equal(sentEmails.some((message) => message.templateCode === 'order_confirmation'), true);
  });

  await t.test('a signed duplicate webhook settles once; a forged one is refused', async () => {
    const checkout = await checkoutBook('book-paypal-webhook');
    assert.equal(checkout.status, 201, JSON.stringify(checkout.data));
    const order = memory.storeOrders.rows.find((row) => row.id === checkout.data.orderId);
    assert.ok(order);
    const event = captureEvent(order);
    const beforeEntitlements = memory.entitlements.length;

    const first = await sendWebhook(event, 'trans-book-1');
    assert.equal(first.status, 200, JSON.stringify(first.data));
    assert.equal(first.data.received, true);

    const duplicate = await sendWebhook(event, 'trans-book-2');
    assert.equal(duplicate.status, 200, JSON.stringify(duplicate.data));
    assert.equal(duplicate.data.duplicate, true);
    assert.equal(memory.paypalEvents.length, 1);
    assert.equal(memory.entitlements.length, beforeEntitlements + 1);
    assert.equal(order.status, 'fulfilled');
    assert.equal(memory.storeOrderEvents.rows.filter((entry) => entry.orderId === order.id && entry.type === 'payment_paid').length, 1);

    const forged = await sendWebhook(event, 'forged-book-1');
    assert.equal(forged.status, 400, JSON.stringify(forged.data));
    assert.equal(memory.securityEvents.some((entry) => entry.type === 'paypal_webhook_signature_invalid'), true);
    assert.equal(memory.paypalEvents.length, 1);
    assert.equal(order.status, 'fulfilled');

    const refund = {
      id: `WH-REFUND-${order.id}`,
      event_type: 'PAYMENT.CAPTURE.REFUNDED',
      resource_type: 'refund',
      create_time: new Date().toISOString(),
      resource: {
        id: `REF-WH-${order.paypalCaptureId}`,
        status: 'COMPLETED',
        amount: { value: '10.00', currency_code: 'EUR' },
        links: [{
          rel: 'up',
          href: `http://127.0.0.1:${fakePaypal.port}/v2/payments/captures/${order.paypalCaptureId}`
        }]
      }
    };
    const refunded = await sendWebhook(refund, 'trans-book-refund');
    assert.equal(refunded.status, 200, JSON.stringify(refunded.data));
    assert.equal(order.status, 'refunded');
    assert.match(order.paypalRefundId, /^REF-WH-/);
    const refundedEntitlement = memory.entitlements.find((row) => row.orderItemId === order.items[0].id);
    assert.ok(refundedEntitlement.revokedAt);
  });

  await t.test('a capture with a wrong amount is never credited', async () => {
    const checkout = await checkoutBook('book-paypal-mismatch');
    assert.equal(checkout.status, 201, JSON.stringify(checkout.data));
    const order = memory.storeOrders.rows.find((row) => row.id === checkout.data.orderId);
    assert.ok(order);
    const beforeEntitlements = memory.entitlements.length;

    const event = captureEvent(order, {
      id: `WH-BOOK-MISMATCH-${order.id}`,
      resource: {
        id: `CAP-WH-MISMATCH-${order.id}`,
        status: 'COMPLETED',
        custom_id: `store-order-${order.id}`,
        amount: { value: '9.00', currency_code: 'EUR' },
        supplementary_data: { related_ids: { order_id: order.paypalOrderId } }
      }
    });
    const response = await sendWebhook(event, 'trans-book-mismatch');
    assert.equal(response.status, 200, JSON.stringify(response.data));
    assert.equal(order.status, 'amount_mismatch');
    assert.equal(order.paidAt, undefined);
    assert.equal(memory.entitlements.length, beforeEntitlements);
    assert.equal(memory.securityEvents.some((entry) => entry.type === 'payment_amount_mismatch' && entry.severity === 'critical'), true);
    assert.equal(memory.storeOrderEvents.rows.some((entry) => entry.orderId === order.id && entry.type === 'amount_mismatch'), true);
  });

  await t.test('an admin refund sends the PayPal refund and revokes the ebook', async () => {
    assert.equal(firstOrder.status, 'fulfilled');
    const captureId = firstOrder.paypalCaptureId;
    const beforeEntitlements = memory.entitlements.length;

    const response = await request(`/api/v1/admin/store-orders/${firstOrder.id}/refund`, {
      method: 'POST',
      headers: adminHeaders
    });
    assert.equal(response.status, 200, JSON.stringify(response.data));
    assert.equal(response.data.status, 'refunded');
    assert.match(response.data.refundId, /^REFUND-BOOK-/);

    assert.equal(fakePaypal.refunds.length, 1);
    assert.equal(fakePaypal.refunds[0].captureId, captureId);
    assert.equal(fakePaypal.refunds[0].amount.value, '10.00');
    assert.equal(fakePaypal.refunds[0].amount.currency_code, 'EUR');
    assert.equal(firstOrder.status, 'refunded');
    assert.equal(firstOrder.paypalRefundId, response.data.refundId);
    assert.equal(memory.entitlements.length, beforeEntitlements);
    assert.ok(memory.entitlements[0].revokedAt);
    assert.equal(memory.auditLogs.some((entry) => entry.action === 'REFUND_STORE_ORDER'), true);
  });
});
