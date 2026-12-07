const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  getClientAppUrl,
  getInvoiceSubscriptionId,
  mapStripeSubscriptionStatus,
  toMinorUnits
} = require('../utils/stripe');
const {
  adminSubscriptionUpdateSchema,
  bookCheckoutSchema,
  donationCheckoutSchema,
  planSchema,
  planUpdateSchema,
  promoCodeSchema,
  subscriptionCheckoutSchema
} = require('../middleware/storyValidation');
const { localizePlan } = require('../utils/planLocalization');

test('Stripe prices are converted to currency minor units without rounding invalid decimals', () => {
  assert.equal(toMinorUnits('12.34', 'EUR'), 1234);
  assert.equal(toMinorUnits('0', 'EUR', { allowZero: true }), 0);
  assert.throws(() => toMinorUnits('12.345', 'EUR'), /positive amount/);
  assert.throws(() => toMinorUnits('-1.00', 'EUR'), /positive amount/);
});

test('donation and promotion schemas accept monthly donations and reject invalid discounts', () => {
  assert.equal(donationCheckoutSchema.safeParse({ amount: 5, recurring: true, language: 'ar' }).success, true);
  assert.equal(donationCheckoutSchema.safeParse({ amount: 5, recurring: 'monthly' }).success, false);
  assert.equal(promoCodeSchema.safeParse({
    code: 'READ10',
    kind: 'percentage',
    appliesTo: 'plans',
    value: 10,
    currency: 'EUR',
    isActive: true
  }).success, true);
  assert.equal(promoCodeSchema.safeParse({
    code: 'TOO-MUCH',
    kind: 'percentage',
    value: 101
  }).success, false);
  assert.equal(promoCodeSchema.safeParse({
    code: 'GIFT30',
    kind: 'gift',
    appliesTo: 'plans',
    value: 0,
    giftPlanId: 2,
    giftDurationDays: 30
  }).success, true);
  assert.equal(promoCodeSchema.safeParse({
    code: 'GIFT30',
    kind: 'gift',
    value: 0
  }).success, false);
});

test('Stripe subscription states map to persisted subscription states', () => {
  assert.equal(mapStripeSubscriptionStatus('active'), 'active');
  assert.equal(mapStripeSubscriptionStatus('past_due'), 'past_due');
  assert.equal(mapStripeSubscriptionStatus('incomplete_expired'), 'expired');
  assert.throws(() => mapStripeSubscriptionStatus('unknown'), /Unsupported Stripe subscription status/);
});

test('invoice subscription ids support both Stripe invoice representations', () => {
  assert.equal(getInvoiceSubscriptionId({ subscription: 'sub_123' }), 'sub_123');
  assert.equal(getInvoiceSubscriptionId({
    parent: { subscription_details: { subscription: { id: 'sub_456' } } }
  }), 'sub_456');
  assert.equal(getInvoiceSubscriptionId({}), null);
});

test('client checkout URLs must use HTTP or HTTPS and cannot include credentials', () => {
  const previous = process.env.CLIENT_APP_URL;
  try {
    process.env.CLIENT_APP_URL = 'https://stories.example/path';
    assert.equal(getClientAppUrl(), 'https://stories.example');
    process.env.CLIENT_APP_URL = 'javascript:alert(1)';
    assert.throws(() => getClientAppUrl(), /HTTP or HTTPS/);
    process.env.CLIENT_APP_URL = 'https://user:pass@stories.example';
    assert.throws(() => getClientAppUrl(), /credentials/);
  } finally {
    if (previous === undefined) delete process.env.CLIENT_APP_URL;
    else process.env.CLIENT_APP_URL = previous;
  }
});

