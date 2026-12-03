/* PayPal donations: idempotency table, capture references and new source. */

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

module.exports = {
  async up({ queryInterface, Sequelize }) {
    const { INTEGER, STRING, TEXT, DATE, JSON: JSONTYPE, ENUM } = Sequelize;

    if (await tableExists(queryInterface, 'donations')) {
      await queryInterface.changeColumn('donations', 'source', {
        type: ENUM('stripe', 'paypal', 'manual_cash', 'manual_bank'),
        allowNull: false,
        defaultValue: 'stripe'
      });
      if (!await columnExists(queryInterface, 'donations', 'paypalOrderId')) {
        await queryInterface.addColumn('donations', 'paypalOrderId', {
          type: STRING(255),
          allowNull: true
        });
      }
      if (!await columnExists(queryInterface, 'donations', 'paypalCaptureId')) {
        await queryInterface.addColumn('donations', 'paypalCaptureId', {
          type: STRING(255),
          allowNull: true
        });
      }
      // A retried capture or webhook must never attach twice to one donation.
      await indexIfMissing(queryInterface, 'donations', 'donations_paypal_order', ['paypalOrderId'], { unique: true });
      await indexIfMissing(queryInterface, 'donations', 'donations_paypal_capture', ['paypalCaptureId'], { unique: true });
    }

    if (!await tableExists(queryInterface, 'paypal_events')) {
      await queryInterface.createTable('paypal_events', {
        id: { type: INTEGER, primaryKey: true, autoIncrement: true },
        paypalEventId: { type: STRING(255), allowNull: false, unique: true },
        type: { type: STRING(120), allowNull: false },
        payloadSummary: { type: JSONTYPE, allowNull: false, defaultValue: {} },
        status: {
          type: ENUM('received', 'processed', 'ignored', 'failed'),
          allowNull: false,
          defaultValue: 'received'
        },
        error: { type: TEXT, allowNull: true },
        receivedAt: { type: DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
        processedAt: { type: DATE, allowNull: true },
        createdAt: { type: DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
        updatedAt: { type: DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') }
      });
      await indexIfMissing(queryInterface, 'paypal_events', 'paypal_events_status_received', ['status', 'receivedAt']);
    }
  },

  async down({ queryInterface, Sequelize }) {
    if (await tableExists(queryInterface, 'paypal_events')) {
      await queryInterface.dropTable('paypal_events');
    }
    for (const column of ['paypalCaptureId', 'paypalOrderId']) {
      if (await columnExists(queryInterface, 'donations', column)) {
        await queryInterface.removeColumn('donations', column);
      }
    }
    if (await tableExists(queryInterface, 'donations')) {
      await queryInterface.changeColumn('donations', 'source', {
        type: Sequelize.ENUM('stripe', 'manual_cash', 'manual_bank'),
        allowNull: false,
        defaultValue: 'stripe'
      });
    }
  }
};
