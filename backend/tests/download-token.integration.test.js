'use strict';

/**
 * Intégration HTTP de la consommation des liens de téléchargement :
 * - `POST /books/:slug/download-token` (routes/storyPlatform.js) : émission
 *   d'un jeton à usage unique pour un droit actif ;
 * - `GET /downloads/:token` (même routeur) : consommation, une seule fois.
 *
 * Chaque test vérifie DEUX choses : la réponse HTTP complète (statut, corps,
 * en-têtes) ET l'état réellement écrit en base (`download_tokens`,
 * `download_logs`, `entitlements`, `security_events`) ou son absence.
 *
 * Isolation :
 * - base MySQL JETABLE et dédiée, nom terminé par `_test`, créée pour ce
 *   fichier puis supprimée à la fin ;
 * - aucune connexion à la base du projet ; le PDF servi est celui livré avec
 *   le dépôt (`assets/sample-ebook.pdf`) ou un PDF local écrit puis supprimé
 *   dans un dossier temporaire ; aucun stockage distant, aucun e-mail d'alerte
 *   (`SECURITY_ALERT_EMAIL` neutralisé) ;
 * - tables vidées avant chaque test : les tests sont indépendants de l'ordre.
 *
 * Sept tables : utilisateurs, livres, droits, jetons, journaux de téléchargement,
 * événements de sécurité (les refus y sont journalisés) et audits (les actions
 * d'administration qui révoquent le droit ou réinitialisent son quota).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const express = require('express');

const fetch = require('./support/localFetch');
const mysql = require('mysql2/promise');

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const JWT_SECRET = 'downloads-suite-jwt-secret-0123456789abcdef0123456789abcd';
const DAY_MS = 24 * 60 * 60 * 1000;
const PASSWORD_HASH = 'mot-de-passe-simule-non-verifie';
const SAMPLE_EBOOK_STORAGE_KEY = 'builtin:sample-ebook-v1';
const USER_AGENT = 'suite-integration-telechargements/1.0';

/** Simule un PDF qui disparaît juste avant l'envoi (ENOENT de `send`). */
let simulateTokenDownloadFailure = false;

const TABLES = [
  'audit_logs',
  'books',
  'download_logs',
  'download_tokens',
  'entitlements',
  'security_events',
  'users'
];

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function daysAgo(days) {
  return new Date(Date.now() - days * DAY_MS);
}

function connectionOptions(database) {
  return {
    host: process.env.MYSQL_HOST || 'localhost',
    port: Number(process.env.MYSQL_PORT) || 3306,
    user: process.env.MYSQL_USER,
    password: process.env.MYSQL_PASSWORD,
    ...(database ? { database } : {}),
    connectTimeout: 5000
  };
}

function assertLocalOnly() {
  const host = process.env.MYSQL_HOST || 'localhost';
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error(`Tests refusés : MySQL doit être local (hôte reçu : ${host}).`);
  }
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => resolve(server));
    server.once('error', reject);
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.close(resolve);
    server.closeIdleConnections?.();
    setTimeout(() => server.closeAllConnections?.(), 50);
  });
}

