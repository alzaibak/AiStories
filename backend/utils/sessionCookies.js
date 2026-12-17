const crypto = require('node:crypto');
const { createSessionToken } = require('./sessionToken');

const SESSION_COOKIE = 'stories_sid';
const CSRF_COOKIE = 'stories_csrf';
const CSRF_HEADER = 'x-csrf-token';
const ADMIN_ROLES = ['ADMIN', 'SUPER_ADMIN', 'EDITOR', 'REVIEWER'];
const NATIVE_APP_ORIGINS = ['https://localhost', 'capacitor://localhost'];
const ADMIN_SESSION_MS = 3 * 60 * 60 * 1000;
const CLIENT_SESSION_MS = 3 * 24 * 60 * 60 * 1000;

function parseCookies(header) {
  const cookies = {};
  if (!header) return cookies;
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    const raw = part.slice(index + 1).trim();
    if (!name) continue;
    try {
      cookies[name] = decodeURIComponent(raw);
    } catch {
      cookies[name] = raw;
    }
  }
  return cookies;
}

function getCookie(req, name) {
  return parseCookies(req.headers.cookie)[name] || null;
}

function getSessionCookie(req) {
  return getCookie(req, SESSION_COOKIE);
}

function getCsrfCookie(req) {
  return getCookie(req, CSRF_COOKIE);
}

function usesNativeOrigin(req) {
  return NATIVE_APP_ORIGINS.includes(req.get('origin'));
}

function cookieAttributes(req, user) {
  const native = usesNativeOrigin(req);
  const secure = native || req.secure || process.env.NODE_ENV === 'production';
  const adminSession = Boolean(user && ADMIN_ROLES.includes(user.role));
  return {
    secure,
    sameSite: native ? 'none' : 'lax',
    path: '/',
    ...(user ? { maxAge: adminSession ? ADMIN_SESSION_MS : CLIENT_SESSION_MS } : {})
  };
}

function setSessionCookies(req, res, user, options = {}) {
  const attributes = cookieAttributes(req, user);
  const token = createSessionToken(user, options);
  const csrfToken = crypto.randomBytes(32).toString('base64url');
  res.cookie(SESSION_COOKIE, token, { ...attributes, httpOnly: true });
  res.cookie(CSRF_COOKIE, csrfToken, { ...attributes, httpOnly: false });
  return csrfToken;
}

function clearSessionCookies(req, res) {
  const attributes = cookieAttributes(req);
  res.clearCookie(SESSION_COOKIE, { ...attributes, httpOnly: true });
  res.clearCookie(CSRF_COOKIE, { ...attributes, httpOnly: false });
}

function sameToken(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || !left || !right) return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = {
  SESSION_COOKIE,
  CSRF_COOKIE,
  CSRF_HEADER,
  parseCookies,
  getSessionCookie,
  getCsrfCookie,
  setSessionCookies,
  clearSessionCookies,
  sameToken
};
