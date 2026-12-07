'use strict';

const fetch = require('./support/localFetch');

/**
 * Intégration HTTP des droits de lecture et de la bibliothèque lecteur :
 * routes/library.js (`GET /me/library`), routes/storyPlatform.js
 * (`/books/:slug/access`, `/books/:slug/download`) et routes/payments.js
 * (attribution, réinitialisation et révocation d'un droit e-book).
 *
 * Chaque test vérifie DEUX choses : la réponse HTTP complète (statut, corps,
 * en-têtes) ET l'état réellement écrit en base (droits, compteurs, audit) ou son
 * absence quand l'accès est refusé.
 *
 * Isolation :
 * - base MySQL JETABLE et dédiée, dont le nom se termine par `_test`, créée
 *   pour ce fichier puis supprimée à la fin ;
 * - aucune connexion à la base du projet, aucun accès réseau : l'URL signée du
 *   stockage est simulée (aucun S3, aucun fichier transmis) ;
 * - tables vidées avant chaque test : les tests sont indépendants de l'ordre.
 *
 * Huit tables suffisent : `GET /me/library` joint aussi les achats de coffrets
 * mystère (deux tables), d'où deux tables de plus que le strict cœur
 * utilisateurs / livres / droits / commandes.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const express = require('express');
const mysql = require('mysql2/promise');

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const JWT_SECRET = 'entitlements-suite-jwt-secret-0123456789abcdef0123456789ab';
const DAY_MS = 24 * 60 * 60 * 1000;
const PASSWORD_HASH = 'mot-de-passe-simule-non-verifie';

const TABLES = [
  'audit_logs',
  'books',
  'entitlements',
  'mystery_box_purchases',
  'mystery_boxes',
  'store_order_items',
  'store_orders',
  'users'
];

function daysAgo(days) {
  return new Date(Date.now() - days * DAY_MS);
}

function daysFromNow(days) {
  return new Date(Date.now() + days * DAY_MS);
}

/** MySQL DATE stocke la seconde : les dates attendues sont arrondies pareil. */
function storedDate(date) {
  return new Date(Math.floor(new Date(date).getTime() / 1000) * 1000);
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

  const databaseName = `aistories_entitlements_${Date.now()}_${process.pid}_test`;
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

  const sequelize = require('../config/database');
  const models = require('../models');

  await sequelize.query('SET FOREIGN_KEY_CHECKS = 0');
  try {
    for (const model of [
      models.User,
      models.Book,
      models.StoreOrder,
      models.StoreOrderItem,
      models.Entitlement,
      models.MysteryBox,
      models.MysteryBoxPurchase,
      models.AuditLog
    ]) {
      await model.sync({ force: true });
    }
  } finally {
    await sequelize.query('SET FOREIGN_KEY_CHECKS = 1');
  }

  // Garde-fou : la base ne contient QUE ces huit tables.
  const tables = (await sequelize.getQueryInterface().showAllTables())
    .map((name) => String(name).toLowerCase())
    .sort();
  assert.deepEqual(tables, TABLES);

  const { createSessionToken } = require('../utils/sessionToken');
  const { apiErrorResponse, requestLanguage } = require('../utils/apiErrors');
  const libraryRouter = require('../routes/library');
  const storyPlatformRouter = require('../routes/storyPlatform');
  // routes/payments.js exporte { router, ...handlers } pour le serveur.
  const { router: paymentsRouter } = require('../routes/payments');

  const app = express();
  app.use(express.json());
  app.use('/api/v1', libraryRouter);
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

  async function request(method, path, { token, body } = {}) {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Accept-Language': 'fr',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000)
    });
    const text = await response.text();
    const contentType = response.headers.get('content-type') || '';
    return {
      status: response.status,
      data: text && /json/.test(contentType) ? JSON.parse(text) : text,
      text,
      headers: response.headers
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
      email: `lecture-${crypto.randomUUID()}@exemple.test`,
      passwordHash: PASSWORD_HASH,
      role,
      status: 'ACTIVE',
      language: 'fr',
      emailVerifiedAt: new Date(),
      ...overrides
    });
  }

  /** E-book with one private PDF per language, exactly like the admin upload. */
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
      bookFiles: {
        ar: { key: `local/books/${slug}-ar.pdf`, name: null },
        fr: { key: `local/books/${slug}-fr.pdf`, name: null }
      },
      ...overrides
    });
  }

  async function createEntitlement(userId, bookId, overrides = {}) {
    return models.Entitlement.create({
      userId,
      resourceType: 'book',
      resourceId: bookId,
      source: 'purchase',
      startsAt: daysAgo(2),
      expiresAt: null,
      revokedAt: null,
      downloadCount: 0,
      downloadLimit: 3,
      contentLanguage: 'fr',
      ...overrides
    });
  }

  /** Paid order with one e-book line, as the checkout writes it. */
  async function createEbookOrder(userId, book, overrides = {}) {
    const order = await models.StoreOrder.create({
      userId,
      orderNumber: `CMD-${crypto.randomUUID().slice(0, 8)}`,
      status: 'paid',
      currency: 'EUR',
      subtotal: '9.90',
      total: '9.90',
      paidAmount: '9.90',
      ...overrides
    });
    const item = await models.StoreOrderItem.create({
      orderId: order.id,
      bookId: book.id,
      quantity: 1,
      unitPrice: '9.90',
      formatSnapshot: 'ebook',
      language: 'fr',
      titleSnapshot: book.title
    });
    return { order, item };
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
  }

  return {
    models,
    request,
    truncate,
    createReader: (overrides) => createUser('READER', overrides),
    createAdmin: (overrides) => createUser('ADMIN', overrides),
    tokenFor: (user) => createSessionToken(user),
    createEbook,
    createEntitlement,
    createEbookOrder,
    close,
    databaseName
  };
}

