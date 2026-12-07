'use strict';
/**
 * Mesure des performances de l'API par route (outil de développement).
 *
 * Envoie N requêtes par route (concurrence C) à une instance démarrée avec
 * `api-bench-preload.js`, puis lit les durées serveur et le nombre de requêtes
 * SQL enregistrés côté serveur. Calcule p50/p95/p99, taille de réponse et
 * en-têtes de cache.
 *
 * Prérequis :
 *   BENCH_LOG   chemin du JSONL écrit par le préchargement (obligatoire) ;
 *   BENCH_BASE  base de l'API instrumentée (défaut http://127.0.0.1:5020/api/v1) ;
 *   BENCH_AUTH=1 pour mesurer aussi les routes authentifiées : le script signe
 *   un jeton avec JWT_SECRET_KEY pour le premier compte actif vérifié.
 *
 * Démarrage de l'instance mesurée (depuis backend/) :
 *   BENCH_LOG="$PWD/tmp-api.jsonl" PORT=5020 TRUST_PROXY=1 \
 *     node -r ./scripts/perf/api-bench-preload.js index.js
 *
 * `TRUST_PROXY=1` n'est utilisé que pour la mesure : chaque requête porte un
 * X-Forwarded-For distinct afin que le limiteur global (300 req/15 min) ne
 * plafonne pas le relevé. Ce réglage n'est pas destiné à la production.
 */
const fs = require('node:fs');
const path = require('node:path');
const mysql = require('mysql2/promise');
const jwt = require('jsonwebtoken');
require('../../config/environment').loadEnvironment();

const BASE = process.env.BENCH_BASE || 'http://127.0.0.1:5020/api/v1';
const LOG = process.env.BENCH_LOG;
const N = Number(process.env.BENCH_N || 60);
const C = Number(process.env.BENCH_C || 5);
const LABEL = process.env.BENCH_LABEL || 'run';
const WARM = Number(process.env.BENCH_WARM || 5);
const AUTH = process.env.BENCH_AUTH === '1';
const ONLY = String(process.env.BENCH_ROUTES || '').split(',').filter(Boolean);

