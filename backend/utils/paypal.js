const { toMinorUnits } = require('./stripe');

/**
 * PayPal Orders/Capture REST (official API over HTTPS). No card or IBAN data
 * is ever collected here: the donor approves the payment on PayPal and is sent
 * back to this site. Every amount is recomputed from the database before an
 * order is created and verified again before a donation becomes paid.
 */
const ZERO_DECIMAL_CURRENCIES = new Set(['HUF', 'JPY', 'TWD']);
const API_TIMEOUT_MS = 10000;
let tokenCache = { token: null, expiresAt: 0, key: '' };

function paypalError(status, message, code, details) {
  const error = new Error(message);
  error.status = status;
  if (code) error.code = code;
  if (details !== undefined) error.details = details;
  return error;
}

function baseUrl() {
  return String(process.env.PAYPAL_API_BASE || 'https://api-m.sandbox.paypal.com').replace(/\/+$/, '');
}

function credentials() {
  return {
    id: process.env.PAYPAL_CLIENT_ID || '',
    secret: process.env.PAYPAL_CLIENT_SECRET || ''
  };
}

function configured() {
  const { id, secret } = credentials();
  return Boolean(id && secret);
}

function configurationStatus() {
  return {
    configured: configured(),
    webhookConfigured: Boolean(process.env.PAYPAL_WEBHOOK_ID)
  };
}

async function accessToken() {
  const { id, secret } = credentials();
  if (!id || !secret) {
    throw paypalError(503, 'PayPal payment processing is not configured.', 'PAYPAL_NOT_CONFIGURED');
  }
  const key = `${id}:${baseUrl()}`;
  if (tokenCache.token && tokenCache.key === key && Date.now() < tokenCache.expiresAt) {
    return tokenCache.token;
  }
  let response;
  try {
    response = await fetch(`${baseUrl()}/v1/oauth2/token`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: 'grant_type=client_credentials',
      signal: AbortSignal.timeout(API_TIMEOUT_MS)
    });
  } catch {
    throw paypalError(502, 'PayPal could not be reached.', 'PAYPAL_UNREACHABLE');
  }
  if (!response.ok) throw paypalError(502, 'PayPal refused the authentication.', 'PAYPAL_AUTH_FAILED');
  const payload = await response.json();
  tokenCache = {
    token: payload.access_token,
    expiresAt: Date.now() + Math.max(60, Number(payload.expires_in) - 60) * 1000,
    key
  };
  return tokenCache.token;
}

