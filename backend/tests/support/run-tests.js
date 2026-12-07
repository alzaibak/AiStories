'use strict';

/**
 * Lanceur de `npm test`.
 *
 * 1. résout la base de test via MYSQL_DATABASE_TEST (config/testDatabase.js) et
 *    refuse tout nom qui ne se termine pas par `_test`, avant toute connexion ;
 * 2. prépare le schéma sur cette base (sync + migrations) ;
 * 3. lance `node --test` dans un processus enfant qui hérite du nom de base,
 *    puis la suite d'attaque (base jetable) quand aucun fichier n'est ciblé.
 *
 * L'ancienne commande (`prepare-test-database.js && node --test`) migrait la
 * base désignée par MYSQL_DATABASE, donc potentiellement la production.
 */
const { spawn } = require('node:child_process');

require('../../config/environment').loadEnvironment();
// Marqueur explicite : même les processus qui ne passent pas par `node --test`
// (scripts lancés depuis un test) résolvent la base de test.
process.env.MYSQL_TEST_GUARD = '1';

const { resolveTestDatabaseName } = require('../../config/testDatabase');

function fail(message) {
  console.error(message);
  process.exitCode = 1;
}

async function main() {
  let database;
  try {
    database = resolveTestDatabaseName();
  } catch (error) {
    fail(error.message);
    return;
  }

  // Tous les processus enfants (y compris `node --test` et les scripts qu'il
  // lance) visent la même base de test, jamais MYSQL_DATABASE.
  process.env.MYSQL_DATABASE = database;
  console.info(`Base de test : ${database} (MYSQL_DATABASE_TEST).`);

  const sequelize = require('../../config/database');
  const { prepare } = require('./prepare-test-database');

  try {
    await prepare();
  } catch (error) {
    fail(
      'Préparation de la base de test impossible : ' + error.message +
      '\nVérifiez que la base « ' + database + ' » existe et que MYSQL_USER peut y accéder ' +
      '(CREATE DATABASE ' + database + ';).'
    );
    return;
  } finally {
    await sequelize.close();
  }

  const passthrough = process.argv.slice(2);
  const targeted = passthrough.some((arg) => !arg.startsWith('-'));
  let code = await runNodeTest(passthrough);
  // La suite d'attaque crée sa propre base jetable : elle tourne après la suite
  // principale, et seulement quand aucun fichier n'est ciblé explicitement.
  if (code === 0 && !targeted) {
    code = await runNodeTest(['--test-force-exit', 'tests/attack/api-attacks.attack.js']);
  }
  process.exitCode = code;
}

function runNodeTest(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--test', ...args], {
      stdio: 'inherit',
      env: process.env
    });
    child.on('error', (error) => {
      fail('Lancement de node --test impossible : ' + error.message);
      resolve(1);
    });
    child.on('exit', (code) => {
      resolve(code === null ? 1 : code);
    });
  });
}

main().catch((error) => fail(error && error.message ? error.message : String(error)));
