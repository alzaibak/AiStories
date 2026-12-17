const test = require('node:test');
const assert = require('node:assert/strict');
const { contactSchema, contactStatusSchema } = require('../routes/contact');
const {
  subscribeSchema,
  hashToken,
  signSubscriberToken,
  verifySubscriberToken
} = require('../routes/newsletter');
const { favoriteSchema } = require('../routes/favorites');

process.env.JWT_SECRET_KEY = process.env.JWT_SECRET_KEY || 't'.repeat(64);

test('le formulaire de contact accepte un message valide et rejette champs inconnus et messages vides', () => {
  const valid = {
    name: 'Amina Test',
    email: 'amina@example.test',
    subject: 'Question commande',
    message: 'Bonjour, où en est ma commande ?',
    language: 'fr'
  };
  assert.equal(contactSchema.safeParse(valid).success, true);
  assert.equal(contactSchema.safeParse({ ...valid, role: 'ADMIN' }).success, false);
  assert.equal(contactSchema.safeParse({ ...valid, message: 'court' }).success, false);
  assert.equal(contactSchema.safeParse({ ...valid, email: 'not-an-email' }).success, false);
  assert.equal(contactStatusSchema.safeParse({ status: 'archived' }).success, true);
  assert.equal(contactStatusSchema.safeParse({ status: 'deleted' }).success, false);
  assert.equal(contactStatusSchema.safeParse({ status: 'read', id: 1 }).success, false);
});

test('la newsletter exige un e-mail valide et un jeton de confirmation haché', () => {
  assert.equal(subscribeSchema.safeParse({ email: 'reader@example.test', language: 'ar' }).success, true);
  assert.equal(subscribeSchema.safeParse({ email: 'bad', language: 'ar' }).success, false);
  assert.equal(subscribeSchema.safeParse({ email: 'reader@example.test', language: 'de' }).success, false);
  assert.equal(subscribeSchema.safeParse({ email: 'reader@example.test', language: 'fr', userId: 1 }).success, false);
  assert.equal(hashToken('token'), hashToken('token'));
  assert.equal(hashToken('token').length, 64);
  assert.notEqual(hashToken('token'), 'token');
});

test('le jeton de désinscription newsletter est signé et vérifiable', () => {
  const token = signSubscriberToken(12);
  assert.ok(token);
  assert.deepEqual(verifySubscriberToken(token), { subscriberId: 12 });
  assert.equal(verifySubscriberToken(`${token}x`), null);
  assert.equal(verifySubscriberToken('12.1700000000.fake'), null);
  assert.equal(verifySubscriberToken(null), null);
});

test('les favoris n’acceptent que story ou book avec un identifiant entier positif', () => {
  assert.equal(favoriteSchema.safeParse({ targetType: 'story', targetId: 3 }).success, true);
  assert.equal(favoriteSchema.safeParse({ targetType: 'book', targetId: '4' }).success, true);
  assert.equal(favoriteSchema.safeParse({ targetType: 'user', targetId: 3 }).success, false);
  assert.equal(favoriteSchema.safeParse({ targetType: 'story', targetId: 0 }).success, false);
  assert.equal(favoriteSchema.safeParse({ targetType: 'story', targetId: 3, userId: 9 }).success, false);
});
