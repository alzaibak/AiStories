/**
 * Reprise des abonnements existants : avant la table subscription_payments, le
 * revenu comptait un prix de formule par abonnement éligible. On inscrit une
 * ligne provisoire par abonnement pour ne pas sous-évaluer le revenu. Le script
 * scripts/backfill-subscription-payments.js remplace ensuite cette ligne par
 * les vraies factures payées Stripe quand elles sont disponibles.
 */
async function tableExists(queryInterface, name) {
  const tables = (await queryInterface.showAllTables()).map((table) =>
    (typeof table === 'string' ? table : String(Object.values(table)[0])).toLowerCase()
  );
  return tables.includes(String(name).toLowerCase());
}

async function up({ queryInterface }) {
  if (!await tableExists(queryInterface, 'subscriptions')) return;
  if (!await tableExists(queryInterface, 'plans')) return;
  if (!await tableExists(queryInterface, 'subscription_payments')) return;

  const subscriptions = await queryInterface.sequelize.query(
    `SELECT s.id, s.startedAt, s.createdAt, p.price, p.currency
       FROM subscriptions s
       JOIN plans p ON p.id = s.planId
      WHERE s.status <> 'incomplete'
        AND NOT (s.status = 'expired' AND s.startedAt IS NULL)
        AND NOT EXISTS (
          SELECT 1 FROM subscription_payments sp WHERE sp.subscriptionId = s.id
        )`,
    { type: queryInterface.sequelize.QueryTypes.SELECT }
  );
  if (!subscriptions.length) return;

  const now = new Date();
  const rows = subscriptions.map((subscription) => ({
    subscriptionId: subscription.id,
    stripeInvoiceId: `backfill-subscription-${subscription.id}`,
    stripePaymentIntentId: null,
    amount: Number(subscription.price).toFixed(2),
    currency: String(subscription.currency || 'EUR').toUpperCase(),
    paidAt: subscription.startedAt || subscription.createdAt || now,
    createdAt: now,
    updatedAt: now
  }));
  await queryInterface.bulkInsert('subscription_payments', rows, { ignoreDuplicates: true });
}

async function down({ queryInterface }) {
  if (!await tableExists(queryInterface, 'subscription_payments')) return;
  const sequelize = queryInterface.sequelize;
  // Les triggers de protection (073/077) refusent de supprimer le paiement
  // d'un abonnement protégé sans le drapeau de session de l'archivage. On le
  // pose uniquement le temps de la transaction qui retire les lignes
  // provisoires, puis on le remet à NULL : les paiements réels restent protégés.
  await sequelize.transaction(async (transaction) => {
    await sequelize.query('SET @aistories_archive_move = 1', { transaction });
    try {
      await sequelize.query(
        "DELETE FROM subscription_payments WHERE stripeInvoiceId LIKE 'backfill-subscription-%'",
        { transaction }
      );
    } finally {
      await sequelize.query('SET @aistories_archive_move = NULL', { transaction });
    }
  });
}

module.exports = { up, down };
