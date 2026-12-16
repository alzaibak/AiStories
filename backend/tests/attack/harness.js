'use strict';

const fetch = require('../support/localFetch');

/**
 * Harnais des tests d'attaque HTTP.
 *
 * Règles de sécurité :
 * - ne fonctionne que sur une base MySQL locale (hôte de boucle locale) ;
 * - crée une base JETABLE dont le nom est unique, ne touche jamais la base
 *   configurée du projet ;
 * - la supprime à la fin ;
 * - aucun appel réseau vers un prestataire : Stripe est en mode test simulé
 *   localement (signature HMAC calculée par le test, aucune requête sortante).
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const mysql = require('mysql2/promise');

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const PASSWORD = 'AttackPass123!';

function connectionOptions(database) {
  return {
    host: process.env.MYSQL_HOST || 'localhost',
    port: Number(process.env.MYSQL_PORT) || 3306,
    user: process.env.MYSQL_USER,
    password: process.env.MYSQL_PASSWORD,
    ...(database ? { database } : {})
  };
}

async function adminConnection() {
  return mysql.createConnection({ ...connectionOptions(), connectTimeout: 5000 });
}

function assertLocalOnly() {
  const host = process.env.MYSQL_HOST || 'localhost';
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error(`Tests d'attaque refusés : MySQL doit être local (hôte reçu : ${host}).`);
  }
}

function silenceWrites() {
  const original = { log: console.log, info: console.info };
  console.log = () => {};
  console.info = () => {};
  return () => {
    console.log = original.log;
    console.info = original.info;
  };
}

async function boot(label = 'suite') {
  process.env.NODE_ENV = 'test';
  require('../../config/environment').loadEnvironment();
  assertLocalOnly();

  if (!process.env.MYSQL_USER) {
    throw new Error('Tests d\'attaque : MYSQL_USER absent de la configuration.');
  }

  // Suffixe `_test` obligatoire : config/testDatabase.js refuse de connecter les
  // tests à une base dont le nom ne se termine pas par `_test`.
  const databaseName = `aistories_attack_${label}_${Date.now()}_${process.pid}_test`;
  const admin = await adminConnection();
  await admin.query(`CREATE DATABASE \`${databaseName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);

  // Le nom de base doit être fixé AVANT de charger les modèles (config/database.js).
  process.env.MYSQL_DATABASE = databaseName;

  if (!process.env.JWT_SECRET_KEY) {
    process.env.JWT_SECRET_KEY = 'attack-suite-jwt-secret-0123456789abcdef0123456789abcdef';
  }
  // Stripe reste en mode test local : aucune requête sortante n'est faite par
  // les tests, la signature des webhooks est calculée avec ce secret.
  process.env.STRIPE_SECRET_KEY = 'sk_test_attack_suite';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_attack_suite';
  // Aucun e-mail réel : le transport SMTP pointe sur un port local fermé, ce qui
  // échoue immédiatement au lieu de bloquer une transaction.
  process.env.SMTP_HOST = '127.0.0.1';
  process.env.SMTP_PORT = '1';
  process.env.SMTP_SECURE = 'false';
  process.env.SMTP_FROM = 'no-reply@example.test';
  process.env.SMTP_USER = '';
  process.env.SMTP_PASSWORD = '';
  process.env.PUBLIC_IMAGE_DIRECTORY = fs.mkdtempSync(path.join(os.tmpdir(), 'aistories-attack-images-'));
  // Stockage privé isolé : les fichiers déposés par les attaques ne doivent
  // jamais atterrir dans backend/private_uploads, et la suppression en cascade
  // se vérifie sur un dossier que le test contrôle entièrement.
  process.env.STORAGE_DRIVER = 'local';
  process.env.STORAGE_LOCAL_DIRECTORY = fs.mkdtempSync(path.join(os.tmpdir(), 'aistories-attack-private-'));
  process.env.PUBLIC_MEDIA_BASE_URL = 'http://127.0.0.1/public';
  process.env.CLIENT_URL = process.env.CLIENT_URL || 'http://localhost:8080';
  process.env.ADMIN_URL = process.env.ADMIN_URL || 'http://localhost:8081';
  process.env.CLIENT_APP_URL = process.env.CLIENT_APP_URL || 'http://localhost:8080';

  const sequelize = require('../../config/database');
  const models = require('../../models');
  const { hashPassword } = require('../../utils/security');

  // Le pool de production est volontairement petit (5). Les tests de
  // concurrence envoient 20 requêtes simultanées : on élargit le pool du
  // processus de test uniquement, avant sa création.
  sequelize.options.pool = { max: 25, min: 0, acquire: 60000, idle: 10000 };
  try {
    const pool = sequelize.connectionManager.pool;
    if (pool && pool.options) {
      pool.options.max = 25;
      pool.options.acquireTimeoutMillis = 60000;
    }
  } catch { /* pool créé plus tard : les options ci-dessus suffisent */ }

  // Schéma = modèles complets (ordre des FK garanti par Sequelize) PUIS
  // migrations, pour récupérer les colonnes ajoutées par ALTER (par exemple
  // users.returnsBlocked, absente des modèles). Sur une base neuve les
  // migrations ne sont pas rejouables telles quelles (migration 009 référence
  // mystery_boxes avant sa création) : on neutralise seulement la re-création
  // de tables/colonnes déjà présentes, sans modifier le code du projet.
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

  const restoreLogs = silenceWrites();
  try {
    await sequelize.sync({ force: true });
    await require('../../migrate')('up');
  } finally {
    restoreLogs();
  }

  const { app } = require('../../index');

  await sequelize.authenticate();

  const server = await new Promise((resolve, reject) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    instance.on('error', reject);
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

  const seed = await seedDatabase(models, hashPassword);
  const secret = process.env.JWT_SECRET_KEY;

  function tokenFor(user, overrides = {}) {
    return jwt.sign({
      id: user.id,
      role: user.role,
      status: 'ACTIVE',
      aud: ['ADMIN', 'SUPER_ADMIN', 'EDITOR', 'REVIEWER'].includes(user.role) ? 'admin' : 'client',
      tokenVersion: user.tokenVersion || 0,
      jti: `attack-${user.id}-${Math.random().toString(36).slice(2)}`,
      ...overrides
    }, secret, { expiresIn: '1h' });
  }

  async function request(method, route, { token, body, rawBody, headers = {}, timeoutMs = 20000 } = {}) {
    // Filet de sécurité : une route qui tenterait un appel prestataire sortant
    // échoue vite au lieu de bloquer la suite.
    const response = await fetch(`${baseUrl}${route}`, {
      signal: AbortSignal.timeout(timeoutMs),
      method,
      headers: {
        ...(body !== undefined || rawBody !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers
      },
      body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined
    });
    const text = await response.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
    return { status: response.status, body: parsed, text };
  }

  async function close() {
    await new Promise((resolve) => {
      server.close(resolve);
      // Les connexions keep-alive de fetch empêchent server.close() de rendre
      // la main : on ferme les sockets inactives puis les restantes.
      server.closeIdleConnections?.();
      setTimeout(() => server.closeAllConnections?.(), 50);
    });
    await sequelize.close();
    const cleanup = await adminConnection();
    try {
      await cleanup.query(`DROP DATABASE IF EXISTS \`${databaseName}\``);
    } finally {
      await cleanup.end();
      fs.rmSync(process.env.PUBLIC_IMAGE_DIRECTORY, { recursive: true, force: true });
      fs.rmSync(process.env.STORAGE_LOCAL_DIRECTORY, { recursive: true, force: true });
    }
  }

  return { api: { baseUrl, request }, models, sequelize, seed, tokenFor, close, databaseName };
}

async function seedDatabase(models, hashPassword) {
  const {
    User, Book, StoreOrder, StoreOrderItem, Entitlement, ReturnRequest,
    MysteryBox, MysteryBoxPurchase, Plan, PromoCode
  } = models;

  const passwordHash = await hashPassword(PASSWORD);
  const now = new Date();

  const makeUser = (email, role, status = 'ACTIVE') => User.create({
    firstName: 'Test', lastName: role, email,
    passwordHash, role, status, language: 'fr',
    emailVerifiedAt: now, tokenVersion: 0
  });

  const userA = await makeUser('attaquant-a@example.test', 'READER');
  const userB = await makeUser('victime-b@example.test', 'READER');
  const admin = await makeUser('admin@example.test', 'ADMIN');
  const editor = await makeUser('editeur@example.test', 'EDITOR');
  const reviewer = await makeUser('relecteur@example.test', 'REVIEWER');
  const suspended = await makeUser('suspendu@example.test', 'READER', 'SUSPENDED');
  const pending = await makeUser('en-attente@example.test', 'READER', 'PENDING');

  const book = await Book.create({
    title: 'Livre de test', slug: 'livre-de-test-attaque',
    description: 'Livre utilisé par la suite d\'attaques.',
    format: 'print', availabilityMode: 'both',
    price: 20.00, digitalPrice: 18.00, currency: 'EUR',
    stockQuantity: 50, isReturnable: true, returnWindowDays: 30,
    isPublished: true, status: 'published', publishedAt: now,
    // Un PDF déclaré rend l'e-book réellement achetable (bookAvailability).
    bookFiles: { ar: { key: 'attack/livre-ar.pdf', name: 'livre-ar.pdf' } },
    translations: {}, shippingCountries: [], shippingFees: {}
  });

  const orderA = await StoreOrder.create({
    userId: userA.id, orderNumber: 'ATK-A-0001', status: 'paid',
    currency: 'EUR', subtotal: 20, total: 20, subtotalMinor: 2000, totalMinor: 2000,
    paidAmount: 20, paidAt: now, customerEmail: userA.email,
    stripeCheckoutSessionId: 'cs_attack_a'
  });
  const orderB = await StoreOrder.create({
    userId: userB.id, orderNumber: 'ATK-B-0001', status: 'paid',
    currency: 'EUR', subtotal: 20, total: 20, subtotalMinor: 2000, totalMinor: 2000,
    paidAmount: 20, paidAt: now, customerEmail: userB.email,
    stripeCheckoutSessionId: 'cs_attack_b'
  });

  const itemB = await StoreOrderItem.create({
    orderId: orderB.id, bookId: book.id, quantity: 1, unitPrice: 20,
    lineTotalMinor: 2000, formatSnapshot: 'ebook', titleSnapshot: book.title,
    isReturnable: true, returnWindowDays: 30, pricePaidAfterDiscount: 20
  });

  const entitlementB = await Entitlement.create({
    userId: userB.id, orderItemId: itemB.id,
    resourceType: 'book', resourceId: book.id,
    source: 'purchase', downloadCount: 0, downloadLimit: 3
  });

  const returnB = await ReturnRequest.create({
    rmaNumber: 'RMA-B-0001', orderId: orderB.id, userId: userB.id,
    reason: 'damaged', reasonDetails: 'Couverture abîmée', status: 'requested'
  });

  const box = await MysteryBox.create({
    slug: 'box-attaque', title: 'Box de test', status: 'active',
    price: 50, currency: 'EUR', stockLimit: 100
  });

  const boxPurchaseB = await MysteryBoxPurchase.create({
    boxId: box.id, userId: userB.id, status: 'paid',
    amountItems: 50, amountTotal: 50, currency: 'EUR',
    stripeCheckoutSessionId: 'cs_attack_box_b', boxSnapshot: { title: box.title }
  });

  const plan = await Plan.create({
    name: 'Offre attaque', slug: 'offre-attaque', price: 9.99, interval: 'month', currency: 'EUR'
  });

  const giftCode = await PromoCode.create({
    code: 'ATTAQUE-CADEAU', kind: 'gift', giftPlanId: plan.id,
    giftDurationDays: 30, perUserLimit: 1, maxUses: 100, value: 0, isActive: true
  });

  return {
    password: PASSWORD,
    users: { a: userA, b: userB, admin, editor, reviewer, suspended, pending },
    book, orderA, orderB, itemB, entitlementB, returnB, box, boxPurchaseB, plan, giftCode
  };
}

module.exports = { boot, PASSWORD };
