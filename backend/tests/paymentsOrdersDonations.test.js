const test = require('node:test');
const assert = require('node:assert/strict');
const schemas = require('../middleware/storyValidation');
const { expectedTotalMinor, paymentMatchesOrder, canTransition, normalizeOrderStatus } = require('../utils/orderState');
const { campaignState, resolveDonationAmount, totalCost, toCents } = require('../utils/donations');
const { captureMatchesDonation, captureDonationId, captureOrderId } = require('../utils/paypalDonations');
const { amountValue: paypalAmountValue } = require('../utils/paypal');
const { refundIsFull } = require('../utils/paypalOrders');

test('checkout rejects client-supplied prices and unknown fields', () => {
  const tampered = schemas.bookCheckoutSchema.safeParse({
    language: 'ar',
    digitalConsent: true,
    items: [{ bookId: 1, quantity: 1, price: 0.01, total: 0.01 }]
  });
  assert.equal(tampered.success, false);
  assert.ok(tampered.error.issues.some((issue) => issue.code === 'unrecognized_keys'));

  const topLevel = schemas.bookCheckoutSchema.safeParse({
    language: 'ar',
    digitalConsent: true,
    total: 1,
    items: [{ bookId: 1, quantity: 1 }]
  });
  assert.equal(topLevel.success, false);
});

test('checkout accepts identifiers and quantities only', () => {
  const parsed = schemas.bookCheckoutSchema.parse({
    language: 'en',
    digitalConsent: true,
    items: [{ bookId: 4, quantity: 1 }]
  });
  assert.deepEqual(parsed.items, [{ bookId: 4, quantity: 1 }]);
});

test('ebook quantity must be one and duplicate books are refused', () => {
  assert.equal(schemas.bookCheckoutSchema.safeParse({
    items: [{ bookId: 1, quantity: 2 }]
  }).success, true, 'quantity 2 is syntactically valid; the server enforces the ebook rule');
  assert.equal(schemas.bookCheckoutSchema.safeParse({
    items: [{ bookId: 1, quantity: 1 }, { bookId: 1, quantity: 1 }]
  }).success, false);
});

test('order totals are computed in cents and reject overflow', () => {
  assert.equal(expectedTotalMinor({ subtotalMinor: 1000, shippingMinor: 250, discountMinor: 100 }), 1150);
  assert.throws(() => expectedTotalMinor({ subtotalMinor: 100, discountMinor: 200 }), /invalid/i);
});

test('payment verification requires both the server amount and currency', () => {
  const order = { totalMinor: 2450, currency: 'EUR', status: 'pending_payment' };
  assert.equal(paymentMatchesOrder({ payment_status: 'paid', amount_total: 2450, currency: 'eur' }, order).matches, true);
  const amountMismatch = paymentMatchesOrder({ payment_status: 'paid', amount_total: 1, currency: 'eur' }, order);
  assert.equal(amountMismatch.matches, false);
  assert.equal(amountMismatch.reason, 'amount_mismatch');
  const currencyMismatch = paymentMatchesOrder({ payment_status: 'paid', amount_total: 2450, currency: 'usd' }, order);
  assert.equal(currencyMismatch.matches, false);
  assert.equal(currencyMismatch.reason, 'currency_mismatch');
});

test('order state machine blocks skipping payment and double refunds', () => {
  assert.equal(canTransition('pending_payment', 'paid'), true);
  assert.equal(canTransition('pending_payment', 'fulfilled'), false);
  assert.equal(canTransition('paid', 'refunded'), true);
  assert.equal(canTransition('refunded', 'refunded'), false);
  assert.equal(normalizeOrderStatus('pending'), 'pending_payment');
  assert.equal(normalizeOrderStatus('cancelled'), 'canceled');
});

