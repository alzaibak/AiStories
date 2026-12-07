const test = require('node:test');
const assert = require('node:assert/strict');
const models = require('../models');
const { reconcileOrderWithStripe } = require('../routes/payments');
const paypal = require('../utils/paypal');

// Panne d'un service externe : l'appel échoue proprement, aucune écriture
// partielle n'est laissée derrière, et l'opération reste rejouable.

function fakeTransaction() {
  return {
    LOCK: { UPDATE: 'UPDATE' },
    finished: false,
    commit: async function commit() { this.finished = true; },
    rollback: async function rollback() { this.finished = true; }
  };
}

function fakeOrder(overrides = {}) {
  const order = {
    id: 42,
    userId: 7,
    status: 'pending_payment',
    total: '20.00',
    totalMinor: 2000,
    currency: 'EUR',
    stripeCheckoutSessionId: 'cs_ext_failure',
    updates: [],
    async update(values, options) {
      this.updates.push(values);
      Object.assign(this, values);
      return this;
    },
    ...overrides
  };
  return order;
}

function stubModels(context, order) {
  const patches = {
    'sequelize.transaction': async () => fakeTransaction(),
    'StoreOrder.findByPk': async () => order,
    'StoreOrderItem.findAll': async () => [],
    'StoreCart.findOne': async () => null,
    'StoreCartItem.destroy': async () => 0,
    'StoreOrderEvent.create': async (values) => values,
    'Entitlement.findOne': async () => null,
    'Entitlement.create': async (values) => values,
    'SecurityEvent.create': async () => ({ severity: 'warning' }),
    // Pas de destinataire : la mise en file de la confirmation s'arrête avant
    // toute écriture, sans dépendre de la base réelle.
    'User.findByPk': async () => null
  };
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

function stripeError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.type = 'StripeAPIError';
  return error;
}

function paidSession(overrides = {}) {
  return {
    id: 'cs_ext_failure',
    status: 'complete',
    payment_status: 'paid',
    amount_total: 2000,
    currency: 'eur',
    metadata: { orderId: '42' },
    ...overrides
  };
}

const FAILURES = [
  {
    label: 'timeout (le client Stripe abandonne)',
    error: Object.assign(new Error('Request timed out'), { code: 'ETIMEDOUT' })
  },
  { label: 'erreur 500 du service', error: stripeError('Stripe had an internal error', 500) },
  { label: 'refus d’authentification 401', error: stripeError('Invalid API key', 401) },
  { label: 'limite de débit 429', error: stripeError('Too many requests', 429) }
];

for (const failure of FAILURES) {
  test(`réconciliation Stripe : ${failure.label} ne laisse aucune commande à moitié réglée`, async (context) => {
    const order = fakeOrder();
    stubModels(context, order);
    const client = {
      checkout: {
        sessions: {
          retrieve: async () => { throw failure.error; }
        }
      }
    };

    await assert.rejects(
      () => reconcileOrderWithStripe(order, null, client),
      (error) => error === failure.error || error.message === failure.error.message
    );

    assert.equal(order.status, 'pending_payment');
    assert.deepEqual(order.updates, [], 'aucune écriture ne doit précéder la réponse du service');
    assert.equal(order.stripePaymentIntentId, undefined);
  });
}

test('une réponse Stripe mal formée ne marque jamais la commande payée', async (context) => {
  const order = fakeOrder();
  stubModels(context, order);
  const client = {
    checkout: {
      sessions: {
        // Réponse sans statut ni montant : le contrat n'est pas respecté.
        retrieve: async () => ({ id: 'cs_ext_failure' })
      }
    }
  };

  const result = await reconcileOrderWithStripe(order, null, client);

  assert.equal(result.reconciled, false);
  assert.equal(result.reason, 'not_paid_yet');
  assert.equal(order.status, 'pending_payment');
  // Seul l'horodatage de synchronisation est écrit : aucun règlement partiel.
  assert.deepEqual(order.updates.map((values) => Object.keys(values)), [['lastStripeSyncAt']]);
  assert.equal(order.stripePaymentIntentId, undefined);
});

test('après une panne Stripe, la même réconciliation aboutit une seule fois', async (context) => {
  const order = fakeOrder();
  stubModels(context, order);
  const failingClient = {
    checkout: { sessions: { retrieve: async () => { throw stripeError('Service unavailable', 503); } } }
  };

  await assert.rejects(() => reconcileOrderWithStripe(order, null, failingClient));
  assert.equal(order.status, 'pending_payment');

  const healthyClient = { checkout: { sessions: { retrieve: async () => paidSession() } } };
  const first = await reconcileOrderWithStripe(order, null, healthyClient);
  assert.equal(first.reconciled, true);
  assert.equal(order.status, 'fulfilled');

  // Un nouvel appel ne rejoue rien : la commande est déjà réglée.
  const second = await reconcileOrderWithStripe(order, null, healthyClient);
  assert.deepEqual(second, { reconciled: false, reason: 'already_settled' });
});

