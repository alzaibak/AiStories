'use strict';

/**
 * Intégration HTTP des deux chemins qui consomment réellement le quota de
 * téléchargement (routes/storyPlatform.js) :
 * - `GET /books/:slug/local-download` : PDF privé servi depuis le stockage local ;
 * - `GET /books/:slug/sample-download` : PDF de démonstration livré avec le dépôt.
 *
 * Chaque test vérifie DEUX choses : la réponse HTTP complète (statut, en-têtes,
 * octets rendus) ET l'état réellement écrit en base (`entitlements.downloadCount`)
 * ou son absence quand le refus intervient avant la consommation.
 *
 * Isolation :
 * - base MySQL JETABLE et dédiée, nom terminé par `_test`, créée pour ce
 *   fichier puis supprimée à la fin ;
 * - stockage local redirigé vers un dossier temporaire hors du projet, rempli
 *   par le test puis supprimé : aucun fichier du dépôt n'est modifié ;
 * - tables vidées avant chaque test : les tests sont indépendants de l'ordre.
 *
 * Trois tables suffisent : ces routes ne lisent que l'utilisateur, le livre et
 * son droit (le journal de téléchargement est écrit par `/downloads/:token`).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const fetch = require('./support/localFetch');
const express = require('express');
const mysql = require('mysql2/promise');

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const JWT_SECRET = 'quota-suite-jwt-secret-0123456789abcdef0123456789abcdef01';
const DAY_MS = 24 * 60 * 60 * 1000;
const PASSWORD_HASH = 'mot-de-passe-simule-non-verifie';
const SAMPLE_EBOOK_STORAGE_KEY = 'builtin:sample-ebook-v1';
const SAMPLE_EBOOK_PATH = path.join(__dirname, '..', 'assets', 'sample-ebook.pdf');

const TABLES = ['books', 'entitlements', 'users'];

/** Simule un transfert qui échoue après la vérification du fichier. */
let simulateDownloadFailure = false;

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

/** Un PDF minimal et valide, complété jusqu'à la taille demandée. */
function pdfBuffer(sizeBytes) {
  const header = '%PDF-1.4\n% fichier de test généré\n';
  const trailer = '\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n';
  const padding = 'X'.repeat(Math.max(0, sizeBytes - header.length - trailer.length));
  return Buffer.from(`${header}${padding}${trailer}`, 'latin1');
}

