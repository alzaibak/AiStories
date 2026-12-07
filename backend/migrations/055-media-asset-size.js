/** Taille du fichier stocké : base du quota de stockage par utilisateur. */
module.exports = {
  async up({ queryInterface, Sequelize }) {
    const [columns] = await queryInterface.sequelize.query('SHOW COLUMNS FROM media_assets');
    if (!columns.some((column) => column.Field === 'size')) {
      await queryInterface.addColumn('media_assets', 'size', {
        type: Sequelize.BIGINT,
        allowNull: true
      });
    }
  },

  async down({ queryInterface }) {
    const [columns] = await queryInterface.sequelize.query('SHOW COLUMNS FROM media_assets');
    if (columns.some((column) => column.Field === 'size')) {
      await queryInterface.removeColumn('media_assets', 'size');
    }
  }
};