async function boot() {
  process.env.NODE_ENV = 'test';
  require('../config/environment').loadEnvironment();
  assertLocalOnly();
  if (!process.env.MYSQL_USER) {
    throw new Error('Tests refusés : MYSQL_USER absent de la configuration.');
  }

  const databaseName = `aistories_downloads_${Date.now()}_${process.pid}_test`;
  // Stockage local hors du projet : les PDF de test sont écrits puis supprimés.
  const storageDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'aistories-downloads-'));
  const admin = await mysql.createConnection(connectionOptions());
  try {
    await admin.query(
      `CREATE DATABASE \`${databaseName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
  } finally {
    await admin.end();
  }

  // Fixé AVANT de charger les modèles : config/database.js résout la base à
  // l'ouverture du module.
  process.env.MYSQL_DATABASE = databaseName;
  process.env.MYSQL_TEST_GUARD = '1';
  process.env.JWT_SECRET_KEY = JWT_SECRET;
  process.env.CLIENT_APP_URL = 'http://localhost:8080';
  process.env.STORAGE_DRIVER = 'local';
  process.env.STORAGE_LOCAL_DIRECTORY = storageDirectory;
  // Les refus journalisent un événement de sécurité « high » : sans adresse
  // d'alerte, utils/securityEvents.js se contente d'un avertissement console et
  // n'envoie aucun e-mail.
  process.env.SECURITY_ALERT_EMAIL = '';

  const sequelize = require('../config/database');
  const models = require('../models');

  await sequelize.query('SET FOREIGN_KEY_CHECKS = 0');
  try {
    for (const model of [
      models.User,
      models.Book,
      models.Entitlement,
      models.DownloadToken,
      models.DownloadLog,
      models.SecurityEvent,
      models.AuditLog
    ]) {
      await model.sync({ force: true });
    }
  } finally {
    await sequelize.query('SET FOREIGN_KEY_CHECKS = 1');
  }

  // Garde-fou : la base ne contient QUE ces sept tables.
  const tables = (await sequelize.getQueryInterface().showAllTables())
    .map((name) => String(name).toLowerCase())
    .sort();
  assert.deepEqual(tables, TABLES);

  const { createSessionToken } = require('../utils/sessionToken');
  const { apiErrorResponse, requestLanguage } = require('../utils/apiErrors');
  const storyPlatformRouter = require('../routes/storyPlatform');
  // routes/payments.js exporte { router, ...handlers } pour le serveur.
  const { router: paymentsRouter } = require('../routes/payments');

  const app = express();
  app.use(express.json());
  // Le PDF existe encore au moment du peek puis disparaît à l'envoi : ce
  // relais reproduit l'ENOENT de `send`, chemin absolu inclus.
  app.use((req, res, next) => {
    if (simulateTokenDownloadFailure && req.path.startsWith('/api/v1/downloads/')) {
      res.download = (target, filename, callback) => {
        void filename;
        callback(Object.assign(
          new Error(`ENOENT: no such file or directory, stat '${target}'`),
          { code: 'ENOENT', status: 404 }
        ));
      };
    }
    next();
  });
  app.use('/api/v1', storyPlatformRouter);
  app.use('/api/v1', paymentsRouter);
  app.use('/api/v1', (req, res) => res.status(404).json({ message: 'Route API introuvable.' }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const response = apiErrorResponse(error, requestLanguage(req));
    res.status(response.status).json(response.body);
  });

  const server = await listen(http.createServer(app));
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

  /**
   * Appel HTTP via le client partagé des tests.
   *
   * `tests/support/localFetch.js` ouvre une connexion par requête
   * (`agent: false`) au lieu du pool keep-alive d'undici. On conserve la même
   * forme de retour (`status`, `headers`, `buffer`, `text`, `data`) pour ne pas
   * toucher aux assertions.
   */
  async function request(method, path, { token, body } = {}) {
    const payload = body === undefined ? undefined : body;
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Accept-Language': 'fr',
        'User-Agent': USER_AGENT,
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: payload
    });
    const buffer = response.buffer;
    const text = buffer.toString('utf8');
    const contentType = String(response.headers.get('content-type') || '');
    return {
      status: response.status,
      headers: response.headers.raw,
      buffer,
      text,
      data: /json/.test(contentType) && text ? JSON.parse(text) : text
    };
  }

  async function truncate() {
    await sequelize.query('SET FOREIGN_KEY_CHECKS = 0');
    try {
      for (const table of TABLES) {
        await sequelize.query(`TRUNCATE TABLE \`${table}\``);
      }
    } finally {
      await sequelize.query('SET FOREIGN_KEY_CHECKS = 1');
    }
  }

  async function createUser(role = 'READER', overrides = {}) {
    return models.User.create({
      firstName: 'Test',
      lastName: role,
      email: `jeton-${crypto.randomUUID()}@exemple.test`,
      passwordHash: PASSWORD_HASH,
      role,
      status: 'ACTIVE',
      language: 'fr',
      emailVerifiedAt: new Date(),
      ...overrides
    });
  }

  /** E-book whose single PDF is the sample shipped with the repository. */
  async function createEbook(overrides = {}) {
    const slug = overrides.slug || `livre-${crypto.randomUUID().slice(0, 10)}`;
    return models.Book.create({
      title: overrides.title || `Livre ${slug.slice(-4)}`,
      slug,
      format: 'ebook',
      availabilityMode: 'digital_only',
      price: '9.90',
      currency: 'EUR',
      isPublished: true,
      status: 'published',
      fileStorageKey: SAMPLE_EBOOK_STORAGE_KEY,
      bookFiles: null,
      ...overrides
    });
  }

  async function createEntitlement(userId, bookId, overrides = {}) {
    return models.Entitlement.create({
      userId,
      resourceType: 'book',
      resourceId: bookId,
      source: 'purchase',
      startsAt: daysAgo(1),
      expiresAt: null,
      revokedAt: null,
      downloadCount: 0,
      downloadLimit: 2,
      contentLanguage: null,
      ...overrides
    });
  }

  /** E-book dont le PDF local peut être supprimé par le test. */
  async function createLocalEbook(slug) {
    const key = `local/books/${slug}.pdf`;
    const absolute = path.join(storageDirectory, key.slice('local/'.length));
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, '%PDF-1.4\n% fichier de test\n%%EOF\n', 'latin1');
    const book = await createEbook({ slug, fileStorageKey: key, bookFiles: null });
    return { book, key, absolute };
  }

  async function close() {
    await closeServer(server);
    await sequelize.close();
    const cleanup = await mysql.createConnection(connectionOptions());
    try {
      await cleanup.query(`DROP DATABASE IF EXISTS \`${databaseName}\``);
    } finally {
      await cleanup.end();
    }
    fs.rmSync(storageDirectory, { recursive: true, force: true });
  }

  return {
    models,
    request,
    truncate,
    createReader: (overrides) => createUser('READER', overrides),
    createAdmin: (overrides) => createUser('ADMIN', overrides),
    tokenFor: (user) => createSessionToken(user),
    createEbook,
    createLocalEbook,
    createEntitlement,
    close,
    storageDirectory,
    databaseName
  };
}