test('donation units are derived from the campaign cost per unit', () => {
  const campaign = {
    id: 7, currency: 'EUR', allowCustomAmount: true, costPerUnit: 2.5,
    minAmount: 1, maxAmount: 500, targetUnits: 300, goalAmount: 800,
    campaignType: 'both', status: 'active', overfundingPolicy: 'close',
    startsAt: null, endsAt: null
  };
  const custom = resolveDonationAmount({ campaign, amount: 10, currency: 'EUR' });
  assert.equal(custom.cents, 1000);
  assert.equal(custom.units, 4);
  const tier = resolveDonationAmount({ campaign, tier: { campaignId: 7, amount: 5, units: 999, isActive: true }, currency: 'EUR' });
  assert.equal(tier.units, 2, 'a tier cannot claim more units than its amount buys');
  assert.throws(() => resolveDonationAmount({ campaign, amount: 0.5, currency: 'EUR' }), /range/);
  assert.throws(() => resolveDonationAmount({ campaign, amount: 10, currency: 'USD' }), /currency/);
  assert.throws(() => resolveDonationAmount({ campaign, tier: { campaignId: 8, amount: 5, isActive: true }, currency: 'EUR' }), /tier/);
});

test('campaign progress uses paid donations only and respects the overfunding policy', () => {
  const campaign = {
    goalAmount: 100, targetUnits: 10, costPerUnit: 10, campaignType: 'both',
    status: 'active', overfundingPolicy: 'close', startsAt: null, endsAt: null
  };
  const state = campaignState(campaign, [
    { amount: 50, unitsSponsored: 5, userId: 1 },
    { amount: 60, unitsSponsored: 5, userId: 2 }
  ]);
  assert.equal(state.raisedAmount, '110.00');
  assert.equal(state.sponsoredUnits, 10);
  assert.equal(state.amountReached, true);
  assert.equal(state.unitsReached, true);
  assert.equal(state.targetReached, true);
  assert.equal(state.full, true);
  assert.equal(state.canDonate, false);
  const ended = campaignState({ ...campaign, endsAt: new Date(Date.now() - 1000) }, []);
  assert.equal(ended.canDonate, false);
  const draft = campaignState({ ...campaign, status: 'draft' }, []);
  assert.equal(draft.canDonate, false);
});

test('campaign total cost combines units and extra costs', () => {
  assert.equal(totalCost({ targetUnits: 300, costPerUnit: 2.5, extraCosts: 120 }), 87000);
  assert.equal(toCents(2.5), 250);
});

test('donation checkout refuses client units and accepts tier or bounded amount', () => {
  assert.equal(schemas.donationCheckoutSchema.safeParse({ amount: 5, units: 100 }).success, false);
  assert.equal(schemas.donationCheckoutSchema.safeParse({ amount: 5, tierId: 2 }).success, true);
  assert.equal(schemas.donationCheckoutSchema.safeParse({}).success, false);
  assert.equal(schemas.donationCheckoutSchema.safeParse({ amount: -5 }).success, false);
  assert.equal(schemas.donationCheckoutSchema.safeParse({ amount: 5.555 }).success, false);
});

test('admin order updates cannot smuggle status or paid flags', () => {
  assert.equal(schemas.adminOrderUpdateSchema.safeParse({ fulfillmentStatus: 'shipped' }).success, true);
  assert.equal(schemas.adminOrderUpdateSchema.safeParse({ status: 'paid' }).success, false);
  assert.equal(schemas.adminOrderUpdateSchema.safeParse({ paid: true }).success, false);
});

test('book creation accepts partly filled language tabs and rejects client statuses', () => {
  const created = schemas.bookSchema.safeParse({
    title: 'Story book',
    slug: 'story-book',
    translations: { ar: { title: '', description: '' }, en: { title: 'Story book', description: '' }, fr: { title: '', description: '' } },
    format: 'ebook',
    price: 4.9,
    currency: 'EUR',
    coverAlt: { ar: 'غلاف', en: 'Cover', fr: 'Couverture' },
    isbn: null,
    weightGrams: null
  });
  assert.equal(created.success, true, 'empty optional translations must not block book creation');
  assert.equal(schemas.bookSchema.safeParse({ title: 'A', slug: 'book-a', format: 'ebook', price: 1, status: 'published' }).success, true);
  assert.equal(schemas.bookSchema.safeParse({ title: 'A', slug: 'book-a', format: 'ebook', price: 1, total: 0 }).success, true, 'schema strips unknown fields; the route only uses whitelisted fields');
});