test('payment schemas reject duplicate books and incomplete manual updates', () => {
  const address = {
    name: 'Reader',
    line1: '12 Book Street',
    city: 'Paris',
    postalCode: '75001',
    country: 'fr',
    phone: '+33123456789'
  };
  const validOrder = bookCheckoutSchema.safeParse({
    items: [{ bookId: 1, quantity: 1 }],
    shippingAddress: address
  });
  assert.equal(validOrder.success, true);
  assert.equal(validOrder.data.language, 'ar');
  assert.equal(validOrder.data.shippingAddress.country, 'FR');
  assert.equal(bookCheckoutSchema.safeParse({
    language: 'en',
    items: [{ bookId: 1, quantity: 1 }]
  }).data.language, 'en');
  assert.equal(bookCheckoutSchema.safeParse({
    language: 'es',
    items: [{ bookId: 1, quantity: 1 }]
  }).success, false);
  assert.equal(subscriptionCheckoutSchema.safeParse({ planId: 1, language: 'fr' }).success, true);
  assert.equal(subscriptionCheckoutSchema.safeParse({ planId: 1, language: 'es' }).success, false);
  assert.equal(bookCheckoutSchema.safeParse({
    items: [{ bookId: 1, quantity: 1 }, { bookId: 1, quantity: 2 }]
  }).success, false);
  assert.equal(planSchema.safeParse({
    name: 'Family',
    slug: 'family',
    price: 4.99,
    interval: 'month',
    translations: {
      ar: { name: 'عائلية', features: ['قراءة غير محدودة'] },
      en: { name: 'Family', features: ['Unlimited reading'] },
      fr: { name: 'Famille', features: ['Lecture illimitée'] }
    }
  }).success, true);
  assert.equal(planSchema.safeParse({
    name: 'Family',
    slug: 'family',
    price: 4.99,
    interval: 'month'
  }).success, false);
  assert.equal(planUpdateSchema.safeParse({}).success, false);
  assert.equal(adminSubscriptionUpdateSchema.safeParse({}).success, false);
});

test('plans are returned only in the selected manually entered language', () => {
  const plan = {
    id: 2,
    name: 'الخطة العائلية',
    features: ['قراءة القصص'],
    translations: {
      en: { name: 'Family plan', features: ['Read all stories'] },
      fr: { name: 'Offre famille', features: ['Lire toutes les histoires'] }
    }
  };
  assert.equal(localizePlan(plan, 'ar').name, 'الخطة العائلية');
  assert.deepEqual(localizePlan(plan, 'en').features, ['Read all stories']);
  assert.deepEqual(localizePlan(plan, 'fr').features, ['Lire toutes les histoires']);
  assert.equal(localizePlan(plan, 'en').translations, undefined);
  assert.equal(localizePlan({ ...plan, translations: {} }, 'fr'), null);
});

test('the built-in sample ebook is a PDF fixture', () => {
  const fixture = path.join(__dirname, '..', 'assets', 'sample-ebook.pdf');
  assert.equal(fs.readFileSync(fixture).subarray(0, 5).toString('ascii'), '%PDF-');
});

test('plan translations migration adds a nullable JSON field only once', async () => {
  const migration = require('../migrations/015-add-plan-translations');
  const columns = {};
  const calls = [];
  const queryInterface = {
    showAllTables: async () => ['plans'],
    describeTable: async () => columns,
    addColumn: async (table, column, definition) => {
      calls.push(['add', table, column, definition]);
      columns[column] = {};
    },
    removeColumn: async (table, column) => {
      calls.push(['remove', table, column]);
      delete columns[column];
    },
    sequelize: { query: async (sql) => calls.push(['query', sql]) }
  };
  await migration.up({ queryInterface, Sequelize: { JSON: 'JSON' } });
  await migration.up({ queryInterface, Sequelize: { JSON: 'JSON' } });
  assert.deepEqual(calls.filter(([kind]) => kind === 'add').map(([, table, column]) => [table, column]), [['plans', 'translations']]);
  assert.equal(calls.filter(([kind]) => kind === 'query').length, 2);
});

