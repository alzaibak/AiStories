const { toMinorUnits } = require('./stripe');

/**
 * Pure helpers for PayPal donation captures: no network, no database. The
 * routes use them to find the donation a capture belongs to and to verify the
 * captured amount against the server-side value before marking it paid.
 */

function captureOrderId(capture) {
  const related = capture?.supplementary_data?.related_ids?.order_id;
  return typeof related === 'string' && related ? related : null;
}

function captureDonationId(capture) {
  const id = Number(capture?.custom_id);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function captureAmount(capture) {
  const currency = String(capture?.amount?.currency_code || '').toUpperCase();
  const value = Number(capture?.amount?.value);
  if (!/^[A-Z]{3}$/.test(currency) || !Number.isFinite(value)) {
    return { minor: null, currency };
  }
  try {
    return { minor: toMinorUnits(value, currency, { allowZero: true }), currency };
  } catch {
    return { minor: null, currency };
  }
}

function captureMatchesDonation(capture, donation) {
  const expectedCurrency = String(donation?.currency || '').toUpperCase();
  const expectedMinor = toMinorUnits(donation?.amount, expectedCurrency);
  const { minor: actualMinor, currency: actualCurrency } = captureAmount(capture);
  const details = { expectedMinor, actualMinor, expectedCurrency, actualCurrency };
  if (actualCurrency !== expectedCurrency) {
    return { matches: false, reason: 'currency_mismatch', ...details };
  }
  if (actualMinor !== expectedMinor) {
    return { matches: false, reason: 'amount_mismatch', ...details };
  }
  return { matches: true, ...details };
}

module.exports = { captureOrderId, captureDonationId, captureAmount, captureMatchesDonation };
