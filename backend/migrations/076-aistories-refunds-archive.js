/**
 * AI stories : compatibilité des demandes de remboursement avec l'archivage
 * existant (déplacement puis suppression de la source).
 *
 * - les clés étrangères `orderId`, `subscriptionId`, `subscriptionPaymentId`
 *   passent de RESTRICT à ON DELETE SET NULL afin que l'archivage d'une
 *   commande, d'une échéance ou d'un abonnement remboursé ne soit jamais bloqué ;
 * - `targetReference` conserve le numéro de commande ou la facture Stripe pour
 *   que l'historique de remboursement reste lisible après archivage.
 *
 * Aucune table d'archive ni trigger n'est modifié ; aucune ligne n'est supprimée.
 * Migration idempotente.
 */

async function tableExists(queryInterface, name) {
  const tables = (await queryInterface.showAllTables()).map((table) =>
    (typeof table === 'string' ? table : String(Object.values(table)[0])).toLowerCase()
  );
  return tables.includes(String(name).toLowerCase());
}

async function columnExists(queryInterface, table, column) {
  if (!await tableExists(queryInterface, table)) return false;
  const description = await queryInterface.describeTable(table);
  return Object.prototype.hasOwnProperty.call(description, column);
}

async function ensureForeignKey(queryInterface, table, column, refTable, deleteRule) {
  const [rows] = await queryInterface.sequelize.query(
    `SELECT k.CONSTRAINT_NAME AS name, r.DELETE_RULE AS deleteRule
       FROM information_schema.KEY_COLUMN_USAGE k
       JOIN information_schema.REFERENTIAL_CONSTRAINTS r
         ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
      WHERE k.TABLE_SCHEMA = DATABASE()
        AND k.TABLE_NAME = ?
        AND k.COLUMN_NAME = ?
        AND k.REFERENCED_TABLE_NAME = ?`,
    { replacements: [table, column, refTable] }
  );
  if (rows.length === 1 && String(rows[0].deleteRule).toUpperCase() === deleteRule) return;

  for (const row of rows) {
    await queryInterface.sequelize.query(
      `ALTER TABLE \`${table}\` DROP FOREIGN KEY \`${row.name}\``
    );
  }
  const indexes = await queryInterface.showIndex(table);
  const hasIndex = indexes.some((index) =>
    Array.isArray(index.fields) && index.fields.some((field) => field.attribute === column)
  );
  if (!hasIndex) await queryInterface.addIndex(table, [column]);

  const constraintName = `fk_${table}_${column}_${deleteRule.toLowerCase().replace(/\s+/g, '_')}`;
  await queryInterface.sequelize.query(
    `ALTER TABLE \`${table}\` ADD CONSTRAINT \`${constraintName}\`
       FOREIGN KEY (\`${column}\`) REFERENCES \`${refTable}\` (\`id\`)
       ON DELETE ${deleteRule} ON UPDATE CASCADE`
  );
}

module.exports = {
  async up({ queryInterface, Sequelize }) {
    if (!await tableExists(queryInterface, 'refund_requests')) return;
    if (!await columnExists(queryInterface, 'refund_requests', 'targetReference')) {
      await queryInterface.addColumn('refund_requests', 'targetReference', {
        type: Sequelize.STRING(255),
        allowNull: true
      });
    }
    await queryInterface.sequelize.query(`
      UPDATE refund_requests rr
      LEFT JOIN store_orders o ON o.id = rr.orderId
      LEFT JOIN subscription_payments sp ON sp.id = rr.subscriptionPaymentId
      SET rr.targetReference = COALESCE(
        rr.targetReference,
        CASE WHEN rr.targetType = 'order'
          THEN COALESCE(o.orderNumber, CONCAT('order:', rr.orderId))
          ELSE COALESCE(sp.stripeInvoiceId, CONCAT('payment:', rr.subscriptionPaymentId))
        END
      )
      WHERE rr.targetReference IS NULL
    `);
    await ensureForeignKey(queryInterface, 'refund_requests', 'orderId', 'store_orders', 'SET NULL');
    await ensureForeignKey(queryInterface, 'refund_requests', 'subscriptionId', 'subscriptions', 'SET NULL');
    await ensureForeignKey(queryInterface, 'refund_requests', 'subscriptionPaymentId', 'subscription_payments', 'SET NULL');
  },

  async down({ queryInterface }) {
    if (!await tableExists(queryInterface, 'refund_requests')) return;
    await ensureForeignKey(queryInterface, 'refund_requests', 'orderId', 'store_orders', 'RESTRICT');
    await ensureForeignKey(queryInterface, 'refund_requests', 'subscriptionId', 'subscriptions', 'RESTRICT');
    await ensureForeignKey(queryInterface, 'refund_requests', 'subscriptionPaymentId', 'subscription_payments', 'RESTRICT');
    if (await columnExists(queryInterface, 'refund_requests', 'targetReference')) {
      await queryInterface.removeColumn('refund_requests', 'targetReference');
    }
  }
};