const ready = boot();
test.after(async () => (await ready).close());

const ISSUE_LOCKED = { message: 'Un droit de téléchargement actif est requis.', code: 'CONTENT_LOCKED' };
const TOKEN_INVALID = { message: 'Ce lien de téléchargement est invalide ou expiré.', code: 'DOWNLOAD_TOKEN_INVALID' };
const ISSUE_QUOTA_REACHED = {
  message: 'Ce PDF a déjà été téléchargé. Vous pouvez le retrouver dans votre profil.',
  code: 'DOWNLOAD_LIMIT_REACHED',
  remaining: 0
};
const CONSUME_QUOTA_REACHED = {
  message: 'Ce PDF a déjà été téléchargé. Vous pouvez le retrouver dans votre profil.',
  code: 'DOWNLOAD_LIMIT_REACHED'
};

/* ------------------------------------------------------------------ */
/* Émission puis consommation nominale                                 */
/* ------------------------------------------------------------------ */

test('le jeton émis est stocké haché, consommé une seule fois, puis refusé', async () => {
  const env = await ready;
  await env.truncate();

  const reader = await env.createReader({ email: 'jeton-nominal@exemple.test' });
  const token = env.tokenFor(reader);
  const book = await env.createEbook({ slug: 'livre-jeton' });
  const entitlement = await env.createEntitlement(reader.id, book.id, { downloadCount: 0, downloadLimit: 2 });

  const issued = await env.request('POST', '/books/livre-jeton/download-token', { token });
  assert.equal(issued.status, 201, JSON.stringify(issued.data));
  assert.equal(issued.headers['cache-control'], 'private, no-store');
  assert.deepEqual(Object.keys(issued.data).sort(), ['downloadsRemaining', 'expiresAt', 'expiresInSeconds', 'url']);
  assert.match(issued.data.url, /^\/api\/v1\/downloads\/[A-Za-z0-9_-]{43}$/);
  // Durée calculée après création : 299 ou 300 selon la seconde écoulée.
  assert.ok(issued.data.expiresInSeconds >= 295 && issued.data.expiresInSeconds <= 300,
    `durée inattendue : ${issued.data.expiresInSeconds}`);
  assert.equal(issued.data.downloadsRemaining, 2);
  const downloadToken = issued.data.url.slice(issued.data.url.lastIndexOf('/') + 1);

  // Le jeton en clair n'est jamais stocké : seule son empreinte SHA-256 l'est.
  const rows = await env.models.DownloadToken.findAll();
  assert.equal(rows.length, 1);
  const stored = rows[0];
  assert.equal(stored.tokenHash, sha256(downloadToken));
  assert.notEqual(stored.tokenHash, downloadToken);
  assert.equal(stored.userId, reader.id);
  assert.equal(stored.bookId, book.id);
  assert.equal(stored.entitlementId, entitlement.id);
  assert.equal(stored.usedAt, null);
  // MySQL stocke à la seconde : écart toléré sous la seconde.
  const expiresGap = Math.abs(new Date(stored.expiresAt).getTime() - new Date(issued.data.expiresAt).getTime());
  assert.ok(expiresGap < 1000, `écart d'expiration inattendu : ${expiresGap} ms`);
  const ttl = new Date(stored.expiresAt).getTime() - Date.now();
  assert.ok(ttl > 290000 && ttl <= 300000, `TTL inattendu : ${ttl} ms`);
  // Émettre un lien ne consomme rien.
  assert.equal((await env.models.Entitlement.findByPk(entitlement.id)).downloadCount, 0);
  assert.equal(await env.models.DownloadLog.count(), 0);
  assert.equal(await env.models.SecurityEvent.count(), 0);

  // Consommation : le PDF de démonstration est servi, sans authentification.
  const consumed = await env.request('GET', `/downloads/${downloadToken}`);
  assert.equal(consumed.status, 200);
  assert.match(String(consumed.headers['content-type']), /application\/pdf/);
  assert.match(
    String(consumed.headers['content-disposition']),
    /attachment; filename="livre-jeton-ar\.pdf"/
  );
  assert.ok(consumed.buffer.length > 0);
  assert.equal(consumed.buffer.subarray(0, 5).toString('latin1'), '%PDF-');

  const used = await env.models.DownloadToken.findByPk(stored.id);
  assert.ok(used.usedAt instanceof Date);
  assert.equal((await env.models.Entitlement.findByPk(entitlement.id)).downloadCount, 1);
  const logs = await env.models.DownloadLog.findAll();
  assert.equal(logs.length, 1);
  assert.equal(logs[0].userId, reader.id);
  assert.equal(logs[0].bookId, book.id);
  assert.equal(logs[0].entitlementId, entitlement.id);
  assert.equal(logs[0].userAgent, USER_AGENT);
  assert.ok(logs[0].ip);
  assert.equal(await env.models.SecurityEvent.count(), 0);

  // Rejeu : le même lien ne sert plus qu'une fois.
  const replay = await env.request('GET', `/downloads/${downloadToken}`);
  assert.equal(replay.status, 403);
  assert.deepEqual(replay.data, TOKEN_INVALID);
  assert.equal((await env.models.Entitlement.findByPk(entitlement.id)).downloadCount, 1);
  assert.equal(await env.models.DownloadLog.count(), 1);
  assert.equal(new Date((await env.models.DownloadToken.findByPk(stored.id)).usedAt).getTime(),
    new Date(used.usedAt).getTime());
  const events = await env.models.SecurityEvent.findAll();
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'download_token_invalid');
  assert.equal(events[0].severity, 'high');
  // La consommation d'un lien est anonyme : l'événement n'est pas attribué.
  assert.equal(events[0].userId, null);
  assert.equal(events[0].method, 'GET');

  // Le compteur restant est bien décrémenté pour la prochaine émission.
  const second = await env.request('POST', '/books/livre-jeton/download-token', { token });
  assert.equal(second.status, 201);
  assert.equal(second.data.downloadsRemaining, 1);
  assert.equal(await env.models.DownloadToken.count(), 2);
});