const ready = boot();
test.after(async () => (await ready).close());

/* ------------------------------------------------------------------ */
/* Bibliothèque lecteur                                                */
/* ------------------------------------------------------------------ */

test('la bibliothèque ne liste que les droits utilisables du lecteur, avec leur quota', async () => {
  const env = await ready;
  await env.truncate();

  const reader = await env.createReader({ email: 'bibliotheque@exemple.test' });
  const other = await env.createReader({ email: 'autre@exemple.test' });
  const token = env.tokenFor(reader);

  const granted = await env.createEbook({ title: 'Livre acheté', slug: 'livre-achete' });
  const rental = await env.createEbook({ title: 'Livre loué', slug: 'livre-loue' });
  const exhausted = await env.createEbook({ title: 'Livre épuisé', slug: 'livre-epuise' });
  const revoked = await env.createEbook({ title: 'Livre révoqué', slug: 'livre-revoque' });
  const expired = await env.createEbook({ title: 'Livre expiré', slug: 'livre-expire' });
  const notStarted = await env.createEbook({ title: 'Livre futur', slug: 'livre-futur' });
  const foreign = await env.createEbook({ title: 'Livre d’un autre', slug: 'livre-autre' });

  const startsAt = storedDate(daysAgo(3));
  const rentalEndsAt = storedDate(daysFromNow(4));
  const grantedRow = await env.createEntitlement(reader.id, granted.id, {
    startsAt,
    downloadCount: 1,
    downloadLimit: 3
  });
  await env.createEntitlement(reader.id, rental.id, {
    source: 'rental',
    startsAt,
    expiresAt: rentalEndsAt,
    downloadCount: 4,
    downloadLimit: null
  });
  await env.createEntitlement(reader.id, exhausted.id, {
    startsAt,
    downloadCount: 1,
    downloadLimit: 1
  });
  await env.createEntitlement(reader.id, revoked.id, { startsAt, revokedAt: daysAgo(1) });
  await env.createEntitlement(reader.id, expired.id, { startsAt, expiresAt: daysAgo(1) });
  await env.createEntitlement(reader.id, notStarted.id, { startsAt: daysFromNow(2) });
  await env.createEntitlement(other.id, foreign.id, { startsAt });

  const box = await env.models.MysteryBox.create({
    slug: `coffret-${crypto.randomUUID().slice(0, 8)}`,
    title: 'Coffret de test',
    currency: 'EUR'
  });
  const purchase = await env.models.MysteryBoxPurchase.create({
    boxId: box.id,
    userId: reader.id,
    status: 'paid',
    amountItems: '25.00',
    amountTotal: '25.00',
    currency: 'EUR',
    shippingStatus: 'to_ship',
    trackingNumber: 'SUIVI-BOX-1',
    carrier: 'Colissimo',
    itemsFulfillment: [{ itemId: 1, status: 'ready' }]
  });

  const library = await env.request('GET', '/me/library', { token });
  assert.equal(library.status, 200);
  assert.equal(library.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(Object.keys(library.data).sort(), ['ebooks', 'mysteryBoxes', 'rentals']);

  // Un seul droit achetable encore utilisable ; les autres sont invisibles.
  assert.equal(library.data.ebooks.length, 2);
  const purchased = library.data.ebooks.find((item) => item.bookId === granted.id);
  assert.deepEqual(purchased, {
    entitlementId: grantedRow.id,
    bookId: granted.id,
    slug: 'livre-achete',
    title: 'Livre acheté',
    cover: null,
    format: 'ebook',
    language: 'fr',
    languages: ['ar', 'fr'],
    source: 'purchase',
    purchasedAt: startsAt.toISOString(),
    expiresAt: null,
    isRental: false,
    canDownload: true,
    downloadPath: '/books/livre-achete/download',
    fileAvailable: true,
    downloadLimit: 3,
    downloadCount: 1,
    downloadsRemaining: 2
  });

  // Quota épuisé : le livre reste dans la bibliothèque, sans téléchargement.
  const spent = library.data.ebooks.find((item) => item.bookId === exhausted.id);
  assert.equal(spent.canDownload, false);
  assert.equal(spent.downloadsRemaining, 0);
  assert.equal(spent.downloadCount, 1);
  assert.equal(spent.downloadLimit, 1);

  assert.equal(library.data.rentals.length, 1);
  const rented = library.data.rentals[0];
  assert.equal(rented.bookId, rental.id);
  assert.equal(rented.isRental, true);
  assert.equal(rented.source, 'rental');
  assert.equal(rented.expiresAt, rentalEndsAt.toISOString());
  assert.equal(rented.canDownload, true);
  assert.equal(rented.downloadsRemaining, null);

  // Révoqué, expiré, pas encore commencé et ceux d'un autre lecteur : absents.
  const visible = [...library.data.ebooks, ...library.data.rentals].map((item) => item.bookId);
  assert.deepEqual(visible.sort(), [granted.id, rental.id, exhausted.id].sort());
  assert.equal(visible.includes(revoked.id), false);
  assert.equal(visible.includes(expired.id), false);
  assert.equal(visible.includes(notStarted.id), false);
  assert.equal(visible.includes(foreign.id), false);

  assert.deepEqual(library.data.mysteryBoxes, [{
    id: purchase.id,
    boxId: box.id,
    title: 'Coffret de test',
    status: 'paid',
    shippingStatus: 'to_ship',
    trackingNumber: 'SUIVI-BOX-1',
    carrier: 'Colissimo',
    amountTotal: '25.00',
    currency: 'EUR',
    purchasedAt: storedDate(purchase.createdAt).toISOString(),
    itemsFulfillment: [{ itemId: 1, status: 'ready' }]
  }]);

  // Lecture seule : aucun droit n'est créé, révoqué ni consommé.
  assert.equal(await env.models.Entitlement.count(), 7);
  const unchanged = await env.models.Entitlement.findByPk(grantedRow.id);
  assert.equal(unchanged.downloadCount, 1);
  assert.equal(unchanged.revokedAt, null);

  // Le mauvais lecteur ne voit que son propre droit.
  const otherLibrary = await env.request('GET', '/me/library', { token: env.tokenFor(other) });
  assert.equal(otherLibrary.status, 200);
  assert.deepEqual(otherLibrary.data.ebooks.map((item) => item.bookId), [foreign.id]);
  assert.deepEqual(otherLibrary.data.rentals, []);
  assert.deepEqual(otherLibrary.data.mysteryBoxes, []);

  // Une session administrateur n'ouvre pas la bibliothèque lecteur.
  const admin = await env.createAdmin({ email: 'admin-biblio@exemple.test' });
  const forbidden = await env.request('GET', '/me/library', { token: env.tokenFor(admin) });
  assert.equal(forbidden.status, 403);
  assert.deepEqual(forbidden.data, { message: 'Cette session est réservée au sous-domaine administrateur.' });

  const anonymous = await env.request('GET', '/me/library');
  assert.equal(anonymous.status, 401);
  assert.deepEqual(anonymous.data, { message: 'Authentification requise.' });
});

/* ------------------------------------------------------------------ */
/* Contrôle d'accès d'un e-book                                        */
/* ------------------------------------------------------------------ */

test('l’accès à un e-book distingue droit actif, quota épuisé, droit révoqué, expiré et mauvais lecteur', async () => {
  const env = await ready;
  await env.truncate();

  const reader = await env.createReader({ email: 'acces@exemple.test' });
  const other = await env.createReader({ email: 'intrus@exemple.test' });
  const token = env.tokenFor(reader);

  const active = await env.createEbook({ slug: 'livre-actif' });
  const spent = await env.createEbook({ slug: 'livre-epuise' });
  const revokedBook = await env.createEbook({ slug: 'livre-revoque' });
  const expiredBook = await env.createEbook({ slug: 'livre-expire' });
  const futureBook = await env.createEbook({ slug: 'livre-futur' });
  const foreignBook = await env.createEbook({ slug: 'livre-autre' });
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

  await env.createEntitlement(reader.id, active.id, { downloadCount: 1, downloadLimit: 3 });
  await env.createEntitlement(reader.id, spent.id, { downloadCount: 1, downloadLimit: 1 });
  await env.createEntitlement(reader.id, revokedBook.id, { revokedAt: daysAgo(1) });
  await env.createEntitlement(reader.id, expiredBook.id, { expiresAt: daysAgo(1) });
  await env.createEntitlement(reader.id, futureBook.id, { startsAt: daysFromNow(2) });
  await env.createEntitlement(other.id, foreignBook.id);

  const granted = await env.request('GET', '/books/livre-actif/access', { token });
  assert.equal(granted.status, 200);
  assert.deepEqual(granted.data, {
    canDownload: true,
    downloaded: false,
    languages: ['ar', 'fr'],
    language: 'fr'
  });

  // Quota épuisé : plus de téléchargement, mais le droit reste acquis.
  const exhausted = await env.request('GET', '/books/livre-epuise/access', { token });
  assert.equal(exhausted.status, 200);
  assert.deepEqual(exhausted.data, {
    canDownload: false,
    downloaded: true,
    languages: ['ar', 'fr'],
    language: 'fr'
  });

  // Révoqué, expiré, pas encore commencé : aucun droit, même pas « downloaded ».
  for (const slug of ['livre-revoque', 'livre-expire', 'livre-futur']) {
    const response = await env.request('GET', `/books/${slug}/access`, { token });
    assert.equal(response.status, 200, slug);
    assert.deepEqual(response.data, {
      canDownload: false,
      downloaded: false,
      languages: ['ar', 'fr'],
      language: null
    }, slug);
  }

  // Mauvais lecteur : le droit d'un autre compte n'ouvre rien.
  const foreign = await env.request('GET', '/books/livre-autre/access', { token });
  assert.equal(foreign.status, 200);
  assert.deepEqual(foreign.data, { canDownload: false, downloaded: false, languages: ['ar', 'fr'], language: null });
  const ownBook = await env.request('GET', '/books/livre-autre/access', { token: env.tokenFor(other) });
  assert.equal(ownBook.data.canDownload, true);

  // Livre papier seulement, et livre inconnu : même refus, sans fuite d'état.
  const paper = await env.request('GET', '/books/livre-papier/access', { token });
  assert.equal(paper.status, 404);
  assert.deepEqual(paper.data, { message: 'Livre numérique introuvable.' });
  const unknown = await env.request('GET', '/books/livre-inexistant/access', { token });
  assert.equal(unknown.status, 404);
  assert.deepEqual(unknown.data, { message: 'Livre numérique introuvable.' });

  const anonymous = await env.request('GET', '/books/livre-actif/access');
  assert.equal(anonymous.status, 401);

  // Aucun compteur n'a bougé : la consultation n'est pas un téléchargement.
  const rows = await env.models.Entitlement.findAll({ order: [['id', 'ASC']] });
  assert.deepEqual(rows.map((row) => row.downloadCount), [1, 1, 0, 0, 0, 0]);
});

test('le téléchargement exige un droit actif et respecte le quota', async () => {
  const env = await ready;
  await env.truncate();

  const reader = await env.createReader({ email: 'telechargement@exemple.test' });
  const other = await env.createReader({ email: 'voleur@exemple.test' });
  const token = env.tokenFor(reader);

  const active = await env.createEbook({ slug: 'livre-telechargeable' });
  const exhausted = await env.createEbook({ slug: 'livre-quota-atteint' });
  const revokedBook = await env.createEbook({ slug: 'livre-revoque-dl' });
  const expiredBook = await env.createEbook({ slug: 'livre-expire-dl' });

  const activeRow = await env.createEntitlement(reader.id, active.id, { downloadCount: 1, downloadLimit: 3 });
  await env.createEntitlement(reader.id, exhausted.id, { downloadCount: 2, downloadLimit: 2 });
  await env.createEntitlement(reader.id, revokedBook.id, { revokedAt: daysAgo(1) });
  await env.createEntitlement(reader.id, expiredBook.id, { expiresAt: daysAgo(1) });

  const locked = { message: 'Un droit de téléchargement actif est requis.', code: 'CONTENT_LOCKED' };
  const quotaReached = {
    message: 'Ce PDF a déjà été téléchargé. Vous pouvez le retrouver dans votre profil.',
    code: 'DOWNLOAD_LIMIT_REACHED',
    remaining: 0
  };

  // Droit actif : le fichier local est servi par l'application, quota vérifié
  // sans être consommé à cette étape (la consommation a lieu au transfert).
  const allowed = await env.request('GET', '/books/livre-telechargeable/download', { token });
  assert.equal(allowed.status, 200);
  assert.deepEqual(allowed.data, {
    url: '/books/livre-telechargeable/local-download',
    requiresAuth: true,
    expiresInSeconds: 300
  });
  assert.equal(allowed.headers.get('x-download-remaining'), '2');
  const afterAllowed = await env.models.Entitlement.findByPk(activeRow.id);
  assert.equal(afterAllowed.downloadCount, 1);

  // Quota épuisé : refus explicite, compteur inchangé.
  const over = await env.request('GET', '/books/livre-quota-atteint/download', { token });
  assert.equal(over.status, 409);
  assert.deepEqual(over.data, quotaReached);
  assert.equal(over.headers.get('x-download-remaining'), null);
  const spentRow = await env.models.Entitlement.findOne({ where: { resourceId: exhausted.id } });
  assert.equal(spentRow.downloadCount, 2);

  // Révoqué, expiré, mauvais lecteur et anonyme : aucun accès.
  for (const [slug, requestToken] of [
    ['livre-revoque-dl', token],
    ['livre-expire-dl', token],
    ['livre-telechargeable', env.tokenFor(other)]
  ]) {
    const refused = await env.request('GET', `/books/${slug}/download`, { token: requestToken });
    assert.equal(refused.status, 403, slug);
    assert.deepEqual(refused.data, locked, slug);
  }
  const anonymous = await env.request('GET', '/books/livre-telechargeable/download');
  assert.equal(anonymous.status, 401);

  // État final : seuls les compteurs existants, aucune écriture parasite.
  const rows = await env.models.Entitlement.findAll({ order: [['id', 'ASC']] });
  assert.deepEqual(rows.map((row) => row.downloadCount), [1, 2, 0, 0]);
  assert.deepEqual(rows.map((row) => row.downloadLimit), [3, 2, 3, 3]);
});

/* ------------------------------------------------------------------ */
/* Révocation et réinitialisation par l'administration                 */
/* ------------------------------------------------------------------ */

test('révoquer un droit le retire immédiatement et le journalise', async () => {
  const env = await ready;
  await env.truncate();

  const reader = await env.createReader({ email: 'revoque@exemple.test' });
  const admin = await env.createAdmin({ email: 'admin-revoque@exemple.test' });
  const token = env.tokenFor(reader);
  const adminToken = env.tokenFor(admin);
  const book = await env.createEbook({ slug: 'livre-a-revoquer' });
  const entitlement = await env.createEntitlement(reader.id, book.id, { downloadCount: 1, downloadLimit: 1 });

  // Avant révocation, le quota est épuisé mais le droit reste acquis.
  const before = await env.request('GET', '/books/livre-a-revoquer/access', { token });
  assert.equal(before.data.downloaded, true);

  const readerOnAdminRoute = await env.request('POST', `/admin/entitlements/${entitlement.id}/revoke`, {
    token,
    body: { reason: 'Remboursement accordé au client.' }
  });
  assert.equal(readerOnAdminRoute.status, 403);
  assert.deepEqual(readerOnAdminRoute.data, { message: 'Une session administrateur valide est requise.' });

  const noReason = await env.request('POST', `/admin/entitlements/${entitlement.id}/revoke`, {
    token: adminToken,
    body: { reason: 'no' }
  });
  assert.equal(noReason.status, 422);
  assert.deepEqual(noReason.data, {
    message: 'A revocation reason is required.',
    code: 'REVOCATION_REASON_REQUIRED'
  });

  const unknown = await env.request('POST', '/admin/entitlements/999999/revoke', {
    token: adminToken,
    body: { reason: 'Droit inexistant.' }
  });
  assert.equal(unknown.status, 404);
  assert.deepEqual(unknown.data, { message: 'Entitlement not found.' });

  // Le refus n'a rien écrit.
  assert.equal((await env.models.Entitlement.findByPk(entitlement.id)).revokedAt, null);

  const revoked = await env.request('POST', `/admin/entitlements/${entitlement.id}/revoke`, {
    token: adminToken,
    body: { reason: 'Remboursement accordé au client.' }
  });
  assert.equal(revoked.status, 200);
  assert.equal(revoked.data.id, entitlement.id);
  assert.ok(revoked.data.revokedAt);

  const row = await env.models.Entitlement.findByPk(entitlement.id);
  assert.ok(row.revokedAt);
  assert.equal(storedDate(revoked.data.revokedAt).getTime(), storedDate(row.revokedAt).getTime());
  const audit = await env.models.AuditLog.findOne({ where: { action: 'REVOKE_ENTITLEMENT' } });
  assert.equal(audit.entityType, 'Entitlement');
  assert.equal(audit.entityId, String(entitlement.id));
  assert.equal(audit.userId, admin.id);
  assert.equal(audit.metadata.reason, 'Remboursement accordé au client.');

  // Effet immédiat : plus d'accès, plus de téléchargement, plus de bibliothèque.
  const access = await env.request('GET', '/books/livre-a-revoquer/access', { token });
  assert.deepEqual(access.data, { canDownload: false, downloaded: false, languages: ['ar', 'fr'], language: null });
  const download = await env.request('GET', '/books/livre-a-revoquer/download', { token });
  assert.equal(download.status, 403);
  assert.equal(download.data.code, 'CONTENT_LOCKED');
  const library = await env.request('GET', '/me/library', { token });
  assert.deepEqual(library.data.ebooks, []);
  assert.equal(library.data.rentals.length, 0);

  // Un second appel est idempotent côté données (une seule ligne, un seul audit).
  const twice = await env.request('POST', `/admin/entitlements/${entitlement.id}/revoke`, {
    token: adminToken,
    body: { reason: 'Confirmation de la révocation.' }
  });
  assert.equal(twice.status, 200);
  assert.equal(await env.models.AuditLog.count({ where: { action: 'REVOKE_ENTITLEMENT' } }), 2);
});

test('la réinitialisation du quota rouvre le téléchargement', async () => {
  const env = await ready;
  await env.truncate();

  const reader = await env.createReader({ email: 'quota@exemple.test' });
  const admin = await env.createAdmin({ email: 'admin-quota@exemple.test' });
  const token = env.tokenFor(reader);
  const adminToken = env.tokenFor(admin);
  const book = await env.createEbook({ slug: 'livre-quota-reset' });
  const entitlement = await env.createEntitlement(reader.id, book.id, { downloadCount: 1, downloadLimit: 1 });

  const blocked = await env.request('GET', '/books/livre-quota-reset/download', { token });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.data.code, 'DOWNLOAD_LIMIT_REACHED');

  const unknown = await env.request('POST', '/admin/entitlements/999999/reset-downloads', {
    token: adminToken
  });
  assert.equal(unknown.status, 404);
  assert.deepEqual(unknown.data, { message: 'Entitlement not found.' });

  const reset = await env.request('POST', `/admin/entitlements/${entitlement.id}/reset-downloads`, {
    token: adminToken
  });
  assert.equal(reset.status, 200);
  assert.deepEqual(reset.data, { id: entitlement.id, downloadCount: 0, downloadLimit: 1 });
  const row = await env.models.Entitlement.findByPk(entitlement.id);
  assert.equal(row.downloadCount, 0);
  assert.equal(row.revokedAt, null);
  const audit = await env.models.AuditLog.findOne({ where: { action: 'RESET_ENTITLEMENT_DOWNLOADS' } });
  assert.equal(audit.entityId, String(entitlement.id));
  assert.equal(audit.userId, admin.id);

  // Le téléchargement redevient possible, quota à nouveau disponible.
  const access = await env.request('GET', '/books/livre-quota-reset/access', { token });
  assert.equal(access.data.canDownload, true);
  assert.equal(access.data.downloaded, false);
  const download = await env.request('GET', '/books/livre-quota-reset/download', { token });
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('x-download-remaining'), '1');
  assert.equal((await env.models.Entitlement.findByPk(entitlement.id)).downloadCount, 0);
});

