'use strict';

/**
 * Résolution et garde du nom de base utilisé par les tests.
 *
 * Un lancement de tests ne doit JAMAIS toucher la base de développement ou de
 * production : `npm test --prefix backend` refuse de démarrer si la base ciblée
 * ne se termine pas par `_test`. La base de test se déclare dans
 * `MYSQL_DATABASE_TEST` (backend/.env) et non dans `MYSQL_DATABASE`.
 *
 * Ordre de résolution en mode test :
 *   1. `MYSQL_DATABASE` s'il se termine déjà par `_test` (suites qui créent leur
 *      propre base jetable, comme tests/attack/harness.js) ;
 *   2. sinon `MYSQL_DATABASE_TEST`, qui doit exister et se terminer par `_test` ;
 *   3. sinon le lancement échoue, sans ouvrir de connexion.
 */

const TEST_SUFFIX = '_test';

/** Vrai si le processus courant fait partie d'une exécution de tests. */
function isTestRun(env = process.env, argv = process.argv) {
  return Boolean(env.NODE_TEST_CONTEXT) || env.MYSQL_TEST_GUARD === '1' || argv.includes('--test');
}

/** Vrai si le nom de base est explicitement un nom de base de test. */
function isTestDatabaseName(name) {
  return typeof name === 'string' && name.trim().toLowerCase().endsWith(TEST_SUFFIX);
}

/**
 * Nom de base à utiliser pour les tests. Lève une erreur explicite — sans
 * jamais citer mot de passe ni chaîne de connexion — si aucun nom de base de
 * test valide n'est configuré.
 */
function resolveTestDatabaseName(env = process.env) {
  const configured = String(env.MYSQL_DATABASE || '').trim();
  if (isTestDatabaseName(configured)) return configured;

  const dedicated = String(env.MYSQL_DATABASE_TEST || '').trim();
  if (!dedicated) {
    throw new Error(
      'Tests refusés : MYSQL_DATABASE_TEST est absente. ' +
      'Définissez-la dans backend/.env avec une base dédiée aux tests dont le nom se termine par « ' +
      TEST_SUFFIX + ' » (par exemple islamic_stories' + TEST_SUFFIX + ').'
    );
  }
  if (!isTestDatabaseName(dedicated)) {
    throw new Error(
      'Tests refusés : MYSQL_DATABASE_TEST vaut « ' + dedicated + ' », un nom qui ne se termine pas par « ' +
      TEST_SUFFIX + ' ». Aucune migration ni synchronisation ne sera appliquée à cette base.'
    );
  }
  return dedicated;
}

/**
 * Nom de base effectivement utilisé par Sequelize. Hors exécution de tests, la
 * configuration du serveur (`MYSQL_DATABASE`) est renvoyée telle quelle.
 */
function resolveDatabaseName(env = process.env, argv = process.argv) {
  if (!isTestRun(env, argv)) return String(env.MYSQL_DATABASE || '').trim();
  return resolveTestDatabaseName(env);
}

module.exports = {
  TEST_SUFFIX,
  isTestRun,
  isTestDatabaseName,
  resolveTestDatabaseName,
  resolveDatabaseName
};
