const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildPersonalDataExport,
  anonymizedIdentity,
  accountDeletionSchema
} = require('../routes/privacy');

test('l’export des données personnelles ne contient aucun secret ni identifiant de paiement', () => {
  const user = {
    id: 7,
    firstName: 'Amina',
    lastName: 'Test',
    email: 'amina@example.test',
    passwordHash: 'pbkdf2$310000$secret',
    tokenVersion: 3,
    revokedSessions: ['jti-1'],
    stripeCustomerId: 'cus_123',
    language: 'fr'
  };
  const payload = buildPersonalDataExport(user, {
    orders: [{
      id: 10,
      userId: 7,
      status: 'paid',
      total: 12,
      customerEmail: 'amina@example.test',
      idempotencyKey: 'key-1',
      stripePaymentIntentId: 'pi_123',
      paypalOrderId: 'pp_1'
    }],
    orderItems: [
      { id: 1, orderId: 10, bookId: 3, quantity: 1 },
      { id: 2, orderId: 99, bookId: 4, quantity: 2 }
    ],
    donations: [{ id: 5, userId: 7, amount: 20, stripeCheckoutSessionId: 'cs_1', status: 'paid' }],
    reviews: [{ id: 2, userId: 7, rating: 5, body: 'Bien', moderationNote: 'note interne' }]
  }, new Date('2026-12-17T10:00:00.000Z'));

  assert.equal(payload.profile.email, 'amina@example.test');
  assert.equal(payload.profile.passwordHash, undefined);
  assert.equal(payload.profile.tokenVersion, undefined);
  assert.equal(payload.profile.revokedSessions, undefined);
  assert.equal(payload.profile.stripeCustomerId, undefined);
  assert.equal(payload.orders.length, 1);
  assert.equal(payload.orders[0].idempotencyKey, undefined);
  assert.equal(payload.orders[0].stripePaymentIntentId, undefined);
  assert.equal(payload.orders[0].paypalOrderId, undefined);
  assert.equal(payload.orders[0].userId, 7);
  assert.deepEqual(payload.orders[0].items.map((item) => item.id), [1]);
  assert.equal(payload.donations[0].stripeCheckoutSessionId, undefined);
  assert.equal(payload.reviews[0].moderationNote, undefined);
  assert.equal(payload.generatedAt, '2026-12-17T10:00:00.000Z');
});

test('l’identité anonyme ne contient plus aucune donnée d’origine et bloque la connexion', () => {
  const identity = anonymizedIdentity(42, 'hash-anonyme');
  assert.equal(identity.firstName, 'Compte');
  assert.equal(identity.lastName, 'Supprimé');
  assert.match(identity.email, /^deleted-42-[a-f0-9]+@anonymized\.invalid$/);
  assert.equal(identity.status, 'SUSPENDED');
  assert.equal(identity.passwordHash, 'hash-anonyme');
  assert.equal(identity.emailVerifiedAt, null);
  assert.equal(identity.shippingAddress, null);
  assert.equal(identity.stripeCustomerId, null);
  assert.equal(identity.emailPreferences.marketing, false);
  assert.equal(identity.emailPreferences.reminders, false);
  assert.equal(identity.tokenVersion, 1);
});

test('la suppression de compte exige le mot de passe et une confirmation explicite', () => {
  assert.equal(accountDeletionSchema.safeParse({ password: 'secret', acceptDeletion: true }).success, true);
  assert.equal(accountDeletionSchema.safeParse({ password: 'secret', acceptDeletion: false }).success, false);
  assert.equal(accountDeletionSchema.safeParse({ password: '', acceptDeletion: true }).success, false);
  assert.equal(accountDeletionSchema.safeParse({ password: 'secret', acceptDeletion: true, role: 'ADMIN' }).success, false);
});
