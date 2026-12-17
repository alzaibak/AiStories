/**
 * Documents privés liés à une commande, un retour ou un client. Le fichier
 * lui-même vit dans le stockage privé local, jamais dans un dossier statique.
 */
async function tableExists(queryInterface, name) {
  const tables = (await queryInterface.showAllTables()).map((table) =>
    (typeof table === 'string' ? table : String(Object.values(table)[0])).toLowerCase()
  );
  return tables.includes(String(name).toLowerCase());
}

module.exports = {
  async up({ queryInterface, Sequelize }) {
    if (await tableExists(queryInterface, 'private_documents')) return;
    await queryInterface.createTable('private_documents', {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
      entityType: {
        type: Sequelize.ENUM('order', 'return', 'customer'),
        allowNull: false
      },
      entityId: { type: Sequelize.INTEGER, allowNull: false },
      fileName: { type: Sequelize.STRING(255), allowNull: false },
      storageKey: { type: Sequelize.STRING(512), allowNull: false, unique: true },
      mimeType: {
        type: Sequelize.STRING(150),
        allowNull: false,
        defaultValue: 'application/octet-stream'
      },
      fileSize: { type: Sequelize.BIGINT, allowNull: false },
      uploadedBy: {
        type: Sequelize.INTEGER,
        allowNull: true,
        references: { model: 'users', key: 'id' },
        onDelete: 'SET NULL'
      },
      createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') }
    });
    await queryInterface.addIndex('private_documents', ['entityType', 'entityId']);
    await queryInterface.addIndex('private_documents', ['uploadedBy']);
  },

  async down({ queryInterface }) {
    if (await tableExists(queryInterface, 'private_documents')) {
      await queryInterface.dropTable('private_documents');
    }
  }
};
