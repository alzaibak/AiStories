const { Sequelize } = require('sequelize');
require('./environment').loadEnvironment();
const { resolveDatabaseName } = require('./testDatabase');

// En exécution de tests, `resolveDatabaseName()` refuse tout nom de base qui ne
// se termine pas par `_test` : aucune migration ne peut viser par erreur la base
// de développement ou de production (cf. config/testDatabase.js).

// Taille du pool : `MYSQL_POOL_MAX` permet de l'adapter à la charge sans toucher
// au code (docs/rapidite-serveur.md, O3). À 5 connexions, une poignée de requêtes
// simultanées faisait la queue : `/stories` passait de 48 à 280 ms de p50 entre
// 5 et 20 requêtes parallèles. Le défaut reste prudent (10) et doit rester sous
// `max_connections` du serveur MySQL.
const configuredPoolMax = Number(process.env.MYSQL_POOL_MAX);
const poolMax = Number.isSafeInteger(configuredPoolMax) && configuredPoolMax > 0
    ? configuredPoolMax
    : 10;

const sequelize = new Sequelize(
    resolveDatabaseName(),
    process.env.MYSQL_USER,
    process.env.MYSQL_PASSWORD,
    {
        host: process.env.MYSQL_HOST || 'localhost',
        port: process.env.MYSQL_PORT || 3306,
        dialect: 'mysql',
        logging: false, // Set to console.log to see SQL queries
        pool: {
            max: poolMax,
            min: Math.min(2, poolMax),
            acquire: 30000,
            idle: 10000
        }
    }
);

module.exports = sequelize;