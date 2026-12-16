const fetch = require('./support/localFetch');

const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { app } = require('../index');
const {
  sequelize,
  User,
  Story,
  StoryReview,
  StoryRequest,
  CommunityEvent,
  EventEntry
} = require('../models');

// Ces tests utilisent des modèles simulés, sans base de données : les routes
// d'avis ouvrent désormais une transaction avec verrou, on la simule donc en
// exécutant simplement le callback.
sequelize.transaction = async (callback) => callback({ LOCK: { UPDATE: 'UPDATE' } });

const SECRET = 'test-secret-for-write-guards-0123456789';
let server;
let baseUrl;

function readerUser(overrides = {}) {
  return {
    id: 42,
    role: 'READER',
    status: 'ACTIVE',
    emailVerifiedAt: new Date('2026-01-01T00:00:00Z'),
    tokenVersion: 0,
    mustChangePassword: false,
    language: 'ar',
    firstName: 'Amina',
    email: 'reader@example.com',
    ...overrides
  };
}

function token(overrides = {}) {
  return jwt.sign({
    id: 42,
    role: 'READER',
    status: 'ACTIVE',
    aud: 'client',
    tokenVersion: 0,
    jti: `write-route-guards-${Math.random().toString(36).slice(2)}`,
    ...overrides
  }, SECRET);
}

async function post(path, body, bearer) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {})
    },
    body: JSON.stringify(body)
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

test.before(async () => {
  process.env.JWT_SECRET_KEY = SECRET;
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(() => resolve()));
});

test('un score envoyé par le navigateur ne peut pas entrer dans un événement', async (context) => {
  const originalFindUser = User.findByPk;
  User.findByPk = async () => readerUser();
  context.after(() => { User.findByPk = originalFindUser; });

  const attack = await post('/api/v1/events/1/entries', { score: 9999 }, token());
  assert.equal(attack.status, 422, 'le champ score doit être rejeté');
  assert.equal(attack.body.code, 'VALIDATION_FAILED');

  const originalFindEvent = CommunityEvent.findOne;
  const originalFindOrCreate = EventEntry.findOrCreate;
  CommunityEvent.findOne = async () => ({
    id: 1,
    quizId: null,
    status: 'published',
    startsAt: new Date(Date.now() - 3600_000),
    endsAt: new Date(Date.now() + 3600_000)
  });
  EventEntry.findOrCreate = async () => [{ id: 7, score: 0 }, true];
  context.after(() => {
    CommunityEvent.findOne = originalFindEvent;
    EventEntry.findOrCreate = originalFindOrCreate;
  });

  const accepted = await post('/api/v1/events/1/entries', {}, token());
  assert.equal(accepted.status, 201);
  assert.equal(accepted.body.score, 0, 'le score doit être calculé par le serveur');
});

test('un avis ne peut pas dépasser la longueur maximale', async (context) => {
  const originalFindUser = User.findByPk;
  const originalCreate = StoryReview.create;
  let created = false;
  User.findByPk = async () => readerUser();
  StoryReview.create = async () => { created = true; return {}; };
  context.after(() => {
    User.findByPk = originalFindUser;
    StoryReview.create = originalCreate;
  });

  const attack = await post('/api/v1/stories/1/reviews', { rating: 5, body: 'x'.repeat(4001) }, token());
  assert.equal(attack.status, 422);
  assert.equal(created, false, 'aucun avis ne doit être écrit');
});

test('un avis ne peut viser qu’une histoire publiée', async (context) => {
  const originalFindUser = User.findByPk;
  const originalFindStory = Story.findOne;
  User.findByPk = async () => readerUser();
  Story.findOne = async () => null;
  context.after(() => {
    User.findByPk = originalFindUser;
    Story.findOne = originalFindStory;
  });

  const attack = await post('/api/v1/stories/999/reviews', { rating: 4, body: 'Très bien' }, token());
  assert.equal(attack.status, 404);
});

test('un lecteur ne peut pas publier deux avis sur la même histoire', async (context) => {
  const originalFindUser = User.findByPk;
  const originalFindStory = Story.findOne;
  const originalFindOne = StoryReview.findOne;
  User.findByPk = async () => readerUser();
  Story.findOne = async () => ({ id: 1 });
  StoryReview.findOne = async () => ({ id: 1 });
  context.after(() => {
    User.findByPk = originalFindUser;
    Story.findOne = originalFindStory;
    StoryReview.findOne = originalFindOne;
  });

  const attack = await post('/api/v1/stories/1/reviews', { rating: 4, body: 'Très bien' }, token());
  assert.equal(attack.status, 409);
  assert.equal(attack.body.code, 'REVIEW_ALREADY_SUBMITTED');
});

