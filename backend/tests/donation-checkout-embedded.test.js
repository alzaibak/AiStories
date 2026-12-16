'use strict';

const fetch = require('./support/localFetch');

/**
 * Le don par carte se paie sur le site : la route réelle est montée sur
 * Express, le modèle et le client Stripe sont des doubles en mémoire — aucun
 * appel réseau, aucune base lue ni écrite.
 */

process.env.NODE_ENV = 'test';
process.env.MYSQL_DATABASE_TEST = process.env.MYSQL_DATABASE_TEST || 'islamic_stories_test';
process.env.JWT_SECRET_KEY = process.env.JWT_SECRET_KEY || 'j'.repeat(64);
process.env.CLIENT_APP_URL = process.env.CLIENT_APP_URL || 'http://localhost:8080';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const express = require('express');
const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET_KEY;
const READER_ID = 3;
const CAMPAIGN_ID = 5;

const reader = {
  id: READER_ID,
  status: 'ACTIVE',
  role: 'READER',
  tokenVersion: 0,
  emailVerifiedAt: new Date('2026-01-01T00:00:00Z'),
  firstName: 'Amina',
  lastName: 'Test',
  email: 'amina@test.local',
  language: 'fr',
  stripeCustomerId: 'cus_test_1'
};

const campaign = {
  id: CAMPAIGN_ID,
  slug: 'lanterns',
  status: 'active',
  currency: 'EUR',
  goalAmount: '1000.00',
  allowCustomAmount: true,
  minAmount: '1.00',
  maxAmount: null,
  allowRecurring: false,
  allowAnonymous: true,
  costPerUnit: '5.00',
  campaignType: 'amount_goal',
  overfundingPolicy: 'open',
  startsAt: null,
  endsAt: null,
  translations: { ar: { title: 'فوانيس' }, fr: { title: 'Lanternes' } }
};

const state = { donations: [], recurringDonations: [], audits: [], sessions: [], expired: [], noClientSecret: false };

const models = require('../models');

models.User = { findByPk: async (id) => (Number(id) === READER_ID ? reader : null) };
models.DonationCampaign = {
  findByPk: async (id) => (Number(id) === CAMPAIGN_ID ? campaign : null)
};
models.Donation = {
  findAll: async () => [],
  create: async (values) => {
    const row = {
      id: 77,
      updates: [],
      async update(changes) {
        this.updates.push(changes);
        Object.assign(this, changes);
        return this;
      },
      ...values
    };
    state.donations.push(row);
    return row;
  }
};
models.RecurringDonation = {
  create: async (values) => {
    const row = {
      id: 88,
      updates: [],
      async update(changes) {
        this.updates.push(changes);
        Object.assign(this, changes);
        return this;
      },
      ...values
    };
    state.recurringDonations.push(row);
    return row;
  }
};
models.AuditLog = {
  create: async (values) => {
    state.audits.push(values);
    return values;
  }
};

// The router destructures the Stripe helper at load: replace it before that.
const stripeUtils = require('../utils/stripe');
stripeUtils.createStripeClient = () => ({
  checkout: {
    sessions: {
      create: async (params, options) => {
        state.sessions.push({ params, options });
        if (state.noClientSecret) return { id: 'cs_test_123' };
        return { id: 'cs_test_123', client_secret: 'cs_test_123_secret' };
      },
      expire: async (id) => {
        state.expired.push(id);
      }
    }
  }
});

const payments = require('../routes/payments');
const app = express();
app.use(express.json());
app.use('/api/v1', payments.router);
app.use((error, req, res, next) => {
  res.status(error.status || 500).json({ message: error.message, code: error.code });
});

const server = http.createServer(app);
const readerToken = jwt.sign({
  id: READER_ID,
  status: 'ACTIVE',
  role: 'READER',
  tokenVersion: 0,
  jti: 'donation-checkout-embedded-reader'
}, JWT_SECRET);
let base;

before(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => {
  server.closeAllConnections();
  server.close(resolve);
}));

function reset() {
  state.donations = [];
  state.recurringDonations = [];
  state.audits = [];
  state.sessions = [];
  state.expired = [];
  state.noClientSecret = false;
  campaign.allowRecurring = false;
}

