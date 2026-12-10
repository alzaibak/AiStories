/**
 * Facture PDF par commande : une ligne par commande, un numéro séquentiel
 * unique et un instantané figé des lignes/prix au moment de l'émission.
 */
async function tableExists(queryInterface, name) {
  const tables = (await queryInterface.showAllTables()).map((table) =>
    (typeof table === 'string' ? table : String(Object.values(table)[0])).toLowerCase()
  );
  return tables.includes(String(name).toLowerCase());
}

module.exports = {
  async up({ queryInterface, Sequelize }) {
    if (await tableExists(queryInterface, 'order_invoices')) return;
    await queryInterface.createTable('order_invoices', {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
      orderId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        unique: true,
        references: { model: 'store_orders', key: 'id' },
        onDelete: 'CASCADE'
      },
      number: { type: Sequelize.STRING(64), allowNull: true, unique: true },
      issuedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      currency: { type: Sequelize.STRING(3), allowNull: false, defaultValue: 'EUR' },
      total: { type: Sequelize.DECIMAL(10, 2), allowNull: false },
      snapshot: { type: Sequelize.JSON, allowNull: false },
      createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') }
    });
  },

  async down({ queryInterface }) {
    if (await tableExists(queryInterface, 'order_invoices')) {
      await queryInterface.dropTable('order_invoices');
    }
  }
};