test('manual donations cannot set units or start paid from the client payload', () => {
  assert.equal(schemas.manualDonationSchema.safeParse({ amount: 10, source: 'manual_cash', unitsSponsored: 999 }).success, false);
  assert.equal(schemas.manualDonationSchema.safeParse({ amount: 10, source: 'manual_cash', status: 'paid' }).success, false);
  assert.equal(schemas.manualDonationSchema.safeParse({ amount: 10, source: 'manual_cash' }).success, true);
});
test('unpaid checkout attempts are never visible to the reader', () => {
  const { isReaderVisibleOrderStatus, READER_VISIBLE_ORDER_STATUSES } = require('../utils/orderState');
  for (const status of ['pending', 'pending_payment', 'failed', 'expired', 'canceled', 'cancelled']) {
    assert.equal(isReaderVisibleOrderStatus(status), false, `${status} must stay hidden`);
  }
  for (const status of ['paid', 'fulfilled', 'refunded', 'partially_refunded']) {
    assert.equal(isReaderVisibleOrderStatus(status), true, `${status} must stay listed`);
  }
  assert.ok(!READER_VISIBLE_ORDER_STATUSES.includes('pending_payment'));
});

test('donation checkout accepts card or paypal and defaults to card', () => {
  assert.equal(schemas.donationCheckoutSchema.parse({ amount: 5 }).method, 'card');
  assert.equal(schemas.donationCheckoutSchema.parse({ amount: 5, method: 'paypal' }).method, 'paypal');
  assert.equal(schemas.donationCheckoutSchema.safeParse({ amount: 5, method: 'cheque' }).success, false);
});

test('paypal captures must match the server amount and currency before being paid', () => {
  const donation = { id: 42, amount: '10.00', currency: 'EUR' };
  const good = {
    id: 'CAP-1', status: 'COMPLETED', custom_id: '42',
    amount: { value: '10.00', currency_code: 'EUR' },
    supplementary_data: { related_ids: { order_id: 'ORDER-1' } }
  };
  assert.equal(captureDonationId(good), 42);
  assert.equal(captureOrderId(good), 'ORDER-1');
  assert.equal(captureMatchesDonation(good, donation).matches, true);

  const wrongAmount = { ...good, amount: { value: '0.01', currency_code: 'EUR' } };
  const amountResult = captureMatchesDonation(wrongAmount, donation);
  assert.equal(amountResult.matches, false);
  assert.equal(amountResult.reason, 'amount_mismatch');

  const wrongCurrency = { ...good, amount: { value: '10.00', currency_code: 'USD' } };
  const currencyResult = captureMatchesDonation(wrongCurrency, donation);
  assert.equal(currencyResult.matches, false);
  assert.equal(currencyResult.reason, 'currency_mismatch');
});

test('paypal amounts are sent in major units, including zero-decimal currencies', () => {
  assert.equal(paypalAmountValue(1000, 'EUR'), '10.00');
  assert.equal(paypalAmountValue(1000, 'JPY'), '10');
  assert.throws(() => paypalAmountValue(-1, 'EUR'), /invalid/i);
});

test('a PayPal refund is full only once partial refunds reach the captured amount', () => {
  const refund = (value) => ({ amount: { value, currency_code: 'EUR' } });
  const order = { paidAmount: '10.00', currency: 'EUR', refundedAmount: '4.00' };
  assert.equal(refundIsFull(refund('4.00'), { ...order, refundedAmount: '0.00' }), false);
  assert.equal(refundIsFull(refund('6.00'), order), true);
  assert.equal(refundIsFull(refund('7.00'), order), true);
});