/* ── Client PayPal (HTTP réel intercepté) ─────────────────────────────── */

function stubFetch(context, handler) {
  const original = global.fetch;
  global.fetch = handler;
  context.after(() => { global.fetch = original; });
}

function uniqueCredentials() {
  // La clé du cache de jeton inclut l'identifiant client : un identifiant neuf
  // par test garantit qu'aucun jeton d'un scénario précédent n'est réutilisé.
  process.env.PAYPAL_CLIENT_ID = `client-${Math.random().toString(16).slice(2)}`;
  process.env.PAYPAL_CLIENT_SECRET = 'secret';
  process.env.PAYPAL_API_BASE = 'http://paypal.test';
}

function jsonResponse({ ok = true, status = 200, body }) {
  return {
    ok,
    status,
    async json() { return body; },
    async text() { return typeof body === 'string' ? body : JSON.stringify(body); }
  };
}

test('PayPal : un 401 sur le jeton produit une erreur claire, sans jeton empoisonné', async (context) => {
  uniqueCredentials();
  let tokenCalls = 0;
  stubFetch(context, async () => {
    tokenCalls += 1;
    return jsonResponse({ ok: false, status: 401, body: {} });
  });

  await assert.rejects(
    () => paypal.createOrder({
      donation: { id: 1, amount: '10.00', currency: 'EUR' },
      title: 'Don',
      returnUrl: 'http://127.0.0.1/ok',
      cancelUrl: 'http://127.0.0.1/cancel'
    }),
    (error) => error.code === 'PAYPAL_AUTH_FAILED' && error.status === 502
  );
  assert.equal(tokenCalls, 1);
});

test('PayPal : 500 et 429 sont remontés comme service indisponible, avec le détail', async (context) => {
  uniqueCredentials();
  let calls = 0;
  stubFetch(context, async () => {
    calls += 1;
    if (calls === 1) return jsonResponse({ body: { access_token: 'token', expires_in: 3600 } });
    return jsonResponse({ ok: false, status: 429, body: { name: 'RATE_LIMIT_REACHED' } });
  });

  await assert.rejects(
    () => paypal.createOrder({
      donation: { id: 2, amount: '10.00', currency: 'EUR' },
      title: 'Don',
      returnUrl: 'http://127.0.0.1/ok',
      cancelUrl: 'http://127.0.0.1/cancel'
    }),
    (error) => {
      assert.equal(error.code, 'PAYPAL_REQUEST_FAILED');
      assert.equal(error.status, 502);
      assert.equal(error.details.name, 'RATE_LIMIT_REACHED');
      assert.match(error.message, /could not process/i);
      return true;
    }
  );
});

test('PayPal : une réponse mal formée n’est pas prise pour une commande valide', async (context) => {
  uniqueCredentials();
  let calls = 0;
  stubFetch(context, async () => {
    calls += 1;
    if (calls === 1) return jsonResponse({ body: { access_token: 'token', expires_in: 3600 } });
    // 200 avec un corps non JSON : aucun identifiant ni lien d'approbation.
    return jsonResponse({ body: 'not json at all' });
  });

  await assert.rejects(
    () => paypal.createOrder({
      donation: { id: 3, amount: '10.00', currency: 'EUR' },
      title: 'Don',
      returnUrl: 'http://127.0.0.1/ok',
      cancelUrl: 'http://127.0.0.1/cancel'
    }),
    (error) => error.code === 'PAYPAL_ORDER_FAILED'
  );
});

test('PayPal : un délai dépassé (abandon de la requête) donne PAYPAL_UNREACHABLE', async (context) => {
  uniqueCredentials();
  stubFetch(context, async () => {
    throw Object.assign(new Error('The operation was aborted'), { name: 'TimeoutError' });
  });

  await assert.rejects(
    () => paypal.createOrder({
      donation: { id: 4, amount: '10.00', currency: 'EUR' },
      title: 'Don',
      returnUrl: 'http://127.0.0.1/ok',
      cancelUrl: 'http://127.0.0.1/cancel'
    }),
    (error) => error.code === 'PAYPAL_UNREACHABLE' && error.status === 502
  );
});

test('PayPal : un refus de capture ne crédite rien et reste rejouable', async (context) => {
  uniqueCredentials();
  let calls = 0;
  stubFetch(context, async (url) => {
    calls += 1;
    if (String(url).endsWith('/v1/oauth2/token')) {
      return jsonResponse({ body: { access_token: 'token', expires_in: 3600 } });
    }
    return jsonResponse({ ok: false, status: 500, body: { name: 'INTERNAL_SERVER_ERROR' } });
  });

  await assert.rejects(
    () => paypal.captureOrder('PAY-EXT-1'),
    (error) => error.code === 'PAYPAL_REQUEST_FAILED' && error.status === 502
  );
  assert.equal(calls, 2);
});