test('payment migration adds and removes only payment workflow columns', async () => {
  const migration = require('../migrations/011-add-payment-workflow');
  const calls = [];
  const columns = {
    users: {},
    store_orders: {},
    subscriptions: {},
    entitlements: {}
  };
  const queryInterface = {
    describeTable: async (table) => columns[table],
    addColumn: async (table, column, definition) => {
      calls.push(['add', table, column, definition]);
      columns[table][column] = {};
    },
    removeColumn: async (table, column) => {
      calls.push(['remove', table, column]);
      delete columns[table][column];
    }
  };
  await migration.up({
    queryInterface,
    Sequelize: {
      STRING: () => 'STRING',
      JSON: 'JSON',
      INTEGER: 'INTEGER',
      ENUM: (...values) => values
    }
  });
  assert.deepEqual(calls.map(([action, table, column]) => [action, table, column]), [
    ['add', 'users', 'stripeCustomerId'],
    ['add', 'store_orders', 'shippingAddress'],
    ['add', 'store_orders', 'fulfillmentStatus'],
    ['add', 'store_orders', 'trackingNumber'],
    ['add', 'subscriptions', 'stripeCheckoutSessionId'],
    ['add', 'entitlements', 'orderItemId']
  ]);
  calls.length = 0;
  await migration.down({ queryInterface });
  assert.deepEqual(calls.map(([action, table, column]) => [action, table, column]), [
    ['remove', 'entitlements', 'orderItemId'],
    ['remove', 'subscriptions', 'stripeCheckoutSessionId'],
    ['remove', 'store_orders', 'trackingNumber'],
    ['remove', 'store_orders', 'fulfillmentStatus'],
    ['remove', 'store_orders', 'shippingAddress'],
    ['remove', 'users', 'stripeCustomerId']
  ]);
});

test('payment migration resumes safely when a column already exists', async () => {
  const migration = require('../migrations/011-add-payment-workflow');
  const calls = [];
  const columns = {
    users: { stripeCustomerId: {} },
    store_orders: {},
    subscriptions: {},
    entitlements: {}
  };
  const queryInterface = {
    describeTable: async (table) => columns[table],
    addColumn: async (table, column, definition) => {
      calls.push([table, column, definition]);
      columns[table][column] = {};
    }
  };

  await migration.up({
    queryInterface,
    Sequelize: {
      STRING: () => 'STRING',
      JSON: 'JSON',
      INTEGER: 'INTEGER',
      ENUM: (...values) => values
    }
  });

  assert.deepEqual(calls.map(([table, column]) => [table, column]), [
    ['store_orders', 'shippingAddress'],
    ['store_orders', 'fulfillmentStatus'],
    ['store_orders', 'trackingNumber'],
    ['subscriptions', 'stripeCheckoutSessionId'],
    ['entitlements', 'orderItemId']
  ]);
});

test('recurring donation migration creates its table and resumes safely', async () => {
  const migration = require('../migrations/023-recurring-donations');
  const tables = new Set(['donations']);
  const columns = { donations: {} };
  const calls = [];
  const queryInterface = {
    showAllTables: async () => [...tables],
    describeTable: async (table) => columns[table],
    createTable: async (table, definition) => {
      calls.push(['createTable', table, definition]);
      tables.add(table);
      columns[table] = Object.fromEntries(Object.keys(definition).map((column) => [column, {}]));
    },
    addColumn: async (table, column, definition) => {
      calls.push(['addColumn', table, column, definition]);
      columns[table][column] = {};
    }
  };
  const Sequelize = {
    INTEGER: 'INTEGER',
    STRING: (length) => `STRING(${length})`,
    DECIMAL: (precision, scale) => `DECIMAL(${precision},${scale})`,
    ENUM: (...values) => values,
    BOOLEAN: 'BOOLEAN',
    DATE: 'DATE',
    fn: (value) => value
  };

  await migration.up({ queryInterface, Sequelize });
  await migration.up({ queryInterface, Sequelize });
  assert.equal(calls.filter(([kind]) => kind === 'createTable').length, 1);
  assert.deepEqual(calls.filter(([kind]) => kind === 'addColumn').map(([, table, column]) => [table, column]), [
    ['donations', 'recurringDonationId'],
    ['donations', 'stripeInvoiceId']
  ]);
});

