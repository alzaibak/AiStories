'use strict';

const fetch = require('./support/localFetch');

/**
 * Intégration HTTP de la connexion et des codes (routes/roleAuthentication.js).
 *
 * Chaque test vérifie DEUX choses : la réponse HTTP complète (statut, corps,
 * en-têtes) ET l'état réellement écrit en base (utilisateur, défi, audit, ou
 * absence d'écriture quand la tentative est refusée).
 *
 * Isolation :
 * - base MySQL JETABLE et dédiée, dont le nom est unique et se termine par
 *   `_test` ; elle est créée pour ce fichier puis supprimée à la fin ;
 * - aucune connexion à la base du projet, aucun accès réseau prestataire :
 *   `sendAuthenticationCode` et `deliverEmail` sont simulés et le code envoyé
 *   est capté par le test (aucun SMTP, aucun e-mail réel) ;
 * - tables vidées avant chaque test : les tests sont indépendants de l'ordre.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const express = require('express');
const jwt = require('jsonwebtoken');
const mysql = require('mysql2/promise');

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const JWT_SECRET = 'role-auth-suite-jwt-secret-0123456789abcdef0123456789abcdef';
const OTP_SECRET = 'role-auth-suite-otp-secret-0123456789abcdef0123456789abcdef';
const READER_PASSWORD = 'Lectrice2026!';
const RESET_PASSWORD = 'NouveauMotDePasse2026!';
const CHANGED_PASSWORD = 'AutreMotDePasse2026!';
const GENERIC_RESET_MESSAGE =
  'Si un compte actif et vérifié correspond à cette adresse, un code de réinitialisation lui a été envoyé.';
const GENERIC_EMAIL_VERIFICATION_MESSAGE =
  'Si cette adresse peut être vérifiée, un code vient d’être envoyé par e-mail.';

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

  const databaseName = `aistories_role_auth_${Date.now()}_${process.pid}_test`;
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
  process.env.OTP_HASH_SECRET = OTP_SECRET;
  process.env.ADMIN_URL = 'http://localhost:8081';
  process.env.CLIENT_URL = 'http://localhost:8080';
  process.env.CLIENT_APP_URL = 'http://localhost:8080';
  // Aucun SMTP réel : les deux fonctions d'envoi sont remplacées ci-dessous.
  process.env.SMTP_HOST = '127.0.0.1';
  process.env.SMTP_PORT = '1';
  process.env.SECURITY_ALERT_EMAIL = '';

  const sequelize = require('../config/database');
  const models = require('../models');

  // E-mails simulés : le routeur destructure utils/email au chargement, donc le
  // remplacement doit précéder require('../routes/roleAuthentication').
  const email = require('../utils/email');
  const outbox = [];
  email.sendAuthenticationCode = async (options) => { outbox.push({ type: 'code', ...options }); };
  email.deliverEmail = async (options) => { outbox.push({ type: 'email', ...options }); };

  // Seules les sept tables utilisées par ce fichier sont créées : le schéma
  // complet (≈ 80 tables) ne servait à rien et coûtait la moitié du temps du
  // fichier. `Plan` précède `subscriptions` (clé étrangère `planId`), et les
  // clés étrangères vers des tables hors périmètre (par exemple organizations)
  // sont créées avec FOREIGN_KEY_CHECKS=0, réactivé aussitôt après.
  await sequelize.query('SET FOREIGN_KEY_CHECKS = 0');
  try {
    for (const model of [
      models.Plan,
      models.User,
      models.Subscription,
      models.EmailAuthChallenge,
      models.AuditLog,
      models.SecurityEvent,
      models.AdminPasswordReset
    ]) {
      await model.sync({ force: true });
    }
  } finally {
    await sequelize.query('SET FOREIGN_KEY_CHECKS = 1');
  }

  // Garde-fou : la base ne contient QUE ces sept tables. Un retour au schéma
  // complet (≈ 80 tables) ferait échouer cette assertion.
  const tables = (await sequelize.getQueryInterface().showAllTables())
    .map((name) => String(name).toLowerCase())
    .sort();
  assert.deepEqual(tables, [
    'admin_password_resets',
    'audit_logs',
    'email_auth_challenges',
    'plans',
    'security_events',
    'subscriptions',
    'users'
  ]);

  const { hashPassword, verifyPassword } = require('../utils/security');
  const { createSessionToken } = require('../utils/sessionToken');
  const { apiErrorResponse, requestLanguage } = require('../utils/apiErrors');
  const { DUPLICATE_EMAIL_MESSAGE } = require('../utils/emailAuthentication');
  const router = require('../routes/roleAuthentication');

  const app = express();
  app.use(express.json());
  app.use('/api/v1', router);
  app.use('/api/v1', (req, res) => res.status(404).json({ message: 'Route API introuvable.' }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const response = apiErrorResponse(error, requestLanguage(req));
    res.status(response.status).json(response.body);
  });

  const server = await listen(http.createServer(app));
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

  async function request(method, path, { token, body, cookie, headers = {} } = {}) {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Accept-Language': 'fr',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...headers
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000)
    });
    const text = await response.text();
    return {
      status: response.status,
      data: text ? JSON.parse(text) : null,
      headers: response.headers
    };
  }

  async function truncate() {
    await sequelize.query('SET FOREIGN_KEY_CHECKS = 0');
    try {
      for (const table of [
        'users', 'email_auth_challenges', 'audit_logs', 'security_events',
        'subscriptions', 'plans', 'admin_password_resets'
      ]) {
        await sequelize.query(`TRUNCATE TABLE \`${table}\``);
      }
    } finally {
      await sequelize.query('SET FOREIGN_KEY_CHECKS = 1');
    }
    outbox.length = 0;
  }

  async function createUser(role, overrides = {}) {
    return models.User.create({
      firstName: 'Test',
      lastName: role,
      email: `utilisateur-${crypto.randomUUID()}@exemple.test`,
      passwordHash: await hashPassword(READER_PASSWORD),
      role,
      status: 'ACTIVE',
      language: 'fr',
      emailVerifiedAt: new Date(),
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
  }

  return {
    models,
    sequelize,
    outbox,
    request,
    truncate,
    createReader: (overrides) => createUser('READER', overrides),
    createAdmin: (role, overrides) => createUser(role, overrides),
    tokenFor: (user) => createSessionToken(user),
    close,
    verifyPassword,
    DUPLICATE_EMAIL_MESSAGE,
    databaseName
  };
}

const ready = boot();

function responseCookies(response) {
  return response.headers.raw?.['set-cookie'] || [];
}

function findCookie(cookies, name) {
  return cookies.find((cookie) => cookie.startsWith(`${name}=`)) || null;
}

function cookieValue(cookie) {
  const pair = cookie.split(';')[0];
  return decodeURIComponent(pair.slice(pair.indexOf('=') + 1));
}

function cookieHeader(cookies) {
  return cookies.map((cookie) => cookie.split(';')[0]).join('; ');
}

test.beforeEach(async () => {
  const env = await ready;
  await env.truncate();
});

test.after(async () => {
  const env = await ready;
  await env.close();
});

test('un login lecteur pose un cookie HttpOnly et un jeton CSRF sans exposer le JWT', async () => {
  const env = await ready;
  const reader = await env.createReader({ email: 'amina@exemple.test' });

  const response = await env.request('POST', '/auth/login', {
    body: { email: 'AMINA@exemple.test', password: READER_PASSWORD }
  });

  assert.equal(response.status, 200);
  assert.equal(response.data.user.id, reader.id);
  assert.equal(response.data.user.email, 'amina@exemple.test');
  assert.equal(response.data.user.role, 'READER');
  assert.equal(response.data.user.status, 'ACTIVE');
  assert.equal(response.data.user.passwordHash, undefined, 'aucun hash ne fuit');
  assert.equal(response.data.user.tokenVersion, undefined, 'aucune version de jeton ne fuit');
  assert.equal(response.data.token, undefined, 'le JWT de session n’est pas exposé au JavaScript');

  const cookies = responseCookies(response);
  const sessionCookie = findCookie(cookies, 'stories_sid');
  const csrfCookie = findCookie(cookies, 'stories_csrf');
  assert.ok(sessionCookie, 'cookie de session posé');
  assert.ok(csrfCookie, 'cookie CSRF posé');
  assert.match(sessionCookie, /;\s*HttpOnly/i);
  assert.match(sessionCookie, /;\s*Path=\//i);
  assert.match(sessionCookie, /;\s*SameSite=Lax/i);
  assert.doesNotMatch(csrfCookie, /;\s*HttpOnly/i, 'le jeton CSRF reste lisible par le client');
  assert.match(csrfCookie, /;\s*SameSite=Lax/i);
  assert.equal(response.data.csrfToken, cookieValue(csrfCookie));

  const claims = jwt.verify(cookieValue(sessionCookie), JWT_SECRET);
  assert.equal(claims.id, reader.id);
  assert.equal(claims.role, 'READER');
  assert.equal(claims.aud, 'client');
  assert.equal(claims.tokenVersion, 0);
  assert.ok(claims.jti);

  const audits = await env.models.AuditLog.findAll({ where: { action: 'LOGIN' } });
  assert.equal(audits.length, 1);
  assert.equal(audits[0].entityId, String(reader.id));
  assert.equal(audits[0].entityType, 'User');
  assert.equal(audits[0].userId, reader.id);

  await reader.reload();
  assert.equal(reader.tokenVersion, 0, 'un login n’incrémente pas tokenVersion');
  assert.ok(reader.emailVerifiedAt instanceof Date);
});

test('un login refusé ne délivre aucun jeton et ne journalise aucun LOGIN', async () => {
  const env = await ready;
  const unknown = await env.request('POST', '/auth/login', {
    body: { email: 'personne@exemple.test', password: READER_PASSWORD }
  });
  assert.equal(unknown.status, 401);
  assert.equal(unknown.data.message, 'Identifiants invalides ou compte indisponible.');
  assert.equal(unknown.data.token, undefined);

  const reader = await env.createReader({ email: 'secret@exemple.test' });
  const wrongPassword = await env.request('POST', '/auth/login', {
    body: { email: reader.email, password: 'MauvaisMotDePasse2026!' }
  });
  assert.equal(wrongPassword.status, 401);
  assert.equal(wrongPassword.data.message, 'Identifiants invalides ou compte indisponible.');

  const admin = await env.createAdmin('ADMIN', { email: 'admin-public@exemple.test' });
  const adminOnPublicLogin = await env.request('POST', '/auth/login', {
    body: { email: admin.email, password: READER_PASSWORD }
  });
  assert.equal(adminOnPublicLogin.status, 401, 'la connexion publique refuse un administrateur');

  const suspended = await env.createReader({ email: 'suspendu@exemple.test', status: 'SUSPENDED' });
  const suspendedLogin = await env.request('POST', '/auth/login', {
    body: { email: suspended.email, password: READER_PASSWORD }
  });
  assert.equal(suspendedLogin.status, 401);

  const unverified = await env.createReader({ email: 'non-verifie@exemple.test', emailVerifiedAt: null });
  const unverifiedLogin = await env.request('POST', '/auth/login', {
    body: { email: unverified.email, password: READER_PASSWORD }
  });
  assert.equal(unverifiedLogin.status, 403);
  assert.equal(unverifiedLogin.data.code, 'EMAIL_NOT_VERIFIED');
  assert.equal(unverifiedLogin.data.canResendCode, true);
  assert.equal(unverifiedLogin.data.role, 'READER');

  assert.equal(await env.models.AuditLog.count(), 0, 'aucun LOGIN n’est journalisé');

  await Promise.all([reader.reload(), admin.reload(), suspended.reload(), unverified.reload()]);
  assert.equal(reader.tokenVersion, 0);
  assert.equal(reader.loginFailedAttempts, 1, 'un mot de passe faux est compté pour le lecteur');
  assert.equal(reader.loginLockedUntil, null);
  assert.equal(admin.adminLoginFailedAttempts, 0, 'la connexion publique ne touche pas le compteur admin');
  assert.equal(admin.tokenVersion, 0);
  assert.equal(suspended.tokenVersion, 0);
  assert.equal(unverified.emailVerifiedAt, null);
  assert.equal(unverified.tokenVersion, 0);
});

test('un lecteur est verrouillé temporairement après cinq mots de passe faux', async () => {
  const env = await ready;
  const reader = await env.createReader({ email: 'verrou@exemple.test' });

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await env.request('POST', '/auth/login', {
      body: { email: reader.email, password: `MauvaisMotDePasse${attempt}!` }
    });
    assert.equal(response.status, 401);
  }

  await reader.reload();
  assert.equal(reader.loginFailedAttempts, 0, 'le compteur repart à zéro après le verrouillage');
  assert.ok(reader.loginLockedUntil instanceof Date);
  assert.ok(new Date(reader.loginLockedUntil) > new Date());

  const locked = await env.request('POST', '/auth/login', {
    body: { email: reader.email, password: READER_PASSWORD }
  });
  assert.equal(locked.status, 429);
  assert.match(locked.data.message, /verrouillé/);
  assert.equal(locked.data.token, undefined);

  await env.models.User.update(
    { loginLockedUntil: new Date(Date.now() - 1000) },
    { where: { id: reader.id } }
  );
  const unlocked = await env.request('POST', '/auth/login', {
    body: { email: reader.email, password: READER_PASSWORD }
  });
  assert.equal(unlocked.status, 200);
  await reader.reload();
  assert.equal(reader.loginFailedAttempts, 0);
  assert.equal(reader.loginLockedUntil, null);
});

test('les échecs de connexion lecteur et admin sont journalisés sans secret', async () => {
  const env = await ready;
  const unknown = await env.request('POST', '/auth/login', {
    body: { email: 'inconnu-journal@exemple.test', password: 'SecretInconnu2026!' }
  });
  assert.equal(unknown.status, 401);

  const reader = await env.createReader({ email: 'journal-lecteur@exemple.test' });
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await env.request('POST', '/auth/login', {
      body: { email: reader.email, password: `MauvaisJournal${attempt}!` }
    });
    assert.equal(response.status, 401);
  }
  const readerEvents = await env.models.SecurityEvent.findAll({
    where: { type: 'reader_login_failed' },
    order: [['id', 'ASC']]
  });
  assert.equal(readerEvents.length, 6);
  assert.equal(readerEvents[0].reason, 'unknown_account');
  assert.equal(readerEvents[0].metadata.accountId, null);
  assert.equal(readerEvents[1].reason, 'invalid_password');
  assert.equal(readerEvents[1].metadata.accountId, reader.id);
  assert.equal(readerEvents[1].metadata.attempts, 1);
  assert.equal(readerEvents[1].severity, 'warning');
  const readerLock = readerEvents.at(-1);
  assert.equal(readerLock.reason, 'account_lockout_triggered');
  assert.equal(readerLock.severity, 'high');
  assert.equal(readerLock.metadata.locked, true);
  assert.equal(readerLock.metadata.attempts, 5);
  assert.equal(readerLock.route, '/api/v1/auth/login');

  const admin = await env.createAdmin('ADMIN', { email: 'journal-admin@exemple.test' });
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await env.request('POST', '/admin/auth/login', {
      body: { email: admin.email, password: `MauvaisAdmin${attempt}!` }
    });
    assert.equal(response.status, 401);
  }
  const adminEvents = await env.models.SecurityEvent.findAll({
    where: { type: 'admin_login_failed' },
    order: [['id', 'ASC']]
  });
  assert.equal(adminEvents.length, 5);
  assert.equal(adminEvents[0].metadata.accountId, admin.id);
  const adminLock = adminEvents.at(-1);
  assert.equal(adminLock.reason, 'account_lockout_triggered');
  assert.equal(adminLock.severity, 'high');
  assert.equal(adminLock.metadata.locked, true);
  assert.equal(adminLock.route, '/api/v1/admin/auth/login');

  const serialized = JSON.stringify([
    ...readerEvents.map((event) => event.metadata),
    ...adminEvents.map((event) => event.metadata)
  ]);
  assert.doesNotMatch(serialized, /Mauvais|SecretInconnu|@exemple\.test/,
    'aucun mot de passe ni e-mail ne doit entrer dans le journal');
  assert.equal(await env.models.AuditLog.count(), 0, 'aucune connexion réussie journalisée');
});

test('un compte verrouillé avec un mauvais mot de passe répond comme un compte inconnu', async () => {
  const env = await ready;
  const lockedReader = await env.createReader({
    email: 'verrouille-comparaison@exemple.test',
    loginLockedUntil: new Date(Date.now() + 15 * 60 * 1000),
    loginFailedAttempts: 0
  });

  const unknown = await env.request('POST', '/auth/login', {
    body: { email: 'inconnu-comparaison@exemple.test', password: 'MauvaisMotDePasse2026!' }
  });
  const locked = await env.request('POST', '/auth/login', {
    body: { email: lockedReader.email, password: 'MauvaisMotDePasse2026!' }
  });
  assert.equal(unknown.status, 401);
  assert.equal(locked.status, 401, 'un mauvais mot de passe ne doit pas révéler le verrouillage');
  assert.deepEqual(locked.data, unknown.data);
  assert.equal(locked.headers.get('retry-after'), unknown.headers.get('retry-after'));

  const correct = await env.request('POST', '/auth/login', {
    body: { email: lockedReader.email, password: READER_PASSWORD }
  });
  assert.equal(correct.status, 429, 'les bons identifiants d’un compte verrouillé donnent 429');
  assert.match(correct.data.message, /verrouillé/);
  assert.equal(correct.data.token, undefined);
  assert.equal(locked.data.token, undefined);

  await lockedReader.reload();
  assert.equal(lockedReader.loginFailedAttempts, 0, 'un essai sur un compte verrouillé ne modifie pas le compteur');
  assert.ok(new Date(lockedReader.loginLockedUntil) > new Date(), 'le verrouillage reste actif');
});

test('le code de vérification e-mail est écrit en base, envoyé, puis consommé', async () => {
  const env = await ready;
  const reader = await env.createReader({ email: 'verif@exemple.test', emailVerifiedAt: null });

  const requested = await env.request('POST', '/auth/email/request-code', {
    body: { email: 'verif@exemple.test', language: 'fr' }
  });
  assert.equal(requested.status, 202);
  assert.deepEqual(requested.data, {
    message: GENERIC_EMAIL_VERIFICATION_MESSAGE,
    retryAfterSeconds: 60,
    expiresInSeconds: 600
  });

  const challenge = await env.models.EmailAuthChallenge.findOne({
    where: { email: 'verif@exemple.test', purpose: 'VERIFY_EMAIL' }
  });
  assert.ok(challenge, 'le défi est écrit en base');
  assert.equal(challenge.role, 'READER');
  assert.equal(challenge.failedAttempts, 0);
  assert.equal(challenge.maxAttempts, 5);
  assert.equal(challenge.verifiedAt, null);
  assert.equal(challenge.consumedAt, null);
  assert.match(challenge.codeHash, /^[a-f0-9]{64}$/, 'le code est stocké haché');
  const lifetimeMs = new Date(challenge.expiresAt) - Date.now();
  assert.ok(lifetimeMs > 9.5 * 60 * 1000 && lifetimeMs <= 10 * 60 * 1000, 'le code vit 10 minutes');

  assert.equal(env.outbox.length, 1);
  const mail = env.outbox[0];
  assert.equal(mail.type, 'code');
  assert.equal(mail.email, 'verif@exemple.test');
  assert.equal(mail.purpose, 'VERIFY_EMAIL');
  assert.equal(mail.language, 'fr');
  assert.match(mail.code, /^\d{6}$/);

  const tooSoon = await env.request('POST', '/auth/email/request-code', {
    body: { email: 'verif@exemple.test', language: 'fr' }
  });
  assert.equal(tooSoon.status, 202, 'un renvoi trop rapide reste une réponse générique');
  assert.deepEqual(tooSoon.data, requested.data);
  assert.equal(env.outbox.length, 1, 'aucun second e-mail');
  assert.equal(await env.models.EmailAuthChallenge.count(), 1, 'aucun second défi');

  const wrongCode = mail.code === '000000' ? '111111' : '000000';
  const wrong = await env.request('POST', '/auth/email/verify-code', {
    body: { email: 'verif@exemple.test', code: wrongCode }
  });
  assert.equal(wrong.status, 400);
  assert.deepEqual(wrong.data, { message: 'Code incorrect.', codeStatus: 'invalid' });
  assert.equal((await challenge.reload()).failedAttempts, 1);
  await reader.reload();
  assert.equal(reader.emailVerifiedAt, null, 'un code faux ne vérifie rien');

  const verified = await env.request('POST', '/auth/email/verify-code', {
    body: { email: 'verif@exemple.test', code: mail.code }
  });
  assert.equal(verified.status, 200);
  assert.deepEqual(verified.data, {
    message: 'Adresse e-mail vérifiée. Vous pouvez maintenant vous connecter.'
  });

  const freshReader = await env.models.User.findByPk(reader.id);
  assert.ok(freshReader.emailVerifiedAt instanceof Date);
  const freshChallenge = await env.models.EmailAuthChallenge.findByPk(challenge.id);
  assert.ok(freshChallenge.verifiedAt instanceof Date);
  assert.ok(freshChallenge.consumedAt instanceof Date);
  const audit = await env.models.AuditLog.findOne({ where: { action: 'VERIFY_EMAIL' } });
  assert.equal(audit.entityId, String(reader.id));

  const alreadyVerified = await env.request('POST', '/auth/email/request-code', {
    body: { email: 'verif@exemple.test', language: 'fr' }
  });
  assert.equal(alreadyVerified.status, 202);
  assert.deepEqual(alreadyVerified.data, requested.data);

  const unknownAccount = await env.request('POST', '/auth/email/request-code', {
    body: { email: 'personne@exemple.test', language: 'fr' }
  });
  assert.equal(unknownAccount.status, 202);
  assert.deepEqual(unknownAccount.data, requested.data);
  assert.equal(env.outbox.length, 1, 'aucun e-mail pour un compte déjà vérifié ou inconnu');
  assert.equal(await env.models.EmailAuthChallenge.count(), 1, 'aucun défi pour un compte déjà vérifié ou inconnu');

  const unknownVerify = await env.request('POST', '/auth/email/verify-code', {
    body: { email: 'personne@exemple.test', code: '000000' }
  });
  assert.equal(unknownVerify.status, 400);
  assert.deepEqual(unknownVerify.data, { message: 'Code incorrect.', codeStatus: 'invalid' });
  const alreadyVerifiedVerify = await env.request('POST', '/auth/email/verify-code', {
    body: { email: 'verif@exemple.test', code: '000000' }
  });
  assert.equal(alreadyVerifiedVerify.status, 400);
  assert.deepEqual(alreadyVerifiedVerify.data, unknownVerify.data, 'même réponse pour un compte inconnu ou déjà vérifié');
});

test('la réinitialisation par code change le mot de passe, monte tokenVersion et refuse le rejeu', async () => {
  const env = await ready;
  const reader = await env.createReader({ email: 'reset@exemple.test' });

  const requested = await env.request('POST', '/auth/password/request-code', {
    body: { email: 'reset@exemple.test', language: 'fr', accountType: 'reader' }
  });
  assert.equal(requested.status, 202);
  assert.deepEqual(requested.data, { message: GENERIC_RESET_MESSAGE });

  const challenge = await env.models.EmailAuthChallenge.findOne({
    where: { email: 'reset@exemple.test', purpose: 'PASSWORD_RESET' }
  });
  assert.ok(challenge);
  assert.equal(challenge.role, 'READER');
  assert.equal(challenge.maxAttempts, 5);
  assert.equal(env.outbox.length, 1);
  const mail = env.outbox[0];
  assert.equal(mail.purpose, 'PASSWORD_RESET');
  assert.match(mail.code, /^\d{6}$/);

  // Anti-énumération : un compte inconnu reçoit la même réponse et aucun défi.
  const unknown = await env.request('POST', '/auth/password/request-code', {
    body: { email: 'inconnu@exemple.test', language: 'fr', accountType: 'reader' }
  });
  assert.equal(unknown.status, 202);
  assert.deepEqual(unknown.data, { message: GENERIC_RESET_MESSAGE });
  assert.equal(env.outbox.length, 1, 'aucun e-mail pour un compte inconnu');
  assert.equal(await env.models.EmailAuthChallenge.count(), 1);

  const wrongCode = mail.code === '000000' ? '111111' : '000000';
  const wrong = await env.request('POST', '/auth/password/verify-code', {
    body: { email: 'reset@exemple.test', code: wrongCode, accountType: 'reader' }
  });
  assert.equal(wrong.status, 400);
  assert.deepEqual(wrong.data, { message: 'Code incorrect.', codeStatus: 'invalid' });
  assert.equal((await challenge.reload()).failedAttempts, 1);

  const verified = await env.request('POST', '/auth/password/verify-code', {
    body: { email: 'reset@exemple.test', code: mail.code, accountType: 'reader' }
  });
  assert.equal(verified.status, 200);
  assert.equal(verified.data.expiresInSeconds, 900);
  const claims = jwt.verify(verified.data.resetToken, JWT_SECRET);
  assert.equal(claims.purpose, 'PASSWORD_RESET');
  assert.equal(claims.email, 'reset@exemple.test');
  assert.equal(claims.accountType, 'reader');
  assert.equal(claims.challengeId, challenge.id);

  const reset = await env.request('POST', '/auth/password/reset', {
    token: verified.data.resetToken,
    body: { email: 'reset@exemple.test', password: RESET_PASSWORD, accountType: 'reader' }
  });
  assert.equal(reset.status, 200);
  assert.deepEqual(reset.data, { message: 'Votre mot de passe a été modifié. Vous pouvez vous connecter.' });

  const fresh = await env.models.User.findByPk(reader.id);
  assert.equal(fresh.tokenVersion, 1, 'toutes les sessions existantes sont invalidées');
  assert.equal(await env.verifyPassword(READER_PASSWORD, fresh.passwordHash), false);
  assert.equal(await env.verifyPassword(RESET_PASSWORD, fresh.passwordHash), true);
  assert.ok((await env.models.EmailAuthChallenge.findByPk(challenge.id)).consumedAt instanceof Date);
  assert.equal((await env.models.AuditLog.findAll({ where: { action: 'PASSWORD_RESET' } })).length, 1);

  const replay = await env.request('POST', '/auth/password/reset', {
    token: verified.data.resetToken,
    body: { email: 'reset@exemple.test', password: RESET_PASSWORD, accountType: 'reader' }
  });
  assert.equal(replay.status, 401);
  assert.equal(replay.data.message, 'Le code de réinitialisation est invalide, expiré ou déjà utilisé.');

  const oldPassword = await env.request('POST', '/auth/login', {
    body: { email: 'reset@exemple.test', password: READER_PASSWORD }
  });
  assert.equal(oldPassword.status, 401, 'l’ancien mot de passe ne fonctionne plus');

  const newPassword = await env.request('POST', '/auth/login', {
    body: { email: 'reset@exemple.test', password: RESET_PASSWORD }
  });
  assert.equal(newPassword.status, 200);
  const newSession = findCookie(responseCookies(newPassword), 'stories_sid');
  assert.ok(newSession);
  assert.equal(jwt.verify(cookieValue(newSession), JWT_SECRET).tokenVersion, 1);
});

test('changer son mot de passe invalide le jeton existant et refuse un rôle admin', async () => {
  const env = await ready;
  const reader = await env.createReader({ email: 'change@exemple.test' });
  const token = env.tokenFor(reader);

  const wrongCurrent = await env.request('POST', '/auth/password/change', {
    token,
    body: { currentPassword: 'MauvaisMotDePasse2026!', newPassword: CHANGED_PASSWORD }
  });
  assert.equal(wrongCurrent.status, 400);
  assert.deepEqual(wrongCurrent.data, { message: 'Le mot de passe actuel est incorrect.' });
  await reader.reload();
  assert.equal(reader.tokenVersion, 0, 'un mot de passe actuel faux ne change rien');

  const changed = await env.request('POST', '/auth/password/change', {
    token,
    body: { currentPassword: READER_PASSWORD, newPassword: CHANGED_PASSWORD }
  });
  assert.equal(changed.status, 200);
  assert.deepEqual(changed.data, { message: 'Le mot de passe a été modifié. Reconnectez-vous.' });

  const fresh = await env.models.User.findByPk(reader.id);
  assert.equal(fresh.tokenVersion, 1);
  assert.equal(await env.verifyPassword(CHANGED_PASSWORD, fresh.passwordHash), true);
  const audit = await env.models.AuditLog.findOne({ where: { action: 'PASSWORD_CHANGED' } });
  assert.equal(audit.entityId, String(reader.id));

  const staleToken = await env.request('GET', '/auth/me', { token });
  assert.equal(staleToken.status, 401, 'le jeton d’avant le changement ne sert plus');
  assert.equal(staleToken.data.message, 'Identifiants invalides ou compte indisponible.');

  const login = await env.request('POST', '/auth/login', {
    body: { email: 'change@exemple.test', password: CHANGED_PASSWORD }
  });
  assert.equal(login.status, 200);
  const loginSession = findCookie(responseCookies(login), 'stories_sid');
  assert.ok(loginSession);
  assert.equal(jwt.verify(cookieValue(loginSession), JWT_SECRET).tokenVersion, 1);

  const me = await env.request('GET', '/auth/me', { cookie: cookieHeader(responseCookies(login)) });
  assert.equal(me.status, 200);
  assert.equal(me.data.user.id, reader.id);
  assert.deepEqual(me.data.subscriptions, []);
  assert.ok(me.data.csrfToken, 'le jeton CSRF est rappelé pour la session courante');

  const admin = await env.createAdmin('ADMIN', { email: 'admin-change@exemple.test' });
  const adminToken = env.tokenFor(admin);
  const adminOnPublic = await env.request('POST', '/auth/password/change', {
    token: adminToken,
    body: { currentPassword: READER_PASSWORD, newPassword: CHANGED_PASSWORD }
  });
  assert.equal(adminOnPublic.status, 403);
  assert.equal(adminOnPublic.data.message, 'Cette session est réservée au sous-domaine administrateur.');
  await admin.reload();
  assert.equal(admin.tokenVersion, 0);
  assert.equal(await env.verifyPassword(READER_PASSWORD, admin.passwordHash), true);
});

test('une session par cookie authentifie /auth/me et exige le jeton CSRF sur les mutations', async () => {
  const env = await ready;
  const reader = await env.createReader({ email: 'cookie@exemple.test' });
  const login = await env.request('POST', '/auth/login', {
    body: { email: reader.email, password: READER_PASSWORD }
  });
  assert.equal(login.status, 200);
  const cookies = responseCookies(login);
  const cookie = cookieHeader(cookies);
  const csrf = cookieValue(findCookie(cookies, 'stories_csrf'));

  const me = await env.request('GET', '/auth/me', { cookie });
  assert.equal(me.status, 200, JSON.stringify(me.data));
  assert.equal(me.data.user.id, reader.id);
  assert.equal(me.data.csrfToken, csrf);

  const body = { currentPassword: READER_PASSWORD, newPassword: CHANGED_PASSWORD };
  const withoutCsrf = await env.request('POST', '/auth/password/change', { cookie, body });
  assert.equal(withoutCsrf.status, 403);
  assert.equal(withoutCsrf.data.code, 'CSRF_INVALID');

  const wrongCsrf = await env.request('POST', '/auth/password/change', {
    cookie,
    body,
    headers: { 'X-CSRF-Token': 'mauvais-jeton' }
  });
  assert.equal(wrongCsrf.status, 403);
  assert.equal(wrongCsrf.data.code, 'CSRF_INVALID');

  const changed = await env.request('POST', '/auth/password/change', {
    cookie,
    body,
    headers: { 'X-CSRF-Token': csrf }
  });
  assert.equal(changed.status, 200, JSON.stringify(changed.data));
  const cleared = responseCookies(changed);
  for (const name of ['stories_sid', 'stories_csrf']) {
    const line = findCookie(cleared, name);
    assert.ok(line, `${name} doit être effacé`);
    assert.match(line, /^[^=]+=;/);
    assert.match(line, /Expires=Thu, 01 Jan 1970/i);
  }
  const fresh = await env.models.User.findByPk(reader.id);
  assert.equal(fresh.tokenVersion, 1);
  const stale = await env.request('GET', '/auth/me', { cookie });
  assert.equal(stale.status, 401);
});

test('la déconnexion efface les cookies de session même sans jeton CSRF ou avec un jeton périmé', async () => {
  const env = await ready;
  const reader = await env.createReader({ email: 'logout@exemple.test' });
  const login = await env.request('POST', '/auth/login', {
    body: { email: reader.email, password: READER_PASSWORD }
  });
  assert.equal(login.status, 200);
  const cookies = responseCookies(login);
  const cookie = cookieHeader(cookies);
  const csrf = cookieValue(findCookie(cookies, 'stories_csrf'));

  function assertCookiesCleared(cleared) {
    for (const name of ['stories_sid', 'stories_csrf']) {
      const line = findCookie(cleared, name);
      assert.ok(line, `${name} doit être effacé`);
      assert.match(line, /^[^=]+=;/);
      assert.match(line, /Expires=Thu, 01 Jan 1970/i);
    }
    const session = findCookie(cleared, 'stories_sid');
    assert.match(session, /;\s*HttpOnly/i, 'le cookie de session effacé reste HttpOnly');
  }

  // Onglet qui n'a pas le jeton CSRF courant : la déconnexion doit aboutir
  // quand même et effacer les deux cookies.
  const withoutCsrf = await env.request('POST', '/auth/logout', { cookie, body: {} });
  assert.equal(withoutCsrf.status, 204, JSON.stringify(withoutCsrf.data));
  assertCookiesCleared(responseCookies(withoutCsrf));

  // Une connexion dans un autre onglet a remplacé le cookie CSRF : l'ancien
  // jeton envoyé par cet onglet est périmé, mais la déconnexion doit effacer
  // les cookies de la session courante.
  const otherTabLogin = await env.request('POST', '/auth/login', {
    body: { email: reader.email, password: READER_PASSWORD }
  });
  assert.equal(otherTabLogin.status, 200);
  const otherTabCookie = cookieHeader(responseCookies(otherTabLogin));
  const staleCsrf = await env.request('POST', '/auth/logout', {
    cookie: otherTabCookie,
    body: {},
    headers: { 'X-CSRF-Token': csrf }
  });
  assert.equal(staleCsrf.status, 204, JSON.stringify(staleCsrf.data));
  assertCookiesCleared(responseCookies(staleCsrf));

  // Le jeton CSRF valide reste accepté et les cookies sont effacés.
  const validCsrf = await env.request('POST', '/auth/logout', {
    cookie,
    headers: { 'X-CSRF-Token': csrf }
  });
  assert.equal(validCsrf.status, 204, JSON.stringify(validCsrf.data));
  assertCookiesCleared(responseCookies(validCsrf));
});

test('la déconnexion révoque le jeton copié sans déconnecter les autres appareils', async () => {
  const env = await ready;
  const reader = await env.createReader({ email: 'revoque@exemple.test' });

  const firstLogin = await env.request('POST', '/auth/login', {
    body: { email: reader.email, password: READER_PASSWORD }
  });
  const secondLogin = await env.request('POST', '/auth/login', {
    body: { email: reader.email, password: READER_PASSWORD }
  });
  assert.equal(firstLogin.status, 200);
  assert.equal(secondLogin.status, 200);
  assert.equal(firstLogin.data.user.revokedSessions, undefined, 'la liste de révocation ne fuit pas');

  const firstCookies = responseCookies(firstLogin);
  const secondCookies = responseCookies(secondLogin);
  const firstToken = cookieValue(findCookie(firstCookies, 'stories_sid'));
  const secondToken = cookieValue(findCookie(secondCookies, 'stories_sid'));
  assert.notEqual(jwt.verify(firstToken, JWT_SECRET).jti, jwt.verify(secondToken, JWT_SECRET).jti);

  assert.equal((await env.request('GET', '/auth/me', { token: firstToken })).status, 200);
  assert.equal((await env.request('GET', '/auth/me', { token: secondToken })).status, 200);

  const loggedOut = await env.request('POST', '/auth/logout', {
    cookie: cookieHeader(firstCookies)
  });
  assert.equal(loggedOut.status, 204);

  // Le JWT copié avant la déconnexion ne fonctionne plus, ni en Bearer ni en cookie.
  const copiedBearer = await env.request('GET', '/auth/me', { token: firstToken });
  assert.equal(copiedBearer.status, 401);
  const copiedCookie = await env.request('GET', '/auth/me', {
    cookie: `stories_sid=${encodeURIComponent(firstToken)}`
  });
  assert.equal(copiedCookie.status, 401);

  // La session de l'autre appareil reste valide.
  const otherDevice = await env.request('GET', '/auth/me', { token: secondToken });
  assert.equal(otherDevice.status, 200, JSON.stringify(otherDevice.data));
  assert.equal(otherDevice.data.user.id, reader.id);

  const fresh = await env.models.User.findByPk(reader.id);
  const revokedJtis = fresh.revokedSessions.map((entry) => entry.jti);
  assert.ok(revokedJtis.includes(jwt.verify(firstToken, JWT_SECRET).jti));
  assert.equal(revokedJtis.includes(jwt.verify(secondToken, JWT_SECRET).jti), false);

  // Une déconnexion avec le jeton Bearer révoque aussi cette session précise.
  const logoutSecond = await env.request('POST', '/auth/logout', { token: secondToken });
  assert.equal(logoutSecond.status, 204);
  assert.equal((await env.request('GET', '/auth/me', { token: secondToken })).status, 401);
});

test('le logout journalise un événement de sécurité lors de la révocation de la session', async () => {
  const env = await ready;
  const reader = await env.createReader({ email: 'audit-logout@exemple.test' });
  const login = await env.request('POST', '/auth/login', {
    body: { email: reader.email, password: READER_PASSWORD }
  });
  assert.equal(login.status, 200);
  const cookies = responseCookies(login);
  const token = cookieValue(findCookie(cookies, 'stories_sid'));
  const { jti } = jwt.verify(token, JWT_SECRET);

  const logout = await env.request('POST', '/auth/logout', { cookie: cookieHeader(cookies) });
  assert.equal(logout.status, 204);

  const events = await env.models.SecurityEvent.findAll({ where: { type: 'session_revoked' } });
  assert.equal(events.length, 1);
  assert.equal(events[0].userId, reader.id);
  assert.equal(events[0].severity, 'info');
  assert.equal(events[0].route, '/api/v1/auth/logout');
  assert.equal(events[0].method, 'POST');
  assert.equal(events[0].metadata.jti, jti);

  // Un second logout avec la même session déjà révoquée ne crée pas de doublon.
  const repeated = await env.request('POST', '/auth/logout', { cookie: cookieHeader(cookies) });
  assert.equal(repeated.status, 204);
  assert.equal(await env.models.SecurityEvent.count({ where: { type: 'session_revoked' } }), 1);
});

test('le nettoyage supprime les révocations expirées et garde les sessions actives', async () => {
  const env = await ready;
  const reader = await env.createReader({ email: 'nettoyage-sessions@exemple.test' });
  const now = Math.floor(Date.now() / 1000);
  await env.models.User.update({
    revokedSessions: [
      { jti: 'expiree-1', exp: now - 3600 },
      { jti: 'active-1', exp: now + 3600 },
      { jti: 'expiree-2', exp: now - 1 }
    ]
  }, { where: { id: reader.id } });

  const { cleanupExpiredRevokedSessions } = require('../utils/sessionRevocation');
  const result = await cleanupExpiredRevokedSessions(env.models.User, { nowSeconds: now });

  assert.equal(result.users, 1);
  assert.equal(result.entries, 2);
  const fresh = await env.models.User.findByPk(reader.id);
  assert.deepEqual(fresh.revokedSessions, [{ jti: 'active-1', exp: now + 3600 }]);
});

test('la connexion administrateur par code pose le cookie de session HttpOnly', async () => {
  const env = await ready;
  const admin = await env.createAdmin('SUPER_ADMIN', { email: 'cookie-admin@exemple.test' });

  const requested = await env.request('POST', '/admin/auth/login', {
    body: { email: admin.email, password: READER_PASSWORD }
  });
  assert.equal(requested.status, 202);
  const mail = env.outbox.filter((entry) => entry.type === 'code' && entry.purpose === 'ADMIN_LOGIN').at(-1);
  assert.ok(mail);

  const verified = await env.request('POST', '/admin/auth/verify-code', {
    body: { email: admin.email, code: mail.code }
  });
  assert.equal(verified.status, 200, JSON.stringify(verified.data));
  assert.equal(verified.data.token, undefined);
  assert.equal(verified.data.user.id, admin.id);
  const cookies = responseCookies(verified);
  const sessionCookie = findCookie(cookies, 'stories_sid');
  assert.ok(sessionCookie);
  assert.match(sessionCookie, /;\s*HttpOnly/i);
  assert.match(sessionCookie, /;\s*SameSite=Lax/i);
  const claims = jwt.verify(cookieValue(sessionCookie), JWT_SECRET);
  assert.equal(claims.aud, 'admin');
  assert.equal(verified.data.csrfToken, cookieValue(findCookie(cookies, 'stories_csrf')));

  const list = await env.request('GET', '/admin/users', { cookie: cookieHeader(cookies) });
  assert.equal(list.status, 200, JSON.stringify(list.data));
  assert.ok(list.data.some((user) => user.id === admin.id));
});

test('tokenVersion invalide une session périmée', async () => {
  const env = await ready;
  const reader = await env.createReader({ email: 'sessions@exemple.test' });
  const token = env.tokenFor(reader);

  assert.equal((await env.request('GET', '/auth/me', { token })).status, 200);

  await env.models.User.update({ tokenVersion: 2 }, { where: { id: reader.id } });
  const stale = await env.request('GET', '/auth/me', { token });
  assert.equal(stale.status, 401);
  assert.equal(stale.data.message, 'Identifiants invalides ou compte indisponible.');

  const freshUser = await env.models.User.findByPk(reader.id);
  const freshToken = env.tokenFor(freshUser);
  assert.equal((await env.request('GET', '/auth/me', { token: freshToken })).status, 200);
});

test('un lecteur marqué peut changer son mot de passe, un administrateur reste bloqué', async () => {
  const env = await ready;

  // Le drapeau bloque le lecteur partout SAUF la route qui le corrige : un mot
  // de passe actuel faux reçoit 400, jamais 403 de blocage.
  const reader = await env.createReader({
    email: 'lecteur-marque@exemple.test',
    mustChangePassword: true
  });
  const readerToken = env.tokenFor(reader);

  const readerMe = await env.request('GET', '/auth/me', { token: readerToken });
  assert.equal(readerMe.status, 200, 'auth/me reste ouvert');
  assert.equal(readerMe.data.user.id, reader.id);

  const wrongCurrent = await env.request('POST', '/auth/password/change', {
    token: readerToken,
    body: { currentPassword: 'MauvaisMotDePasse2026!', newPassword: CHANGED_PASSWORD }
  });
  assert.equal(wrongCurrent.status, 400, 'la route de changement est atteignable, pas bloquée');
  assert.deepEqual(wrongCurrent.data, { message: 'Le mot de passe actuel est incorrect.' });
  const untouched = await env.models.User.findByPk(reader.id);
  assert.equal(untouched.mustChangePassword, true, 'un échec ne change rien');
  assert.equal(untouched.tokenVersion, 0);

  const readerChanged = await env.request('POST', '/auth/password/change', {
    token: readerToken,
    body: { currentPassword: READER_PASSWORD, newPassword: CHANGED_PASSWORD }
  });
  assert.equal(readerChanged.status, 200, 'un lecteur marqué peut changer son mot de passe');
  assert.deepEqual(readerChanged.data, { message: 'Le mot de passe a été modifié. Reconnectez-vous.' });

  const freshReader = await env.models.User.findByPk(reader.id);
  assert.equal(freshReader.mustChangePassword, false, 'l’exigence est satisfaite');
  assert.equal(freshReader.tokenVersion, 1);
  assert.equal(await env.verifyPassword(CHANGED_PASSWORD, freshReader.passwordHash), true);
  const readerAudit = await env.models.AuditLog.findOne({ where: { action: 'PASSWORD_CHANGED' } });
  assert.equal(readerAudit.entityId, String(reader.id));

  // Un compte administrateur amorcé, lui, reste bloqué sur les routes admin
  // jusqu'à ce que `/admin/superadmin/change-password` lève le drapeau.
  const superAdmin = await env.createAdmin('SUPER_ADMIN', {
    email: 'root-marque@exemple.test',
    mustChangePassword: true
  });
  const superToken = env.tokenFor(superAdmin);

  const blocked = await env.request('GET', '/admin/users', { token: superToken });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.code, 'PASSWORD_CHANGE_REQUIRED');
  assert.equal(blocked.data.message, 'Un changement de mot de passe est obligatoire avant de continuer.');

  const changed = await env.request('POST', '/admin/superadmin/change-password', {
    token: superToken,
    body: { currentPassword: READER_PASSWORD, newPassword: CHANGED_PASSWORD }
  });
  assert.equal(changed.status, 200, JSON.stringify(changed.data));
  assert.deepEqual(changed.data, {
    message: 'Mot de passe modifié. Reconnectez-vous avec votre nouveau mot de passe.'
  });

  const freshAdmin = await env.models.User.findByPk(superAdmin.id);
  assert.equal(freshAdmin.mustChangePassword, false, 'le drapeau est levé');
  assert.equal(freshAdmin.tokenVersion, 1);
  assert.equal(await env.verifyPassword(CHANGED_PASSWORD, freshAdmin.passwordHash), true);
  assert.equal(
    (await env.models.AuditLog.findAll({ where: { action: 'SUPERADMIN_PASSWORD_CHANGED' } })).length,
    1
  );
  assert.equal(env.outbox.some((mail) => mail.type === 'email' &&
    mail.purpose === 'superadmin-password-changed' &&
    mail.to === 'root-marque@exemple.test'), true);

  const staleToken = await env.request('GET', '/admin/users', { token: superToken });
  assert.equal(staleToken.status, 401, 'le jeton d’avant le changement ne sert plus');

  const freshToken = env.tokenFor(freshAdmin);
  const list = await env.request('GET', '/admin/users', { token: freshToken });
  assert.equal(list.status, 200);
  assert.equal(Array.isArray(list.data), true);
  assert.equal(list.data.some((user) => user.id === superAdmin.id), true);
  assert.equal(list.data.some((user) => user.id === reader.id), true);
  assert.equal(list.data.every((user) => user.passwordHash === undefined), true);
});

test('une invitation administrateur crée un défi ADMIN_REGISTER avec un code à 8 chiffres', async () => {
  const env = await ready;
  const superAdmin = await env.createAdmin('SUPER_ADMIN', { email: 'root@exemple.test' });
  const editor = await env.createAdmin('EDITOR', { email: 'editeur@exemple.test' });
  const existing = await env.createAdmin('REVIEWER', { email: 'deja@exemple.test' });
  const superToken = env.tokenFor(superAdmin);
  const editorToken = env.tokenFor(editor);
  const body = {
    email: 'invitee@exemple.test',
    firstName: 'Nadia',
    lastName: 'Editrice',
    role: 'EDITOR',
    language: 'fr'
  };

  const invited = await env.request('POST', '/admin/auth/invitations', { token: superToken, body });
  assert.equal(invited.status, 202);
  assert.equal(invited.data.expiresInSeconds, 600);
  assert.equal(invited.data.retryAfterSeconds, 60);
  assert.match(invited.data.message, /Invitation envoyée/);

  const challenge = await env.models.EmailAuthChallenge.findOne({
    where: { email: 'invitee@exemple.test', purpose: 'ADMIN_REGISTER' }
  });
  assert.ok(challenge, 'le défi est écrit en base');
  assert.equal(challenge.role, 'EDITOR');
  assert.equal(challenge.maxAttempts, 3);
  assert.equal(challenge.failedAttempts, 0);
  assert.match(challenge.codeHash, /^[a-f0-9]{64}$/);

  assert.equal(env.outbox.length, 1);
  const mail = env.outbox[0];
  assert.equal(mail.type, 'code');
  assert.equal(mail.purpose, 'ADMIN_REGISTER');
  assert.equal(mail.email, 'invitee@exemple.test');
  assert.equal(mail.language, 'fr');
  assert.match(mail.code, /^\d{8}$/);

  const audit = await env.models.AuditLog.findOne({ where: { action: 'INVITE_EDITOR' } });
  assert.equal(audit.entityId, 'invitee@exemple.test');
  assert.equal(audit.userId, superAdmin.id);
  assert.equal(audit.metadata.role, 'EDITOR');

  const notSuperAdmin = await env.request('POST', '/admin/auth/invitations', {
    token: editorToken,
    body: { ...body, email: 'autre@exemple.test' }
  });
  assert.equal(notSuperAdmin.status, 403);
  assert.equal(notSuperAdmin.data.message, 'Rôle non autorisé.');

  const anonymous = await env.request('POST', '/admin/auth/invitations', {
    body: { ...body, email: 'anonyme@exemple.test' }
  });
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.data.message, 'Authentification requise.');

  const tooSoon = await env.request('POST', '/admin/auth/invitations', { token: superToken, body });
  assert.equal(tooSoon.status, 429);
  const retryAfter = Number(tooSoon.headers.get('retry-after'));
  assert.ok(Number.isInteger(retryAfter) && retryAfter > 0 && retryAfter <= 60,
    `Retry-After inattendu : ${retryAfter}`);
  assert.equal(await env.models.EmailAuthChallenge.count(), 1, 'aucune invitation dupliquée');

  const duplicateAccount = await env.request('POST', '/admin/auth/invitations', {
    token: superToken,
    body: { ...body, email: existing.email }
  });
  assert.equal(duplicateAccount.status, 409);
  assert.equal(duplicateAccount.data.message, env.DUPLICATE_EMAIL_MESSAGE);
  assert.equal(await env.models.EmailAuthChallenge.count(), 1, 'aucun défi pour une adresse déjà utilisée');
  await existing.reload();
  assert.equal(existing.role, 'REVIEWER');
});

test('un changement de rôle invalide les jetons administrateur existants', async () => {
  const env = await ready;
  const superAdmin = await env.createAdmin('SUPER_ADMIN', { email: 'racine@exemple.test' });
  const editor = await env.createAdmin('EDITOR', { email: 'promu@exemple.test' });
  const superToken = env.tokenFor(superAdmin);
  const editorToken = env.tokenFor(editor);

  const changed = await env.request('PATCH', `/admin/users/${editor.id}/role`, {
    token: superToken,
    body: { role: 'ADMIN' }
  });
  assert.equal(changed.status, 200);
  assert.equal(changed.data.user.id, editor.id);
  assert.equal(changed.data.user.role, 'ADMIN');
  assert.equal(changed.data.user.passwordHash, undefined);

  const fresh = await env.models.User.findByPk(editor.id);
  assert.equal(fresh.role, 'ADMIN');
  assert.equal(fresh.tokenVersion, 1, 'la promotion invalide les sessions existantes');

  const stale = await env.request('GET', '/auth/me', { token: editorToken });
  assert.equal(stale.status, 401);

  const audit = await env.models.AuditLog.findOne({ where: { action: 'USER_ROLE_CHANGED' } });
  assert.equal(audit.entityId, String(editor.id));
  assert.deepEqual(audit.metadata, { previousRole: 'EDITOR', role: 'ADMIN' });
});
