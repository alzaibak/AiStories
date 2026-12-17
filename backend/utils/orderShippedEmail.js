const { Op } = require('sequelize');
const { ScheduledReminder, StoreOrderItem, User } = require('../models');
const { enqueueTransactionalEmail } = require('./emailQueue');
const { getClientAppUrl } = require('./stripe');
const { requestedLanguage } = require('./contentLocalization');

const ORDER_EMAIL_COPY = {
  fr: { digital: 'Produits numériques — aucun envoi postal', card: 'Carte bancaire', paypal: 'PayPal' },
  en: { digital: 'Digital products — no postal delivery', card: 'Card', paypal: 'PayPal' },
  ar: { digital: 'منتجات رقمية — دون إرسال بريدي', card: 'بطاقة بنكية', paypal: 'PayPal' }
};

function orderActionUrl(order, language) {
  return `${getClientAppUrl()}/${language}/orders/${order.id}/thank-you`;
}

function shippingAddressText(order, language) {
  const copy = ORDER_EMAIL_COPY[language] || ORDER_EMAIL_COPY.fr;
  const address = order.shippingAddress;
  if (!address || typeof address !== 'object') return copy.digital;
  return [
    address.name,
    address.line1,
    address.line2,
    [address.postalCode, address.city].filter(Boolean).join(' '),
    address.country
  ].filter(Boolean).join(', ') || copy.digital;
}

function formatOrderItems(items, currency) {
  return items.length
    ? items.map((item) => `• ${item.titleSnapshot} ×${item.quantity} — ${(Number(item.unitPrice) * Number(item.quantity)).toFixed(2)} ${currency}`).join('\n')
    : '—';
}

function orderPaymentLine(order, language) {
  const copy = ORDER_EMAIL_COPY[language] || ORDER_EMAIL_COPY.fr;
  return order.paymentProvider === 'paypal' ? copy.paypal : copy.card;
}

async function orderEmailVariables(order, language) {
  const items = await StoreOrderItem.findAll({
    where: { orderId: order.id },
    order: [['id', 'ASC']]
  });
  return {
    items: formatOrderItems(items, order.currency),
    shippingAddress: shippingAddressText(order, language),
    paymentLine: orderPaymentLine(order, language)
  };
}

function shippedEmailPrefix(order) {
  return `order-shipped:${order.id}`;
}

function shippedEmailDedupeKey(order, userId = order.userId) {
  return `${shippedEmailPrefix(order)}:${userId}`;
}

async function shippedEmailVariables(order, reader) {
  const language = requestedLanguage(reader.language);
  return {
    orderId: order.id,
    orderNumber: order.orderNumber || String(order.id),
    total: order.total,
    currency: order.currency,
    trackingNumber: order.trackingNumber || '—',
    ...(await orderEmailVariables(order, language)),
    actionUrl: orderActionUrl(order, language),
    // Demande au processeur de file de joindre la facture numérotée.
    attachInvoice: true
  };
}

function serializeShippedEmail(reminder) {
  if (!reminder) return null;
  const status = reminder.status === 'sent' ? 'sent' : reminder.status === 'pending' ? 'pending' : 'failed';
  return {
    status,
    attempts: Number(reminder.attempts || 0),
    scheduledAt: reminder.scheduledAt || null,
    sentAt: reminder.sentAt || null,
    updatedAt: reminder.updatedAt || null
  };
}

async function findShippedEmailReminder(order) {
  return ScheduledReminder.findOne({
    where: {
      code: 'order_shipped',
      dedupeKey: shippedEmailDedupeKey(order)
    }
  });
}

async function resendShippedEmail(order) {
  const reader = await User.findByPk(order.userId);
  if (!reader?.email) {
    const error = new Error('Le client n’a pas d’adresse e-mail.');
    error.status = 409;
    error.code = 'EMAIL_MISSING';
    throw error;
  }
  const variables = await shippedEmailVariables(order, reader);
  const existing = await findShippedEmailReminder(order);
  if (existing) {
    await existing.update({
      status: 'pending',
      attempts: 0,
      scheduledAt: new Date(),
      sentAt: null,
      metadata: variables
    });
    return existing;
  }
  await enqueueTransactionalEmail({
    templateCode: 'order_shipped',
    userId: reader.id,
    variables,
    dedupeKey: shippedEmailPrefix(order),
    scheduledAt: new Date()
  });
  return findShippedEmailReminder(order);
}

async function getShippedEmailStatuses(orders) {
  const orderByKey = new Map();
  for (const order of orders || []) {
    if (order?.id && order?.userId) {
      orderByKey.set(shippedEmailDedupeKey(order), order.id);
    }
  }
  const statuses = {};
  for (const order of orders || []) statuses[order.id] = null;
  if (!orderByKey.size) return statuses;
  const reminders = await ScheduledReminder.findAll({
    where: {
      code: 'order_shipped',
      dedupeKey: { [Op.in]: [...orderByKey.keys()] }
    }
  });
  for (const reminder of reminders) {
    const orderId = orderByKey.get(reminder.dedupeKey);
    if (orderId) statuses[orderId] = serializeShippedEmail(reminder);
  }
  return statuses;
}

module.exports = {
  orderActionUrl,
  shippingAddressText,
  formatOrderItems,
  orderPaymentLine,
  orderEmailVariables,
  shippedEmailDedupeKey,
  serializeShippedEmail,
  resendShippedEmail,
  getShippedEmailStatuses
};
