'use strict';

process.env.EMAIL_UNSUBSCRIBE_SECRET = process.env.EMAIL_UNSUBSCRIBE_SECRET
  || 'unsubscribe-integration-secret-that-is-long-enough';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const express = require('express');
const { Op } = require('sequelize');
const models = require('../models');
const unsubscribe = require('../utils/unsubscribe');
const email = require('../utils/email');
const sentEmails = [];
const originalSendTemplateEmail = email.sendTemplateEmail;
// Le processeur capture `sendTemplateEmail` au chargement : la doublure doit
// être installée avant de le require.
email.sendTemplateEmail = async ({ to, userId, templateCode, preferenceCategory }) => {
  sentEmails.push({ to, userId, templateCode, preferenceCategory });
  return true;
};
const { enqueueTemplateEmails } = require('../utils/emailQueue');
const { processDueReminders } = require('../utils/reminders');
const router = require('../routes/emailPreferences');

const { User, ScheduledReminder, sequelize } = models;
const users = [];
let server;
let baseUrl;

function suffix() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

async function createReader(name = 'Lecteur') {
  const user = await User.create({
    firstName: name,
    lastName: 'Test',
    email: `unsubscribe-${suffix()}@example.test`,
    passwordHash: 'unsubscribe-test-hash',
    role: 'READER',
    status: 'ACTIVE',
    language: 'fr',
    emailVerifiedAt: new Date(),
    emailPreferences: { marketing: true, reminders: true }
  });
  users.push(user);
  return user;
}

function request(method, path) {
  return new Promise((resolve, reject) => {
    const req = http.request(`${baseUrl}${path}`, {
      method,
      agent: false,
      headers: { 'Accept-Language': 'fr', Connection: 'close' }
    }, (response) => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { text += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, text, headers: response.headers }));
    });
    req.setTimeout(15000, () => req.destroy(new Error('Unsubscribe test request timed out.')));
    req.on('error', reject);
    req.end();
  });
}

test.before(async () => {
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  app.use('/api/v1', router);
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    res.status(error.status || 500).json({ message: error.message });
  });
  server = http.createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;
});

