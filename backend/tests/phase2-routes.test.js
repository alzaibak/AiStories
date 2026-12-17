'use strict';

/**
 * Routes Phase 2 (contact, newsletter double opt-in, favoris) montées sur
 * Express avec des modèles en mémoire. Aucune base réelle n'est lue ou écrite.
 */
process.env.NODE_ENV = 'test';
process.env.MYSQL_DATABASE_TEST = process.env.MYSQL_DATABASE_TEST || 'islamic_stories_test';
process.env.JWT_SECRET_KEY = process.env.JWT_SECRET_KEY || 'phase2-route-secret-0123456789abcdef0123456789abcdef';
process.env.EMAIL_UNSUBSCRIBE_SECRET = process.env.EMAIL_UNSUBSCRIBE_SECRET || 'phase2-unsubscribe-secret-0123456789';
process.env.CONTACT_EMAIL = 'support@example.test';
process.env.API_PUBLIC_URL = 'https://api.example.test';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const fetch = require('./support/localFetch');
const express = require('express');
const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET_KEY;
const ADMIN_ID = 1;
const READER_ID = 2;
const state = {
  messages: new Map(),
  subscribers: new Map(),
  users: new Map(),
  favorites: [],
  sentEmails: [],
  audits: [],
  events: [],
  ids: { message: 1, subscriber: 1, favorite: 1 }
};

const models = require('../models');

function publicUser(id, role) {
  return {
    id, role, status: 'ACTIVE', emailVerifiedAt: new Date('2026-01-01T00:00:00Z'),
    tokenVersion: 0, language: 'fr', firstName: 'Test', lastName: 'User',
    email: `${role.toLowerCase()}@example.test`, emailPreferences: { marketing: true, reminders: true },
    async update(next) { Object.assign(this, next); return this; }
  };
}

models.User = {
  findByPk: async (id) => (Number(id) === ADMIN_ID ? publicUser(ADMIN_ID, 'ADMIN')
    : Number(id) === READER_ID ? publicUser(READER_ID, 'READER') : null),
  findOne: async ({ where }) => {
    for (const user of state.users.values()) {
      if (user.email === String(where.email).toLowerCase()) return user;
    }
    return null;
  },
  findAll: async () => []
};

models.ContactMessage = {
  create: async (values) => {
    const row = {
      id: state.ids.message++, ...values,
      createdAt: new Date(), updatedAt: new Date(),
      async update(next) { Object.assign(this, next); return this; },
      async destroy() { state.messages.delete(this.id); }
    };
    state.messages.set(row.id, row);
    return row;
  },
  findAndCountAll: async ({ limit = 20, offset = 0, where = {} } = {}) => {
    const all = [...state.messages.values()].filter((row) => !where.status || row.status === where.status);
    return { rows: all.slice(offset, offset + limit), count: all.length };
  },
  count: async ({ where = {} } = {}) => [...state.messages.values()].filter((row) => !where.status || row.status === where.status).length,
  findByPk: async (id) => state.messages.get(Number(id)) || null
};

function makeSubscriber(values) {
  const row = {
    id: state.ids.subscriber++, ...values,
    createdAt: new Date(), updatedAt: new Date(),
    async update(next) { Object.assign(this, next); return this; }
  };
  state.subscribers.set(row.id, row);
  return row;
}

models.NewsletterSubscriber = {
  findOne: async ({ where }) => {
    for (const row of state.subscribers.values()) {
      if (where.email && row.email === where.email) return row;
      if (where.confirmTokenHash && row.confirmTokenHash === where.confirmTokenHash) return row;
    }
    return null;
  },
  findByPk: async (id) => state.subscribers.get(Number(id)) || null,
  create: async (values) => makeSubscriber(values),
  findAndCountAll: async () => ({ rows: [...state.subscribers.values()], count: state.subscribers.size }),
  count: async ({ where = {} } = {}) => [...state.subscribers.values()].filter((row) => !where.status || row.status === where.status).length
};

