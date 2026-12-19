'use strict';

/**
 * Reprise des paiements d'abonnement antérieurs à la table
 * subscription_payments. Pour chaque abonnement lié à Stripe, le script lit
 * les factures payées dans Stripe et les enregistre (une ligne par facture,
 * sans doublon). Quand des factures payées existent, la ligne provisoire créée
 * par la migration 071 est remplacée en place par la première facture ; sinon
 * elle reste comme repli.
 *
 * Usage : node scripts/backfill-subscription-payments.js [--dry-run]
 */

const { Op } = require('sequelize');
const { fallbackInvoiceId, recordSubscriptionPayment, replaceSubscriptionFallback } = require('../utils/subscriptionPayments');

async function listPaidInvoices(stripe, stripeSubscriptionId, pageSize = 100) {
  const invoices = [];
  let startingAfter;
  for (;;) {
    const page = await stripe.invoices.list({
      subscription: stripeSubscriptionId,
      status: 'paid',
      limit: pageSize,
      ...(startingAfter ? { starting_after: startingAfter } : {})
    });
    const data = Array.isArray(page?.data) ? page.data : [];
    invoices.push(...data);
    if (!page?.has_more || !data.length) break;
    startingAfter = data[data.length - 1].id;
  }
  return invoices;
}

async function backfillSubscriptionPayments({
  stripe,
  models,
  dryRun = false,
  logger = console,
  pageSize = 100
} = {}) {
  if (!stripe) throw new Error('A Stripe client is required.');
  if (!models?.Subscription || !models?.SubscriptionPayment) {
    throw new Error('Subscription models are required.');
  }
  const summary = {
    subscriptions: 0,
    withStripeInvoices: 0,
    invoicesRecorded: 0,
    fallbacksRemoved: 0,
    fallbacksKept: 0,
    failed: 0,
    dryRun
  };
  const subscriptions = await models.Subscription.findAll({
    where: { stripeSubscriptionId: { [Op.ne]: null } },
    attributes: ['id', 'stripeSubscriptionId'],
    order: [['id', 'ASC']]
  });
  for (const subscription of subscriptions) {
    summary.subscriptions += 1;
    let invoices;
    try {
      invoices = await listPaidInvoices(stripe, subscription.stripeSubscriptionId, pageSize);
    } catch (error) {
      summary.failed += 1;
      logger.error(`Abonnement ${subscription.id} : lecture Stripe impossible (${error.message}). La ligne provisoire est conservée.`);
      summary.fallbacksKept += 1;
      continue;
    }
    if (!invoices.length) {
      // Aucune facture payée côté Stripe : on garde la ligne provisoire.
      summary.fallbacksKept += 1;
      continue;
    }
    summary.withStripeInvoices += 1;
    try {
      if (dryRun) {
        const positiveInvoices = invoices.filter((invoice) => Number(invoice.amount_paid) > 0);
        let newInvoices = positiveInvoices;
        if (positiveInvoices.length) {
          const alreadyRecorded = await models.SubscriptionPayment.findAll({
            where: { stripeInvoiceId: positiveInvoices.map((invoice) => invoice.id) },
            attributes: ['stripeInvoiceId']
          });
          const recordedIds = new Set(alreadyRecorded.map((row) => row.stripeInvoiceId));
          newInvoices = positiveInvoices.filter((invoice) => !recordedIds.has(invoice.id));
        }
        summary.invoicesRecorded += newInvoices.length;
        const fallbackExists = await models.SubscriptionPayment.count({
          where: {
            subscriptionId: subscription.id,
            stripeInvoiceId: fallbackInvoiceId(subscription.id)
          }
        });
        if (fallbackExists) {
          if (newInvoices.length) summary.fallbacksRemoved += 1;
          else summary.fallbacksKept += 1;
        }
        continue;
      }
      let recorded = 0;
      let fallbackReplaced = false;
      let fallbackKept = false;
      await models.sequelize.transaction(async (transaction) => {
        const fallback = await models.SubscriptionPayment.findOne({
          where: {
            subscriptionId: subscription.id,
            stripeInvoiceId: fallbackInvoiceId(subscription.id)
          },
          transaction
        });
        let availableFallback = fallback;
        for (const invoice of invoices) {
          if (!(Number(invoice.amount_paid) > 0)) continue;
          if (availableFallback) {
            const alreadyRecorded = await models.SubscriptionPayment.findOne({
              where: { stripeInvoiceId: invoice.id },
              attributes: ['id'],
              transaction
            });
            if (alreadyRecorded) continue;
            await replaceSubscriptionFallback(availableFallback, invoice, transaction);
            availableFallback = null;
            fallbackReplaced = true;
            recorded += 1;
          } else {
            const created = await recordSubscriptionPayment(invoice, subscription, transaction);
            if (created) recorded += 1;
          }
        }
        if (fallback && availableFallback) fallbackKept = true;
      });
      summary.invoicesRecorded += recorded;
      if (fallbackReplaced) summary.fallbacksRemoved += 1;
      if (fallbackKept) summary.fallbacksKept += 1;
    } catch (error) {
      summary.failed += 1;
      logger.error(`Abonnement ${subscription.id} : enregistrement impossible (${error.message}). La ligne provisoire est conservée.`);
      summary.fallbacksKept += 1;
    }
  }
  return summary;
}

if (require.main === module) {
  require('../config/environment').loadEnvironment();
  const models = require('../models');
  const { createStripeClient } = require('../utils/stripe');
  const dryRun = process.argv.includes('--dry-run');
  backfillSubscriptionPayments({ stripe: createStripeClient(), models, dryRun })
    .then(async (summary) => {
      console.info(JSON.stringify(summary, null, 2));
      await models.sequelize.close();
      if (summary.failed) process.exitCode = 1;
    })
    .catch(async (error) => {
      console.error(`Reprise des paiements d'abonnement impossible : ${error.message}`);
      await models.sequelize.close().catch(() => {});
      process.exitCode = 1;
    });
}

module.exports = { backfillSubscriptionPayments, listPaidInvoices };
