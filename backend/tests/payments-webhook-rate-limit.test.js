const fetch = require('./support/localFetch');

const test = require('node:test');
const assert = require('node:assert/strict');
const Stripe = require('stripe');
const { app } = require('../index');

// Le webhook est authentifié par sa signature : une rafale légitime ne doit
// jamais être limitée en débit (Stripe traiterait un 429 comme un échec).
const BURST = 30;
const previousEnvironment = {
  STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
  STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET
};

function signedEvent(index) {
  const payload = JSON.stringify({
    id: `evt_burst_${index}_${Date.now()}`,
    object: 'event',
    type: 'customer.created',
    data: { object: { id: `cus_burst_${index}`, metadata: {} } }
  });
  return {
    payload,
    signature: Stripe.webhooks.generateTestHeaderString({
      payload,
      secret: process.env.STRIPE_WEBHOOK_SECRET
    })
  };
}

async function startServer(context) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  context.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  return `http://127.0.0.1:${server.address().port}`;
}

test('30 événements Stripe signés sont acceptés sans aucun 429', async (context) => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_webhook_burst';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_webhook_burst';
  context.after(() => {
    for (const [name, value] of Object.entries(previousEnvironment)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const baseUrl = await startServer(context);
  const results = await Promise.all(Array.from({ length: BURST }, async (_value, index) => {
    const { payload, signature } = signedEvent(index);
    const response = await fetch(`${baseUrl}/api/v1/payments/webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': signature },
      body: payload
    });
    return { index, status: response.status };
  }));

  const rejected = results.filter((entry) => entry.status !== 200);
  assert.deepEqual(rejected, [], `statuts inattendus : ${JSON.stringify(rejected)}`);
  assert.equal(results.length, BURST);
  assert.equal(results.some((entry) => entry.status === 429), false);
});

test('retirer le webhook du limiteur ne retire pas l’exigence de signature', async (context) => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_webhook_burst';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_webhook_burst';
  context.after(() => {
    for (const [name, value] of Object.entries(previousEnvironment)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const baseUrl = await startServer(context);
  const { payload } = signedEvent(999);

  const withoutSignature = await fetch(`${baseUrl}/api/v1/payments/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: payload
  });
  assert.equal(withoutSignature.status, 400);

  const forgedSignature = await fetch(`${baseUrl}/api/v1/payments/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'stripe-signature': 'v1=forged' },
    body: payload
  });
  assert.equal(forgedSignature.status, 400);
});
