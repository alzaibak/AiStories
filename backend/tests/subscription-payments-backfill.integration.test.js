'use strict';

/**
 * Reprise des paiements d'abonnement : la migration 071 crée une ligne
 * provisoire par abonnement existant éligible, puis le script remplace cette
 * ligne par les factures payées Stripe (renouvellements compris) sans double
 * comptage. Base MySQL jetable dédiée, supprimée à la fin.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const mysql = require('mysql2/promise');
const fetch = require('./support/localFetch');

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const JWT_SECRET = 'subscription-backfill-jwt-secret-0123456789abcdef0123456789';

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

test('la reprise couvre les abonnements existants puis utilise les factures Stripe sans double comptage', async () => {
  process.env.NODE_ENV = 'test';
  require('../config/environment').loadEnvironment();
  const host = process.env.MYSQL_HOST || 'localhost';
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error(`Tests refusés : MySQL doit être local (hôte reçu : ${host}).`);
  }
  if (!process.env.MYSQL_USER) {
    throw new Error('Tests refusés : MYSQL_USER absent de la configuration.');
  }

  const databaseName = `aistories_subscription_backfill_${Date.now()}_${process.pid}_test`;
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
  process.env.JWT_SECRET_KEY = JWT_SECRET;

  const sequelize = require('../config/database');
  const Sequelize = require('sequelize');
  const models = require('../models');
  let server;
  try {
    await sequelize.query('SET FOREIGN_KEY_CHECKS = 0');
    try {
      await sequelize.sync({ force: true });
    } finally {
      await sequelize.query('SET FOREIGN_KEY_CHECKS = 1');
    }

    const queryInterface = sequelize.getQueryInterface();
    // Installe les triggers de protection comme en production pour vérifier
    // que down() retire les lignes provisoires sans toucher aux paiements réels.
    await require('../migrations/073-aistories-archives').up({ queryInterface, Sequelize });
    await require('../migrations/077-aistories-archive-trigger-hardening').up({ queryInterface });

    const admin = await models.User.create({
      email: `backfill-admin-${unique('a')}@example.test`,
      firstName: 'Admin',
      lastName: 'Reprise',
      passwordHash: 'backfill-test-hash',
      role: 'ADMIN',
      status: 'ACTIVE',
      language: 'fr',
      emailVerifiedAt: new Date()
    });
    const reader = await models.User.create({
      email: `backfill-reader-${unique('r')}@example.test`,
      firstName: 'Lectrice',
      lastName: 'Reprise',
      passwordHash: 'backfill-test-hash',
      role: 'READER',
      status: 'ACTIVE',
      language: 'fr',
      emailVerifiedAt: new Date()
    });

    const monthlyPlan = await models.Plan.create({
      name: 'Formule mensuelle',
      slug: unique('plan'),
      price: '9.90',
      currency: 'EUR',
      interval: 'month',
      features: [],
      translations: {}
    });
    const annualPlan = await models.Plan.create({
      name: 'Formule annuelle',
      slug: unique('plan'),
      price: '99.00',
      currency: 'EUR',
      interval: 'year',
      features: [],
      translations: {}
    });

    await models.StoreOrder.create({
      userId: reader.id,
      orderNumber: unique('ORD'),
      status: 'paid',
      currency: 'EUR',
      subtotal: '20.00',
      total: '20.00'
    });

    const now = new Date();
    // Abonnement mensuel actif lié à Stripe : 2 factures payées côté Stripe.
    await models.Subscription.create({
      userId: reader.id,
      planId: monthlyPlan.id,
      status: 'active',
      startedAt: now,
      stripeSubscriptionId: 'sub_month'
    });
    // Abonnement annuel annulé lié à Stripe : 1 facture payée côté Stripe.
    await models.Subscription.create({
      userId: reader.id,
      planId: annualPlan.id,
      status: 'canceled',
      cancelAtPeriodEnd: true,
      startedAt: now,
      stripeSubscriptionId: 'sub_year'
    });
    // Abonnement expiré déjà payé, sans identifiant Stripe : ligne provisoire.
    await models.Subscription.create({
      userId: reader.id,
      planId: monthlyPlan.id,
      status: 'expired',
      startedAt: new Date(Date.now() - 200 * 24 * 60 * 60 * 1000)
    });
    // Abonnement lié à Stripe dont la lecture échoue : la ligne provisoire reste.
    await models.Subscription.create({
      userId: reader.id,
      planId: monthlyPlan.id,
      status: 'active',
      startedAt: now,
      stripeSubscriptionId: 'sub_fail'
    });
    // Essais abandonnés : jamais payés, donc sans ligne de reprise.
    await models.Subscription.create({
      userId: reader.id,
      planId: monthlyPlan.id,
      status: 'incomplete'
    });
    await models.Subscription.create({
      userId: reader.id,
      planId: monthlyPlan.id,
      status: 'expired'
    });

    const backfill = require('../migrations/071-subscription-payments-backfill');
    await backfill.up({ queryInterface, Sequelize });
    await backfill.up({ queryInterface, Sequelize });
    // 4 abonnements éligibles : 9,90 + 99,00 + 9,90 + 9,90 = 128,70 €.
    assert.equal(await models.SubscriptionPayment.count(), 4);
    // Abonnement récent créé après la migration : lié à Stripe, sans ligne provisoire.
    await models.Subscription.create({
      userId: reader.id,
      planId: monthlyPlan.id,
      status: 'active',
      startedAt: now,
      stripeSubscriptionId: 'sub_new'
    });

    const { app } = require('../index');
    const { createSessionToken } = require('../utils/sessionToken');
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;
    async function dashboardRevenue() {
      const response = await fetch(`${baseUrl}/admin/dashboard/stats`, {
        headers: { authorization: `Bearer ${createSessionToken(admin)}` }
      });
      const payload = await response.json();
      assert.equal(response.status, 200, JSON.stringify(payload));
      return payload.revenue;
    }
    // 20,00 € de commande + 128,70 € de lignes provisoires.
    assert.equal(await dashboardRevenue(), 148.7);

    let monthPage = 0;
    const stripe = {
      invoices: {
        list: async ({ subscription, starting_after: startingAfter }) => {
          if (subscription === 'sub_fail') throw new Error('Stripe indisponible');
          if (subscription === 'sub_new') {
            return {
              has_more: false,
              data: [{ id: 'in_new_1', amount_paid: 990, currency: 'eur' }]
            };
          }
          if (subscription === 'sub_month') {
            monthPage += startingAfter ? 1 : 0;
            return monthPage === 0
              ? {
                has_more: true,
                data: [{ id: 'in_month_1', amount_paid: 990, currency: 'eur' }]
              }
              : {
                has_more: false,
                data: [{ id: 'in_month_2', amount_paid: 990, currency: 'eur' }]
              };
          }
          return {
            has_more: false,
            data: [{ id: 'in_year_1', amount_paid: 9900, currency: 'eur' }]
          };
        }
      }
    };
    const { backfillSubscriptionPayments } = require('../scripts/backfill-subscription-payments');
    const logger = { error: () => {} };

    // Simulation : aucune écriture en base.
    const drySummary = await backfillSubscriptionPayments({ stripe, models, dryRun: true, logger });
    assert.equal(drySummary.withStripeInvoices, 3);
    assert.equal(drySummary.invoicesRecorded, 4);
    // Seules les 2 lignes provisoires réellement présentes sont comptées ;
    // sub_new n'en a pas.
    assert.equal(drySummary.fallbacksRemoved, 2);
    assert.equal(drySummary.fallbacksKept, 1);
    assert.equal(drySummary.failed, 1);
    assert.equal(await models.SubscriptionPayment.count(), 4);

    // Reprise réelle : les lignes provisoires mensuelle et annuelle sont
    // remplacées par les 3 factures Stripe (dont le renouvellement mensuel).
    monthPage = 0;
    const summary = await backfillSubscriptionPayments({ stripe, models, logger });
    assert.equal(summary.subscriptions, 4);
    assert.equal(summary.withStripeInvoices, 3);
    assert.equal(summary.invoicesRecorded, 4);
    assert.equal(summary.fallbacksRemoved, 2);
    assert.equal(summary.fallbacksKept, 1);
    assert.equal(summary.failed, 1);
    // 2 factures mensuelles (2 × 9,90) + 1 facture annuelle (99,00) + 1 facture
    // du nouvel abonnement (9,90) + 2 lignes provisoires conservées.
    assert.equal(await models.SubscriptionPayment.count(), 6);
    // 20,00 + 19,80 + 99,00 + 9,90 + 9,90 + 9,90 = 168,50 €.
    assert.equal(await dashboardRevenue(), 168.5);

    // Deuxième passage : rien n'est ajouté ni supprimé.
    monthPage = 0;
    const replay = await backfillSubscriptionPayments({ stripe, models, logger });
    assert.equal(replay.invoicesRecorded, 0);
    assert.equal(replay.fallbacksRemoved, 0);
    assert.equal(await models.SubscriptionPayment.count(), 6);
    assert.equal(await dashboardRevenue(), 168.5);

    // Retour arrière : seules les lignes provisoires sont supprimées.
    await backfill.down({ queryInterface });
    assert.equal(await models.SubscriptionPayment.count(), 4);
    // La protection reste active : supprimer par SQL brut un paiement réel
    // d'un abonnement protégé est toujours refusé sans le drapeau de session.
    const realPayment = await models.SubscriptionPayment.findOne({ where: { stripeInvoiceId: 'in_month_1' } });
    assert.ok(realPayment, 'la facture Stripe réelle est conservée après le retour arrière');
    await assert.rejects(
      () => sequelize.query('DELETE FROM subscription_payments WHERE id = ?', { replacements: [realPayment.id] }),
      (error) => (error.parent?.code || error.code) === 'ER_SIGNAL_EXCEPTION'
    );
    assert.equal(await models.SubscriptionPayment.count(), 4);
    // Nouvelle application : seuls les abonnements sans paiement reçoivent une
    // ligne provisoire, donc aucun doublon avec les factures Stripe.
    await backfill.up({ queryInterface, Sequelize });
    assert.equal(await models.SubscriptionPayment.count(), 6);
  } finally {
    if (server) {
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeIdleConnections?.();
        setTimeout(() => server.closeAllConnections?.(), 50);
      });
    }
    await sequelize.close().catch(() => {});
    const cleanup = await mysql.createConnection(connectionOptions());
    try {
      await cleanup.query(`DROP DATABASE IF EXISTS \`${databaseName}\``);
    } finally {
      await cleanup.end();
    }
  }
});
