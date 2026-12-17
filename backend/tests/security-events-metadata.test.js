const test = require('node:test');
const assert = require('node:assert/strict');

const { sanitizeMetadata } = require('../utils/securityEvents');

test('les métadonnées du journal de sécurité masquent les secrets et bornent la taille', () => {
  assert.deepEqual(sanitizeMetadata(null), {});
  assert.deepEqual(sanitizeMetadata(['secret']), {});

  const clean = sanitizeMetadata({
    accountId: 12,
    attempts: 3,
    locked: true,
    role: 'READER',
    email: 'reader@example.test',
    password: 'mot-de-passe',
    nested: { token: 'abc', note: 'x'.repeat(600), deep: { level: { tooDeep: 'cache' } } },
    ratio: Number.NaN
  });

  assert.equal(clean.accountId, 12);
  assert.equal(clean.attempts, 3);
  assert.equal(clean.locked, true);
  assert.equal(clean.role, 'READER');
  assert.equal(clean.email, '[redacted]');
  assert.equal(clean.password, '[redacted]');
  assert.equal(clean.nested.token, '[redacted]');
  assert.equal(clean.nested.note.length, 500);
  assert.equal(clean.nested.deep.level, null);
  assert.equal(clean.ratio, null);
});
