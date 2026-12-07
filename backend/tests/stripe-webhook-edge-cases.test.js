const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const Stripe = require('stripe');
const { Op } = require('sequelize');
const models = require('../models');
const { stripeWebhookHandler } = require('../routes/payments');

// Tous les cas ci-dessous utilisent des signatures calculées localement et des
// modèles simulés : aucun appel à l'API Stripe, aucune ligne écrite en base.
const TEST_SECRET_KEY = 'sk_test_stripe_edge_cases';
const TEST_WEBHOOK_SECRET = 'whsec_stripe_edge_cases';
const previousEnvironment = {
  STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
  STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET
};

test.beforeEach(() => {
  process.env.STRIPE_SECRET_KEY = TEST_SECRET_KEY;
  process.env.STRIPE_WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;
});

test.after(() => {
  for (const [name, value] of Object.entries(previousEnvironment)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

function sign(payload) {
  return Stripe.webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_WEBHOOK_SECRET });
}

function fakeTransaction() {
  const transaction = {
    LOCK: { UPDATE: 'UPDATE' },
    finished: false,
    committed: false,
    rolledBack: false,
    commit: async () => { transaction.committed = true; transaction.finished = true; },
    rollback: async () => { transaction.rolledBack = true; transaction.finished = true; }
  };
  return transaction;
}

function webhookRequest(rawBody, signature) {
  return {
    method: 'POST',
    originalUrl: '/api/v1/payments/webhook',
    url: '/api/v1/payments/webhook',
    ip: '127.0.0.1',
    headers: {},
    body: rawBody,
    get(name) {
      return String(name).toLowerCase() === 'stripe-signature' ? signature : undefined;
    }
  };
}

async function invokeWebhook({ payload, rawBody, signature, omitSignature = false, secret } = {}) {
  // La signature est calculée avec le secret courant, avant toute modification
  // de l'environnement (le cas « secret absent » supprime la variable ensuite).
  const header = omitSignature ? undefined : (signature ?? sign(payload));

  if (secret === null) delete process.env.STRIPE_WEBHOOK_SECRET;
  else if (secret !== undefined) process.env.STRIPE_WEBHOOK_SECRET = secret;
  const request = webhookRequest(rawBody ?? Buffer.from(payload), header);
  const response = { status: 200, body: undefined };
  const reply = {
    status(value) { response.status = value; return this; },
    json(value) { response.body = value; return this; }
  };
  await stripeWebhookHandler(request, reply);
  return response;
}

function stubModels(context, patches) {
  const restore = [];
  for (const [path, replacement] of Object.entries(patches)) {
    const [modelName, method] = path.split('.');
    restore.push([modelName, method, models[modelName][method]]);
    models[modelName][method] = replacement;
  }
  context.after(() => {
    for (const [modelName, method, original] of restore) models[modelName][method] = original;
  });
}

function eventPayload(overrides = {}) {
  return JSON.stringify({
    id: 'evt_edge_case',
    object: 'event',
    type: 'customer.created',
    data: { object: { id: 'cus_edge', metadata: {} } },
    ...overrides
  });
}

function checkoutSession(overrides = {}) {
  return {
    id: 'cs_test_order',
    mode: 'payment',
    payment_status: 'paid',
    amount_total: 2000,
    currency: 'eur',
    metadata: { orderId: '42' },
    ...overrides
  };
}

test('un webhook sans signature Stripe est refusé avant toute ouverture de transaction', async (context) => {
  let transactionOpened = false;
  stubModels(context, {
    'sequelize.transaction': async () => {
      transactionOpened = true;
      return fakeTransaction();
    }
  });

  const response = await invokeWebhook({ payload: eventPayload(), omitSignature: true });

  assert.equal(response.status, 400);
  assert.match(response.body.message, /signature/i);
  assert.equal(transactionOpened, false);
});

test('un corps déjà analysé en JSON est refusé : la route exige le corps brut', async () => {
  const payload = eventPayload();
  const response = await invokeWebhook({ payload, rawBody: JSON.parse(payload) });

  assert.equal(response.status, 400);
  assert.match(response.body.message, /raw request body/i);
});

test('la route webhook garde express.raw avant le parseur JSON global', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const stripeRaw = source.indexOf("app.post('/api/v1/payments/webhook', express.raw");
  const paypalRaw = source.indexOf("app.post('/api/v1/payments/paypal/webhook', express.raw");
  const globalJson = source.indexOf('app.use(express.json(');

  assert.ok(stripeRaw > -1, 'la route webhook Stripe doit monter express.raw');
  assert.ok(paypalRaw > -1, 'la route webhook PayPal doit monter express.raw');
  assert.ok(globalJson > -1, 'express.json doit rester monté globalement');
  assert.ok(stripeRaw < globalJson, 'express.raw doit précéder express.json pour le webhook Stripe');
  assert.ok(paypalRaw < globalJson, 'express.raw doit précéder express.json pour le webhook PayPal');
});