/* ------------------------------------------------------------------ */
/* Émission refusée                                                    */
/* ------------------------------------------------------------------ */

test('aucun jeton n’est émis sans droit actif : mauvais lecteur, révoqué, expiré, futur ou quota épuisé', async () => {
  const env = await ready;
  await env.truncate();

  const reader = await env.createReader({ email: 'emission@exemple.test' });
  const other = await env.createReader({ email: 'mauvais-lecteur@exemple.test' });
  const token = env.tokenFor(reader);
  const otherToken = env.tokenFor(other);

  const owned = await env.createEbook({ slug: 'livre-detenu' });
  const revokedBook = await env.createEbook({ slug: 'livre-revoque' });
  const expiredBook = await env.createEbook({ slug: 'livre-expire' });
  const futureBook = await env.createEbook({ slug: 'livre-futur' });
  const spentBook = await env.createEbook({ slug: 'livre-epuise' });
  const printOnly = await env.models.Book.create({
    title: 'Livre papier',
    slug: 'livre-papier',
    format: 'print',
    availabilityMode: 'print_only',
    price: '19.90',
    currency: 'EUR',
    isPublished: true,
    status: 'published'
  });

  await env.createEntitlement(reader.id, owned.id, { downloadLimit: 2 });
  await env.createEntitlement(reader.id, revokedBook.id, { revokedAt: daysAgo(1) });
  await env.createEntitlement(reader.id, expiredBook.id, { expiresAt: daysAgo(1) });
  await env.createEntitlement(reader.id, futureBook.id, {
    startsAt: new Date(Date.now() + DAY_MS)
  });
  await env.createEntitlement(reader.id, spentBook.id, { downloadCount: 2, downloadLimit: 2 });

  // Le lecteur sans droit : refus explicite, journalisé côté sécurité.
  const withoutRight = await env.request('POST', '/books/livre-detenu/download-token', { token: otherToken });
  assert.equal(withoutRight.status, 403);
  assert.deepEqual(withoutRight.data, ISSUE_LOCKED);

  // Révoqué, expiré, pas encore commencé : même refus.
  for (const slug of ['livre-revoque', 'livre-expire', 'livre-futur']) {
    const refused = await env.request('POST', `/books/${slug}/download-token`, { token });
    assert.equal(refused.status, 403, slug);
    assert.deepEqual(refused.data, ISSUE_LOCKED, slug);
  }

  // Quota épuisé : refus chiffré, sans jeton et sans événement de sécurité.
  const exhausted = await env.request('POST', '/books/livre-epuise/download-token', { token });
  assert.equal(exhausted.status, 409);
  assert.deepEqual(exhausted.data, ISSUE_QUOTA_REACHED);

  // Livre papier, livre inconnu : 404, jamais de fuite d'état.
  for (const slug of ['livre-papier', 'livre-inexistant']) {
    const missing = await env.request('POST', `/books/${slug}/download-token`, { token });
    assert.equal(missing.status, 404, slug);
    assert.deepEqual(missing.data, { message: 'Livre numérique introuvable.' }, slug);
  }

  const anonymous = await env.request('POST', '/books/livre-detenu/download-token');
  assert.equal(anonymous.status, 401);
  assert.deepEqual(anonymous.data, { message: 'Authentification requise.' });

  // Aucun jeton, aucune consommation, aucun journal de téléchargement.
  assert.equal(await env.models.DownloadToken.count(), 0);
  assert.equal(await env.models.DownloadLog.count(), 0);
  const entitlements = await env.models.Entitlement.findAll();
  assert.deepEqual(entitlements.map((row) => row.downloadCount), [0, 0, 0, 0, 2]);

  // Quatre refus « pas de droit » sont tracés, un par tentative, avec l'auteur.
  const events = await env.models.SecurityEvent.findAll({ order: [['id', 'ASC']] });
  assert.equal(events.length, 4);
  assert.deepEqual(events.map((event) => event.type), Array(4).fill('download_without_entitlement'));
  assert.deepEqual(events.map((event) => event.severity), Array(4).fill('high'));
  assert.deepEqual(events.map((event) => event.userId), [
    other.id, reader.id, reader.id, reader.id
  ]);
  assert.deepEqual(new Set(events.map((event) => event.route)), new Set([
    '/api/v1/books/livre-detenu/download-token',
    '/api/v1/books/livre-revoque/download-token',
    '/api/v1/books/livre-expire/download-token',
    '/api/v1/books/livre-futur/download-token'
  ]));
  assert.deepEqual(events.map((event) => event.method), Array(4).fill('POST'));
  assert.equal(events[0].metadata.bookId, owned.id);
});