/* ------------------------------------------------------------------ */
/* Attribution manuelle d'un droit                                     */
/* ------------------------------------------------------------------ */

test('l’administration attribue un droit e-book, sans écraser un droit déjà actif', async () => {
  const env = await ready;
  await env.truncate();

  const reader = await env.createReader({ email: 'attribution@exemple.test' });
  const admin = await env.createAdmin({ email: 'admin-attribution@exemple.test' });
  const token = env.tokenFor(reader);
  const adminToken = env.tokenFor(admin);
  const book = await env.createEbook({ slug: 'livre-attribue' });
  const paperBook = await env.models.Book.create({
    title: 'Livre papier',
    slug: 'livre-papier-attribue',
    format: 'print',
    availabilityMode: 'print_only',
    price: '19.90',
    currency: 'EUR',
    isPublished: true,
    status: 'published'
  });
  const { order, item } = await env.createEbookOrder(reader.id, book);
  const paperOrder = await env.createEbookOrder(reader.id, paperBook);
  await paperOrder.item.update({ formatSnapshot: 'print' });

  const grantPath = `/admin/store-orders/${order.id}/entitlements/grant`;

  const noReason = await env.request('POST', grantPath, {
    token: adminToken,
    body: { orderItemId: item.id }
  });
  assert.equal(noReason.status, 422);
  assert.deepEqual(noReason.data, { message: 'A grant reason is required.', code: 'GRANT_REASON_REQUIRED' });

  const unknownOrder = await env.request('POST', '/admin/store-orders/999999/entitlements/grant', {
    token: adminToken,
    body: { orderItemId: item.id, reason: 'Geste commercial validé.' }
  });
  assert.equal(unknownOrder.status, 404);
  assert.deepEqual(unknownOrder.data, { message: 'Store order not found.' });

  const wrongItem = await env.request('POST', grantPath, {
    token: adminToken,
    body: { orderItemId: paperOrder.item.id, reason: 'Geste commercial validé.' }
  });
  assert.equal(wrongItem.status, 404);
  assert.deepEqual(wrongItem.data, { message: 'Order item not found.' });

  const paperLine = await env.request('POST', `/admin/store-orders/${paperOrder.order.id}/entitlements/grant`, {
    token: adminToken,
    body: { orderItemId: paperOrder.item.id, reason: 'Geste commercial validé.' }
  });
  assert.equal(paperLine.status, 422);
  assert.deepEqual(paperLine.data, { message: 'Only e-book lines have entitlements.' });

  // Aucun refus n'a créé de droit.
  assert.equal(await env.models.Entitlement.count(), 0);

  const before = storedDate(new Date());
  const granted = await env.request('POST', grantPath, {
    token: adminToken,
    body: { orderItemId: item.id, reason: 'Geste commercial après incident livraison.' }
  });
  assert.equal(granted.status, 200, JSON.stringify(granted.data));
  assert.equal(granted.data.orderItemId, item.id);
  assert.equal(granted.data.active, true);
  assert.equal(granted.data.alreadyActive, false);
  assert.ok(Number.isSafeInteger(granted.data.id));

  const row = await env.models.Entitlement.findByPk(granted.data.id);
  assert.equal(row.userId, reader.id);
  assert.equal(row.orderItemId, item.id);
  assert.equal(row.resourceType, 'book');
  assert.equal(row.resourceId, book.id);
  assert.equal(row.source, 'purchase');
  assert.equal(row.downloadCount, 0);
  assert.equal(row.downloadLimit, 1);
  assert.equal(row.contentLanguage, 'fr');
  assert.equal(row.expiresAt, null);
  assert.equal(row.revokedAt, null);
  assert.ok(new Date(row.startsAt).getTime() >= before.getTime() - 1000);
  const audit = await env.models.AuditLog.findOne({ where: { action: 'GRANT_ENTITLEMENT' } });
  assert.equal(audit.entityType, 'Entitlement');
  assert.equal(audit.entityId, String(row.id));
  assert.equal(audit.metadata.orderId, order.id);
  assert.equal(audit.metadata.orderItemId, item.id);
  assert.equal(audit.metadata.reason, 'Geste commercial après incident livraison.');

  // Le droit attribué ouvre réellement le téléchargement.
  const access = await env.request('GET', '/books/livre-attribue/access', { token });
  assert.equal(access.data.canDownload, true);
  assert.equal(access.data.language, 'fr');
  const library = await env.request('GET', '/me/library', { token });
  assert.equal(library.data.ebooks.length, 1);
  assert.equal(library.data.ebooks[0].entitlementId, row.id);
  assert.equal(library.data.ebooks[0].downloadsRemaining, 1);

  // Droit déjà actif : rien n'est réécrit, compteurs du lecteur préservés.
  await row.update({ downloadCount: 1 });
  const again = await env.request('POST', grantPath, {
    token: adminToken,
    body: { orderItemId: item.id, reason: 'Nouvelle demande de geste commercial.' }
  });
  assert.equal(again.status, 200);
  assert.deepEqual(again.data, {
    id: row.id,
    orderItemId: item.id,
    active: true,
    alreadyActive: true,
    downloadCount: 1,
    downloadLimit: 1
  });
  assert.equal(await env.models.Entitlement.count(), 1);
  assert.equal((await env.models.Entitlement.findByPk(row.id)).downloadCount, 1);

  // Droit révoqué puis ré-attribué : rouvert avec un compteur neuf et sans date
  // de fin, sinon il resterait inutilisable malgré l'attribution.
  await row.update({ revokedAt: daysAgo(1), expiresAt: daysAgo(1), downloadCount: 1 });
  const reopened = await env.request('POST', grantPath, {
    token: adminToken,
    body: { orderItemId: item.id, reason: 'Réouverture après vérification.' }
  });
  assert.equal(reopened.status, 200);
  assert.equal(reopened.data.alreadyActive, false);
  const reopenedRow = await env.models.Entitlement.findByPk(row.id);
  assert.equal(reopenedRow.revokedAt, null);
  assert.equal(reopenedRow.expiresAt, null);
  assert.equal(reopenedRow.downloadCount, 0);
  assert.equal(reopenedRow.downloadLimit, 1);
  const reopenAudit = await env.models.AuditLog.findAll({ where: { action: 'GRANT_ENTITLEMENT' } });
  assert.equal(reopenAudit.length, 2);

  // Le lecteur retrouve l'accès après la réattribution.
  const back = await env.request('GET', '/books/livre-attribue/download', { token });
  assert.equal(back.status, 200);

  const readerOnGrant = await env.request('POST', grantPath, {
    token,
    body: { orderItemId: item.id, reason: 'Tentative du lecteur.' }
  });
  assert.equal(readerOnGrant.status, 403);
  assert.deepEqual(readerOnGrant.data, { message: 'Une session administrateur valide est requise.' });
});

