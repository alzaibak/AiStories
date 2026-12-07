/**
 * Plafond de tentatives de la file d'e-mails (`scheduled_reminders`).
 *
 * `attempts` compte les envois en échec ; le statut `failed` marque une ligne
 * abandonnée après le maximum de tentatives, pour qu'elle ne soit plus
 * retentée à chaque passage du planificateur.
 */
module.exports = {
  async up({ queryInterface, Sequelize }) {
    const described = await queryInterface.describeTable('scheduled_reminders');
    if (!described.attempts) {
      await queryInterface.addColumn('scheduled_reminders', 'attempts', {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 0
      });
    }
    await queryInterface.changeColumn('scheduled_reminders', 'status', {
      type: Sequelize.ENUM('pending', 'sent', 'cancelled', 'failed'),
      allowNull: false,
      defaultValue: 'pending'
    });
  },

  async down({ queryInterface, Sequelize }) {
    await queryInterface.changeColumn('scheduled_reminders', 'status', {
      type: Sequelize.ENUM('pending', 'sent', 'cancelled'),
      allowNull: false,
      defaultValue: 'pending'
    });
    const described = await queryInterface.describeTable('scheduled_reminders');
    if (described.attempts) {
      await queryInterface.removeColumn('scheduled_reminders', 'attempts');
    }
  }
};
