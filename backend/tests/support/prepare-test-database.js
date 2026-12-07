'use strict';

/**
 * Prépare le schéma utilisé par les tests HTTP, avant que `node --test` ne
 * démarre le moindre serveur.
 *
 * Sur une base neuve, les migrations seules ne sont pas rejouables : la 009
 * référence `mystery_boxes` avant que la table n'existe. On crée donc d'abord
 * les tables manquantes depuis les modèles (sans `force`, aucune donnée n'est
 * supprimée), puis on applique les migrations en neutralisant la recréation de
 * ce qui existe déjà. Sur une base à jour, l'opération n'a aucun effet.
 *
 * La base ciblée est résolue par config/testDatabase.js : elle doit se terminer
 * par `_test`, sinon la connexion refuse de s'ouvrir.
 */
const sequelize = require('../../config/database');
const models = require('../../models');
const runMigrations = require('../../migrate');

/**
 * Répare les colonnes déclarées par un modèle mais absentes de sa table.
 *
 * `SequelizeMeta` ne suffit pas : une migration peut être enregistrée alors que
 * son effet a disparu (base reculée avec `migrate.js down`, table recréée depuis
 * un état plus ancien). La suite lisait alors une colonne inexistante et
 * échouait en `Unknown column`. On ne fait qu'ajouter — jamais supprimer ni
 * modifier — pour rester sans risque sur une base déjà à jour.
 */
async function reconcileModelColumns(queryInterface, createColumn) {
  const existingTables = new Set((await queryInterface.showAllTables()).map((table) =>
    (typeof table === 'string' ? table : String(Object.values(table)[0])).toLowerCase()
  ));
  const repaired = [];

  for (const model of Object.values(models)) {
    if (!model || typeof model.getTableName !== 'function' || typeof model.getAttributes !== 'function') continue;
    const rawTableName = model.getTableName();
    const tableName = String(
      typeof rawTableName === 'string' ? rawTableName : rawTableName.tableName
    ).toLowerCase();
    if (!existingTables.has(tableName)) continue;

    const described = await queryInterface.describeTable(tableName);
    for (const [column, attribute] of Object.entries(model.getAttributes())) {
      if (described[column]) continue;
      // Les alias d'association et les attributs virtuels ne sont pas des colonnes.
      if (!attribute || !attribute.type || attribute.association) continue;
      if (attribute.type.key === 'VIRTUAL') continue;

      const definition = {
        type: attribute.type,
        // Une colonne NOT NULL sans valeur par défaut ne peut pas être ajoutée
        // à une table qui contient déjà des lignes : on l'accepte alors nulle,
        // la base restant simplement plus permissive que le modèle.
        allowNull: attribute.allowNull === false && attribute.defaultValue === undefined
          ? true
          : attribute.allowNull !== false
      };
      if (attribute.defaultValue !== undefined) definition.defaultValue = attribute.defaultValue;

      await createColumn(tableName, column, definition);
      repaired.push(`${tableName}.${column}`);
    }
  }

  return repaired;
}

async function prepare() {
  const queryInterface = sequelize.getQueryInterface();
  const tableNames = async () => (await queryInterface.showAllTables())
    .map((table) => (typeof table === 'string' ? table : String(Object.values(table)[0])).toLowerCase());

  const createTable = queryInterface.createTable.bind(queryInterface);
  const addColumn = queryInterface.addColumn.bind(queryInterface);

  queryInterface.createTable = async (table, ...rest) => {
    if ((await tableNames()).includes(String(table).toLowerCase())) return;
    return createTable(table, ...rest);
  };
  queryInterface.addColumn = async (table, column, ...rest) => {
    const described = await queryInterface.describeTable(table);
    if (Object.prototype.hasOwnProperty.call(described, column)) return;
    return addColumn(table, column, ...rest);
  };

  await sequelize.authenticate();
  await sequelize.sync();
  await runMigrations('up');

  // Les migrations ne couvrent que leur propre effet : une base reculée ou
  // restaurée depuis un schéma plus ancien garde ses lignes dans SequelizeMeta.
  // On aligne les colonnes sur les modèles avant de lancer les tests.
  const repaired = await reconcileModelColumns(queryInterface, addColumn);
  for (const column of repaired) {
    console.info(`Schéma de test réparé : ${column} (colonne absente, ajoutée depuis le modèle)`);
  }
}

if (require.main === module) {
  prepare()
    .then(() => sequelize.close())
    .catch(async (error) => {
      console.error('Préparation de la base de test impossible :', error.message);
      await sequelize.close();
      process.exitCode = 1;
    });
}

module.exports = { prepare };
