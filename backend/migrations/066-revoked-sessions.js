'use strict';

/**
 * Révocation des sessions au logout : chaque compte conserve les `jti`
 * déconnectés jusqu'à leur expiration. Seule la session courante est révoquée,
 * les autres appareils restent connectés.
 */
async function tableExists(queryInterface, name) {
  const tables = (await queryInterface.showAllTables()).map((table) =>
    (typeof table === 'string' ? table : String(Object.values(table)[0])).toLowerCase()
  );
  return tables.includes(String(name).toLowerCase());
}

module.exports = {
  async up({ queryInterface, Sequelize }) {
    if (!(await tableExists(queryInterface, 'users'))) return;
    const columns = await queryInterface.describeTable('users');
    if (!columns.revokedSessions) {
      await queryInterface.addColumn('users', 'revokedSessions', {
        type: Sequelize.JSON,
        allowNull: false,
        defaultValue: []
      });
    }
  },

  async down({ queryInterface }) {
    if (!(await tableExists(queryInterface, 'users'))) return;
    const columns = await queryInterface.describeTable('users');
    if (columns.revokedSessions) await queryInterface.removeColumn('users', 'revokedSessions');
  }
};
