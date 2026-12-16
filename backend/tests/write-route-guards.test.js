const fetch = require('./support/localFetch');

const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { app } = require('../index');
const {
  sequelize,
  Book,
  SecurityEvent,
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

async function patch(path, body, bearer) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'PATCH',
    headers: {
      'content-type': 'application/json',
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {})
    },
    body: JSON.stringify(body)
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

async function getJson(path, bearer) {
  const response = await fetch(`${baseUrl}${path}`, {
    headers: bearer ? { authorization: `Bearer ${bearer}` } : {}
  });
  return {
    status: response.status,
    body: await response.json().catch(() => null),
    headers: response.headers
  };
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

test('une mise à jour de demande de contenu est validée avant écriture', async (context) => {
  const originalFindUser = User.findByPk;
  const originalFindRequest = StoryRequest.findByPk;
  let lookups = 0;
  let saves = 0;
  const request = {
    id: 3,
    status: 'new',
    adminNotes: null,
    save: async () => { saves += 1; }
  };
  User.findByPk = async () => readerUser({ id: 7, role: 'ADMIN' });
  StoryRequest.findByPk = async () => {
    lookups += 1;
    return request;
  };
  context.after(() => {
    User.findByPk = originalFindUser;
    StoryRequest.findByPk = originalFindRequest;
  });

  const adminToken = token({ id: 7, role: 'ADMIN', aud: 'admin' });
  const invalidPayloads = [
    { status: 'published' },
    { status: 'accepted', userId: 1 },
    {},
    { adminNotes: 'x'.repeat(5001) }
  ];
  for (const payload of invalidPayloads) {
    const rejected = await patch('/api/v1/admin/content/requests/3', payload, adminToken);
    assert.equal(rejected.status, 422, JSON.stringify(rejected.body));
    assert.equal(rejected.body.code, 'VALIDATION_FAILED');
  }
  assert.equal(lookups, 0, 'aucune requête ne doit être chargée pour un corps invalide');

  const accepted = await patch('/api/v1/admin/content/requests/3', {
    status: 'accepted',
    adminNotes: '  Traité  '
  }, adminToken);
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  assert.equal(request.status, 'accepted');
  assert.equal(request.adminNotes, 'Traité');
  assert.equal(saves, 1);
});

test('un avis ne peut viser qu’un livre publié et existant', async (context) => {
  const originalFindUser = User.findByPk;
  const originalFindBook = Book.findOne;
  const originalFindOne = StoryReview.findOne;
  const originalCreate = StoryReview.create;
  let created = 0;
  User.findByPk = async () => readerUser();
  StoryReview.findOne = async () => null;
  StoryReview.create = async (values) => {
    created += 1;
    return { id: 77, ...values };
  };
  context.after(() => {
    User.findByPk = originalFindUser;
    Book.findOne = originalFindBook;
    StoryReview.findOne = originalFindOne;
    StoryReview.create = originalCreate;
  });

  Book.findOne = async () => null;
  const missing = await post('/api/v1/books/999/reviews', { rating: 4, body: 'Très bien' }, token());
  assert.equal(missing.status, 404);
  assert.equal(created, 0, 'aucun avis ne doit être écrit pour un livre absent');

  Book.findOne = async () => ({ id: 2, status: 'published', isPublished: true });
  const accepted = await post('/api/v1/books/2/reviews', { rating: 4, body: 'Très bien' }, token());
  assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
  assert.equal(created, 1);
});

test('les avis publics masquent l’identité complète du lecteur', async (context) => {
  const originalFindAll = StoryReview.findAll;
  StoryReview.findAll = async () => [{
    id: 10,
    rating: 5,
    title: 'Très bon',
    body: 'Avis public',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    user: { id: 9, firstName: 'Amina', lastName: 'Benali', email: 'amina@example.com' }
  }];
  context.after(() => { StoryReview.findAll = originalFindAll; });

  for (const path of ['/api/v1/stories/1/reviews', '/api/v1/books/1/reviews']) {
    const result = await getJson(path);
    assert.equal(result.status, 200, path);
    assert.equal(result.body.length, 1);
    assert.deepEqual(result.body[0].user, { name: 'A.B.' }, path);
    const serialized = JSON.stringify(result.body);
    assert.equal(serialized.includes('Amina'), false, path);
    assert.equal(serialized.includes('Benali'), false, path);
    assert.equal(serialized.includes('amina@example.com'), false, path);
    assert.equal(serialized.includes('"id":9'), false, path);
  }
});

test('les security events valident from/to et le résumé n’est pas mis en cache', async (context) => {
  const originalFindUser = User.findByPk;
  const originalFindAndCountAll = SecurityEvent.findAndCountAll;
  const originalCount = SecurityEvent.count;
  let queries = 0;
  let lastOptions = null;
  User.findByPk = async () => readerUser({ id: 7, role: 'ADMIN' });
  SecurityEvent.findAndCountAll = async (options) => {
    queries += 1;
    lastOptions = options;
    return { rows: [], count: 0 };
  };
  SecurityEvent.count = async () => 0;
  context.after(() => {
    User.findByPk = originalFindUser;
    SecurityEvent.findAndCountAll = originalFindAndCountAll;
    SecurityEvent.count = originalCount;
  });

  const adminToken = token({ id: 7, role: 'ADMIN', aud: 'admin' });
  for (const query of ['from=not-a-date', 'to=2026-02-31', 'from=2026-02-02&to=2026-02-01']) {
    const rejected = await getJson(`/api/v1/admin/security-events?${query}`, adminToken);
    assert.equal(rejected.status, 400, `${query} : ${JSON.stringify(rejected.body)}`);
  }
  assert.equal(queries, 0, 'aucune requête SQL ne doit partir avec une date invalide');

  const valid = await getJson('/api/v1/admin/security-events?from=2026-01-01&to=2026-01-02T23:59:59Z', adminToken);
  assert.equal(valid.status, 200, JSON.stringify(valid.body));
  assert.equal(queries, 1);
  assert.equal(Object.getOwnPropertySymbols(lastOptions.where.createdAt).length, 2);
  for (const symbol of Object.getOwnPropertySymbols(lastOptions.where.createdAt)) {
    assert.ok(lastOptions.where.createdAt[symbol] instanceof Date);
  }

  const summary = await getJson('/api/v1/admin/security-events/summary', adminToken);
  assert.equal(summary.status, 200);
  assert.equal(summary.headers.get('cache-control'), 'private, no-store');
});
