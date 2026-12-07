/** File de réessai des suppressions de fichiers privés qui ont échoué. */
module.exports = {
  async up({ queryInterface, Sequelize }) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      (typeof table === 'string' ? table : String(Object.values(table)[0])).toLowerCase()
    );
    if (tables.includes('storage_deletion_jobs')) return;

    await queryInterface.createTable('storage_deletion_jobs', {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      // 500 caractères : compatible avec l'index unique en utf8mb4.
      storageKey: { type: Sequelize.STRING(500), allowNull: false, unique: true },
      attempts: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
      // null = abandonnée après le maximum de tentatives.
      nextAttemptAt: { type: Sequelize.DATE, allowNull: true },
      lastError: { type: Sequelize.TEXT, allowNull: true },
      source: { type: Sequelize.STRING(80), allowNull: true },
      createdAt: { type: Sequelize.DATE, allowNull: false },
      updatedAt: { type: Sequelize.DATE, allowNull: false }
    });
    await queryInterface.addIndex('storage_deletion_jobs', ['nextAttemptAt'], {
      name: 'storage_deletion_jobs_next_attempt'
    });
  },

  async down({ queryInterface }) {
    await queryInterface.dropTable('storage_deletion_jobs');
  }
};
