'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { setSessionCookies, clearSessionCookies, parseCookies, sameToken } = require('../utils/sessionCookies');

const SECRET = 'session-cookie-suite-secret-0123456789abcdef0123456789abcdef';

function fakeRequest({ origin, secure = false } = {}) {
  return {
    secure,
    get(name) {
      if (name.toLowerCase() === 'origin') return origin;
      return undefined;
    }
  };
}

function fakeResponse() {
  const cookies = [];
  return {
    cookies,
    cookie(name, value, options) {
      cookies.push({ name, value, options });
    },
    clearCookie(name, options) {
      cookies.push({ name, value: '', options, cleared: true });
    }
  };
}

test('les cookies de session sont HttpOnly, SameSite=Lax et Secure en production', () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  process.env.JWT_SECRET_KEY = SECRET;
  try {
    const res = fakeResponse();
    const csrf = setSessionCookies(fakeRequest({ origin: 'https://www.example.test' }), res, {
      id: 4,
      role: 'READER',
      status: 'ACTIVE',
      tokenVersion: 0
    });
    const session = res.cookies.find((cookie) => cookie.name === 'stories_sid');
    const csrfCookie = res.cookies.find((cookie) => cookie.name === 'stories_csrf');
    assert.ok(session && csrfCookie);
    assert.equal(session.options.httpOnly, true);
    assert.equal(session.options.secure, true);
    assert.equal(session.options.sameSite, 'lax');
    assert.equal(session.options.path, '/');
    assert.equal(session.options.maxAge, 3 * 24 * 60 * 60 * 1000);
    assert.equal(csrfCookie.options.httpOnly, false);
    assert.equal(csrfCookie.value, csrf);
    const claims = jwt.verify(session.value, SECRET);
    assert.equal(claims.id, 4);
    assert.equal(claims.aud, 'client');

    const cleared = fakeResponse();
    clearSessionCookies(fakeRequest({ origin: 'https://www.example.test' }), cleared);
    assert.deepEqual(cleared.cookies.map((cookie) => cookie.name).sort(), ['stories_csrf', 'stories_sid']);
    assert.ok(cleared.cookies.every((cookie) => cookie.cleared));
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});

test('les cookies natifs passent en SameSite=None; Secure et les sessions admin durent 3 h', () => {
  process.env.JWT_SECRET_KEY = SECRET;
  const res = fakeResponse();
  setSessionCookies(fakeRequest({ origin: 'capacitor://localhost' }), res, {
    id: 9,
    role: 'EDITOR',
    status: 'ACTIVE',
    tokenVersion: 0
  });
  for (const cookie of res.cookies) {
    assert.equal(cookie.options.sameSite, 'none');
    assert.equal(cookie.options.secure, true);
    assert.equal(cookie.options.maxAge, 3 * 60 * 60 * 1000);
  }
  const session = res.cookies.find((cookie) => cookie.name === 'stories_sid');
  assert.equal(jwt.verify(session.value, SECRET).aud, 'admin');
});

test('lecture des cookies et comparaison à temps constant du jeton CSRF', () => {
  assert.deepEqual(parseCookies('a=1; stories_sid=abc.def; stories_csrf=%2Bxyz'), {
    a: '1',
    stories_sid: 'abc.def',
    stories_csrf: '+xyz'
  });
  assert.equal(sameToken('abc', 'abc'), true);
  assert.equal(sameToken('abc', 'abd'), false);
  assert.equal(sameToken('abc', null), false);
  assert.equal(sameToken('', ''), false);
});