let ipCounter = 0;
function nextIp() {
  ipCounter += 1;
  return `10.${(ipCounter >> 16) & 255}.${(ipCounter >> 8) & 255}.${ipCounter & 255}`;
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

async function one(url, { token, warm = false } = {}) {
  const headers = { 'accept-encoding': 'gzip, br', 'x-forwarded-for': nextIp() };
  if (warm) headers['x-bench-phase'] = 'warm';
  if (token) headers.authorization = `Bearer ${token}`;
  const started = process.hrtime.bigint();
  const response = await fetch(url, { headers });
  const body = await response.text();
  return {
    ms: Number(process.hrtime.bigint() - started) / 1e6,
    status: response.status,
    bytes: Buffer.byteLength(body),
    headers: response.headers
  };
}

async function batch(url, options, n, c, sink) {
  let index = 0;
  const workers = Array.from({ length: Math.min(c, n) }, async () => {
    while (index < n) {
      index += 1;
      sink(await one(url, options));
    }
  });
  await Promise.all(workers);
}

async function readRecords() {
  await new Promise((resolve) => setTimeout(resolve, 800));
  if (!fs.existsSync(LOG)) return [];
  return fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function describe(records) {
  const values = records.map((record) => record.ms).sort((a, b) => a - b);
  if (!values.length) return null;
  const queries = records.map((record) => record.queries);
  return {
    count: values.length,
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    p99: percentile(values, 99),
    max: values[values.length - 1],
    mean: values.reduce((sum, value) => sum + value, 0) / values.length,
    queriesPerCall: queries.reduce((sum, value) => sum + value, 0) / queries.length,
    maxQueries: Math.max(...queries),
    statuses: records.reduce((acc, record) => {
      acc[record.status] = (acc[record.status] || 0) + 1;
      return acc;
    }, {})
  };
}

async function main() {
  if (!LOG) throw new Error('BENCH_LOG est requis (chemin du JSONL du serveur instrumenté).');
  const health = await one(`${BASE}/health`);
  if (health.status !== 200) throw new Error(`API injoignable (${health.status})`);

  const connection = await mysql.createConnection({
    host: process.env.MYSQL_HOST,
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER,
    password: process.env.MYSQL_PASSWORD,
    database: process.env.MYSQL_DATABASE
  });
  const [[{ db }]] = await connection.query('SELECT DATABASE() AS db');

  let token = null;
  if (AUTH) {
    const [readers] = await connection.query(
      "SELECT id, role, status, tokenVersion FROM users WHERE status = 'ACTIVE' AND emailVerifiedAt IS NOT NULL ORDER BY (role = 'READER') DESC, id ASC LIMIT 1"
    );
    if (readers.length) {
      const reader = readers[0];
      token = jwt.sign({
        id: reader.id,
        role: reader.role,
        status: reader.status,
        isAdmin: ['ADMIN', 'SUPER_ADMIN'].includes(reader.role),
        aud: ['ADMIN', 'SUPER_ADMIN', 'EDITOR', 'REVIEWER'].includes(reader.role) ? 'admin' : 'client',
        tokenVersion: reader.tokenVersion || 0,
        jti: 'bench'
      }, process.env.JWT_SECRET_KEY, { expiresIn: '1h' });
      console.log(`jeton de mesure : utilisateur ${reader.id} (${reader.role})`);
    } else {
      console.log('aucun utilisateur actif vérifié : routes authentifiées ignorées');
    }
  }

  const warmGet = async (route) => (await fetch(`${BASE}${route}`, {
    headers: { 'x-forwarded-for': nextIp(), 'x-bench-phase': 'warm' }
  })).json();
  const stories = await warmGet('/stories?lang=fr&limit=50');
  const books = await warmGet('/books?lang=fr&limit=50');
  const collections = await warmGet('/collections?lang=fr');
  const storySlug = stories[0]?.slug;
  const bookSlug = books[0]?.slug;
  const collectionSlug = collections[0]?.slug;

  const routes = [
    { name: 'health', url: `${BASE}/health`, path: '/api/v1/health' },
    { name: 'plans', url: `${BASE}/plans?lang=fr`, path: '/api/v1/plans' },
    { name: 'collections', url: `${BASE}/collections?lang=fr`, path: '/api/v1/collections' },
    { name: 'stories', url: `${BASE}/stories?lang=fr&limit=50`, path: '/api/v1/stories' },
    { name: 'story-detail', url: `${BASE}/stories/${storySlug}?lang=fr`, path: `/api/v1/stories/${storySlug}` },
    { name: 'books', url: `${BASE}/books?lang=fr&limit=50`, path: '/api/v1/books' },
    { name: 'book-detail', url: `${BASE}/books/${bookSlug}?lang=fr`, path: `/api/v1/books/${bookSlug}` },
    { name: 'collection-detail', url: `${BASE}/collections/${collectionSlug}?lang=fr`, path: `/api/v1/collections/${collectionSlug}` },
    { name: 'donation-campaigns', url: `${BASE}/donation-campaigns?lang=fr`, path: '/api/v1/donation-campaigns' },
    { name: 'events', url: `${BASE}/events?lang=fr`, path: '/api/v1/events' },
    { name: 'mystery-box-active', url: `${BASE}/mystery-box/active`, path: '/api/v1/mystery-box/active' },
    { name: 'returns-policy', url: `${BASE}/returns/policy`, path: '/api/v1/returns/policy' }
  ];
  if (token) {
    routes.push(
      { name: 'story-detail-auth', url: `${BASE}/stories/${storySlug}?lang=fr`, path: `/api/v1/stories/${storySlug}`, token },
      { name: 'story-part-1-auth', url: `${BASE}/stories/${storySlug}/parts/1?lang=fr`, path: `/api/v1/stories/${storySlug}/parts/1`, token },
      { name: 'me-library-auth', url: `${BASE}/me/library`, path: '/api/v1/me/library', token },
      { name: 'auth-me', url: `${BASE}/auth/me`, path: '/api/v1/auth/me', token }
    );
  }

  const selected = ONLY.length ? routes.filter((route) => ONLY.includes(route.name)) : routes;
  const results = [];
  for (const route of selected) {
    for (let i = 0; i < WARM; i += 1) await one(route.url, { token: route.token, warm: true });
    const before = (await readRecords()).length;
    const client = [];
    let bytes = 0;
    let headers = null;
    await batch(route.url, { token: route.token }, N, C, (result) => {
      client.push(result.ms);
      bytes += result.bytes;
      headers = headers || result.headers;
    });
    const all = await readRecords();
    const serverRecords = all.slice(before).filter((record) => !route.path || record.path === route.path);
    const stats = describe(serverRecords) || { count: 0, p50: 0, p95: 0, p99: 0, max: 0, mean: 0, queriesPerCall: 0, maxQueries: 0, statuses: {} };
    client.sort((a, b) => a - b);
    results.push({
      name: route.name,
      url: route.url.replace(BASE, ''),
      server: stats,
      client: { p50: percentile(client, 50), p95: percentile(client, 95) },
      bytes: Math.round(bytes / client.length),
      headers: {
        cacheControl: headers?.get('cache-control') || null,
        contentEncoding: headers?.get('content-encoding') || null,
        etag: headers?.get('etag') || null
      }
    });
    console.log(
      `${route.name.padEnd(22)} srv p50 ${stats.p50.toFixed(1).padStart(6)}  p95 ${stats.p95.toFixed(1).padStart(6)}  p99 ${stats.p99.toFixed(1).padStart(6)}  ` +
      `client p50 ${percentile(client, 50).toFixed(1).padStart(6)}  SQL/q ${stats.queriesPerCall.toFixed(1).padStart(5)}  bytes ${String(Math.round(bytes / client.length)).padStart(6)}  ` +
      `status ${JSON.stringify(stats.statuses)}  cache=${headers?.get('cache-control') || '-'}`
    );
  }

  const tables = ['books', 'stories', 'story_parts', 'collections', 'donation_campaigns', 'community_events', 'media_assets', 'entitlements', 'subscriptions', 'donations', 'reading_progress'];
  const [indexes] = await connection.query(
    `SELECT TABLE_NAME AS tableName, INDEX_NAME AS indexName, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS columns
       FROM information_schema.statistics
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (?)
      GROUP BY TABLE_NAME, INDEX_NAME ORDER BY TABLE_NAME, INDEX_NAME`,
    [db, tables]
  );
  const [rowCounts] = await connection.query(
    `SELECT TABLE_NAME AS tableName, TABLE_ROWS AS rowsEstimate, DATA_LENGTH AS dataBytes, INDEX_LENGTH AS indexBytes
       FROM information_schema.tables WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (?)`,
    [db, tables]
  );

  const explains = {};
  const explainTargets = {
    books: "EXPLAIN SELECT * FROM books WHERE status <> 'archived' AND (status = 'published' OR isPublished = 1) ORDER BY createdAt DESC LIMIT 50",
    stories: "EXPLAIN SELECT * FROM stories WHERE status = 'published' ORDER BY isStoryOfTheWeek DESC, publishAt DESC, title ASC LIMIT 50",
    donation_campaigns: "EXPLAIN SELECT * FROM donation_campaigns WHERE status IN ('active','completed') ORDER BY createdAt DESC LIMIT 20",
    community_events: "EXPLAIN SELECT * FROM community_events WHERE status = 'published' ORDER BY startsAt ASC LIMIT 20"
  };
  for (const [name, sql] of Object.entries(explainTargets)) {
    try {
      const [rows] = await connection.query(sql);
      explains[name] = rows;
    } catch (error) {
      explains[name] = { error: error.message };
    }
  }

  const output = {
    label: LABEL,
    measuredAt: new Date().toISOString(),
    base: BASE,
    requestsPerRoute: N,
    concurrency: C,
    authenticated: Boolean(token),
    database: db,
    routes: results,
    indexes,
    rowCounts,
    explains
  };
  fs.writeFileSync(path.join(__dirname, `${LABEL}.json`), JSON.stringify(output, null, 2));
  console.log(`\nJSON: ${path.join(__dirname, `${LABEL}.json`)}`);
  await connection.end();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