/* ------------------------------------------------------------------ */
/* Le droit change entre l'émission et l'usage                         */
/* ------------------------------------------------------------------ */

test('un droit révoqué entre l’émission et l’usage invalide le lien sans le consommer', async () => {
  const env = await ready;
  await env.truncate();

  const reader = await env.createReader({ email: 'revoque-entre@exemple.test' });
  const admin = await env.createAdmin({ email: 'admin-jeton@exemple.test' });
  const token = env.tokenFor(reader);
  const adminToken = env.tokenFor(admin);
  const book = await env.createEbook({ slug: 'livre-revoque-entre' });
  const entitlement = await env.createEntitlement(reader.id, book.id, { downloadCount: 0, downloadLimit: 1 });

  const issued = await env.request('POST', '/books/livre-revoque-entre/download-token', { token });
  assert.equal(issued.status, 201);
  assert.equal(issued.data.downloadsRemaining, 1);
  const downloadToken = issued.data.url.slice(issued.data.url.lastIndexOf('/') + 1);

  const revoked = await env.request('POST', `/admin/entitlements/${entitlement.id}/revoke`, {
    token: adminToken,
    body: { reason: 'Remboursement demandé après émission du lien.' }
  });
  assert.equal(revoked.status, 200, JSON.stringify(revoked.data));
  const audit = await env.models.AuditLog.findOne({ where: { action: 'REVOKE_ENTITLEMENT' } });
  assert.equal(audit.entityId, String(entitlement.id));
  assert.equal(audit.userId, admin.id);

  const refused = await env.request('GET', `/downloads/${downloadToken}`);
  assert.equal(refused.status, 403);
  assert.deepEqual(refused.data, TOKEN_INVALID);

  // Le lien n'est pas brûlé : il reste inutilisé, aucun téléchargement n'est
  // compté ni journalisé, et le refus est tracé.
  const stored = await env.models.DownloadToken.findOne();
  assert.equal(stored.usedAt, null);
  const row = await env.models.Entitlement.findByPk(entitlement.id);
  assert.ok(row.revokedAt);
  assert.equal(row.downloadCount, 0);
  assert.equal(await env.models.DownloadLog.count(), 0);
  const events = await env.models.SecurityEvent.findAll();
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'download_token_invalid');
  assert.equal(events[0].severity, 'high');
  assert.equal(events[0].method, 'GET');
  assert.equal(events[0].userId, null);
});