test('email notification migration adds preference and deduplication columns once', async () => {
  const migration = require('../migrations/024-email-notification-queue');
  const calls = [];
  const columns = { scheduled_reminders: {} };
  const queryInterface = {
    showAllTables: async () => ['scheduled_reminders'],
    describeTable: async (table) => columns[table],
    addColumn: async (table, column, definition) => {
      calls.push([table, column, definition]);
      columns[table][column] = {};
    }
  };
  await migration.up({
    queryInterface,
    Sequelize: {
      ENUM: (...values) => values,
      STRING: (length) => `STRING(${length})`
    }
  });
  await migration.up({
    queryInterface,
    Sequelize: {
      ENUM: (...values) => values,
      STRING: (length) => `STRING(${length})`
    }
  });
  assert.deepEqual(calls.map(([, column]) => column), ['preferenceCategory', 'dedupeKey']);
  assert.equal(calls[0][2].defaultValue, 'reminders');
  assert.equal(calls[1][2].unique, true);
});

test('an unfinished subscription attempt never blocks a new payment', () => {
  const { BLOCKING_SUBSCRIPTION_STATUSES } = require('../utils/stripe');
  const blocking = (status) => BLOCKING_SUBSCRIPTION_STATUSES.includes(status);
  assert.equal(blocking('active'), true);
  assert.equal(blocking('trialing'), true);
  assert.equal(blocking('past_due'), true);
  // Never paid: the reader must be able to start the checkout again.
  assert.equal(blocking('incomplete'), false);
  assert.equal(blocking('expired'), false);
  assert.equal(blocking('canceled'), false);
  assert.deepEqual([...BLOCKING_SUBSCRIPTION_STATUSES].sort(), ['active', 'past_due', 'trialing']);
});

test('paypal donation migration adds references, the paypal source and the event table once', async () => {
  const migration = require('../migrations/054-paypal-donations');
  const tables = new Set(['donations']);
  const columns = { donations: { id: {}, source: {} } };
  const calls = [];
  const queryInterface = {
    showAllTables: async () => [...tables],
    describeTable: async (table) => columns[table] || {},
    showIndex: async (table) => calls
      .filter((call) => call[0] === 'index' && call[1] === table)
      .map((call) => ({ name: call[4] })),
    changeColumn: async (table, column, definition) => {
      calls.push(['change', table, column, definition.type.join('|')]);
    },
    addColumn: async (table, column) => {
      calls.push(['add', table, column]);
      columns[table][column] = {};
    },
    removeColumn: async (table, column) => {
      calls.push(['remove', table, column]);
      delete columns[table][column];
    },
    addIndex: async (table, fields, options) => {
      calls.push(['index', table, fields.join('|'), options.unique === true, options.name]);
    },
    createTable: async (table) => {
      calls.push(['create', table]);
      tables.add(table);
    },
    dropTable: async (table) => {
      calls.push(['drop', table]);
      tables.delete(table);
    }
  };
  const Sequelize = {
    INTEGER: 'INTEGER', STRING: () => 'STRING', TEXT: 'TEXT', DATE: 'DATE',
    JSON: 'JSON', ENUM: (...values) => values, fn: () => 'NOW'
  };

  await migration.up({ queryInterface, Sequelize });
  assert.ok(columns.donations.paypalOrderId);
  assert.ok(columns.donations.paypalCaptureId);
  assert.ok(tables.has('paypal_events'));
  const sourceChange = calls.find((call) => call[0] === 'change' && call[2] === 'source');
  assert.ok(sourceChange[3].includes('paypal'), 'existing sources must accept paypal');
  assert.deepEqual(
    calls.filter((call) => call[0] === 'index' && call[3] === true).map((call) => [call[1], call[2]]),
    [['donations', 'paypalOrderId'], ['donations', 'paypalCaptureId']]
  );

  // A second run on the same database must not duplicate anything.
  await migration.up({ queryInterface, Sequelize });
  assert.equal(calls.filter((call) => call[0] === 'add').length, 2);
  assert.equal(calls.filter((call) => call[0] === 'create').length, 1);
  assert.equal(calls.filter((call) => call[0] === 'index').length, 3, 'no index is added twice');

  await migration.down({ queryInterface, Sequelize });
  assert.equal(columns.donations.paypalOrderId, undefined);
  assert.equal(columns.donations.paypalCaptureId, undefined);
  assert.equal(tables.has('paypal_events'), false);
});

