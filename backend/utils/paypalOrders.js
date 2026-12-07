const { toMinorUnits } = require('./stripe');
const { captureAmount } = require('./paypalDonations');

/**
 * Pure helpers for PayPal store-order captures: no network, no database.
 * A capture is attached to an order by its `store-order-{id}` custom id, and
 * its amount/currency must equal the server-computed order total before the
 * order is ever marked paid.
 */

const STORE_ORDER_PREFIX = 'store-order-';

function storeOrderIdFromCustomId(value) {
  const text = String(value || '');
  if (!text.startsWith(STORE_ORDER_PREFIX)) return null;
  const id = Number(text.slice(STORE_ORDER_PREFIX.length));
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function storeOrderIdFromCapture(capture) {
  return storeOrderIdFromCustomId(capture?.custom_id);
}

/** Capture id targeted by a PayPal refund (`up` link), if any. */
function captureIdFromRefund(refund) {
  const up = (refund?.links || []).find((link) =>
    link?.rel === 'up' && /\/captures\//.test(String(link.href || ''))
  );
  if (!up) return null;
  const match = /\/captures\/([^/?#]+)/.exec(String(up.href));
  return match ? decodeURIComponent(match[1]) : null;
}

function orderTotalMinor(order) {
  const currency = String(order?.currency || '').toUpperCase();
  const stored = Number(order?.totalMinor);
  if (Number.isSafeInteger(stored) && stored >= 0) return stored;
  try {
    return toMinorUnits(order?.total, currency);
  } catch {
    return null;
  }
}

function captureMatchesOrder(capture, order) {
  const expectedCurrency = String(order?.currency || '').toUpperCase();
  const expectedMinor = orderTotalMinor(order);
  const { minor: actualMinor, currency: actualCurrency } = captureAmount(capture);
  const details = { expectedMinor, actualMinor, expectedCurrency, actualCurrency };
  if (expectedMinor === null) {
    return { matches: false, reason: 'missing_expected_total', ...details };
  }
  if (actualMinor === null) {
    return { matches: false, reason: 'missing_paypal_total', ...details };
  }
  if (actualCurrency !== expectedCurrency) {
    return { matches: false, reason: 'currency_mismatch', ...details };
  }
  if (actualMinor !== expectedMinor) {
    return { matches: false, reason: 'amount_mismatch', ...details };
  }
  return { matches: true, ...details };
}

/** Amount already refunded on the order, in minor units. */
function orderRefundedMinor(order) {
  const value = Number(order?.refundedAmount ?? 0);
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.round(value * 100);
}

/** A refund event is full when its running total returns the amount paid. */
function refundIsFull(refund, order) {
  const paidMinor = order?.paidAmount
    ? (() => {
      try { return toMinorUnits(order.paidAmount, String(order.currency).toUpperCase()); } catch { return null; }
    })()
    : orderTotalMinor(order);
  const { minor: refundMinor } = captureAmount(refund);
  const previousMinor = orderRefundedMinor(order);
  return paidMinor !== null && refundMinor !== null && previousMinor !== null &&
    previousMinor + refundMinor >= paidMinor;
}

module.exports = {
  storeOrderIdFromCapture,
  captureIdFromRefund,
  captureMatchesOrder,
  refundIsFull,
  orderRefundedMinor
};
