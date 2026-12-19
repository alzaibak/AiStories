const { SubscriptionPayment } = require('../models');

function assertTwoDecimalCurrency(currency) {
  let digits;
  try {
    digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
  } catch {
    throw new Error(`The currency "${currency}" is invalid.`);
  }
  if (digits !== 2) {
    throw new Error(`The currency "${currency}" must have two decimal places.`);
  }
}

function fallbackInvoiceId(subscriptionId) {
  return `backfill-subscription-${subscriptionId}`;
}

function subscriptionPaymentValues(invoice) {
  if (!invoice?.id) return null;
  const amountMinor = Number(invoice.amount_paid);
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) {
    throw new Error(`Stripe invoice ${invoice.id} has an invalid paid amount.`);
  }
  const currency = String(invoice.currency || 'EUR').toUpperCase();
  assertTwoDecimalCurrency(currency);
  const paidAt = invoice.status_transitions?.paid_at
    ? new Date(invoice.status_transitions.paid_at * 1000)
    : new Date();
  return {
    stripeInvoiceId: invoice.id,
    stripePaymentIntentId: typeof invoice.payment_intent === 'string'
      ? invoice.payment_intent
      : invoice.payment_intent?.id || null,
    amount: (amountMinor / 100).toFixed(2),
    currency,
    paidAt
  };
}

/**
 * Enregistre une facture payée Stripe pour un abonnement. Une facture déjà
 * enregistrée (rejeu du webhook ou reprise) n'ajoute rien : pas de double comptage.
 */
async function recordSubscriptionPayment(invoice, subscription, transaction) {
  const values = subscriptionPaymentValues(invoice);
  if (!values) return null;
  const [payment, created] = await SubscriptionPayment.findOrCreate({
    where: { stripeInvoiceId: values.stripeInvoiceId },
    defaults: {
      subscriptionId: subscription.id,
      ...values
    },
    transaction
  });
  return created ? payment : null;
}

/**
 * Remplace la ligne provisoire d'un abonnement par une vraie facture Stripe,
 * sans suppression : la protection légale interdit de retirer un paiement lié
 * à un abonnement protégé.
 */
async function replaceSubscriptionFallback(fallbackPayment, invoice, transaction) {
  const values = subscriptionPaymentValues(invoice);
  if (!values) return null;
  await fallbackPayment.update(values, { transaction });
  return fallbackPayment;
}

module.exports = { recordSubscriptionPayment, replaceSubscriptionFallback, fallbackInvoiceId };