test('paypal book order migration adds provider and unique references once', async () => {
  const migration = require('../migrations/057-paypal-store-orders');
  const tables = new Set(['store_orders']);
  const columns = { store_orders: { id: {} } };
  const indexes = new Set();
  const calls = [];
  const queryInterface = {
    showAllTables: async () => [...tables],
    describeTable: async (table) => columns[table] || {},
    showIndex: async (table) => [...indexes]
      .filter((entry) => entry.table === table)
      .map((entry) => ({ name: entry.name })),
    addColumn: async (table, column) => {
      calls.push(['add', table, column]);
      columns[table][column] = {};
    },
    removeColumn: async (table, column) => {
      calls.push(['remove', table, column]);
      delete columns[table][column];
    },
    addIndex: async (table, fields, options) => {
      calls.push(['index', table, fields.join('|'), options.unique === true, options.name]);
      indexes.add({ table, name: options.name });
    },
    removeIndex: async (table, name) => {
      calls.push(['unindex', table, name]);
      indexes.delete([...indexes].find((entry) => entry.table === table && entry.name === name));
    }
  };
  const Sequelize = { STRING: () => 'STRING', ENUM: (...values) => values };

  await migration.up({ queryInterface, Sequelize });
  assert.deepEqual(calls.filter((call) => call[0] === 'add').map((call) => call[2]), [
    'paymentProvider', 'paypalOrderId', 'paypalCaptureId', 'paypalRefundId'
  ]);
  assert.deepEqual(calls.filter((call) => call[0] === 'index' && call[3] === true).map((call) => [call[1], call[2]]), [
    ['store_orders', 'paypalOrderId'], ['store_orders', 'paypalCaptureId']
  ]);

  // A second run on the same database must not duplicate anything.
  await migration.up({ queryInterface, Sequelize });
  assert.equal(calls.filter((call) => call[0] === 'add').length, 4);
  assert.equal(calls.filter((call) => call[0] === 'index').length, 2, 'no index is added twice');

  await migration.down({ queryInterface, Sequelize });
  assert.equal(columns.store_orders.paymentProvider, undefined);
  assert.equal(columns.store_orders.paypalOrderId, undefined);
  assert.equal(indexes.size, 0);
});

test('paypal refunded amount migration adds the running refund total once', async () => {
  const migration = require('../migrations/058-paypal-store-refunded-amount');
  const tables = new Set(['store_orders']);
  const columns = { store_orders: { id: {} } };
  const calls = [];
  const queryInterface = {
    showAllTables: async () => [...tables],
    describeTable: async (table) => columns[table] || {},
    addColumn: async (table, column, definition) => {
      calls.push(['add', table, column, definition]);
      columns[table][column] = definition;
    },
    removeColumn: async (table, column) => {
      calls.push(['remove', table, column]);
      delete columns[table][column];
    }
  };
  const Sequelize = { DECIMAL: (precision, scale) => ({ type: 'DECIMAL', precision, scale }) };

  await migration.up({ queryInterface, Sequelize });
  assert.equal(columns.store_orders.refundedAmount.allowNull, false);
  assert.equal(columns.store_orders.refundedAmount.defaultValue, 0);

  await migration.up({ queryInterface, Sequelize });
  assert.equal(calls.filter((call) => call[0] === 'add').length, 1, 'the column is added once');

  await migration.down({ queryInterface, Sequelize });
  assert.equal(columns.store_orders.refundedAmount, undefined);
});