test('une demande d’histoire ne peut pas imposer son statut', async (context) => {
  const originalCreate = StoryRequest.create;
  let payload = null;
  StoryRequest.create = async (values) => { payload = values; return { id: 3, status: values.status, createdAt: new Date() }; };
  context.after(() => { StoryRequest.create = originalCreate; });

  const attack = await post('/api/v1/story-requests', {
    title: 'Une nouvelle histoire',
    description: 'Une description suffisamment longue.',
    status: 'accepted'
  });
  assert.equal(attack.status, 422);
  assert.equal(payload, null, 'aucune demande ne doit être écrite');

  const accepted = await post('/api/v1/story-requests', {
    title: 'Une nouvelle histoire',
    description: 'Une description suffisamment longue.'
  });
  assert.equal(accepted.status, 201);
  assert.equal(payload.status, 'new');
  assert.equal(payload.userId, null);
});

test('une découverte d’approbation de remboursement est validée', async (context) => {
  const originalFindUser = User.findByPk;
  User.findByPk = async () => readerUser({ id: 7, role: 'ADMIN' });
  context.after(() => { User.findByPk = originalFindUser; });

  const adminToken = token({ id: 7, role: 'ADMIN', aud: 'admin' });

  const longNote = await post('/api/v1/admin/store-orders/1/refund/approval', {
    decision: 'approve',
    note: 'x'.repeat(1001)
  }, adminToken);
  assert.equal(longNote.status, 422);

  const badDecision = await post('/api/v1/admin/store-orders/1/refund/approval', {
    decision: 'refund-everything'
  }, adminToken);
  assert.equal(badDecision.status, 422);
});

test('un jeton EDITOR ou REVIEWER ne peut pas publier un avis lecteur', async (context) => {
  const originalFindUser = User.findByPk;
  const originalCreate = StoryReview.create;
  let created = 0;
  StoryReview.create = async () => { created += 1; return { id: 1 }; };
  context.after(() => {
    User.findByPk = originalFindUser;
    StoryReview.create = originalCreate;
  });

  for (const role of ['EDITOR', 'REVIEWER']) {
    User.findByPk = async () => readerUser({ id: 9, role });

    // Jeton tel qu'il est réellement émis pour un rôle éditorial (audience admin).
    const adminAudience = await post('/api/v1/stories/1/reviews', { rating: 5, body: 'Avis' }, token({ id: 9, role, aud: 'admin' }));
    assert.equal(adminAudience.status, 403, `${role} avec audience admin doit être refusé`);

    // Même rôle avec une audience cliente : allowRoles('READER') doit refuser seul.
    const clientAudience = await post('/api/v1/stories/1/reviews', { rating: 5, body: 'Avis' }, token({ id: 9, role, aud: 'client' }));
    assert.equal(clientAudience.status, 403, `${role} avec audience cliente doit être refusé par le rôle`);
  }

  assert.equal(created, 0, 'aucun avis ne doit être écrit par un compte éditorial');
});

test('un compte SUSPENDED ou PENDING est refusé sur les routes d’écriture lecteur malgré un jeton valide', async (context) => {
  const originalFindUser = User.findByPk;
  const originalCreate = StoryReview.create;
  let writes = 0;
  StoryReview.create = async () => { writes += 1; return { id: 1 }; };
  context.after(() => {
    User.findByPk = originalFindUser;
    StoryReview.create = originalCreate;
  });

  const routes = [
    ['/api/v1/stories/1/reviews', { rating: 5, body: 'Avis' }],
    ['/api/v1/cart/items', { bookId: 1, quantity: 1 }]
  ];

  for (const status of ['SUSPENDED', 'PENDING']) {
    for (const [path, body] of routes) {
      // Le jeton a été émis quand le compte était ACTIVE : seule la relecture en base le bloque.
      User.findByPk = async () => readerUser({ status });
      const response = await post(path, body, token());
      assert.equal(response.status, 401, `${path} doit refuser un compte ${status}`);
      assert.equal(response.body.message, 'Identifiants invalides ou compte indisponible.');
    }
  }

  assert.equal(writes, 0, 'aucune écriture ne doit avoir lieu avec un compte non actif');
});
