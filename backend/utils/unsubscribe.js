const crypto = require('node:crypto');

const DEFAULT_TTL_DAYS = 90;

function secret() {
  return process.env.EMAIL_UNSUBSCRIBE_SECRET || process.env.JWT_SECRET_KEY || '';
}

function base64url(value) {
  return Buffer.from(value, 'utf8').toString('base64url');
}

function sign(userId, category = 'marketing', now = Date.now()) {
  const key = secret();
  if (!key) return null;
  const payload = `${Number(userId)}.${category}.${Math.floor(now / 1000)}`;
  const mac = crypto.createHmac('sha256', key).update(`unsubscribe:${payload}`).digest('base64url');
  return `${base64url(payload)}.${mac}`;
}

/**
 * Returns `{ userId, category }` for a valid, unexpired token, or null.
 * The token names no e-mail address: it only carries the account id and the
 * preference family it is allowed to switch off.
 */
function verify(token, { now = Date.now(), ttlDays = DEFAULT_TTL_DAYS } = {}) {
  const key = secret();
  if (!key || typeof token !== 'string' || token.length > 500) return null;
  const [encoded, mac] = token.split('.');
  if (!encoded || !mac) return null;
  let payload;
  try {
    payload = Buffer.from(encoded, 'base64url').toString('utf8');
  } catch {
    return null;
  }
  const expected = crypto.createHmac('sha256', key).update(`unsubscribe:${payload}`).digest('base64url');
  const actualBuffer = Buffer.from(mac);
  const expectedBuffer = Buffer.from(expected);
  if (actualBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(actualBuffer, expectedBuffer)) return null;
  const [rawUserId, category, issuedAt] = payload.split('.');
  const userId = Number(rawUserId);
  if (!Number.isSafeInteger(userId) || userId < 1) return null;
  if (!['marketing', 'reminders'].includes(category)) return null;
  const issuedSeconds = Number(issuedAt);
  if (!Number.isFinite(issuedSeconds)) return null;
  if (now - issuedSeconds * 1000 > ttlDays * 24 * 60 * 60 * 1000) return null;
  return { userId, category };
}

function clientOrigin() {
  return (process.env.CLIENT_APP_URL || process.env.CLIENT_URL || process.env.CLIENT_DOMAIN || '')
    .split(',')[0]
    .trim()
    .replace(/\/$/, '');
}

function unsubscribeUrl(userId, { category = 'marketing' } = {}) {
  const origin = (process.env.API_PUBLIC_URL || clientOrigin()).replace(/\/$/, '');
  const token = sign(userId, category);
  if (!origin || !token) return null;
  return `${origin}/api/v1/email/unsubscribe?token=${encodeURIComponent(token)}`;
}

function preferencesUrl(language = 'fr') {
  const origin = clientOrigin();
  const locale = ['ar', 'en', 'fr'].includes(language) ? language : 'fr';
  return origin ? `${origin}/${locale}/account?tab=settings` : null;
}

module.exports = { sign, verify, unsubscribeUrl, preferencesUrl, clientOrigin, DEFAULT_TTL_DAYS };