/** Attend qu'une condition devienne vraie (libération asynchrone du quota). */
async function waitFor(check, { timeoutMs = 5000, intervalMs = 50 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await check()) return true;
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

async function boot() {
  process.env.NODE_ENV = 'test';
  require('../config/environment').loadEnvironment();
  assertLocalOnly();
  if (!process.env.MYSQL_USER) {
    throw new Error('Tests refusés : MYSQL_USER absent de la configuration.');
  }

  const databaseName = `aistories_quota_${Date.now()}_${process.pid}_test`;
  const admin = await mysql.createConnection(connectionOptions());
  try {
    await admin.query(
      `CREATE DATABASE \`${databaseName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
  } finally {
    await admin.end();
  }

  // Stockage local hors du projet : les PDF servis sont écrits par le test.
  const storageDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'aistories-quota-'));

  // Fixé AVANT de charger les modèles et le routeur : la base et le dossier de
  // stockage sont résolus à l'ouverture des modules.
  process.env.MYSQL_DATABASE = databaseName;
  process.env.MYSQL_TEST_GUARD = '1';
  process.env.JWT_SECRET_KEY = JWT_SECRET;
  process.env.CLIENT_APP_URL = 'http://localhost:8080';
  process.env.STORAGE_DRIVER = 'local';
  process.env.STORAGE_LOCAL_DIRECTORY = storageDirectory;
  process.env.SECURITY_ALERT_EMAIL = '';

  const sequelize = require('../config/database');
  const models = require('../models');

  await sequelize.query('SET FOREIGN_KEY_CHECKS = 0');
  try {
    for (const model of [models.User, models.Book, models.Entitlement]) {
      await model.sync({ force: true });
    }
  } finally {
    await sequelize.query('SET FOREIGN_KEY_CHECKS = 1');
  }

  // Garde-fou : la base ne contient QUE ces trois tables.
  const tables = (await sequelize.getQueryInterface().showAllTables())
    .map((name) => String(name).toLowerCase())
    .sort();
  assert.deepEqual(tables, TABLES);

  const { createSessionToken } = require('../utils/sessionToken');
  const { apiErrorResponse, requestLanguage } = require('../utils/apiErrors');
  const storyPlatformRouter = require('../routes/storyPlatform');

  const app = express();
  app.use(express.json());
  // Le PDF de démonstration livré avec le dépôt ne peut pas être supprimé par
  // un test : ce relais simule un transfert qui échoue alors que le fichier
  // existait encore à la vérification (ENOENT de `send`, chemin absolu inclus).
  app.use((req, res, next) => {
    if (simulateDownloadFailure && req.path.endsWith('/sample-download')) {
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
   * (`agent: false`) au lieu du pool keep-alive d'undici et gère
   * l'interruption d'un transfert via `onFirstChunk`. On conserve la même
   * forme de retour (`status`, `headers`, `buffer`, `text`, `interrupted`,
   * `data`) pour ne pas toucher aux assertions.
   */
  async function request(method, requestPath, { token, onFirstChunk } = {}) {
    const response = await fetch(`${baseUrl}${requestPath}`, {
      method,
      headers: {
        'Accept-Language': 'fr',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      onFirstChunk
    });
    const buffer = response.buffer;
    const text = buffer.toString('utf8');
    const contentType = String(response.headers.get('content-type') || '');
    return {
      status: response.status,
      headers: response.headers.raw,
      buffer,
      text,
      interrupted: response.interrupted,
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
      email: `quota-${crypto.randomUUID()}@exemple.test`,
      passwordHash: PASSWORD_HASH,
      role,
      status: 'ACTIVE',
      language: 'fr',
      emailVerifiedAt: new Date(),
      ...overrides
    });
  }

  /** E-book whose PDFs live in the temporary local storage directory. */
  async function createEbook({ files = ['fr'], bytes = 2048, overrides = {} } = {}) {
    const slug = overrides.slug || `livre-${crypto.randomUUID().slice(0, 10)}`;
    const bookFiles = {};
    const contents = {};
    for (const language of files) {
      const key = `local/books/${slug}-${language}.pdf`;
      const buffer = pdfBuffer(bytes);
      const absolute = path.join(storageDirectory, key.slice('local/'.length));
      fs.mkdirSync(path.dirname(absolute), { recursive: true });
      fs.writeFileSync(absolute, buffer);
      bookFiles[language] = { key, name: `${slug}-${language}.pdf` };
      contents[language] = { key, absolute, buffer };
    }
    const book = await models.Book.create({
      title: `Livre ${slug.slice(-4)}`,
      slug,
      format: 'ebook',
      availabilityMode: 'digital_only',
      price: '9.90',
      currency: 'EUR',
      isPublished: true,
      status: 'published',
      bookFiles,
      fileStorageKey: null,
      ...overrides
    });
    return { book, contents };
  }

  /** E-book that serves the PDF shipped with the repository. */
  async function createSampleEbook(overrides = {}) {
    const slug = overrides.slug || `demo-${crypto.randomUUID().slice(0, 10)}`;
    return models.Book.create({
      title: 'Livre de démonstration',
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
      contentLanguage: 'fr',
      ...overrides
    });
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
    waitFor,
    createReader: (overrides) => createUser('READER', overrides),
    tokenFor: (user) => createSessionToken(user),
    createEbook,
    createSampleEbook,
    createEntitlement,
    storageDirectory,
    close,
    databaseName
  };
}

const ready = boot();
test.after(async () => (await ready).close());

const LOCKED = { message: 'Un droit de téléchargement actif est requis.', code: 'CONTENT_LOCKED' };
const QUOTA_REACHED = {
  message: 'Ce PDF a déjà été téléchargé. Vous pouvez le retrouver dans votre profil.',
  code: 'DOWNLOAD_LIMIT_REACHED',
  remaining: 0
};

/* ------------------------------------------------------------------ */
/* /books/:slug/local-download                                         */
/* ------------------------------------------------------------------ */

test('le PDF privé est rendu, puis le quota consommé une seule fois par téléchargement', async () => {
  const env = await ready;
  await env.truncate();

  const reader = await env.createReader({ email: 'local-nominal@exemple.test' });
  const token = env.tokenFor(reader);
  const { book, contents } = await env.createEbook({ files: ['fr'], bytes: 4096, overrides: { slug: 'livre-local' } });
  const entitlement = await env.createEntitlement(reader.id, book.id, {
    downloadCount: 0,
    downloadLimit: 2,
    contentLanguage: 'fr'
  });
  const file = contents.fr;

  const download = await env.request('GET', '/books/livre-local/local-download', { token });
  assert.equal(download.status, 200);
  assert.equal(download.headers['content-type'], 'application/pdf');
  assert.equal(
    download.headers['content-disposition'],
    'attachment; filename="livre-local-fr.pdf"'
  );
  assert.equal(Number(download.headers['content-length']), file.buffer.length);
  assert.equal(download.headers['x-download-remaining'], '1');
  assert.ok(download.buffer.equals(file.buffer), 'les octets rendus doivent être le fichier');

  // La consommation est écrite AVANT l'envoi : le compteur est à 1.
  const after = await env.models.Entitlement.findByPk(entitlement.id);
  assert.equal(after.downloadCount, 1);
  assert.equal(after.downloadLimit, 2);

  // Deuxième téléchargement : quota restant à 0, compteur à 2.
  const second = await env.request('GET', '/books/livre-local/local-download', { token });
  assert.equal(second.status, 200);
  assert.equal(second.headers['x-download-remaining'], '0');
  assert.equal((await env.models.Entitlement.findByPk(entitlement.id)).downloadCount, 2);

  // Troisième : refus avant tout envoi, compteur figé à 2.
  const refused = await env.request('GET', '/books/livre-local/local-download', { token });
  assert.equal(refused.status, 409);
  assert.deepEqual(refused.data, QUOTA_REACHED);
  assert.equal(refused.headers['x-download-remaining'], undefined);
  assert.equal((await env.models.Entitlement.findByPk(entitlement.id)).downloadCount, 2);
});

test('un transfert interrompu rend le quota, un transfert complet ne le rend pas', async () => {
  const env = await ready;
  await env.truncate();

  const reader = await env.createReader({ email: 'interruption@exemple.test' });
  const token = env.tokenFor(reader);
  // Fichier volumineux : le client coupe pendant l'envoi, pas après.
  const { book, contents } = await env.createEbook({
    files: ['fr'],
    bytes: 8 * 1024 * 1024,
    overrides: { slug: 'livre-interrompu' }
  });
  const entitlement = await env.createEntitlement(reader.id, book.id, {
    downloadCount: 0,
    downloadLimit: 1,
    contentLanguage: 'fr'
  });

  const aborted = await env.request('GET', '/books/livre-interrompu/local-download', {
    token,
    onFirstChunk: (chunk, response) => {
      response.destroy();
    }
  });
  assert.equal(aborted.status, 200);
  assert.equal(aborted.interrupted, true);
  assert.ok(aborted.buffer.length < contents.fr.buffer.length, 'le transfert doit être partiel');

  // La consommation a bien eu lieu, puis la seconde chance la rend : le
  // compteur revient à 0 et le dernier droit est de nouveau disponible.
  const released = await env.waitFor(async () =>
    Number((await env.models.Entitlement.findByPk(entitlement.id)).downloadCount) === 0);
  assert.equal(released, true, 'le quota doit être rendu après un transfert interrompu');

  const retry = await env.request('GET', '/books/livre-interrompu/local-download', { token });
  assert.equal(retry.status, 200);
  assert.ok(retry.buffer.equals(contents.fr.buffer), 'le second essai rend le fichier complet');
  assert.equal((await env.models.Entitlement.findByPk(entitlement.id)).downloadCount, 1);

  // Un transfert complet reste consommé : aucune libération rétroactive.
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal((await env.models.Entitlement.findByPk(entitlement.id)).downloadCount, 1);
});

test('le stockage local refuse avant consommation : sans droit, livre absent, fichier manquant', async () => {
  const env = await ready;
  await env.truncate();

  const reader = await env.createReader({ email: 'refus-local@exemple.test' });
  const other = await env.createReader({ email: 'sans-droit@exemple.test' });
  const token = env.tokenFor(reader);

  const { book } = await env.createEbook({ files: ['fr'], overrides: { slug: 'livre-refus' } });
  const entitlement = await env.createEntitlement(reader.id, book.id, { downloadCount: 0, downloadLimit: 2 });

  // Mauvais lecteur : aucun droit, aucun octet.
  const foreign = await env.request('GET', '/books/livre-refus/local-download', {
    token: env.tokenFor(other)
  });
  assert.equal(foreign.status, 403);
  assert.deepEqual(foreign.data, LOCKED);
  assert.equal((await env.models.Entitlement.findByPk(entitlement.id)).downloadCount, 0);

  // Livre brouillon, livre papier et slug inconnu : 404, jamais de consommation.
  const draft = await env.createEbook({ files: ['fr'], overrides: { slug: 'livre-brouillon', status: 'draft', isPublished: false } });
  await env.createEntitlement(reader.id, draft.book.id);
  const draftDownload = await env.request('GET', '/books/livre-brouillon/local-download', { token });
  assert.equal(draftDownload.status, 404);
  assert.deepEqual(draftDownload.data, { message: 'Fichier ebook introuvable.' });

  const paper = await env.models.Book.create({
    title: 'Livre papier',
    slug: 'livre-papier-local',
    format: 'print',
    availabilityMode: 'print_only',
    price: '19.90',
    currency: 'EUR',
    isPublished: true,
    status: 'published'
  });
  await env.createEntitlement(reader.id, paper.id);
  const paperDownload = await env.request('GET', '/books/livre-papier-local/local-download', { token });
  assert.equal(paperDownload.status, 404);
  assert.deepEqual(paperDownload.data, { message: 'Fichier ebook introuvable.' });

  const unknown = await env.request('GET', '/books/livre-inexistant/local-download', { token });
  assert.equal(unknown.status, 404);

  // Droit valable mais PDF annoncé puis supprimé du disque : 404 avant la
  // consommation, le compteur ne bouge pas et le droit reste utilisable.
  const missing = await env.createEbook({ files: ['fr'], overrides: { slug: 'livre-fichier-perdu' } });
  const missingEntitlement = await env.createEntitlement(reader.id, missing.book.id, {
    downloadCount: 0,
    downloadLimit: 1
  });
  fs.rmSync(missing.contents.fr.absolute, { force: true });
  const lost = await env.request('GET', '/books/livre-fichier-perdu/local-download', { token });
  assert.equal(lost.status, 404);
  assert.deepEqual(lost.data, { message: 'Fichier ebook introuvable.' });
  assert.equal((await env.models.Entitlement.findByPk(missingEntitlement.id)).downloadCount, 0);

  // Clé distante (S3) : la route locale ne sert jamais ce fichier.
  const remote = await env.models.Book.create({
    title: 'Livre distant',
    slug: 'livre-distant',
    format: 'ebook',
    availabilityMode: 'digital_only',
    price: '9.90',
    currency: 'EUR',
    isPublished: true,
    status: 'published',
    bookFiles: { fr: { key: 'documents/livre-distant-fr.pdf', name: null } }
  });
  await env.createEntitlement(reader.id, remote.id);
  const remoteDownload = await env.request('GET', '/books/livre-distant/local-download', { token });
  assert.equal(remoteDownload.status, 404);
  assert.deepEqual(remoteDownload.data, { message: 'Fichier ebook introuvable.' });

  const anonymous = await env.request('GET', '/books/livre-refus/local-download');
  assert.equal(anonymous.status, 401);
  assert.deepEqual(anonymous.data, { message: 'Authentification requise.' });

  // Aucun de ces refus n'a consommé de quota.
  assert.equal((await env.models.Entitlement.findByPk(entitlement.id)).downloadCount, 0);
});

/* ------------------------------------------------------------------ */
/* /books/:slug/sample-download                                        */
/* ------------------------------------------------------------------ */

test('le PDF de démonstration est rendu, quota consommé et refusé une fois épuisé', async () => {
  const env = await ready;
  await env.truncate();

  const reader = await env.createReader({ email: 'demo@exemple.test' });
  const token = env.tokenFor(reader);
  const book = await env.createSampleEbook({ slug: 'livre-demo' });
  const entitlement = await env.createEntitlement(reader.id, book.id, {
    downloadCount: 0,
    downloadLimit: 1,
    contentLanguage: null
  });
  const sampleBytes = fs.readFileSync(SAMPLE_EBOOK_PATH);

  const sample = await env.request('GET', '/books/livre-demo/sample-download', { token });
  assert.equal(sample.status, 200);
  assert.equal(sample.headers['content-type'], 'application/pdf');
  assert.equal(sample.headers['content-disposition'], 'attachment; filename="livre-demo.pdf"');
  assert.equal(Number(sample.headers['content-length']), sampleBytes.length);
  assert.equal(sample.headers['x-download-remaining'], '0');
  assert.ok(sample.buffer.equals(sampleBytes), 'les octets rendus doivent être le PDF livré avec le dépôt');
  assert.equal((await env.models.Entitlement.findByPk(entitlement.id)).downloadCount, 1);

  const exhausted = await env.request('GET', '/books/livre-demo/sample-download', { token });
  assert.equal(exhausted.status, 409);
  assert.deepEqual(exhausted.data, QUOTA_REACHED);
  assert.equal((await env.models.Entitlement.findByPk(entitlement.id)).downloadCount, 1);
});

test('la démonstration exige le PDF du dépôt et un droit actif', async () => {
  const env = await ready;
  await env.truncate();

  const reader = await env.createReader({ email: 'demo-refus@exemple.test' });
  const other = await env.createReader({ email: 'demo-sans-droit@exemple.test' });
  const token = env.tokenFor(reader);

  // Livre dont le fichier n'est pas celui du dépôt : route de démonstration fermée.
  const { book: localBook } = await env.createEbook({ files: ['fr'], overrides: { slug: 'livre-pas-demo' } });
  const localEntitlement = await env.createEntitlement(reader.id, localBook.id, { downloadLimit: 1 });
  const notDemo = await env.request('GET', '/books/livre-pas-demo/sample-download', { token });
  assert.equal(notDemo.status, 404);
  assert.deepEqual(notDemo.data, { message: 'Fichier de démonstration introuvable.' });
  assert.equal((await env.models.Entitlement.findByPk(localEntitlement.id)).downloadCount, 0);

  // Vrai livre de démonstration, mais aucun droit pour ce lecteur.
  const demo = await env.createSampleEbook({ slug: 'demo-sans-droit' });
  const demoEntitlement = await env.createEntitlement(reader.id, demo.id, { downloadLimit: 1 });
  const foreign = await env.request('GET', '/books/demo-sans-droit/sample-download', {
    token: env.tokenFor(other)
  });
  assert.equal(foreign.status, 403);
  assert.deepEqual(foreign.data, LOCKED);
  assert.equal((await env.models.Entitlement.findByPk(demoEntitlement.id)).downloadCount, 0);

  // Droit révoqué : refus identique, toujours sans consommation.
  await demoEntitlement.update({ revokedAt: daysAgo(1) });
  const revoked = await env.request('GET', '/books/demo-sans-droit/sample-download', { token });
  assert.equal(revoked.status, 403);
  assert.deepEqual(revoked.data, LOCKED);
  assert.equal((await env.models.Entitlement.findByPk(demoEntitlement.id)).downloadCount, 0);

  const anonymous = await env.request('GET', '/books/demo-sans-droit/sample-download');
  assert.equal(anonymous.status, 401);
});

test('un PDF disparu entre la vérification et l’envoi répond un 404 propre, sans chemin serveur, et rend le quota', async () => {
  const env = await ready;
  await env.truncate();

  const reader = await env.createReader({ email: 'course-envoi@exemple.test' });
  const token = env.tokenFor(reader);

  // --- /local-download : le PDF est supprimé pendant la consommation du quota ---
  const { book, contents } = await env.createEbook({
    files: ['fr'],
    bytes: 4096,
    overrides: { slug: 'livre-course' }
  });
  const entitlement = await env.createEntitlement(reader.id, book.id, {
    downloadCount: 0,
    downloadLimit: 1,
    contentLanguage: 'fr'
  });
  const pending = { entitlementId: entitlement.id, absolutePath: contents.fr.absolute };
  const deleteOnConsume = async (row) => {
    if (pending.entitlementId !== row.id) return;
    pending.entitlementId = null;
    fs.rmSync(pending.absolutePath, { force: true });
  };
  // La vérification d'existence précède la consommation : supprimer le fichier
  // au moment de l'écriture du compteur reproduit la course exacte.
  env.models.Entitlement.addHook('afterUpdate', 'supprime-le-pdf', deleteOnConsume);
  let lost;
  try {
    lost = await env.request('GET', '/books/livre-course/local-download', { token });
  } finally {
    env.models.Entitlement.removeHook('afterUpdate', 'supprime-le-pdf');
  }

  assert.equal(lost.status, 404, lost.text);
  assert.deepEqual(lost.data, { message: 'Fichier introuvable.' });
  assert.ok(!lost.text.includes('ENOENT'), 'le corps ne doit pas contenir l’erreur brute');
  assert.ok(!lost.text.includes(env.storageDirectory), 'le chemin absolu du serveur ne doit pas fuiter');
  // Le compteur de la réponse atteste que l'essai avait bien été décompté au
  // moment de l'envoi (plafond 1, reste 0) : le remboursement qui suit n'est
  // donc pas un « rien n'a été consommé ».
  assert.equal(
    lost.headers['x-download-remaining'],
    '0',
    'le 404 doit porter le compteur de l’essai consommé avant l’échec'
  );

  // L'essai consommé pour un envoi qui n'a jamais eu lieu est rendu.
  const released = await env.waitFor(async () =>
    Number((await env.models.Entitlement.findByPk(entitlement.id)).downloadCount) === 0);
  assert.equal(released, true, 'le quota doit être rendu après un envoi avorté');

  // Le droit reste utilisable : fichier restauré, le téléchargement repart.
  fs.writeFileSync(contents.fr.absolute, contents.fr.buffer);
  const retry = await env.request('GET', '/books/livre-course/local-download', { token });
  assert.equal(retry.status, 200);
  assert.ok(retry.buffer.equals(contents.fr.buffer));
  assert.equal((await env.models.Entitlement.findByPk(entitlement.id)).downloadCount, 1);

  // --- /sample-download : le transfert échoue après la vérification ---
  const demo = await env.createSampleEbook({ slug: 'demo-course' });
  const demoEntitlement = await env.createEntitlement(reader.id, demo.id, {
    downloadCount: 0,
    downloadLimit: 1,
    contentLanguage: null
  });
  let failed;
  simulateDownloadFailure = true;
  try {
    failed = await env.request('GET', '/books/demo-course/sample-download', { token });
  } finally {
    simulateDownloadFailure = false;
  }

  assert.equal(failed.status, 404, failed.text);
  assert.deepEqual(failed.data, { message: 'Fichier introuvable.' });
  assert.ok(!failed.text.includes('ENOENT'), 'le corps ne doit pas contenir l’erreur brute');
  assert.ok(!failed.text.includes(SAMPLE_EBOOK_PATH), 'le chemin absolu du serveur ne doit pas fuiter');
  assert.equal(
    failed.headers['x-download-remaining'],
    '0',
    'le 404 de démonstration doit porter le compteur de l’essai consommé avant l’échec'
  );

  const demoReleased = await env.waitFor(async () =>
    Number((await env.models.Entitlement.findByPk(demoEntitlement.id)).downloadCount) === 0);
  assert.equal(demoReleased, true, 'le quota de la démonstration doit être rendu');

  // Sans la simulation, la démonstration se sert normalement (quota intact).
  const served = await env.request('GET', '/books/demo-course/sample-download', { token });
  assert.equal(served.status, 200);
  assert.equal(served.headers['content-type'], 'application/pdf');
  assert.equal((await env.models.Entitlement.findByPk(demoEntitlement.id)).downloadCount, 1);
});

test('isPublished=true avec status=draft reste téléchargeable via /local-download et /sample-download', async () => {
  const env = await ready;
  await env.truncate();

  const reader = await env.createReader({ email: 'brouillon-publie@exemple.test' });
  const token = env.tokenFor(reader);

  // Les deux routes acceptent une fiche publiée par le drapeau isPublished,
  // même si son statut éditorial est encore « draft ».
  const local = await env.createEbook({
    files: ['fr'],
    bytes: 2048,
    overrides: {
      slug: 'livre-local-brouillon-publie',
      status: 'draft',
      isPublished: true
    }
  });
  await local.book.reload();
  assert.equal(local.book.status, 'draft');
  assert.equal(local.book.isPublished, true);
  await env.createEntitlement(reader.id, local.book.id, {
    downloadCount: 0,
    downloadLimit: 1,
    contentLanguage: 'fr'
  });

  const localDownload = await env.request('GET', '/books/livre-local-brouillon-publie/local-download', { token });
  assert.equal(localDownload.status, 200);
  assert.equal(localDownload.headers['content-type'], 'application/pdf');
  assert.ok(localDownload.buffer.equals(local.contents.fr.buffer), 'le PDF local doit être rendu');

  const sample = await env.createSampleEbook({
    slug: 'demo-brouillon-publie',
    status: 'draft',
    isPublished: true
  });
  await sample.reload();
  assert.equal(sample.status, 'draft');
  assert.equal(sample.isPublished, true);
  await env.createEntitlement(reader.id, sample.id, {
    downloadCount: 0,
    downloadLimit: 1,
    contentLanguage: null
  });

  const sampleDownload = await env.request('GET', '/books/demo-brouillon-publie/sample-download', { token });
  assert.equal(sampleDownload.status, 200);
  assert.equal(sampleDownload.headers['content-type'], 'application/pdf');
  assert.ok(sampleDownload.buffer.equals(fs.readFileSync(SAMPLE_EBOOK_PATH)), 'le PDF de démonstration doit être rendu');
});

test('isPublished=true avec status=archived répond 404 sur /local-download et /sample-download, sans consommer le quota', async () => {
  const env = await ready;
  await env.truncate();

  const reader = await env.createReader({ email: 'archive-publie@exemple.test' });
  const token = env.tokenFor(reader);

  // Le drapeau de publication ne suffit pas : une fiche archivée reste fermée
  // aux deux routes, même avec un PDF présent et un droit actif.
  const local = await env.createEbook({
    files: ['fr'],
    bytes: 2048,
    overrides: {
      slug: 'livre-local-archive-publie',
      status: 'archived',
      isPublished: true
    }
  });
  await local.book.reload();
  assert.equal(local.book.status, 'archived');
  assert.equal(local.book.isPublished, true);
  const localEntitlement = await env.createEntitlement(reader.id, local.book.id, {
    downloadCount: 0,
    downloadLimit: 1,
    contentLanguage: 'fr'
  });

  const localDownload = await env.request('GET', '/books/livre-local-archive-publie/local-download', { token });
  assert.equal(localDownload.status, 404);
  assert.deepEqual(localDownload.data, { message: 'Fichier ebook introuvable.' });
  assert.equal(localDownload.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(localDownload.headers['content-disposition'], undefined);
  assert.equal(localDownload.headers['x-download-remaining'], undefined);
  assert.equal((await env.models.Entitlement.findByPk(localEntitlement.id)).downloadCount, 0);

  // Contrôle positif : le même livre et le même droit servent le PDF dès que
  // l'archive est rouverte, ce qui prouve que le 404 vient bien du statut.
  await local.book.update({ status: 'published' });
  const reopenedLocal = await env.request('GET', '/books/livre-local-archive-publie/local-download', { token });
  assert.equal(reopenedLocal.status, 200);
  assert.ok(reopenedLocal.buffer.equals(local.contents.fr.buffer), 'le PDF local doit être rendu après réouverture');
  assert.equal((await env.models.Entitlement.findByPk(localEntitlement.id)).downloadCount, 1);

  const sample = await env.createSampleEbook({
    slug: 'demo-archive-publie',
    status: 'archived',
    isPublished: true
  });
  await sample.reload();
  assert.equal(sample.status, 'archived');
  assert.equal(sample.isPublished, true);
  const sampleEntitlement = await env.createEntitlement(reader.id, sample.id, {
    downloadCount: 0,
    downloadLimit: 1,
    contentLanguage: null
  });

  const sampleDownload = await env.request('GET', '/books/demo-archive-publie/sample-download', { token });
  assert.equal(sampleDownload.status, 404);
  assert.deepEqual(sampleDownload.data, { message: 'Fichier de démonstration introuvable.' });
  assert.equal(sampleDownload.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(sampleDownload.headers['content-disposition'], undefined);
  assert.equal(sampleDownload.headers['x-download-remaining'], undefined);
  assert.equal((await env.models.Entitlement.findByPk(sampleEntitlement.id)).downloadCount, 0);

  // Contrôle positif équivalent pour la démonstration : le quota n'est
  // consommé qu'après la réouverture de la fiche.
  await sample.update({ status: 'published' });
  const reopenedSample = await env.request('GET', '/books/demo-archive-publie/sample-download', { token });
  assert.equal(reopenedSample.status, 200);
  assert.ok(reopenedSample.buffer.equals(fs.readFileSync(SAMPLE_EBOOK_PATH)), 'le PDF de démonstration doit être rendu après réouverture');
  assert.equal((await env.models.Entitlement.findByPk(sampleEntitlement.id)).downloadCount, 1);
});