async function postCheckout(path, body) {
  const response = await fetch(`${base}/api/v1${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${readerToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  return { status: response.status, data: await response.json() };
}

function checkout(body) {
  return postCheckout(`/donation-campaigns/${CAMPAIGN_ID}/checkout`, body);
}

function platformCheckout(body) {
  return postCheckout('/donations/checkout', body);
}

test('a card donation opens an embedded Stripe Checkout on this site', async () => {
  reset();

  const result = await checkout({ amount: 10, language: 'fr', method: 'card' });
  assert.equal(result.status, 201, JSON.stringify(result.data));
  assert.deepEqual(result.data, {
    donationId: 77,
    sessionId: 'cs_test_123',
    clientSecret: 'cs_test_123_secret',
    amount: '10.00',
    unitsSponsored: 2,
    recurring: false
  });

  const [session] = state.sessions;
  assert.ok(session);
  assert.equal(session.params.ui_mode, 'embedded_page');
  assert.equal(session.params.redirect_on_completion, 'if_required');
  assert.equal(session.params.mode, 'payment');
  assert.equal(session.params.customer, 'cus_test_1');
  assert.equal(
    session.params.return_url,
    'http://localhost:8080/fr/checkout/result?session_id={CHECKOUT_SESSION_ID}&donation_id=77'
  );
  assert.deepEqual(session.params.metadata, {
    donationId: '77',
    campaignId: '5',
    userId: '3'
  });
  assert.equal(session.params.success_url, undefined, 'embedded sessions use return_url');
  assert.equal(session.params.cancel_url, undefined, 'embedded sessions cannot use cancel_url');
  assert.equal(session.params.line_items[0].price_data.unit_amount, 1000);
  assert.equal(session.params.line_items[0].price_data.currency, 'eur');

  const [donation] = state.donations;
  assert.equal(donation.stripeCheckoutSessionId, 'cs_test_123');
  assert.equal(donation.status, 'pending');
  assert.equal(donation.source, 'stripe');
  assert.equal(donation.amount, '10.00');
  assert.equal(state.audits.length, 1);
  assert.equal(state.audits[0].action, 'CREATE_DONATION_CHECKOUT');
  assert.equal(state.audits[0].entityId, '77');
  assert.equal(state.audits[0].metadata.campaignId, CAMPAIGN_ID);
});

test('a monthly campaign donation opens an embedded subscription on this site', async () => {
  reset();
  campaign.allowRecurring = true;

  const result = await checkout({ amount: 10, language: 'fr', method: 'card', recurring: true });
  assert.equal(result.status, 201, JSON.stringify(result.data));
  assert.deepEqual(result.data, {
    donationId: 88,
    sessionId: 'cs_test_123',
    clientSecret: 'cs_test_123_secret',
    amount: '10.00',
    recurring: true
  });

  const [session] = state.sessions;
  assert.ok(session);
  assert.equal(session.params.ui_mode, 'embedded_page');
  assert.equal(session.params.redirect_on_completion, 'if_required');
  assert.equal(session.params.mode, 'subscription');
  assert.equal(session.params.customer, 'cus_test_1');
  assert.equal(
    session.params.return_url,
    'http://localhost:8080/fr/checkout/result?session_id={CHECKOUT_SESSION_ID}&donation_id=88'
  );
  assert.equal(session.params.success_url, undefined, 'embedded sessions use return_url');
  assert.equal(session.params.cancel_url, undefined, 'embedded sessions cannot use cancel_url');
  assert.deepEqual(session.params.metadata, {
    recurringDonationId: '88',
    campaignId: '5',
    userId: '3'
  });
  assert.deepEqual(session.params.subscription_data.metadata, session.params.metadata);
  assert.equal(session.params.line_items[0].price_data.unit_amount, 1000);
  assert.equal(session.params.line_items[0].price_data.currency, 'eur');
  assert.deepEqual(session.params.line_items[0].price_data.recurring, { interval: 'month' });

  assert.equal(state.donations.length, 0, 'monthly donations are not one-time donations');
  const [recurringDonation] = state.recurringDonations;
  assert.equal(recurringDonation.stripeCheckoutSessionId, 'cs_test_123');
  assert.equal(recurringDonation.status, 'pending');
  assert.equal(recurringDonation.campaignId, CAMPAIGN_ID);
  assert.equal(state.audits.length, 1);
  assert.equal(state.audits[0].action, 'CREATE_RECURRING_DONATION_CHECKOUT');
  assert.equal(state.audits[0].entityId, '88');
});

test('a monthly platform donation opens an embedded subscription on this site', async () => {
  reset();

  const result = await platformCheckout({ amount: 15, language: 'en', method: 'card', recurring: true });
  assert.equal(result.status, 201, JSON.stringify(result.data));
  assert.deepEqual(result.data, {
    donationId: 88,
    sessionId: 'cs_test_123',
    clientSecret: 'cs_test_123_secret',
    amount: '15.00',
    recurring: true
  });

  const [session] = state.sessions;
  assert.ok(session);
  assert.equal(session.params.ui_mode, 'embedded_page');
  assert.equal(session.params.redirect_on_completion, 'if_required');
  assert.equal(session.params.mode, 'subscription');
  assert.equal(
    session.params.return_url,
    'http://localhost:8080/en/checkout/result?session_id={CHECKOUT_SESSION_ID}&donation_id=88'
  );
  assert.equal(session.params.success_url, undefined, 'embedded sessions use return_url');
  assert.equal(session.params.cancel_url, undefined, 'embedded sessions cannot use cancel_url');
  assert.deepEqual(session.params.metadata, { recurringDonationId: '88', userId: '3' });
  assert.deepEqual(session.params.subscription_data.metadata, session.params.metadata);
  assert.equal(session.params.line_items[0].price_data.unit_amount, 1500);
  assert.deepEqual(session.params.line_items[0].price_data.recurring, { interval: 'month' });

  const [recurringDonation] = state.recurringDonations;
  assert.equal(recurringDonation.campaignId, null);
  assert.equal(recurringDonation.stripeCheckoutSessionId, 'cs_test_123');
  assert.equal(recurringDonation.status, 'pending');
  assert.equal(recurringDonation.amount, '15.00');
});

test('a monthly session without a client secret is expired and the recurring donation fails', async () => {
  reset();
  campaign.allowRecurring = true;
  state.noClientSecret = true;

  const result = await checkout({ amount: 10, language: 'fr', method: 'card', recurring: true });
  assert.equal(result.status, 500, JSON.stringify(result.data));
  assert.deepEqual(state.expired, ['cs_test_123']);
  assert.equal(state.donations.length, 0);
  const [recurringDonation] = state.recurringDonations;
  assert.equal(recurringDonation.status, 'expired');
  assert.equal(recurringDonation.stripeCheckoutSessionId, undefined);
  assert.equal(state.audits.length, 0);
});

test('a session without a client secret is expired and the donation fails', async () => {
  reset();
  state.noClientSecret = true;

  const result = await checkout({ amount: 10, language: 'fr', method: 'card' });
  assert.equal(result.status, 500, JSON.stringify(result.data));
  assert.deepEqual(state.expired, ['cs_test_123']);
  const [donation] = state.donations;
  assert.equal(donation.status, 'failed');
  assert.equal(state.audits.length, 0);
});