function makeFavorite(values) {
  const row = {
    id: state.ids.favorite++, ...values, createdAt: new Date(),
    async destroy() { state.favorites = state.favorites.filter((item) => item.id !== this.id); }
  };
  state.favorites.push(row);
  return row;
}
models.Favorite = {
  findAll: async ({ where }) => state.favorites.filter((row) => row.userId === where.userId),
  findOne: async ({ where }) => state.favorites.find((row) => row.userId === where.userId
    && row.targetType === where.targetType && row.targetId === where.targetId) || null,
  create: async (values) => makeFavorite(values),
  destroy: async ({ where }) => {
    const before = state.favorites.length;
    state.favorites = state.favorites.filter((row) => !(row.userId === where.userId
      && row.targetType === where.targetType && row.targetId === where.targetId));
    return before - state.favorites.length;
  }
};
models.Story = {
  findOne: async ({ where }) => {
    if (where.status !== 'published') return null;
    if (Number(where.id) === 9) {
      return { id: 9, slug: 'histoire-test', title: 'Histoire test', translations: { fr: { title: 'Histoire test' } }, cover: null, summary: 'Résumé' };
    }
    return null;
  }
};
models.Book = {
  findOne: async ({ where }) => (Number(where.id) === 4 && where.status === 'published'
    ? { id: 4, slug: 'livre-test', title: 'Livre test', translations: {}, cover: null, description: '' } : null)
};
models.AuditLog = { create: async (values) => { state.audits.push(values); return values; } };
models.SecurityEvent = { create: async (values) => { state.events.push(values); return { ...values, createdAt: new Date() }; } };

const email = require('../utils/email');
email.deliverEmail = async (options) => { state.sentEmails.push(options); };

const contactRouter = require('../routes/contact');
const newsletterRouter = require('../routes/newsletter');
const favoritesRouter = require('../routes/favorites');

const app = express();
app.use(express.json());
app.use('/api/v1', contactRouter);
app.use('/api/v1', newsletterRouter);
app.use('/api/v1', favoritesRouter);
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  res.status(error.status || 500).json({ message: error.message, code: error.code });
});

let server;
let base;
const adminToken = jwt.sign({
  id: ADMIN_ID, role: 'ADMIN', status: 'ACTIVE', aud: 'admin', tokenVersion: 0, jti: 'p2-admin'
}, JWT_SECRET);
const readerToken = jwt.sign({
  id: READER_ID, role: 'READER', status: 'ACTIVE', aud: 'client', tokenVersion: 0, jti: 'p2-reader'
}, JWT_SECRET);

async function call(method, path, { token, body } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: response.status, data };
}

