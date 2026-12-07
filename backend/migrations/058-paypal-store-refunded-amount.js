/* Running total already refunded on a PayPal book order. */

async function tableExists(queryInterface, name) {
  const tables = (await queryInterface.showAllTables()).map((table) =>
    (typeof table === 'string' ? table : String(Object.values(table)[0])).toLowerCase()
  );
  return tables.includes(String(name).toLowerCase());
}

async function columnExists(queryInterface, table, column) {
  if (!await tableExists(queryInterface, table)) return false;
  const columns = await queryInterface.describeTable(table);
  return Boolean(columns[column]);
}

module.exports = {
  async up({ queryInterface, Sequelize }) {
    if (!await columnExists(queryInterface, 'store_orders', 'refundedAmount')) {
      await queryInterface.addColumn('store_orders', 'refundedAmount', {
        type: Sequelize.DECIMAL(10, 2),
        allowNull: false,
        defaultValue: 0
      });
    }
  },

  async down({ queryInterface }) {
    if (await columnExists(queryInterface, 'store_orders', 'refundedAmount')) {
      await queryInterface.removeColumn('store_orders', 'refundedAmount');
    }
  }
};