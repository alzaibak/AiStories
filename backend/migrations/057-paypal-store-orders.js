/* PayPal book-cart payments: provider, order, capture and refund references. */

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

async function indexIfMissing(queryInterface, table, name, fields, options = {}) {
  if (!await tableExists(queryInterface, table)) return;
  const indexes = await queryInterface.showIndex(table).catch(() => []);
  if (indexes.some((index) => index.name === name)) return;
  await queryInterface.addIndex(table, fields, { name, ...options });
}

async function removeIndexIfExists(queryInterface, table, name) {
  if (!await tableExists(queryInterface, table)) return;
  const indexes = await queryInterface.showIndex(table).catch(() => []);
  if (!indexes.some((index) => index.name === name)) return;
  await queryInterface.removeIndex(table, name);
}

module.exports = {
  async up({ queryInterface, Sequelize }) {
    if (!await tableExists(queryInterface, 'store_orders')) return;
    const { ENUM, STRING } = Sequelize;

    if (!await columnExists(queryInterface, 'store_orders', 'paymentProvider')) {
      await queryInterface.addColumn('store_orders', 'paymentProvider', {
        type: ENUM('stripe', 'paypal'),
        allowNull: false,
        defaultValue: 'stripe'
      });
    }
    if (!await columnExists(queryInterface, 'store_orders', 'paypalOrderId')) {
      await queryInterface.addColumn('store_orders', 'paypalOrderId', {
        type: STRING(255),
        allowNull: true
      });
    }
    if (!await columnExists(queryInterface, 'store_orders', 'paypalCaptureId')) {
      await queryInterface.addColumn('store_orders', 'paypalCaptureId', {
        type: STRING(255),
        allowNull: true
      });
    }
    if (!await columnExists(queryInterface, 'store_orders', 'paypalRefundId')) {
      await queryInterface.addColumn('store_orders', 'paypalRefundId', {
        type: STRING(255),
        allowNull: true
      });
    }
    // A PayPal order or capture belongs to one store order only: a replayed
    // checkout or webhook must never settle a second order from the same money.
    await indexIfMissing(queryInterface, 'store_orders', 'store_orders_paypal_order', ['paypalOrderId'], { unique: true });
    await indexIfMissing(queryInterface, 'store_orders', 'store_orders_paypal_capture', ['paypalCaptureId'], { unique: true });
  },

  async down({ queryInterface }) {
    await removeIndexIfExists(queryInterface, 'store_orders', 'store_orders_paypal_capture');
    await removeIndexIfExists(queryInterface, 'store_orders', 'store_orders_paypal_order');
    for (const column of ['paypalRefundId', 'paypalCaptureId', 'paypalOrderId', 'paymentProvider']) {
      if (await columnExists(queryInterface, 'store_orders', column)) {
        await queryInterface.removeColumn('store_orders', column);
      }
    }
  }
};