test('un corps modifié après signature est rejeté et journalisé comme événement critique', async (context) => {
  const signedPayload = eventPayload({
    id: 'evt_tampered',
    data: { object: { id: 'cus_1', amount_total: 2000, metadata: { orderId: '42' } } }
  });
  const signature = sign(signedPayload);
  const alteredPayload = eventPayload({
    id: 'evt_tampered',
    data: { object: { id: 'cus_1', amount_total: 1, metadata: { orderId: '42' } } }
  });

  const securityEvents = [];
  stubModels(context, {
    'SecurityEvent.create': async (values) => {
      securityEvents.push(values);
      return { severity: 'warning' };
    }
  });

  const response = await invokeWebhook({ payload: alteredPayload, signature });

  assert.equal(response.status, 400);
  assert.equal(securityEvents.length, 1);
  assert.equal(securityEvents[0].type, 'stripe_webhook_signature_invalid');
  assert.equal(securityEvents[0].severity, 'critical');
});

test('sans STRIPE_WEBHOOK_SECRET le point d’entrée répond 503 au lieu de faire confiance au corps', async () => {
  const response = await invokeWebhook({ payload: eventPayload(), secret: null });

  assert.equal(response.status, 503);
  assert.equal(response.body.code, 'PAYMENTS_UNAVAILABLE');
});

test('rejouer un événement déjà traité répond « duplicate » sans toucher à une commande', async (context) => {
  const orderLookups = [];
  const stripeEventUpdates = [];
  stubModels(context, {
    'sequelize.transaction': async () => fakeTransaction(),
    'StripeEvent.findOrCreate': async () => [{
      update: async (values) => { stripeEventUpdates.push(values); }
    }, true],
    'ProcessedWebhookEvent.findOrCreate': async () => [{}, false],
    'StoreOrder.findByPk': async () => {
      orderLookups.push('findByPk');
      return null;
    }
  });

  const response = await invokeWebhook({ payload: eventPayload() });

  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { received: true, duplicate: true });
  assert.equal(orderLookups.length, 0);
  assert.equal(stripeEventUpdates[0].status, 'processed');
});

test('un échec de paiement tardif ne rétrograde pas une commande déjà payée', async (context) => {
  const queries = [];
  const transaction = fakeTransaction();
  stubModels(context, {
    'sequelize.transaction': async () => transaction,
    'StripeEvent.findOrCreate': async () => [{ update: async () => {} }, true],
    'ProcessedWebhookEvent.findOrCreate': async () => [{}, true],
    'StoreOrder.findOne': async (options) => {
      queries.push(options);
      return null;
    },
    'StoreOrder.update': async () => {
      throw new Error('A paid order must not be downgraded');
    },
    'StoreOrderEvent.create': async () => {
      throw new Error('No order event may be written for a non-pending order');
    }
  });

  const payload = eventPayload({
    id: 'evt_late_failure',
    type: 'payment_intent.payment_failed',
    data: { object: { id: 'pi_late', metadata: {} } }
  });
  const response = await invokeWebhook({ payload });

  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { received: true });
  assert.equal(queries.length, 1);
  assert.deepEqual(queries[0].where.status[Op.in], ['pending', 'pending_payment']);
  assert.equal(transaction.committed, true);
});