before(async () => {
  server = http.createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(() => {
  state.messages.clear();
  state.subscribers.clear();
  state.users.clear();
  state.favorites = [];
  state.sentEmails = [];
  state.audits = [];
  state.events = [];
});

after(() => new Promise((resolve) => {
  server.closeAllConnections();
  server.close(resolve);
}));

test('le formulaire de contact enregistre le message, envoie un e-mail et rejette les champs inconnus', async () => {
  const valid = {
    name: 'Amina Test', email: 'amina@example.test', subject: 'Question', message: 'Bonjour, où en est ma commande ?', language: 'fr'
  };
  const created = await call('POST', '/api/v1/contact', { body: valid });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.equal(state.messages.size, 1);
  const saved = [...state.messages.values()][0];
  assert.equal(saved.status, 'new');
  assert.equal(saved.email, 'amina@example.test');
  assert.equal(state.sentEmails.length, 1);
  assert.equal(state.sentEmails[0].to, 'support@example.test');

  const extra = await call('POST', '/api/v1/contact', { body: { ...valid, role: 'ADMIN' } });
  assert.equal(extra.status, 422);
  const short = await call('POST', '/api/v1/contact', { body: { ...valid, message: 'court' } });
  assert.equal(short.status, 422);

  const anonymousList = await call('GET', '/api/v1/admin/contact-messages');
  assert.equal(anonymousList.status, 401);
  const readerList = await call('GET', '/api/v1/admin/contact-messages', { token: readerToken });
  assert.equal(readerList.status, 403);
  const list = await call('GET', '/api/v1/admin/contact-messages', { token: adminToken });
  assert.equal(list.status, 200);
  assert.equal(list.data.total, 1);
  assert.equal(list.data.newCount, 1);

  const patched = await call('PATCH', `/api/v1/admin/contact-messages/${saved.id}`, { token: adminToken, body: { status: 'replied' } });
  assert.equal(patched.status, 200);
  assert.equal(state.messages.get(saved.id).status, 'replied');
  assert.equal(state.audits.some((entry) => entry.action === 'UPDATE_CONTACT_MESSAGE'), true);

  const removed = await call('DELETE', `/api/v1/admin/contact-messages/${saved.id}`, { token: adminToken });
  assert.equal(removed.status, 204);
  assert.equal(state.messages.size, 0);
});

test('la newsletter exige le double opt-in puis désinscrit avec un jeton signé', async () => {
  const subscribed = await call('POST', '/api/v1/newsletter/subscribe', {
    body: { email: 'Reader@Example.test', language: 'fr' }
  });
  assert.equal(subscribed.status, 202);
  assert.match(subscribed.data.message, /e-mail/);
  assert.equal(state.subscribers.size, 1);
  const subscriber = [...state.subscribers.values()][0];
  assert.equal(subscriber.status, 'pending');
  assert.notEqual(subscriber.confirmTokenHash, null);
  assert.equal(JSON.stringify(subscriber).includes('confirmTokenHash'), true);

  const confirmEmail = state.sentEmails.find((entry) => entry.purpose === 'newsletter-confirm');
  assert.ok(confirmEmail);
  const tokenMatch = `${confirmEmail.html}\n${confirmEmail.text}`.match(/newsletter\/confirm\?token=([a-f0-9]{64})/);
  assert.ok(tokenMatch, 'le lien de confirmation contient un jeton aléatoire');
  const token = tokenMatch[1];
  assert.equal(subscriber.confirmTokenHash, newsletterRouter.hashToken(token));

  const user = publicUser(READER_ID, 'READER');
  user.email = 'reader@example.test';
  user.emailPreferences = { marketing: false, reminders: true };
  state.users.set(READER_ID, user);

  const invalid = await call('GET', '/api/v1/newsletter/confirm?token=deadbeef');
  assert.equal(invalid.status, 400);

  const confirmed = await call('GET', `/api/v1/newsletter/confirm?token=${token}`);
  assert.equal(confirmed.status, 200);
  assert.match(String(confirmed.data), /confirmée/i);
  assert.equal(subscriber.status, 'confirmed');
  assert.equal(subscriber.confirmTokenHash, null);
  assert.equal(user.emailPreferences.marketing, true);

  const unknownField = await call('POST', '/api/v1/newsletter/subscribe', {
    body: { email: 'other@example.test', language: 'fr', userId: 1 }
  });
  assert.equal(unknownField.status, 422);

  const unsubscribeToken = newsletterRouter.signSubscriberToken(subscriber.id);
  const unsubscribed = await call('GET', `/api/v1/newsletter/unsubscribe?token=${encodeURIComponent(unsubscribeToken)}`);
  assert.equal(unsubscribed.status, 200);
  assert.match(String(unsubscribed.data), /Désinscription confirmée/);
  assert.equal(subscriber.status, 'unsubscribed');
  assert.equal(user.emailPreferences.marketing, false);

  const badToken = await call('GET', '/api/v1/newsletter/unsubscribe?token=bad.token');
  assert.equal(badToken.status, 400);
});

test('les favoris appartiennent au compte de la session et refusent les contenus non publiés', async () => {
  const anonymous = await call('GET', '/api/v1/me/favorites');
  assert.equal(anonymous.status, 401);

  const created = await call('POST', '/api/v1/me/favorites', {
    token: readerToken,
    body: { targetType: 'story', targetId: 9 }
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.equal(state.favorites.length, 1);
  assert.equal(state.favorites[0].userId, READER_ID);
  assert.equal(created.data.target.title, 'Histoire test');

  const duplicate = await call('POST', '/api/v1/me/favorites', {
    token: readerToken,
    body: { targetType: 'story', targetId: 9 }
  });
  assert.equal(duplicate.status, 200);
  assert.equal(state.favorites.length, 1);

  const spoofed = await call('POST', '/api/v1/me/favorites', {
    token: readerToken,
    body: { targetType: 'story', targetId: 9, userId: ADMIN_ID }
  });
  assert.equal(spoofed.status, 422);

  const draft = await call('POST', '/api/v1/me/favorites', {
    token: readerToken,
    body: { targetType: 'story', targetId: 10 }
  });
  assert.equal(draft.status, 404);

  const book = await call('POST', '/api/v1/me/favorites', {
    token: readerToken,
    body: { targetType: 'book', targetId: 4 }
  });
  assert.equal(book.status, 201);

  const list = await call('GET', '/api/v1/me/favorites?lang=fr', { token: readerToken });
  assert.equal(list.status, 200);
  assert.equal(list.data.items.length, 2);
  assert.equal(list.data.items.some((item) => item.href === '/books/livre-test'), true);

  const removed = await call('DELETE', '/api/v1/me/favorites/story/9', { token: readerToken });
  assert.equal(removed.status, 204);
  assert.equal(state.favorites.length, 1);
  const invalid = await call('DELETE', '/api/v1/me/favorites/story/abc', { token: readerToken });
  assert.equal(invalid.status, 400);
});
