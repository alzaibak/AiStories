const { User } = require('../models');
const { enqueueTransactionalEmail } = require('./emailQueue');
const { getClientAppUrl } = require('./stripe');
const { requestedLanguage } = require('./contentLocalization');
const policy = require('./returns/policy');
const { orderEmailVariables } = require('./orderShippedEmail');

function orderReturnRequestUrl(order, language) {
  return `${getClientAppUrl()}/${language}/account?tab=orders&returnOrder=${order.id}`;
}

function orderReturnPolicyUrl(language) {
  return `${getClientAppUrl()}/${language}/policy/returns`;
}

async function buildOrderDeliveredVariables(order, reader, settings = null) {
  const activeSettings = settings || await policy.getReturnPolicy();
  const language = requestedLanguage(reader.language);
  const returnUrl = orderReturnRequestUrl(order, language);
  const returnPolicy = policy.localizedValue(activeSettings.policyText, language)
    || policy.DEFAULT_POLICY_TEXT[language]
    || policy.DEFAULT_POLICY_TEXT.fr;
  const returnConditions = policy.localizedValue(activeSettings.conditionText, language)
    || policy.DEFAULT_CONDITION_TEXT[language]
    || policy.DEFAULT_CONDITION_TEXT.fr;
  return {
    orderId: order.id,
    orderNumber: order.orderNumber || String(order.id),
    total: order.total,
    currency: order.currency,
    trackingNumber: order.trackingNumber || '—',
    ...(await orderEmailVariables(order, language)),
    returnWindowDays: String(activeSettings.defaultReturnWindowDays || 30),
    returnPolicy,
    returnConditions,
    returnPolicyUrl: orderReturnPolicyUrl(language),
    returnUrl,
    actionUrl: returnUrl,
    attachInvoice: true
  };
}

/** Met en file l'e-mail de livraison, avec la facture jointe par le processeur. */
async function enqueueOrderDeliveredEmail(order, { settings = null } = {}) {
  if (!order?.userId) return null;
  const reader = await User.findByPk(order.userId);
  if (!reader) return null;
  const variables = await buildOrderDeliveredVariables(order, reader, settings);
  await enqueueTransactionalEmail({
    templateCode: 'order_delivered',
    userId: reader.id,
    variables,
    dedupeKey: `order-delivered:${order.id}`
  });
  return variables;
}

module.exports = {
  enqueueOrderDeliveredEmail,
  buildOrderDeliveredVariables,
  orderReturnRequestUrl,
  orderReturnPolicyUrl
};
