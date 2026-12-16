const fetch = require('./support/localFetch');

const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

// Jeton signé localement : la route vérifie la signature avec cette clé.
const TEST_SECRET = 'test-secret-for-cache-headers-route';
process.env.JWT_SECRET_KEY = TEST_SECRET;

const { app } = require('../index');
const { Book, Collection, Story, User } = require('../models');

// Valeur exacte posée par utils/cacheHeaders.js sur les réponses publiques.
const PUBLIC_CACHE = 'public, max-age=30, stale-while-revalidate=120';
const PRIVATE_CACHE = 'private, no-store';

async function startTestServer(context) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  context.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  return `http://127.0.0.1:${server.address().port}`;
}

function readerToken(id = 7) {
  return jwt.sign({
    id,
    role: 'READER',
    status: 'ACTIVE',
    isAdmin: false,
    aud: 'client',
    tokenVersion: 0,
    jti: `cache-headers-test-${id}`
  }, TEST_SECRET);
}

// Un lecteur actif et vérifié : c'est tout ce que `authenticate` contrôle.
function stubActiveReader(context, role = 'READER') {
  const originalFindByPk = User.findByPk;
  User.findByPk = async (id) => ({
    id,
    role,
    status: 'ACTIVE',
    emailVerifiedAt: new Date(),
    tokenVersion: 0,
    mustChangePassword: false
  });
  context.after(() => { User.findByPk = originalFindByPk; });
  return () => { User.findByPk = originalFindByPk; };
}

// Une histoire publiée et gratuite, pour que l'invité lise la partie 1.
function stubPublishedStory(context) {
  const originalFindOne = Story.findOne;
  Story.findOne = async () => ({
    id: 42,
    slug: 'test-story',
    title: 'Histoire de test',
    summary: 'Résumé de test',
    hook: '',
    isFree: true,
    cover: null,
    coverAlt: null,
    sourceBadge: null,
    sourceReferences: [],
    reviewer: null,
    collection: { id: 3, title: 'Collection de test', slug: 'collection-test', isFree: true },
    parts: [{
      id: 401,
      partNumber: 1,
      title: 'Partie 1',
      isFree: true,
      status: 'published',
      estimatedReadingMinutes: 3,
      blocks: []
    }],
    videos: []
  });
  context.after(() => { Story.findOne = originalFindOne; });
  return () => { Story.findOne = originalFindOne; };
}

test('une liste publique est cachable trente secondes avec revalidation en arrière-plan', async (context) => {
  const apiUrl = await startTestServer(context);
  const originalCollections = Collection.findAll;
  const originalBooks = Book.findAll;
  Collection.findAll = async () => [];
  Book.findAll = async () => [];
  try {
    for (const path of ['/api/v1/collections?lang=fr', '/api/v1/books?lang=fr&limit=50']) {
      const response = await fetch(`${apiUrl}${path}`);
      assert.equal(response.status, 200, `${path} doit répondre 200`);
      assert.equal(response.headers.get('cache-control'), PUBLIC_CACHE, `${path} doit être cachable 30 s`);
      // Une liste ne dépend pas du lecteur : elle ne doit pas varier sur le jeton.
      assert.doesNotMatch(
        response.headers.get('vary') || '',
        /authorization/i,
        `${path} ne doit pas varier sur Authorization`
      );
    }
  } finally {
    Collection.findAll = originalCollections;
    Book.findAll = originalBooks;
  }
});

test('le détail d’une histoire est cachable pour un invité et varie sur Authorization', async (context) => {
  const apiUrl = await startTestServer(context);
  const restoreStory = stubPublishedStory(context);
  try {
    const response = await fetch(`${apiUrl}/api/v1/stories/test-story?lang=fr`);

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), PUBLIC_CACHE);
    // Sans ce Vary, un cache partagé pourrait resservir la variante invité à un
    // lecteur identifié (progression et droits différents).
    assert.match(response.headers.get('vary') || '', /authorization/i);
  } finally {
    restoreStory();
  }
});

test('le même détail passe en private, no-store dès qu’un jeton est présenté', async (context) => {
  const apiUrl = await startTestServer(context);
  const restoreStory = stubPublishedStory(context);
  const restoreUser = stubActiveReader(context);
  try {
    const response = await fetch(`${apiUrl}/api/v1/stories/test-story?lang=fr`, {
      headers: { authorization: `Bearer ${readerToken()}` }
    });

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), PRIVATE_CACHE);
    // La réponse porte la progression du lecteur : aucun cache partagé.
    const body = await response.json();
    assert.ok(body.progress, 'la réponse authentifiée contient la progression');
  } finally {
    restoreStory();
    restoreUser();
  }
});

test('une route personnalisée reste private, no-store', async (context) => {
  const apiUrl = await startTestServer(context);
  const restoreUser = stubActiveReader(context);
  try {
    const response = await fetch(`${apiUrl}/api/v1/me/library`, {
      headers: { authorization: `Bearer ${readerToken()}` }
    });

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), PRIVATE_CACHE);
  } finally {
    restoreUser();
  }
});