test.after(async () => {
  email.sendTemplateEmail = originalSendTemplateEmail;
  const ids = users.map((user) => user.id);
  if (ids.length) {
    await ScheduledReminder.destroy({ where: { userId: { [Op.in]: ids } } }).catch(() => {});
    await User.destroy({ where: { id: { [Op.in]: ids } } }).catch(() => {});
  }
  if (server) {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
  await sequelize.close().catch(() => {});
});

test('un jeton valide désinscrit le lecteur et met à jour ses préférences', async () => {
  const reader = await createReader('Valide');
  const token = unsubscribe.sign(reader.id, 'marketing');
  assert.ok(token);

  const response = await request('GET', `/email/unsubscribe?token=${encodeURIComponent(token)}`);
  assert.equal(response.status, 200);
  assert.match(response.headers['content-type'] || '', /text\/html/);
  assert.match(response.text, /Vos e-mails sont à jour/);

  const updated = await User.findByPk(reader.id);
  assert.equal(updated.emailPreferences.marketing, false);
  assert.equal(updated.emailPreferences.reminders, true, 'les rappels ne sont pas désactivés');
});

test('un jeton falsifié est refusé sans toucher aux préférences', async () => {
  const reader = await createReader('Falsifié');
  const token = unsubscribe.sign(reader.id, 'marketing');
  const forged = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`;

  const response = await request('GET', `/email/unsubscribe?token=${encodeURIComponent(forged)}`);
  assert.equal(response.status, 400);
  assert.match(response.text, /plus valide/);

  const unchanged = await User.findByPk(reader.id);
  assert.equal(unchanged.emailPreferences.marketing, true);
});

test('un jeton expiré est refusé sans toucher aux préférences', async () => {
  const reader = await createReader('Expiré');
  const issuedAt = Date.now() - (unsubscribe.DEFAULT_TTL_DAYS + 1) * 24 * 60 * 60 * 1000;
  const token = unsubscribe.sign(reader.id, 'marketing', issuedAt);

  const response = await request('GET', `/email/unsubscribe?token=${encodeURIComponent(token)}`);
  assert.equal(response.status, 400);
  assert.match(response.text, /plus valide/);

  const unchanged = await User.findByPk(reader.id);
  assert.equal(unchanged.emailPreferences.marketing, true);
});

test('POST one-click : désinscription persistée et annonce plus mise en file', async () => {
  const reader = await createReader('OneClick');
  const control = await createReader('Témoin');
  const token = unsubscribe.sign(reader.id, 'marketing');

  const response = await request('POST', `/email/unsubscribe?token=${encodeURIComponent(token)}`);
  assert.equal(response.status, 204);
  assert.equal(response.text, '');

  const updated = await User.findByPk(reader.id);
  assert.equal(updated.emailPreferences.marketing, false);

  // Même chemin que la publication d'une histoire : les préférences lues en
  // base doivent exclure le lecteur désinscrit, sans exclure le témoin.
  const recipients = await User.findAll({
    where: { id: { [Op.in]: [reader.id, control.id] } },
    attributes: ['id', 'firstName', 'language', 'emailPreferences']
  });
  const prefix = `unsubscribe-announcement:${suffix()}`;
  const queued = await enqueueTemplateEmails({
    recipients,
    code: 'story_published',
    preferenceCategory: 'marketing',
    dedupeKeyPrefix: prefix,
    metadata: { storyTitle: 'Nouvelle histoire' }
  });
  assert.equal(queued, 1, 'seul le lecteur encore abonné est mis en file');

  const rows = await ScheduledReminder.findAll({
    where: { dedupeKey: { [Op.like]: `${prefix}:%` } },
    order: [['userId', 'ASC']]
  });
  assert.deepEqual(rows.map((row) => row.userId), [control.id]);
  assert.equal(rows[0].preferenceCategory, 'marketing');
  assert.equal(rows[0].code, 'story_published');
});

test('une annonce déjà en file est annulée à la désinscription, sans bloquer les autres envois', async () => {
  const reader = await createReader('Désinscrit');
  const control = await createReader('AutreCompte');
  const prefix = `unsubscribe-processing:${suffix()}`;
  const dueAt = new Date(Date.now() - 60_000);
  await ScheduledReminder.bulkCreate([
    {
      userId: reader.id,
      code: 'story_published',
      preferenceCategory: 'marketing',
      dedupeKey: `${prefix}:${reader.id}`,
      scheduledAt: dueAt,
      metadata: { storyTitle: 'Annonce déjà en file' }
    },
    {
      userId: control.id,
      code: 'story_published',
      preferenceCategory: 'marketing',
      dedupeKey: `${prefix}:${control.id}`,
      scheduledAt: dueAt,
      metadata: { storyTitle: 'Annonce déjà en file' }
    }
  ]);
  assert.equal(
    await ScheduledReminder.count({
      where: { dedupeKey: { [Op.like]: `${prefix}:%` }, status: 'pending' }
    }),
    2,
    'les deux annonces sont en file avant la désinscription'
  );

  const token = unsubscribe.sign(reader.id, 'marketing');
  const response = await request('POST', `/email/unsubscribe?token=${encodeURIComponent(token)}`);
  assert.equal(response.status, 204);

  const result = await processDueReminders({ now: new Date() });
  assert.equal(result.failed, 0);

  const rows = await ScheduledReminder.findAll({
    where: { dedupeKey: { [Op.like]: `${prefix}:%` } },
    order: [['userId', 'ASC']]
  });
  const byUser = new Map(rows.map((row) => [row.userId, row]));
  assert.equal(byUser.get(reader.id).status, 'cancelled', 'l’annonce du désinscrit est annulée');
  assert.equal(byUser.get(control.id).status, 'sent', 'l’autre compte continue de recevoir l’annonce');
  assert.ok(byUser.get(control.id).sentAt);

  const readerSends = sentEmails.filter((message) => message.userId === reader.id);
  const controlSends = sentEmails.filter((message) => message.userId === control.id);
  assert.equal(readerSends.length, 0, 'aucun e-mail envoyé au lecteur désinscrit');
  assert.equal(controlSends.length, 1, 'un seul e-mail envoyé au compte témoin');
  assert.equal(controlSends[0].templateCode, 'story_published');
  assert.equal(controlSends[0].to, control.email);
});

test('une désinscription aux rappels bloque les rappels mais pas les annonces marketing', async () => {
  const reader = await createReader('Rappels');
  const prefix = `unsubscribe-reminders:${suffix()}`;
  const dueAt = new Date(Date.now() - 60_000);
  await ScheduledReminder.bulkCreate([
    {
      userId: reader.id,
      code: 'story_published',
      preferenceCategory: 'marketing',
      dedupeKey: `${prefix}:existing-marketing`,
      scheduledAt: dueAt,
      metadata: { storyTitle: 'Annonce déjà en file' }
    },
    {
      userId: reader.id,
      code: 'continue_reading',
      preferenceCategory: 'reminders',
      dedupeKey: `${prefix}:existing-reminder`,
      scheduledAt: dueAt,
      metadata: { storyTitle: 'Rappel déjà en file' }
    }
  ]);

  const token = unsubscribe.sign(reader.id, 'reminders');
  const response = await request('POST', `/email/unsubscribe?token=${encodeURIComponent(token)}`);
  assert.equal(response.status, 204);

  const updated = await User.findByPk(reader.id);
  assert.equal(updated.emailPreferences.reminders, false);
  assert.equal(updated.emailPreferences.marketing, true, 'les annonces marketing restent autorisées');

  const recipients = await User.findAll({
    where: { id: reader.id },
    attributes: ['id', 'firstName', 'language', 'emailPreferences']
  });
  const marketingPrefix = `${prefix}:new-marketing`;
  const reminderPrefix = `${prefix}:new-reminder`;
  assert.equal(await enqueueTemplateEmails({
    recipients,
    code: 'story_published',
    preferenceCategory: 'marketing',
    dedupeKeyPrefix: marketingPrefix,
    metadata: { storyTitle: 'Nouvelle annonce' }
  }), 1, 'une nouvelle annonce marketing reste mise en file');
  assert.equal(await enqueueTemplateEmails({
    recipients,
    code: 'continue_reading',
    preferenceCategory: 'reminders',
    dedupeKeyPrefix: reminderPrefix,
    metadata: { storyTitle: 'Nouveau rappel' }
  }), 0, 'un nouveau rappel est bloqué');
  assert.equal(await ScheduledReminder.count({
    where: { dedupeKey: { [Op.like]: `${reminderPrefix}:%` } }
  }), 0);

  const result = await processDueReminders({ now: new Date() });
  assert.equal(result.failed, 0);

  const rows = await ScheduledReminder.findAll({
    where: { dedupeKey: { [Op.like]: `${prefix}:%` } }
  });
  const byKey = new Map(rows.map((row) => [row.dedupeKey, row]));
  assert.equal(byKey.get(`${prefix}:existing-marketing`).status, 'sent');
  assert.equal(byKey.get(`${prefix}:existing-reminder`).status, 'cancelled');
  assert.equal(byKey.get(`${marketingPrefix}:${reader.id}`).status, 'sent');
  assert.equal(byKey.has(`${reminderPrefix}:${reader.id}`), false);

  const sends = sentEmails.filter((message) => message.userId === reader.id);
  assert.equal(sends.length, 2, 'les deux annonces marketing sont envoyées');
  assert.ok(sends.every((message) => message.templateCode === 'story_published'));
  assert.equal(sends.some((message) => message.templateCode === 'continue_reading'), false);
});