test('un droit expiré ou un jeton périmé entre l’émission et l’usage est refusé', async () => {
  const env = await ready;
  await env.truncate();

  const reader = await env.createReader({ email: 'expire-entre@exemple.test' });
  const token = env.tokenFor(reader);
  const book = await env.createEbook({ slug: 'livre-expire-entre' });
  const entitlement = await env.createEntitlement(reader.id, book.id, { downloadCount: 0, downloadLimit: 2 });

  const issued = await env.request('POST', '/books/livre-expire-entre/download-token', { token });
  assert.equal(issued.status, 201);
  const entitlementToken = issued.data.url.slice(issued.data.url.lastIndexOf('/') + 1);

  // Le droit expire entre-temps (remboursement, fin de location…).
  await entitlement.update({ expiresAt: daysAgo(1) });
  const refused = await env.request('GET', `/downloads/${entitlementToken}`);
  assert.equal(refused.status, 403);
  assert.deepEqual(refused.data, TOKEN_INVALID);
  assert.equal((await env.models.DownloadToken.findOne({ where: { id: 1 } })).usedAt, null);
  assert.equal((await env.models.Entitlement.findByPk(entitlement.id)).downloadCount, 0);
  assert.equal(await env.models.DownloadLog.count(), 0);

  // Le jeton lui-même est périmé : même refus, même absence d'effet.
  await entitlement.update({ expiresAt: null });
  const second = await env.request('POST', '/books/livre-expire-entre/download-token', { token });
  assert.equal(second.status, 201);
  const staleToken = second.data.url.slice(second.data.url.lastIndexOf('/') + 1);
  const staleRow = await env.models.DownloadToken.findOne({ where: { tokenHash: sha256(staleToken) } });
  await staleRow.update({ expiresAt: daysAgo(1) });

  const stale = await env.request('GET', `/downloads/${staleToken}`);
  assert.equal(stale.status, 403);
  assert.deepEqual(stale.data, TOKEN_INVALID);
  assert.equal((await env.models.DownloadToken.findByPk(staleRow.id)).usedAt, null);
  assert.equal((await env.models.Entitlement.findByPk(entitlement.id)).downloadCount, 0);
  assert.equal(await env.models.DownloadLog.count(), 0);

  // Jeton inconnu ou trop court : refus identique, sans révéler la différence.
  for (const candidate of ['jeton-inexistant-mais-assez-long-0123456789', 'court']) {
    const unknown = await env.request('GET', `/downloads/${candidate}`);
    assert.equal(unknown.status, 403, candidate);
    assert.deepEqual(unknown.data, TOKEN_INVALID, candidate);
  }
  assert.equal((await env.models.SecurityEvent.findAll()).length, 4);
  assert.equal(await env.models.DownloadLog.count(), 0);
});