test('un second événement payé pour la même session n’accorde pas un second droit', async (context) => {
  const order = {
    id: 42,
    status: 'paid',
    total: '20.00',
    totalMinor: 2000,
    currency: 'EUR',
    userId: 7,
    updates: [],
    update: async (values) => { order.updates.push(values); }
  };
  let entitlementCreates = 0;
  stubModels(context, {
    'sequelize.transaction': async () => fakeTransaction(),
    'StripeEvent.findOrCreate': async () => [{ update: async () => {} }, true],
    'ProcessedWebhookEvent.findOrCreate': async () => [{}, true],
    'StoreOrder.findByPk': async () => order,
    'Entitlement.create': async () => {
      entitlementCreates += 1;
      return {};
    },
    'StoreOrderItem.findAll': async () => {
      throw new Error('An already paid order must not be fulfilled twice');
    }
  });

  const payload = eventPayload({
    id: 'evt_second_paid',
    type: 'checkout.session.completed',
    data: { object: checkoutSession() }
  });
  const response = await invokeWebhook({ payload });

  assert.equal(response.status, 200);
  assert.equal(entitlementCreates, 0);
  assert.deepEqual(order.updates, []);
});

test('une commande inconnue est acquittée en 200 avec une alerte, sans réessai Stripe', async (context) => {
  const transaction = fakeTransaction();
  const securityEvents = [];
  const stripeEventUpdates = [];
  stubModels(context, {
    'sequelize.transaction': async () => transaction,
    'StripeEvent.findOrCreate': async () => [{
      update: async (values) => { stripeEventUpdates.push(values); }
    }, true],
    'ProcessedWebhookEvent.findOrCreate': async () => [{}, true],
    'StripeEvent.update': async () => {
      throw new Error('A missing order is a permanent event and must not be marked failed');
    },
    'SecurityEvent.create': async (values) => {
      securityEvents.push(values);
      // Sévérité abaissée dans la doublure uniquement, pour ne pas déclencher
      // l'envoi d'une alerte réelle pendant les tests.
      return { severity: 'warning' };
    },
    'StoreOrder.findByPk': async () => null,
    'StoreOrder.update': async () => {
      throw new Error('No order update is possible when the order does not exist');
    }
  });

  const payload = eventPayload({
    id: 'evt_unknown_order',
    type: 'checkout.session.completed',
    data: { object: checkoutSession({ id: 'cs_unknown', metadata: { orderId: '999999' } }) }
  });
  const response = await invokeWebhook({ payload });

  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { received: true });
  assert.equal(transaction.committed, true);
  assert.equal(transaction.rolledBack, false);
  assert.equal(securityEvents.length, 1);
  assert.equal(securityEvents[0].type, 'stripe_order_not_found');
  assert.equal(securityEvents[0].severity, 'high');
  assert.equal(securityEvents[0].metadata.orderId, 999999);
  assert.equal(stripeEventUpdates[0].status, 'processed');
});

test('une panne en cours de traitement annule la transaction et laisse l’événement rejouable', async (context) => {
  const transaction = fakeTransaction();
  const failureMarkers = [];
  stubModels(context, {
    'sequelize.transaction': async () => transaction,
    'StripeEvent.findOrCreate': async () => [{ update: async () => {} }, true],
    'ProcessedWebhookEvent.findOrCreate': async () => [{}, true],
    'StripeEvent.update': async (values) => {
      failureMarkers.push(values);
      return [1];
    },
    'StoreOrder.findByPk': async () => {
      throw new Error('connection lost');
    }
  });

  const payload = eventPayload({
    id: 'evt_database_failure',
    type: 'checkout.session.completed',
    data: { object: checkoutSession() }
  });
  const response = await invokeWebhook({ payload });

  assert.equal(response.status, 500);
  assert.equal(transaction.rolledBack, true);
  assert.equal(transaction.committed, false);
  assert.equal(failureMarkers.length, 1);
  assert.equal(failureMarkers[0].status, 'failed');
  assert.match(String(failureMarkers[0].error), /connection lost/);
});
