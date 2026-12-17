'use strict';

/**
 * Phase 2 + code FA administrateur :
 * - `admin_two_factor` : secret TOTP chiffré, activation et dernier cran utilisé
 *   (aucune colonne ajoutée à `users`, donc aucun impact sur l'existant) ;
 * - `contact_messages` : boîte de réception du formulaire de contact ;
 * - `newsletter_subscribers` : inscription avec double confirmation ;
 * - `favorites` : favoris (histoires et livres) par compte.
 * Tout est réversible et sans effet sur les tables existantes.
 */
async function tableExists(queryInterface, name) {
  const tables = (await queryInterface.showAllTables()).map((table) =>
    (typeof table === 'string' ? table : String(Object.values(table)[0])).toLowerCase()
  );
  return tables.includes(String(name).toLowerCase());
}

const timestamps = (Sequelize) => ({
  createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
  updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') }
});

module.exports = {
  async up({ queryInterface, Sequelize }) {
    if (!(await tableExists(queryInterface, 'admin_two_factor'))) {
      await queryInterface.createTable('admin_two_factor', {
        userId: {
          type: Sequelize.INTEGER,
          primaryKey: true,
          allowNull: false,
          references: { model: 'users', key: 'id' },
          onDelete: 'CASCADE'
        },
        secretEncrypted: { type: Sequelize.TEXT, allowNull: true },
        enabled: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
        lastUsedStep: { type: Sequelize.BIGINT, allowNull: true },
        enabledAt: { type: Sequelize.DATE, allowNull: true },
        ...timestamps(Sequelize)
      });
    }

    if (!(await tableExists(queryInterface, 'contact_messages'))) {
      await queryInterface.createTable('contact_messages', {
        id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
        name: { type: Sequelize.STRING(120), allowNull: false },
        email: { type: Sequelize.STRING(255), allowNull: false },
        subject: { type: Sequelize.STRING(200), allowNull: false },
        message: { type: Sequelize.TEXT, allowNull: false },
        language: { type: Sequelize.ENUM('ar', 'en', 'fr'), allowNull: false, defaultValue: 'ar' },
        status: { type: Sequelize.ENUM('new', 'read', 'replied', 'archived'), allowNull: false, defaultValue: 'new' },
        ...timestamps(Sequelize)
      });
      await queryInterface.addIndex('contact_messages', ['status', 'createdAt']);
    }

    if (!(await tableExists(queryInterface, 'newsletter_subscribers'))) {
      await queryInterface.createTable('newsletter_subscribers', {
        id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
        email: { type: Sequelize.STRING(255), allowNull: false, unique: true },
        language: { type: Sequelize.ENUM('ar', 'en', 'fr'), allowNull: false, defaultValue: 'ar' },
        status: { type: Sequelize.ENUM('pending', 'confirmed', 'unsubscribed'), allowNull: false, defaultValue: 'pending' },
        confirmTokenHash: { type: Sequelize.STRING(64), allowNull: true },
        confirmExpiresAt: { type: Sequelize.DATE, allowNull: true },
        confirmedAt: { type: Sequelize.DATE, allowNull: true },
        unsubscribedAt: { type: Sequelize.DATE, allowNull: true },
        ...timestamps(Sequelize)
      });
      await queryInterface.addIndex('newsletter_subscribers', ['status']);
    }

    if (!(await tableExists(queryInterface, 'favorites'))) {
      await queryInterface.createTable('favorites', {
        id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
        userId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'users', key: 'id' },
          onDelete: 'CASCADE'
        },
        targetType: { type: Sequelize.ENUM('story', 'book'), allowNull: false },
        targetId: { type: Sequelize.INTEGER, allowNull: false },
        ...timestamps(Sequelize)
      });
      await queryInterface.addIndex('favorites', ['userId', 'targetType', 'targetId'], { unique: true });
    }
  },

  async down({ queryInterface }) {
    for (const table of ['favorites', 'newsletter_subscribers', 'contact_messages', 'admin_two_factor']) {
      if (await tableExists(queryInterface, table)) await queryInterface.dropTable(table);
    }
  }
};
