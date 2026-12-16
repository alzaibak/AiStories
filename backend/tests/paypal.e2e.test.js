'use strict';

const fetch = require('./support/localFetch');

/**
 * Parcours PayPal de bout en bout, sans MySQL ni vrai PayPal.
 *
 * - Le routeur Express des paiements est monté pour de vrai et interrogé en HTTP.
 * - Le client PayPal REST (utils/paypal.js) parle à un faux serveur HTTP local
 *   via PAYPAL_API_BASE : jeton, ordre, capture, vérification de webhook, remboursement.
 * - Les modèles sont des doubles en mémoire : ce test ne touche jamais la base
 *   MySQL du site et ne dépend d'aucune donnée de production.
 *
 * Parcours : création d'ordre, capture au retour, webhook signé idempotent,
 * montant incohérent, remboursement admin.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const express = require('express');
const jwt = require('jsonwebtoken');
const { Op } = require('sequelize');

const JWT_SECRET = 'j'.repeat(64);
const PAYPAL_WEBHOOK_ID = 'WH-TEST-E2E';
const READER_ID = 5;
const ADMIN_ID = 9;

/* ── Faux serveur PayPal local (PAYPAL_API_BASE) ────────────────────────── */

function orderPayload(order) {
  const purchaseUnit = {
    reference_id: `donation-${order.custom_id}`,
    custom_id: order.custom_id,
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
        return send(200, { access_token: 'A21.e2e', token_type: 'Bearer', expires_in: 3600 });
      }

      if (url === '/v2/checkout/orders' && method === 'POST') {
        const payload = parse();
        const unit = payload.purchase_units?.[0] || {};
        orderSequence += 1;
        const order = {
          id: `PAY-ORDER-${orderSequence}`,
          status: 'CREATED',
          custom_id: unit.custom_id || null,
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
          id: `CAP-${captureSequence}`,
          status: 'COMPLETED',
          amount: order.amount,
          custom_id: order.custom_id,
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
        if (String(payload.transmission_id || '').startsWith('network')) {
          // Simulate a network outage during signature verification: drop the
          // connection so the PayPal client gets a transport error, not a 200.
          return res.destroy();
        }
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
          id: `REFUND-${refundSequence}`,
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

      if (url === '/__test/state' && method === 'GET') {
        return send(200, {
          orders: [...orders.values()].map(orderPayload),
          refunds
        });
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
  return row;
}

function matchesWhere(row, where) {
  return Object.entries(where || {}).every(([key, value]) => {
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      if (Op.ne in value) return row[key] !== value[Op.ne];
      if (Op.lt in value) return new Date(row[key]) < new Date(value[Op.lt]);
      if (Op.in in value) return value[Op.in].includes(row[key]);
    }
    return row[key] === value;
  });
}

function createMemoryModels() {
  const users = new Map([
    [READER_ID, decorate({
      id: READER_ID, status: 'ACTIVE', role: 'READER', tokenVersion: 0,
      emailVerifiedAt: new Date('2026-01-01T00:00:00Z'), email: 'reader@test.local',
      firstName: 'Amina', language: 'fr'
    })],
    [ADMIN_ID, decorate({
      id: ADMIN_ID, status: 'ACTIVE', role: 'ADMIN', tokenVersion: 0,
      emailVerifiedAt: new Date('2026-01-01T00:00:00Z'), email: 'admin@test.local',
      firstName: 'Admin', language: 'fr'
    })]
  ]);

  const campaigns = new Map([
    [1, decorate({
      id: 1, slug: 'campagne-test', status: 'active', currency: 'EUR',
      goalAmount: '100.00', targetUnits: 10, costPerUnit: '10.00',
      campaignType: 'amount_goal', allowCustomAmount: true, minAmount: 1,
      maxAmount: 1000, overfundingPolicy: 'close', startsAt: null, endsAt: null,
      allowRecurring: false, allowAnonymous: true,
      translations: { ar: { title: 'Campagne test' }, fr: { title: 'Campagne test' } },
      raisedAmount: '0.00', sponsoredUnits: 0, sponsoredBooksCount: 0, donorCount: 0
    })]
  ]);

  const donations = [];
  let donationSequence = 0;
  const withCampaign = (row) => {
    if (row && row.campaignId) row.campaign = campaigns.get(row.campaignId) || null;
    return row;
  };

  const donationsModel = {
    rows: donations,
    async create(values) {
      donationSequence += 1;
      const row = decorate({ id: donationSequence, ...values });
      donations.push(row);
      return row;
    },
    async findByPk(id, options) {
      const row = donations.find((entry) => entry.id === Number(id)) || null;
      return options?.include ? withCampaign(row) : row;
    },
    async findOne({ where } = {}) {
      return withCampaign(donations.find((row) => matchesWhere(row, where)) || null);
    },
    async findAll({ where } = {}) {
      return donations.filter((row) => matchesWhere(row, where)).map(withCampaign);
    },
    async count({ where } = {}) {
      return donations.filter((row) => matchesWhere(row, where)).length;
    },
    async update(values, { where } = {}) {
      const rows = donations.filter((row) => matchesWhere(row, where));
      for (const row of rows) Object.assign(row, values);
      return rows.length;
    }
  };

  const campaignsModel = {
    rows: campaigns,
    async findByPk(id) {
      return campaigns.get(Number(id)) || null;
    },
    async findAll() {
      return [...campaigns.values()];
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

  const fakeTransaction = () => ({
    LOCK: { UPDATE: 'UPDATE' },
    finished: false,
    async commit() { this.finished = true; },
    async rollback() { this.finished = true; }
  });

  return {
    users,
    campaigns,
    donations,
    donationsModel,
    campaignsModel,
    paypalEvents,
    paypalEventsModel,
    securityEvents,
    securityEventsModel,
    auditLogs,
    auditLogsModel,
    scheduledRemindersModel,
    queuedEmails,
    fakeTransaction
  };
}

/* ── Application HTTP de test ───────────────────────────────────────────── */

function buildTestApi({ payments, donationPlans }) {
  const app = express();
  app.post(
    '/api/v1/payments/paypal/webhook',
    express.raw({ type: 'application/json' }),
    payments.paypalWebhookHandler
  );
  app.use(express.json());
  app.use('/api/v1', payments.router);
  app.use('/api/v1', donationPlans);
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    res.status(error.status || 500).json({ message: error.message, code: error.code });
  });
  return app;
}

/* ── Le parcours ───────────────────────────────────────────────────────── */

test('PayPal donations: order, capture, signed webhook, mismatch and refund', async (t) => {
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET_KEY = JWT_SECRET;
  process.env.CLIENT_URL = 'http://127.0.0.1:8080';
  process.env.ADMIN_URL = 'http://127.0.0.1:8081';
  process.env.PAYPAL_CLIENT_ID = 'paypal-test-client';
  process.env.PAYPAL_CLIENT_SECRET = 'paypal-test-secret';
  process.env.PAYPAL_WEBHOOK_ID = PAYPAL_WEBHOOK_ID;
  process.env.SECURITY_ALERT_EMAIL = 'security@test.local';

  const fakePaypal = await startFakePaypal();
  process.env.PAYPAL_API_BASE = `http://127.0.0.1:${fakePaypal.port}`;

  const memory = createMemoryModels();
  const models = require('../models');
  models.User = {
    findByPk: async (id) => memory.users.get(Number(id)) || null,
    findAll: async () => []
  };
  models.Donation = memory.donationsModel;
  models.DonationCampaign = memory.campaignsModel;
  models.PaypalEvent = memory.paypalEventsModel;
  models.SecurityEvent = memory.securityEventsModel;
  models.AuditLog = memory.auditLogsModel;
  models.CampaignItem = { findAll: async () => [] };
  models.DonationTier = { findOne: async () => null };
  models.sequelize.transaction = async () => memory.fakeTransaction();
  models.ScheduledReminder = memory.scheduledRemindersModel;

  const email = require('../utils/email');
  const sentEmails = [];
  email.sendTemplateEmail = async (options) => {
    sentEmails.push(options);
    return true;
  };

  const authorization = require('../middleware/authorization');
  assert.equal(typeof authorization.authenticate, 'function');
  const payments = require('../routes/payments');
  const donationPlans = require('../routes/donationPlans');

  const app = buildTestApi({
    payments,
    donationPlans: donationPlans.router || donationPlans
  });
  const apiServer = http.createServer(app);
  apiServer.listen(0, '127.0.0.1');
  await once(apiServer, 'listening');
  const apiPort = apiServer.address().port;
  const base = `http://127.0.0.1:${apiPort}`;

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
      jti: `paypal-${user.id}-${audience || 'client'}`,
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
    return { status: response.status, data, headers: response.headers };
  };

  const fakeRequest = async (path, { method = 'GET' } = {}) => {
    const response = await fetch(`http://127.0.0.1:${fakePaypal.port}${path}`, { method });
    return { status: response.status, data: await response.json() };
  };

  const receiptEmails = () => sentEmails.filter((message) => message.templateCode === 'donation_receipt');
  const securityEvent = (type) => memory.securityEvents.find((event) => event.type === type);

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

  await t.test('campaign checkout creates a PayPal order', async () => {
    const response = await request('/api/v1/donation-campaigns/1/checkout', {
      method: 'POST',
      headers: readerHeaders,
      body: { amount: 20, method: 'paypal', language: 'fr' }
    });
    assert.equal(response.status, 201, JSON.stringify(response.data));
    assert.match(response.data.checkoutUrl, /checkoutnow\?token=PAY-ORDER-1/);
    assert.equal(response.data.amount, '20.00');
    assert.equal(response.data.unitsSponsored, 2);

    const donation = memory.donations.find((row) => row.id === response.data.donationId);
    assert.equal(donation.status, 'pending');
    assert.equal(donation.source, 'paypal');
    assert.equal(donation.paypalOrderId, 'PAY-ORDER-1');
    assert.equal(donation.amount, '20.00');
    assert.equal(donation.unitsSponsored, 2);

    const order = fakePaypal.orders.get('PAY-ORDER-1');
    assert.equal(order.custom_id, String(donation.id));
    assert.equal(order.amount.value, '20.00');
    assert.equal(order.amount.currency_code, 'EUR');
  });

  await t.test('return captures the approved order and marks the donation paid', async () => {
    const donation = memory.donations.find((row) => row.paypalOrderId === 'PAY-ORDER-1');
    const approved = await fakeRequest('/__test/approve/PAY-ORDER-1', { method: 'POST' });
    assert.equal(approved.status, 200);

    const status = await request(`/api/v1/payments/donations/${donation.id}/status`, {
      headers: readerHeaders
    });
    assert.equal(status.status, 200, JSON.stringify(status.data));
    assert.equal(status.data.status, 'paid');

    assert.equal(donation.status, 'paid');
    assert.match(donation.paypalCaptureId || '', /^CAP-/);
    assert.equal(donation.paypalOrderId, 'PAY-ORDER-1');
    assert.ok(donation.paidAt);

    const campaign = memory.campaigns.get(1);
    assert.equal(campaign.raisedAmount, '20.00');
    assert.equal(campaign.sponsoredUnits, 2);
    assert.equal(campaign.donorCount, 1);
    assert.equal(campaign.status, 'active');
    assert.equal(receiptEmails().length, 1);
    assert.match(receiptEmails()[0].variables.actionUrl, /\/fr\/donation-campaigns\/campagne-test$/);
  });

  await t.test('signed webhook is idempotent and a forged one is refused', async () => {
    const checkout = await request('/api/v1/donations/checkout', {
      method: 'POST',
      headers: readerHeaders,
      body: { amount: 10, method: 'paypal', language: 'fr' }
    });
    assert.equal(checkout.status, 201, JSON.stringify(checkout.data));
    const donation = memory.donations.find((row) => row.id === checkout.data.donationId);
    assert.equal(donation.status, 'pending');
    assert.equal(donation.source, 'paypal');

    const event = {
      id: 'WH-EVT-PLATFORM-1',
      event_type: 'PAYMENT.CAPTURE.COMPLETED',
      resource: {
        id: 'CAP-WEBHOOK-1',
        status: 'COMPLETED',
        custom_id: String(donation.id),
        amount: { value: '10.00', currency_code: 'EUR' },
        supplementary_data: { related_ids: { order_id: donation.paypalOrderId } }
      }
    };

    const first = await sendWebhook(event, 'trans-webhook-1');
    assert.equal(first.status, 200, JSON.stringify(first.data));
    assert.equal(first.data.received, true);
    assert.equal(donation.status, 'paid');
    assert.equal(donation.paypalCaptureId, 'CAP-WEBHOOK-1');
    assert.equal(memory.paypalEvents.length, 1);
    assert.equal(receiptEmails().length, 2);
    const campaignRaised = memory.campaigns.get(1).raisedAmount;
    assert.equal(campaignRaised, '20.00');

    const second = await sendWebhook(event, 'trans-webhook-2');
    assert.equal(second.status, 200, JSON.stringify(second.data));
    assert.equal(second.data.duplicate, true);
    assert.equal(donation.status, 'paid');
    assert.equal(memory.paypalEvents.length, 1);
    assert.equal(receiptEmails().length, 2);
    assert.equal(memory.campaigns.get(1).raisedAmount, campaignRaised);

    const forged = await sendWebhook(event, 'forged-1');
    assert.equal(forged.status, 400, JSON.stringify(forged.data));
    assert.ok(securityEvent('paypal_webhook_signature_invalid'));
    assert.equal(donation.status, 'paid');
    assert.equal(memory.paypalEvents.length, 1);

    // PayPal retries 5xx, but never retries a 4xx: a temporary outage must
    // not be mistaken for a forged signature and silently drop the payment.
    const outage = await sendWebhook(event, 'network-1');
    assert.equal(outage.status, 500, JSON.stringify(outage.data));
    assert.equal(outage.data.code, 'PAYPAL_WEBHOOK_VERIFICATION_UNAVAILABLE');
    assert.equal(donation.status, 'paid');
    assert.equal(memory.paypalEvents.length, 1);
  });

  await t.test('a capture with a wrong amount is never credited', async () => {
    const checkout = await request('/api/v1/donation-campaigns/1/checkout', {
      method: 'POST',
      headers: readerHeaders,
      body: { amount: 5, method: 'paypal', language: 'fr' }
    });
    assert.equal(checkout.status, 201, JSON.stringify(checkout.data));
    const donation = memory.donations.find((row) => row.id === checkout.data.donationId);
    const before = receiptEmails().length;

    const event = {
      id: 'WH-EVT-MISMATCH-1',
      event_type: 'PAYMENT.CAPTURE.COMPLETED',
      resource: {
        id: 'CAP-MISMATCH-1',
        status: 'COMPLETED',
        custom_id: String(donation.id),
        amount: { value: '6.00', currency_code: 'EUR' },
        supplementary_data: { related_ids: { order_id: donation.paypalOrderId } }
      }
    };
    const response = await sendWebhook(event, 'trans-mismatch-1');
    assert.equal(response.status, 200, JSON.stringify(response.data));
    assert.equal(donation.status, 'amount_mismatch');
    assert.equal(donation.paidAt, undefined);
    assert.equal(donation.paypalCaptureId, 'CAP-MISMATCH-1');
    assert.equal(memory.campaigns.get(1).raisedAmount, '20.00');
    assert.equal(receiptEmails().length, before);
    const warning = securityEvent('donation_amount_mismatch');
    assert.ok(warning);
    assert.equal(warning.severity, 'critical');
  });

  await t.test('admin refund sends the PayPal refund and recomputes progress', async () => {
    const donation = memory.donations.find((row) => row.paypalOrderId === 'PAY-ORDER-1');
    assert.equal(donation.status, 'paid');
    const captureId = donation.paypalCaptureId;

    const response = await request(`/api/v1/admin/money/donations/${donation.id}/refund`, {
      method: 'POST',
      headers: adminHeaders
    });
    assert.equal(response.status, 200, JSON.stringify(response.data));
    assert.equal(response.data.status, 'refunded');
    assert.equal(donation.status, 'refunded');

    assert.equal(fakePaypal.refunds.length, 1);
    assert.equal(fakePaypal.refunds[0].captureId, captureId);
    assert.equal(fakePaypal.refunds[0].amount.value, '20.00');
    assert.equal(fakePaypal.refunds[0].amount.currency_code, 'EUR');

    const campaign = memory.campaigns.get(1);
    assert.equal(campaign.raisedAmount, '0.00');
    assert.equal(campaign.sponsoredUnits, 0);
    assert.equal(campaign.donorCount, 0);
    assert.ok(memory.auditLogs.some((entry) => entry.action === 'REFUND_DONATION'));
  });

  await t.test('a return capture that completes the campaign notifies its creator', async () => {
    const campaign = memory.campaigns.get(1);
    campaign.createdBy = ADMIN_ID;
    campaign.status = 'active';
    campaign.goalAmount = '25.00';

    const before = sentEmails.filter((message) => message.templateCode === 'campaign_completed').length;
    const checkout = await request('/api/v1/donation-campaigns/1/checkout', {
      method: 'POST',
      headers: readerHeaders,
      body: { amount: 30, method: 'paypal', language: 'fr' }
    });
    assert.equal(checkout.status, 201, JSON.stringify(checkout.data));

    const token = decodeURIComponent(checkout.data.checkoutUrl.split('token=')[1]);
    const approved = await fakeRequest(`/__test/approve/${token}`, { method: 'POST' });
    assert.equal(approved.status, 200);

    const status = await request(`/api/v1/payments/donations/${checkout.data.donationId}/status`, {
      headers: readerHeaders
    });
    assert.equal(status.status, 200, JSON.stringify(status.data));
    assert.equal(status.data.status, 'paid');
    assert.equal(campaign.status, 'completed');
    assert.equal(campaign.raisedAmount, '30.00');

    const completions = sentEmails.filter((message) => message.templateCode === 'campaign_completed');
    assert.equal(completions.length, before + 1);
    assert.equal(completions.at(-1).to, 'admin@test.local');
    assert.equal(completions.at(-1).language, 'fr');
    assert.match(completions.at(-1).variables.actionUrl, /\/fr\/donation-campaigns\/campagne-test$/);
  });

  await t.test('scheduled reconciliation completes the campaign and announces it once', async () => {
    const campaign = memory.campaigns.get(1);
    campaign.createdBy = ADMIN_ID;
    campaign.status = 'active';
    campaign.goalAmount = (Number(campaign.raisedAmount) + 5).toFixed(2);

    // This run must not look at the store-order model of the real database.
    const storeOrderModel = models.StoreOrder;
    models.StoreOrder = { findAll: async () => [] };
    t.after(() => { models.StoreOrder = storeOrderModel; });

    const checkout = await request('/api/v1/donation-campaigns/1/checkout', {
      method: 'POST',
      headers: readerHeaders,
      body: { amount: 10, method: 'paypal', language: 'fr' }
    });
    assert.equal(checkout.status, 201, JSON.stringify(checkout.data));
    const donation = memory.donations.find((row) => row.id === checkout.data.donationId);
    const token = decodeURIComponent(checkout.data.checkoutUrl.split('token=')[1]);
    const approved = await fakeRequest(`/__test/approve/${token}`, { method: 'POST' });
    assert.equal(approved.status, 200);
    // Only a donation older than the reconciliation window is retried.
    await donation.update({ createdAt: new Date(Date.now() - 20 * 60 * 1000) });

    const before = sentEmails.filter((message) => message.templateCode === 'campaign_completed').length;
    const receiptsBefore = sentEmails.filter((message) => message.templateCode === 'donation_receipt').length;

    const first = await payments.reconcileStalePayments({ olderThanMinutes: 10 });
    assert.equal(first.donations, 1);
    assert.equal(donation.status, 'paid');
    assert.equal(campaign.status, 'completed');
    assert.equal(sentEmails.filter((message) => message.templateCode === 'donation_receipt').length, receiptsBefore + 1);

    const completions = sentEmails.filter((message) => message.templateCode === 'campaign_completed');
    assert.equal(completions.length, before + 1);
    assert.equal(completions.at(-1).to, 'admin@test.local');
    assert.match(completions.at(-1).variables.actionUrl, /\/fr\/donation-campaigns\/campagne-test$/);

    const second = await payments.reconcileStalePayments({ olderThanMinutes: 10 });
    assert.equal(second.donations, 0);
    assert.equal(donation.status, 'paid');
    assert.equal(sentEmails.filter((message) => message.templateCode === 'campaign_completed').length, before + 1);
  });
});
