'use strict';
/**
 * Instrumentation de mesure des performances de l'API (outil de développement).
 *
 * Chargée avec `node -r`, elle enregistre pour chaque requête :
 *   - la durée côté serveur (de l'événement `request` à `finish`, en ms) ;
 *   - le nombre de requêtes SQL exécutées pendant son traitement (via le
 *     journal de l'instance Sequelize de `config/database`) ;
 *   - le statut, la méthode, le chemin et la présence d'un jeton.
 *
 * Sortie : un fichier JSONL (une ligne par requête) pointé par `BENCH_LOG`.
 * Les requêtes portant l'en-tête `x-bench-phase: warm` (chauffe) sont ignorées.
 *
 * Utilisation (voir docs/rapidite-serveur.md) :
 *   BENCH_LOG=/tmp/api.jsonl PORT=5020 TRUST_PROXY=1 \
 *     node -r ./scripts/perf/api-bench-preload.js index.js
 */
const fs = require('node:fs');
const http = require('node:http');
const { AsyncLocalStorage } = require('node:async_hooks');

const LOG = process.env.BENCH_LOG;
if (LOG) {
  const als = new AsyncLocalStorage();
  const records = [];
  fs.writeFileSync(LOG, '');

  // Toutes les requêtes passent par cette instance Sequelize (config/database).
  try {
    const sequelize = require('../../config/database');
    sequelize.options.logging = (sql) => {
      const store = als.getStore();
      if (!store) return;
      store.queries += 1;
      const head = String(sql).replace(/\s+/g, ' ').trim().slice(0, 90);
      if (!store.sql.includes(head)) store.sql.push(head);
    };
  } catch (error) {
    console.error('instrumentation: sequelize indisponible', error.message);
  }

  const originalEmit = http.Server.prototype.emit;
  http.Server.prototype.emit = function emit(event, req, res) {
    if (event !== 'request' || !req || !req.headers) {
      return originalEmit.apply(this, arguments);
    }
    // `req.url` est réécrit par le routeur Express pendant le traitement :
    // l'URL d'origine doit être capturée à l'entrée, pas à la fin.
    const originalUrl = String(req.originalUrl || req.url || '');
    const store = {
      queries: 0,
      sql: [],
      skip: req.headers['x-bench-phase'] === 'warm'
    };
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      if (store.skip) return;
      records.push({
        method: req.method,
        path: originalUrl.split('?')[0],
        auth: req.headers.authorization ? 1 : 0,
        status: res.statusCode,
        ms: Number(process.hrtime.bigint() - started) / 1e6,
        queries: store.queries,
        sql: store.sql.slice(0, 8)
      });
    });
    return als.run(store, () => originalEmit.apply(this, arguments));
  };

  function flush() {
    if (!records.length) return;
    const chunk = records.splice(0, records.length).map((record) => JSON.stringify(record)).join('\n');
    fs.appendFileSync(LOG, `${chunk}\n`);
  }

  setInterval(flush, 500).unref();
  process.on('exit', flush);
  process.on('SIGINT', () => { flush(); process.exit(0); });
  process.on('SIGTERM', () => { flush(); process.exit(0); });
}
