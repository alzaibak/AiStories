'use strict';

/**
 * Verrouillage temporaire des comptes lecteurs après plusieurs mots de passe
 * faux. Les comptes administrateur gardent leurs colonnes dédiées
 * (`adminLoginFailedAttempts`, `adminLockedUntil`).
 */
async function tableExists(queryInterface, name) {
  const tables = (await queryInterface.showAllTables()).map((table) =>
    (typeof table === 'string' ? table : String(Object.values(table)[0])).toLowerCase()
  );
  return tables.includes(String(name).toLowerCase());
}

async function addColumnIfMissing(queryInterface, Sequelize, table, column, definition) {
  if (!(await tableExists(queryInterface, table))) return;
  const columns = await queryInterface.describeTable(table);
  if (!columns[column]) await queryInterface.addColumn(table, column, definition);
}

module.exports = {
  async up({ queryInterface, Sequelize }) {
    await addColumnIfMissing(queryInterface, Sequelize, 'users', 'loginFailedAttempts', {
      type: Sequelize.INTEGER,
      allowNull: false,
      defaultValue: 0
    });
    await addColumnIfMissing(queryInterface, Sequelize, 'users', 'loginLockedUntil', {
      type: Sequelize.DATE,
      allowNull: true
    });
  },

  async down({ queryInterface }) {
    if (!(await tableExists(queryInterface, 'users'))) return;
    const columns = await queryInterface.describeTable('users');
    if (columns.loginFailedAttempts) await queryInterface.removeColumn('users', 'loginFailedAttempts');
    if (columns.loginLockedUntil) await queryInterface.removeColumn('users', 'loginLockedUntil');
  }
};
