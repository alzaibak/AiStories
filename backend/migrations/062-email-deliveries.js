/**
 * Journal des envois d'e-mails, y compris ceux qui ne passent pas par la file
 * (`scheduled_reminders`) : codes d'authentification, retours, box, alertes.
 * Aucun secret ni code OTP n'y est écrit.
 */
async function tableExists(queryInterface, name) {
  const tables = (await queryInterface.showAllTables()).map((table) =>
    (typeof table === 'string' ? table : String(Object.values(table)[0])).toLowerCase()
  );
  return tables.includes(String(name).toLowerCase());
}

module.exports = {
  async up({ queryInterface, Sequelize }) {
    if (await tableExists(queryInterface, 'email_deliveries')) return;
    await queryInterface.createTable('email_deliveries', {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
      userId: {
        type: Sequelize.INTEGER,
        allowNull: true,
        references: { model: 'users', key: 'id' },
        onDelete: 'SET NULL'
      },
      recipient: { type: Sequelize.STRING(255), allowNull: false },
      templateCode: { type: Sequelize.STRING(120), allowNull: true },
      purpose: { type: Sequelize.STRING(120), allowNull: true },
      status: { type: Sequelize.ENUM('sent', 'failed'), allowNull: false, defaultValue: 'sent' },
      providerMessageId: { type: Sequelize.STRING(255), allowNull: true },
      errorCode: { type: Sequelize.STRING(500), allowNull: true },
      createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') }
    });
    await queryInterface.addIndex('email_deliveries', ['createdAt']);
    await queryInterface.addIndex('email_deliveries', ['status', 'createdAt']);
  },

  async down({ queryInterface }) {
    if (await tableExists(queryInterface, 'email_deliveries')) {
      await queryInterface.dropTable('email_deliveries');
    }
  }
};