test('un quota épuisé entre l’émission et l’usage bloque le lien, puis le rouvre après réinitialisation', async () => {
  const env = await ready;
  await env.truncate();

  const reader = await env.createReader({ email: 'quota-entre@exemple.test' });
  const admin = await env.createAdmin({ email: 'admin-quota-jeton@exemple.test' });
  const token = env.tokenFor(reader);
  const adminToken = env.tokenFor(admin);
  const book = await env.createEbook({ slug: 'livre-quota-entre' });
  const entitlement = await env.createEntitlement(reader.id, book.id, { downloadCount: 0, downloadLimit: 1 });

  const issued = await env.request('POST', '/books/livre-quota-entre/download-token', { token });
  assert.equal(issued.status, 201);
  assert.equal(issued.data.downloadsRemaining, 1);
  const downloadToken = issued.data.url.slice(issued.data.url.lastIndexOf('/') + 1);

  // Un autre téléchargement consomme le dernier droit avant l'usage du lien.
  await entitlement.update({ downloadCount: 1 });

  const blocked = await env.request('GET', `/downloads/${downloadToken}`);
  assert.equal(blocked.status, 409);
  assert.deepEqual(blocked.data, CONSUME_QUOTA_REACHED);
  const stored = await env.models.DownloadToken.findOne();
  assert.equal(stored.usedAt, null);
  assert.equal((await env.models.Entitlement.findByPk(entitlement.id)).downloadCount, 1);
  assert.equal(await env.models.DownloadLog.count(), 0);
  // Un quota atteint n'est pas une alerte de sécurité : aucun événement.
  assert.equal(await env.models.SecurityEvent.count(), 0);

  // Le lien n'a pas été brûlé : après réinitialisation du quota, il fonctionne.
  const reset = await env.request('POST', `/admin/entitlements/${entitlement.id}/reset-downloads`, {
    token: adminToken
  });
  assert.equal(reset.status, 200, JSON.stringify(reset.data));
  assert.ok(await env.models.AuditLog.findOne({
    where: { action: 'RESET_ENTITLEMENT_DOWNLOADS', entityId: String(entitlement.id) }
  }));
  assert.deepEqual(reset.data, { id: entitlement.id, downloadCount: 0, downloadLimit: 1 });

  const consumed = await env.request('GET', `/downloads/${downloadToken}`);
  assert.equal(consumed.status, 200);
  assert.match(String(consumed.headers['content-type']), /application\/pdf/);
  assert.ok((await env.models.DownloadToken.findByPk(stored.id)).usedAt instanceof Date);
  assert.equal((await env.models.Entitlement.findByPk(entitlement.id)).downloadCount, 1);
  const logs = await env.models.DownloadLog.findAll();
  assert.equal(logs.length, 1);
  assert.equal(logs[0].entitlementId, entitlement.id);
  assert.equal(logs[0].userId, reader.id);
});

test('un PDF disparu est refusé avant l’émission puis avant la consommation, sans brûler le jeton', async () => {
  const env = await ready;
  await env.truncate();

  const reader = await env.createReader({ email: 'fichier-perdu-jeton@exemple.test' });
  const token = env.tokenFor(reader);
  const { book, absolute } = await env.createLocalEbook('livre-fichier-perdu');
  const entitlement = await env.createEntitlement(reader.id, book.id, { downloadCount: 0, downloadLimit: 2 });

  // Le fichier existe encore : un jeton est émis, sans consommer le droit.
  const issued = await env.request('POST', '/books/livre-fichier-perdu/download-token', { token });
  assert.equal(issued.status, 201, JSON.stringify(issued.data));
  const downloadToken = issued.data.url.slice(issued.data.url.lastIndexOf('/') + 1);

  // Le PDF disparaît entre l'émission et l'usage.
  fs.unlinkSync(absolute);
  const gone = await env.request('GET', `/downloads/${downloadToken}`);
  assert.equal(gone.status, 404);
  assert.deepEqual(gone.data, { message: 'Fichier ebook introuvable.' });
  assert.ok(!gone.text.includes(env.storageDirectory), 'le chemin absolu ne doit pas fuiter');

  // Refus avant consommation : jeton intact, quota intact, aucun journal.
  const stored = await env.models.DownloadToken.findOne();
  assert.equal(stored.usedAt, null);
  assert.equal((await env.models.Entitlement.findByPk(entitlement.id)).downloadCount, 0);
  assert.equal(await env.models.DownloadLog.count(), 0);
  assert.equal(await env.models.SecurityEvent.count(), 0);

  // Une nouvelle émission est refusée avant de créer le moindre jeton.
  const refused = await env.request('POST', '/books/livre-fichier-perdu/download-token', { token });
  assert.equal(refused.status, 404);
  assert.deepEqual(refused.data, { message: 'Fichier ebook introuvable.' });
  assert.equal(await env.models.DownloadToken.count(), 1);
  assert.equal((await env.models.Entitlement.findByPk(entitlement.id)).downloadCount, 0);
});

test('un PDF qui disparaît à l’envoi par jeton rend le quota et ne laisse aucun journal', async () => {
  const env = await ready;
  await env.truncate();

  const reader = await env.createReader({ email: 'course-envoi-jeton@exemple.test' });
  const token = env.tokenFor(reader);
  const book = await env.createEbook({ slug: 'livre-course-envoi' });
  const entitlement = await env.createEntitlement(reader.id, book.id, { downloadCount: 0, downloadLimit: 2 });

  const issued = await env.request('POST', '/books/livre-course-envoi/download-token', { token });
  assert.equal(issued.status, 201, JSON.stringify(issued.data));
  const downloadToken = issued.data.url.slice(issued.data.url.lastIndexOf('/') + 1);

  simulateTokenDownloadFailure = true;
  let gone;
  try {
    gone = await env.request('GET', `/downloads/${downloadToken}`);
  } finally {
    simulateTokenDownloadFailure = false;
  }

  assert.equal(gone.status, 404);
  assert.deepEqual(gone.data, { message: 'Fichier introuvable.' });
  // Le jeton a bien été consommé, mais ni le débit ni le journal ne subsistent.
  assert.ok((await env.models.DownloadToken.findOne()).usedAt instanceof Date);
  assert.equal((await env.models.Entitlement.findByPk(entitlement.id)).downloadCount, 0);
  assert.equal(await env.models.DownloadLog.count(), 0);
  assert.equal(await env.models.SecurityEvent.count(), 0);
});

