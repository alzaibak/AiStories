'use strict';

const fetch = require('./support/localFetch');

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
const ADMIN2_ID = 13;
const ADMIN3_ID = 14;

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
  let refundDelayMs = 0;
  const refundWaiters = [];
  const orders = new Map();
  const refunds = [];
  let port = 0;

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', async () => {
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
        for (const notify of refundWaiters.splice(0)) notify();
        if (refundDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, refundDelayMs));
        }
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
      resolve({
        server,
        orders,
        refunds,
        port,
        setRefundDelay: (ms) => { refundDelayMs = Number(ms) || 0; },
        waitForRefund: () => new Promise((resolve) => refundWaiters.push(resolve))
      });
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
    if (value && typeof value === 'object') {
      if (Array.isArray(value[Op.in])) return value[Op.in].includes(row[key]);
      if (value[Op.ne] !== undefined) return row[key] !== value[Op.ne];
      if (value[Op.lt] !== undefined) return row[key] < value[Op.lt];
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
    })],
    [ADMIN2_ID, decorate({
      id: ADMIN2_ID, status: 'ACTIVE', role: 'ADMIN', tokenVersion: 0,
      emailVerifiedAt: new Date('2026-01-01T00:00:00Z'), email: 'admin2@books.test',
      firstName: 'Second admin', language: 'fr'
    })],
    [ADMIN3_ID, decorate({
      id: ADMIN3_ID, status: 'ACTIVE', role: 'SUPER_ADMIN', tokenVersion: 0,
      emailVerifiedAt: new Date('2026-01-01T00:00:00Z'), email: 'admin3@books.test',
      firstName: 'Third admin', language: 'fr'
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

  // `SELECT ... FOR UPDATE` emulation: a locked findByPk waits until the
  // transaction holding the order's lock commits or rolls back.
  const orderLockTails = new Map();
  const acquireOrderLock = (orderId) => {
    const previous = orderLockTails.get(orderId) || Promise.resolve();
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    orderLockTails.set(orderId, previous.then(() => held));
    return previous.then(() => release);
  };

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
      const numericId = Number(id);
      if (options.lock && options.transaction) {
        options.transaction.lockRelease = await acquireOrderLock(numericId);
      }
      const row = orders.find((order) => order.id === numericId) || null;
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

  const refundApprovals = [];
  let refundApprovalSequence = 0;
  let refundApprovalReadDelayMs = 0;
  const orderRefundApprovals = {
    rows: refundApprovals,
    // `SELECT ... WHERE orderId = ? AND status = 'pending'`. The read delay is a
    // test instrument: it widens the window so both approvals really load the
    // same pending row before either of them claims it.
    async findOne({ where } = {}) {
      const row = refundApprovals.find((entry) => matchesWhere(entry, where)) || null;
      const snapshot = row ? { ...row } : null;
      if (refundApprovalReadDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, refundApprovalReadDelayMs));
      }
      return snapshot;
    },
    async create(values) {
      refundApprovalSequence += 1;
      const row = {
        id: refundApprovalSequence,
        status: 'pending',
        createdAt: new Date(),
        approvedAt: null,
        approvedByAdminId: null,
        executedAt: null,
        failureReason: null,
        ...values
      };
      refundApprovals.push(row);
      return row;
    },
    // `UPDATE ... WHERE id = ? AND status = ?`: the status in the WHERE clause
    // decides the winner, never the copy a request loaded before.
    async update(values, { where } = {}) {
      const row = refundApprovals.find((entry) => entry.id === Number(where?.id));
      if (!row || row.status !== where?.status) return [0];
      Object.assign(row, values);
      return [1];
    },
    async findByPk(id) {
      const row = refundApprovals.find((entry) => entry.id === Number(id));
      return row ? { ...row } : null;
    },
    setReadDelay: (ms) => { refundApprovalReadDelayMs = Number(ms) || 0; }
  };

  // File d'e-mails : les webhooks mettent leurs e-mails en file dans leur
  // transaction au lieu de les envoyer. Ce double rejoue immédiatement le
  // processeur (utils/reminders.js) pour conserver les assertions de contenu.
  const queuedEmails = [];
  const scheduledRemindersModel = {
    rows: queuedEmails,
    async bulkCreate(rows) {
      for (const row of rows) {
        if (row.dedupeKey && queuedEmails.some((entry) => entry.dedupeKey === row.dedupeKey)) continue;
        const stored = { id: queuedEmails.length + 1, status: 'pending', ...row };
        queuedEmails.push(stored);
        const { User } = require('../models');
        const { sendTemplateEmail } = require('../utils/email');
        const user = await User.findByPk(row.userId);
        if (!user) continue;
        await sendTemplateEmail({
          templateCode: row.code,
          to: user.email,
          language: user.language,
          variables: {
            ...(row.metadata || {}),
            firstName: user.firstName,
            lastName: user.lastName,
            email: user.email
          },
          purpose: `queue:${row.code}`
        });
        stored.status = 'sent';
      }
      return rows;
    }
  };

  const fakeTransaction = () => {
    const transaction = {
      LOCK: { UPDATE: 'UPDATE' },
      finished: false,
      lockRelease: null,
      releaseLock() {
        if (!this.lockRelease) return;
        const release = this.lockRelease;
        this.lockRelease = null;
        release();
      },
      async commit() { this.finished = true; this.releaseLock(); },
      async rollback() { this.finished = true; this.releaseLock(); }
    };
    return transaction;
  };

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
    refundApprovals,
    orderRefundApprovals,
    scheduledRemindersModel,
    queuedEmails,
    fakeTransaction,
    returnPolicy: {
      // `utils/returns/policy.js` lit d'abord la ligne (O7) : aucune ligne en
      // mémoire, donc `findOrCreate` reste le chemin emprunté.
      async findOne() {
        return null;
      },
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
  delete process.env.STRIPE_SECRET_KEY;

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
  models.OrderRefundApproval = memory.orderRefundApprovals;
  models.ReturnPolicySettings = memory.returnPolicy;
  models.StoreCart = { findOne: async () => null };
  models.StoreCartItem = { destroy: async () => 0 };
  models.Donation = { findAll: async () => [], update: async () => 0 };
  models.sequelize.transaction = async () => memory.fakeTransaction();
  models.ScheduledReminder = memory.scheduledRemindersModel;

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
      jti: `paypal-books-${user.id}-${audience || 'client'}`,
      ...(audience ? { aud: audience } : {})
    }, JWT_SECRET);
    return { Authorization: `Bearer ${token}` };
  };
  const readerHeaders = bearer(READER_ID);
  const adminHeaders = bearer(ADMIN_ID, 'admin');
  const admin2Headers = bearer(ADMIN2_ID, 'admin');
  const admin3Headers = bearer(ADMIN3_ID, 'admin');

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
    const confirmation = sentEmails.find((message) => message.templateCode === 'order_confirmation');
    assert.ok(confirmation);
    assert.match(confirmation.variables.actionUrl, /\/(ar|en|fr)\/orders\/\d+\/thank-you$/);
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

  await t.test('an unapproved PayPal order older than a day is canceled without capture', async () => {
    const checkout = await checkoutBook('book-paypal-cancel');
    assert.equal(checkout.status, 201, JSON.stringify(checkout.data));
    const order = memory.storeOrders.rows.find((row) => row.id === checkout.data.orderId);
    assert.ok(order);
    const paypalOrder = fakePaypal.orders.get(order.paypalOrderId);
    assert.equal(paypalOrder.status, 'CREATED');

    const beforeEntitlements = memory.entitlements.length;
    const beforeEmails = sentEmails.length;
    await order.update({ createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) });

    const reconciliation = await payments.reconcileStalePayments({ olderThanMinutes: 10 });
    assert.equal(reconciliation.orders, 0);
    assert.equal(reconciliation.donations, 0);
    assert.equal(order.status, 'canceled');
    assert.ok(order.canceledAt);
    assert.equal(fakePaypal.orders.get(order.paypalOrderId).capture, null);
    assert.equal(memory.entitlements.length, beforeEntitlements);
    assert.equal(sentEmails.length, beforeEmails);
    assert.equal(memory.storeOrderEvents.rows.some((entry) =>
      entry.orderId === order.id && entry.type === 'order_canceled'), true);
  });

  await t.test('scheduled reconciliation captures an approved order whose webhook was lost', async () => {
    const checkout = await checkoutBook('book-paypal-reconcile');
    assert.equal(checkout.status, 201, JSON.stringify(checkout.data));
    const order = memory.storeOrders.rows.find((row) => row.id === checkout.data.orderId);
    assert.ok(order);
    const approved = await fetch(
      `http://127.0.0.1:${fakePaypal.port}/__test/approve/${encodeURIComponent(order.paypalOrderId)}`,
      { method: 'POST' }
    );
    assert.equal(approved.status, 200);
    assert.equal(order.status, 'pending_payment');
    await order.update({ createdAt: new Date(Date.now() - 20 * 60 * 1000) });

    const beforeEntitlements = memory.entitlements.length;
    const beforeEmails = sentEmails.length;
    const reconciliation = await payments.reconcileStalePayments({ olderThanMinutes: 10 });
    assert.equal(reconciliation.orders, 1);
    assert.equal(reconciliation.donations, 0);
    assert.equal(order.status, 'fulfilled');
    assert.match(order.paypalCaptureId, /^CAP-BOOK-/);
    assert.ok(order.paidAt);
    assert.equal(fakePaypal.orders.get(order.paypalOrderId).status, 'COMPLETED');
    assert.equal(memory.entitlements.length, beforeEntitlements + 1);
    assert.equal(memory.entitlements.at(-1).orderItemId, order.items[0].id);
    assert.equal(memory.storeOrderEvents.rows.some((entry) =>
      entry.orderId === order.id && entry.type === 'payment_paid'), true);
    assert.equal(sentEmails.slice(beforeEmails).some((message) =>
      message.templateCode === 'order_confirmation'), true);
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

  await t.test('a partial PayPal refund then the remaining balance settles once', async () => {
    const checkout = await checkoutBook('book-paypal-partial');
    assert.equal(checkout.status, 201, JSON.stringify(checkout.data));
    const order = memory.storeOrders.rows.find((row) => row.id === checkout.data.orderId);
    assert.ok(order?.paypalOrderId);
    const approved = await fetch(
      `http://127.0.0.1:${fakePaypal.port}/__test/approve/${encodeURIComponent(order.paypalOrderId)}`,
      { method: 'POST' }
    );
    assert.equal(approved.status, 200);
    const captured = await request(`/api/v1/orders/${order.id}/status`, { headers: readerHeaders });
    assert.equal(captured.status, 200, JSON.stringify(captured.data));
    assert.equal(captured.data.order.status, 'fulfilled');
    assert.ok(order.paypalCaptureId);
    const entitlement = memory.entitlements.find((row) => row.orderItemId === order.items[0].id);
    assert.ok(entitlement);

    const partialEvent = {
      id: `WH-PARTIAL-${order.id}`,
      event_type: 'PAYMENT.CAPTURE.REFUNDED',
      resource_type: 'refund',
      create_time: new Date().toISOString(),
      resource: {
        id: `REF-WH-PARTIAL-${order.id}`,
        status: 'COMPLETED',
        amount: { value: '4.00', currency_code: 'EUR' },
        links: [{
          rel: 'up',
          href: `http://127.0.0.1:${fakePaypal.port}/v2/payments/captures/${order.paypalCaptureId}`
        }]
      }
    };
    const partial = await sendWebhook(partialEvent, `trans-partial-${order.id}`);
    assert.equal(partial.status, 200, JSON.stringify(partial.data));
    assert.equal(order.status, 'partially_refunded');
    assert.equal(Number(order.refundedAmount), 4);
    assert.equal(entitlement.revokedAt, null);

    const beforeRefunds = fakePaypal.refunds.length;
    const response = await request(`/api/v1/admin/store-orders/${order.id}/refund`, {
      method: 'POST',
      headers: adminHeaders
    });
    assert.equal(response.status, 200, JSON.stringify(response.data));
    assert.equal(response.data.status, 'refunded');
    assert.equal(fakePaypal.refunds.length, beforeRefunds + 1);
    assert.equal(fakePaypal.refunds.at(-1).captureId, order.paypalCaptureId);
    assert.equal(fakePaypal.refunds.at(-1).amount.value, '6.00');
    assert.equal(order.status, 'refunded');
    assert.equal(Number(order.refundedAmount), 10);
    assert.ok(entitlement.revokedAt);

    const second = await request(`/api/v1/admin/store-orders/${order.id}/refund`, {
      method: 'POST',
      headers: adminHeaders
    });
    assert.equal(second.status, 409);
    assert.equal(second.data.code, 'ORDER_ALREADY_REFUNDED');
    assert.equal(fakePaypal.refunds.length, beforeRefunds + 1);
  });

  await t.test('two concurrent admin refunds send the remaining balance only once', async () => {
    const checkout = await checkoutBook('book-paypal-concurrent');
    assert.equal(checkout.status, 201, JSON.stringify(checkout.data));
    const order = memory.storeOrders.rows.find((row) => row.id === checkout.data.orderId);
    assert.ok(order?.paypalOrderId);
    const approved = await fetch(
      `http://127.0.0.1:${fakePaypal.port}/__test/approve/${encodeURIComponent(order.paypalOrderId)}`,
      { method: 'POST' }
    );
    assert.equal(approved.status, 200);
    const captured = await request(`/api/v1/orders/${order.id}/status`, { headers: readerHeaders });
    assert.equal(captured.status, 200, JSON.stringify(captured.data));
    assert.equal(order.status, 'fulfilled');
    assert.ok(order.paypalCaptureId);
    assert.equal(Number(order.refundedAmount || 0), 0);

    const beforeRefunds = fakePaypal.refunds.length;
    // The first refund is held inside PayPal long enough for the second request
    // to reach the order lock: without it both would read the same balance.
    fakePaypal.setRefundDelay(150);
    const refundArrived = fakePaypal.waitForRefund();
    const first = request(`/api/v1/admin/store-orders/${order.id}/refund`, {
      method: 'POST',
      headers: adminHeaders
    });
    await refundArrived;
    const second = request(`/api/v1/admin/store-orders/${order.id}/refund`, {
      method: 'POST',
      headers: adminHeaders
    });
    const [firstResponse, secondResponse] = await Promise.all([first, second]);
    fakePaypal.setRefundDelay(0);

    assert.deepEqual([firstResponse.status, secondResponse.status].sort(), [200, 409]);
    const refused = firstResponse.status === 409 ? firstResponse : secondResponse;
    assert.equal(refused.data.code, 'ORDER_ALREADY_REFUNDED');
    assert.equal(fakePaypal.refunds.length, beforeRefunds + 1);
    assert.equal(fakePaypal.refunds.at(-1).captureId, order.paypalCaptureId);
    assert.equal(fakePaypal.refunds.at(-1).amount.value, '10.00');
    assert.equal(order.status, 'refunded');
    assert.equal(Number(order.refundedAmount), 10);
    assert.equal(memory.storeOrderEvents.rows.filter((entry) =>
      entry.orderId === order.id && entry.type === 'admin_refund').length, 1);
  });

  await t.test('two simultaneous approvals send a single PayPal refund', async () => {
    // A paid order above the threshold: a single administrator can only open a
    // pending approval, nothing reaches PayPal yet.
    const order = await memory.storeOrders.create({
      userId: READER_ID,
      status: 'paid',
      paymentProvider: 'paypal',
      paypalOrderId: 'PAY-BOOK-APPROVAL',
      paypalCaptureId: 'CAP-BOOK-APPROVAL',
      currency: 'EUR',
      total: '150.00',
      paidAmount: '150.00',
      refundedAmount: 0,
      paidAt: new Date()
    });
    const beforeRefunds = fakePaypal.refunds.length;

    const requested = await request(`/api/v1/admin/store-orders/${order.id}/refund`, {
      method: 'POST',
      headers: adminHeaders
    });
    assert.equal(requested.status, 202, JSON.stringify(requested.data));
    assert.equal(requested.data.approvalRequired, true);
    assert.equal(requested.data.refundId, null);
    assert.equal(requested.data.approval.status, 'pending');
    assert.equal(requested.data.approval.amount, '150.00');
    assert.equal(requested.data.approval.requestedByAdminId, ADMIN_ID);
    assert.equal(memory.refundApprovals.length, 1);
    assert.equal(memory.refundApprovals[0].requestedByAdminId, ADMIN_ID);
    assert.equal(order.status, 'paid', 'the request alone refunds nothing');
    assert.equal(fakePaypal.refunds.length, beforeRefunds, 'the request never reaches PayPal');

    // Both approvals load the same pending row: the conditional claim
    // (UPDATE ... WHERE status = 'pending') alone decides the winner.
    memory.orderRefundApprovals.setReadDelay(200);
    fakePaypal.setRefundDelay(250);
    const first = request(`/api/v1/admin/store-orders/${order.id}/refund/approval`, {
      method: 'POST',
      headers: admin2Headers,
      body: { decision: 'approve' }
    });
    const second = request(`/api/v1/admin/store-orders/${order.id}/refund/approval`, {
      method: 'POST',
      headers: admin3Headers,
      body: { decision: 'approve' }
    });
    const [firstResponse, secondResponse] = await Promise.all([first, second]);
    memory.orderRefundApprovals.setReadDelay(0);
    fakePaypal.setRefundDelay(0);

    assert.deepEqual([firstResponse.status, secondResponse.status].sort(), [200, 409]);
    const won = firstResponse.status === 200 ? firstResponse : secondResponse;
    const lost = firstResponse.status === 409 ? firstResponse : secondResponse;
    const winnerAdminId = firstResponse.status === 200 ? ADMIN2_ID : ADMIN3_ID;

    assert.equal(won.data.status, 'refunded');
    assert.match(won.data.refundId, /^REFUND-BOOK-/);
    assert.equal(won.data.approvalId, requested.data.approval.id);
    assert.equal(lost.data.code, 'REFUND_APPROVAL_NOT_PENDING');
    assert.equal(lost.data.message, 'This refund is no longer awaiting approval.');

    assert.equal(fakePaypal.refunds.length, beforeRefunds + 1, 'a single PayPal execution');
    assert.equal(fakePaypal.refunds.at(-1).captureId, order.paypalCaptureId);
    assert.equal(fakePaypal.refunds.at(-1).amount.value, '150.00');
    assert.equal(fakePaypal.refunds.at(-1).amount.currency_code, 'EUR');
    assert.equal(order.status, 'refunded');
    assert.equal(Number(order.refundedAmount), 150);
    assert.equal(memory.refundApprovals[0].status, 'executed');
    assert.equal(memory.refundApprovals[0].approvedByAdminId, winnerAdminId);
    assert.notEqual(memory.refundApprovals[0].approvedByAdminId, ADMIN_ID);
    assert.equal(memory.refundApprovals[0].failureReason, null, 'the loser records no failure');
    assert.equal(memory.storeOrderEvents.rows.filter((entry) =>
      entry.orderId === order.id && entry.type === 'admin_refund').length, 1);
    assert.equal(memory.auditLogs.filter((entry) =>
      entry.action === 'REFUND_STORE_ORDER' && entry.entityId === String(order.id)).length, 1);
  });
});
