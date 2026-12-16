const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { authenticate, allowRoles } = require('../middleware/authorization');
const { User } = require('../models');

function response() {
  return {
    statusCode: 200,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  };
}

test('les routes administrateur incluent SUPER_ADMIN', () => {
  let adminContinued = false;
  allowRoles('ADMIN')({ user: { role: 'SUPER_ADMIN' } }, response(), () => { adminContinued = true; });
  assert.equal(adminContinued, true);
});

test('un JWT de session sans jti est refusé', async () => {
  const previousSecret = process.env.JWT_SECRET_KEY;
  const originalFindByPk = User.findByPk;
  process.env.JWT_SECRET_KEY = 'test-secret-with-at-least-32-characters';
  User.findByPk = async () => ({
    id: 7,
    role: 'READER',
    status: 'ACTIVE',
    emailVerifiedAt: new Date(),
    tokenVersion: 0,
    mustChangePassword: false,
    revokedSessions: []
  });
  try {
    const token = jwt.sign({
      id: 7,
      role: 'READER',
      status: 'ACTIVE',
      aud: 'client',
      tokenVersion: 0
    }, process.env.JWT_SECRET_KEY);
    const req = {
      headers: { authorization: `Bearer ${token}` },
      method: 'GET',
      originalUrl: '/api/v1/auth/me',
      get() {}
    };
    const res = response();
    let nextCalled = false;
    await authenticate(req, res, () => { nextCalled = true; });
    assert.equal(res.statusCode, 401);
    assert.equal(nextCalled, false);
  } finally {
    User.findByPk = originalFindByPk;
    if (previousSecret === undefined) delete process.env.JWT_SECRET_KEY;
    else process.env.JWT_SECRET_KEY = previousSecret;
  }
});