test('isPublished=true avec status=archived refuse le lien déjà émis sans consommer le quota', async () => {
  const env = await ready;
  await env.truncate();

  const reader = await env.createReader({ email: 'archive-jeton@exemple.test' });
  const token = env.tokenFor(reader);
  const book = await env.createEbook({ slug: 'livre-archive-jeton' });
  const entitlement = await env.createEntitlement(reader.id, book.id, {
    downloadCount: 0,
    downloadLimit: 1
  });

  // Le lien est émis quand la fiche est encore publiée.
  const issued = await env.request('POST', '/books/livre-archive-jeton/download-token', { token });
  assert.equal(issued.status, 201, JSON.stringify(issued.data));
  const downloadToken = issued.data.url.slice(issued.data.url.lastIndexOf('/') + 1);

  // La fiche est archivée après l'émission, isPublished restant à true.
  await book.update({ status: 'archived', isPublished: true });
  await book.reload();
  assert.equal(book.status, 'archived');
  assert.equal(book.isPublished, true);

  const refused = await env.request('GET', `/downloads/${downloadToken}`);
  assert.equal(refused.status, 404);
  assert.deepEqual(refused.data, { message: 'Fichier introuvable.' });
  assert.equal(refused.headers['content-disposition'], undefined);

  // Refus avant toute consommation : le lien reste utilisable, le droit intact,
  // aucun journal de téléchargement et aucune alerte de sécurité.
  const stored = await env.models.DownloadToken.findOne();
  assert.equal(stored.usedAt, null);
  assert.equal((await env.models.Entitlement.findByPk(entitlement.id)).downloadCount, 0);
  assert.equal(await env.models.DownloadLog.count(), 0);
  assert.equal(await env.models.SecurityEvent.count(), 0);

  // Même au quota épuisé, une fiche archivée reste un 404 : le lien ne peut pas
  // redevenir valide tant que la fiche est fermée.
  await entitlement.update({ downloadCount: 1 });
  const exhaustedWhileArchived = await env.request('GET', `/downloads/${downloadToken}`);
  assert.equal(exhaustedWhileArchived.status, 404);
  assert.deepEqual(exhaustedWhileArchived.data, { message: 'Fichier introuvable.' });
  await entitlement.update({ downloadCount: 0 });

  // Contrôle positif : le même lien sert le PDF dès que la fiche est rouverte.
  await book.update({ status: 'published' });
  const served = await env.request('GET', `/downloads/${downloadToken}`);
  assert.equal(served.status, 200);
  assert.match(String(served.headers['content-type']), /application\/pdf/);
  assert.ok((await env.models.DownloadToken.findByPk(stored.id)).usedAt instanceof Date);
  assert.equal((await env.models.Entitlement.findByPk(entitlement.id)).downloadCount, 1);
  assert.equal(await env.models.DownloadLog.count(), 1);
});

test('isPublished=true avec status=draft reste servi par un lien de téléchargement', async () => {
  const env = await ready;
  await env.truncate();

  const reader = await env.createReader({ email: 'brouillon-jeton@exemple.test' });
  const token = env.tokenFor(reader);
  const book = await env.createEbook({
    slug: 'livre-brouillon-jeton',
    status: 'draft',
    isPublished: true
  });
  await book.reload();
  assert.equal(book.status, 'draft');
  assert.equal(book.isPublished, true);
  const entitlement = await env.createEntitlement(reader.id, book.id, {
    downloadCount: 0,
    downloadLimit: 1
  });

  const issued = await env.request('POST', '/books/livre-brouillon-jeton/download-token', { token });
  assert.equal(issued.status, 201, JSON.stringify(issued.data));
  const downloadToken = issued.data.url.slice(issued.data.url.lastIndexOf('/') + 1);

  const served = await env.request('GET', `/downloads/${downloadToken}`);
  assert.equal(served.status, 200);
  assert.match(String(served.headers['content-type']), /application\/pdf/);
  assert.equal((await env.models.Entitlement.findByPk(entitlement.id)).downloadCount, 1);
});
