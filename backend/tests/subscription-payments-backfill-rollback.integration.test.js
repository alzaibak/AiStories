'use strict';

/**
 * Échec au milieu de la reprise des paiements d'abonnement : la ligne
 * provisoire est d'abord remplacée par la première facture Stripe, puis une
 * facture suivante invalide fait échouer la transaction. Le remplacement doit
 * être annulé (ligne provisoire intacte, aucune facture partielle enregistrée),
 * et une reprise valide doit pouvoir passer ensuite. Base MySQL jetable dédiée.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const mysql = require('mysql2/promise');

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

function connectionOptions(database) {
  return {
    host: process.env.MYSQL_HOST || 'localhost',
    port: Number(process.env.MYSQL_PORT) || 3306,
    user: process.env.MYSQL_USER,
    password: process.env.MYSQL_PASSWORD,
    ...(database ? { database } : {}),
    connectTimeout: 5000
  };
}

function unique(prefix) {
  return `${prefix}-${crypto.randomUUID().slice(0, 12)}`;
}

test('échec au milieu de la reprise : le remplacement de la ligne provisoire est annulé', async () => {
  process.env.NODE_ENV = 'test';
  require('../config/environment').loadEnvironment();
  const host = process.env.MYSQL_HOST || 'localhost';
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error(`Tests refusés : MySQL doit être local (hôte reçu : ${host}).`);
  }
  if (!process.env.MYSQL_USER) {
    throw new Error('Tests refusés : MYSQL_USER absent de la configuration.');
  }

  const databaseName = `aistories_subscription_rollback_${Date.now()}_${process.pid}_test`;
  const adminConnection = await mysql.createConnection(connectionOptions());
  try {
    await adminConnection.query(
      `CREATE DATABASE \`${databaseName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
  } finally {
    await adminConnection.end();
  }

  process.env.MYSQL_DATABASE = databaseName;
  process.env.MYSQL_TEST_GUARD = '1';

  let sequelize;
  try {
    sequelize = require('../config/database');
    const models = require('../models');
    const { fallbackInvoiceId } = require('../utils/subscriptionPayments');
    const { backfillSubscriptionPayments } = require('../scripts/backfill-subscription-payments');
    await sequelize.sync({ force: true });

    const reader = await models.User.create({
      email: `rollback-reader-${unique('r')}@example.test`,
      firstName: 'Lectrice',
      lastName: 'Rollback',
      passwordHash: 'rollback-test-hash',
      role: 'READER',
      status: 'ACTIVE',
      language: 'fr',
      emailVerifiedAt: new Date()
    });
    const plan = await models.Plan.create({
      name: 'Formule mensuelle',
      slug: unique('plan'),
      price: '9.90',
      currency: 'EUR',
      interval: 'month',
      features: [],
      translations: {}
    });
    const startedAt = new Date('2026-01-15T12:00:00.000Z');
    const subscription = await models.Subscription.create({
      userId: reader.id,
      planId: plan.id,
      status: 'active',
      startedAt,
      stripeSubscriptionId: unique('sub_rollback')
    });
    const fallback = await models.SubscriptionPayment.create({
      subscriptionId: subscription.id,
      stripeInvoiceId: fallbackInvoiceId(subscription.id),
      stripePaymentIntentId: null,
      amount: '9.90',
      currency: 'EUR',
      paidAt: startedAt
    });

    const errors = [];
    const logger = { error: (message) => errors.push(message) };
    const failingStripe = {
      invoices: {
        list: async () => ({
          has_more: false,
          data: [
            { id: 'in_rollback_1', amount_paid: 990, currency: 'eur', payment_intent: 'pi_rollback_1' },
            { id: 'in_rollback_2', amount_paid: 990, currency: 'jpy' }
          ]
        })
      }
    };

    const failedSummary = await backfillSubscriptionPayments({
      stripe: failingStripe,
      models,
      logger
    });
    assert.equal(failedSummary.subscriptions, 1);
    assert.equal(failedSummary.invoicesRecorded, 0, 'aucune facture partielle comptée');
    assert.equal(failedSummary.fallbacksRemoved, 0, 'aucun remplacement compté');
    assert.equal(failedSummary.fallbacksKept, 1, 'la ligne provisoire est conservée');
    assert.equal(failedSummary.failed, 1);
    assert.match(errors.join('\n'), /JPY/, 'l’échec vient de la seconde facture');

    const fallbackAfterFailure = await models.SubscriptionPayment.findByPk(fallback.id);
    assert.ok(fallbackAfterFailure, 'la ligne provisoire existe toujours');
    assert.equal(fallbackAfterFailure.stripeInvoiceId, fallbackInvoiceId(subscription.id));
    assert.equal(fallbackAfterFailure.stripePaymentIntentId, null);
    assert.equal(Number(fallbackAfterFailure.amount).toFixed(2), '9.90');
    assert.equal(fallbackAfterFailure.currency, 'EUR');
    assert.ok(
      Math.abs(new Date(fallbackAfterFailure.paidAt).getTime() - startedAt.getTime()) < 1000,
      'la date de paiement provisoire est inchangée'
    );
    assert.equal(await models.SubscriptionPayment.count({ where: { subscriptionId: subscription.id } }), 1);
    assert.equal(
      await models.SubscriptionPayment.findOne({ where: { stripeInvoiceId: ['in_rollback_1', 'in_rollback_2'] } }),
      null,
      'la première facture valide a été annulée avec la transaction'
    );

    // Une reprise valide après l'échec remplace bien la ligne provisoire.
    const retryStripe = {
      invoices: {
        list: async () => ({
          has_more: false,
          data: [
            { id: 'in_retry_1', amount_paid: 990, currency: 'eur' },
            { id: 'in_retry_2', amount_paid: 990, currency: 'eur' }
          ]
        })
      }
    };
    const retrySummary = await backfillSubscriptionPayments({ stripe: retryStripe, models, logger });
    assert.equal(retrySummary.failed, 0);
    assert.equal(retrySummary.invoicesRecorded, 2);
    assert.equal(retrySummary.fallbacksRemoved, 1);
    assert.equal(retrySummary.fallbacksKept, 0);
    assert.equal(await models.SubscriptionPayment.count({ where: { subscriptionId: subscription.id } }), 2);
    const replaced = await models.SubscriptionPayment.findByPk(fallback.id);
    assert.ok(replaced);
    assert.equal(replaced.stripeInvoiceId, 'in_retry_1');
    assert.equal(
      await models.SubscriptionPayment.findOne({ where: { stripeInvoiceId: fallbackInvoiceId(subscription.id) } }),
      null,
      'la ligne provisoire est remplacée par la reprise valide'
    );
  } finally {
    if (sequelize) await sequelize.close().catch(() => {});
    const cleanup = await mysql.createConnection(connectionOptions());
    try {
      await cleanup.query(`DROP DATABASE IF EXISTS \`${databaseName}\``);
    } finally {
      await cleanup.end();
    }
  }
});