async function callPaypal(path, { method = 'GET', body, headers = {} } = {}) {
  const token = await accessToken();
  let response;
  try {
    response = await fetch(`${baseUrl()}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...headers
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(API_TIMEOUT_MS)
    });
  } catch {
    throw paypalError(502, 'PayPal could not process the request.', 'PAYPAL_UNREACHABLE');
  }
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = { raw: text };
  }
  if (!response.ok) {
    throw paypalError(502, 'PayPal could not process the request.', 'PAYPAL_REQUEST_FAILED', payload);
  }
  return payload;
}

/** PayPal amounts: two-decimal string, or a whole amount for zero-decimal currencies. */
function amountValue(minor, currency) {
  const code = String(currency || 'EUR').toUpperCase();
  const amount = Number(minor);
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw paypalError(400, 'The PayPal amount is invalid.', 'PAYPAL_AMOUNT_INVALID');
  }
  return ZERO_DECIMAL_CURRENCIES.has(code)
    ? String(Math.round(amount / 100))
    : (amount / 100).toFixed(2);
}

function firstCapture(order) {
  return order?.purchase_units?.[0]?.payments?.captures?.[0] || null;
}

async function createOrderRequest({ referenceId, customId, description, amountMinor, currency, returnUrl, cancelUrl, requestId }) {
  if (!configured()) throw paypalError(503, 'PayPal payment processing is not configured.', 'PAYPAL_NOT_CONFIGURED');
  const payload = await callPaypal('/v2/checkout/orders', {
    method: 'POST',
    headers: { 'PayPal-Request-Id': requestId },
    body: {
      intent: 'CAPTURE',
      purchase_units: [{
        reference_id: referenceId,
        custom_id: customId,
        description: String(description || 'Payment').slice(0, 127),
        amount: { currency_code: currency, value: amountValue(amountMinor, currency) }
      }],
      application_context: {
        brand_name: 'Islamic Stories',
        user_action: 'PAY_NOW',
        shipping_preference: 'NO_SHIPPING',
        return_url: returnUrl,
        cancel_url: cancelUrl
      }
    }
  });
  const approval = (payload?.links || []).find((link) => link.rel === 'approve' || link.rel === 'payer-action');
  if (!payload?.id || !approval?.href) {
    throw paypalError(502, 'PayPal did not return an approval page.', 'PAYPAL_ORDER_FAILED');
  }
  return { orderId: payload.id, approvalUrl: approval.href };
}

async function createOrder({ donation, title, returnUrl, cancelUrl }) {
  const currency = String(donation.currency).toUpperCase();
  return createOrderRequest({
    referenceId: `donation-${donation.id}`,
    customId: String(donation.id),
    description: title || 'Donation',
    amountMinor: toMinorUnits(donation.amount, currency),
    currency,
    returnUrl,
    cancelUrl,
    requestId: `donation-order-${donation.id}`
  });
}

/** Same PayPal Orders/Capture service, for a paid book cart. */
async function createStoreOrder({ order, title, returnUrl, cancelUrl }) {
  const currency = String(order.currency).toUpperCase();
  const orderId = Number(order.id);
  if (!Number.isSafeInteger(orderId) || orderId < 1) {
    throw paypalError(400, 'The store order is invalid.', 'PAYPAL_ORDER_INVALID');
  }
  return createOrderRequest({
    referenceId: `store-order-${orderId}`,
    customId: `store-order-${orderId}`,
    description: title || `Order ${order.orderNumber || orderId}`,
    amountMinor: toMinorUnits(order.total, currency),
    currency,
    returnUrl,
    cancelUrl,
    requestId: `store-order-${orderId}`
  });
}

/** Read an existing order, including its captures and refunds. */
async function getOrder(orderId) {
  if (!orderId) throw paypalError(400, 'The PayPal order is invalid.', 'PAYPAL_ORDER_INVALID');
  return callPaypal(`/v2/checkout/orders/${encodeURIComponent(orderId)}`);
}

/** Read the real status of a capture (COMPLETED, PARTIALLY_REFUNDED, REFUNDED...). */
async function getCapture(captureId) {
  if (!captureId) throw paypalError(409, 'This payment has no PayPal capture.', 'PAYPAL_CAPTURE_MISSING');
  return callPaypal(`/v2/payments/captures/${encodeURIComponent(captureId)}`);
}

/** Approval link of an existing, still payable order (idempotent replay). */
async function orderApprovalUrl(orderId) {
  const payload = await callPaypal(`/v2/checkout/orders/${encodeURIComponent(orderId)}`);
  const approval = (payload?.links || []).find((link) => link.rel === 'approve' || link.rel === 'payer-action');
  if (!payload?.id || !approval?.href) {
    throw paypalError(409, 'This PayPal order can no longer be approved.', 'PAYPAL_ORDER_NOT_APPROVABLE');
  }
  return { order: payload, approvalUrl: approval.href };
}

/**
 * Captures once and returns the capture: an order already captured is read
 * back instead of being captured again, so a retry or a webhook arriving
 * after the browser return never charges the donor twice.
 */
async function captureOrder(orderId) {
  const order = await callPaypal(`/v2/checkout/orders/${encodeURIComponent(orderId)}`);
  if (order.status === 'COMPLETED') {
    const capture = firstCapture(order);
    if (!capture) throw paypalError(502, 'PayPal did not return the capture.', 'PAYPAL_CAPTURE_MISSING');
    return { order, capture };
  }
  if (order.status !== 'APPROVED' && order.status !== 'SAVED') {
    throw paypalError(409, 'PayPal has not approved this order yet.', 'PAYPAL_ORDER_NOT_APPROVED');
  }
  const captured = await callPaypal(`/v2/checkout/orders/${encodeURIComponent(orderId)}/capture`, {
    method: 'POST',
    headers: { 'PayPal-Request-Id': `capture-donation-order-${orderId}` }
  });
  const capture = firstCapture(captured);
  if (captured?.status !== 'COMPLETED' || !capture) {
    throw paypalError(502, 'PayPal did not complete the capture.', 'PAYPAL_CAPTURE_FAILED');
  }
  return { order: captured, capture };
}

async function refundCapture({ captureId, amountMinor, currency, note, requestId, customId }) {
  if (!captureId) {
    throw paypalError(409, 'This donation has no PayPal capture to refund.', 'PAYPAL_CAPTURE_MISSING');
  }
  return callPaypal(`/v2/payments/captures/${encodeURIComponent(captureId)}/refund`, {
    method: 'POST',
    headers: { 'PayPal-Request-Id': requestId || `refund-paypal-capture-${captureId}` },
    body: {
      amount: {
        currency_code: String(currency || 'EUR').toUpperCase(),
        value: amountValue(amountMinor, currency)
      },
      ...(customId ? { custom_id: String(customId).slice(0, 127) } : {}),
      note_to_payer: String(note || '').slice(0, 255)
    }
  });
}

/** Official verification of the webhook signature, against the PayPal API. */
async function verifyWebhook({ headers, rawBody }) {
  const webhookId = process.env.PAYPAL_WEBHOOK_ID;
  if (!webhookId) {
    throw paypalError(503, 'The PayPal webhook is not configured.', 'PAYPAL_WEBHOOK_NOT_CONFIGURED');
  }
  if (!Buffer.isBuffer(rawBody)) {
    throw paypalError(400, 'The PayPal webhook body must be the raw request body.', 'WEBHOOK_BODY_INVALID');
  }
  let payload;
  try {
    payload = JSON.parse(rawBody.toString('utf8'));
  } catch {
    throw paypalError(400, 'The PayPal webhook body is not valid JSON.', 'WEBHOOK_BODY_INVALID');
  }
  const result = await callPaypal('/v1/notifications/verify-webhook-signature', {
    method: 'POST',
    body: {
      auth_algo: headers['paypal-auth-algo'],
      cert_url: headers['paypal-cert-url'],
      transmission_id: headers['paypal-transmission-id'],
      transmission_sig: headers['paypal-transmission-sig'],
      transmission_time: headers['paypal-transmission-time'],
      webhook_id: webhookId,
      webhook_event: payload
    }
  });
  if (result?.verification_status !== 'SUCCESS') {
    throw paypalError(400, 'The PayPal webhook signature is invalid.', 'WEBHOOK_SIGNATURE_INVALID');
  }
  return payload;
}

module.exports = {
  configured,
  configurationStatus,
  amountValue,
  createOrder,
  createStoreOrder,
  getOrder,
  getCapture,
  orderApprovalUrl,
  captureOrder,
  refundCapture,
  verifyWebhook
};
