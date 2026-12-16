const jwt = require('jsonwebtoken');
const { Op, fn, col, where } = require('sequelize');
const { getSessionCookie } = require('./sessionCookies');
const { logSecurityEvent } = require('./securityEvents');

function activeRevokedSessions(revokedSessions, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!Array.isArray(revokedSessions)) return [];
  return revokedSessions.filter((entry) =>
    entry &&
    typeof entry.jti === 'string' &&
    entry.jti &&
    Number.isFinite(entry.exp) &&
    entry.exp > nowSeconds
  );
}

function isSessionRevoked(user, claims) {
  if (!claims || typeof claims.jti !== 'string' || !claims.jti) return false;
  return activeRevokedSessions(user?.revokedSessions).some((entry) => entry.jti === claims.jti);
}

function sessionTokenFromRequest(req) {
  const authorization = req.headers?.authorization;
  if (typeof authorization === 'string' && authorization.startsWith('Bearer ')) {
    const token = authorization.slice(7).trim();
    if (token) return token;
  }
  return getSessionCookie(req);
}

function verifiedSessionClaims(token) {
  if (!token || !process.env.JWT_SECRET_KEY) return null;
  try {
    return jwt.verify(token, process.env.JWT_SECRET_KEY);
  } catch {
    // Un jeton déjà expiré ou invalide n'a plus besoin d'être révoqué.
    return null;
  }
}

/**
 * Retire les entrées expirées de `users.revokedSessions` pour tous les comptes.
 * Chaque compte est verrouillé dans sa transaction pour ne pas perdre une
 * révocation ajoutée par un logout concurrent.
 */
async function cleanupExpiredRevokedSessions(
  User,
  { nowSeconds = Math.floor(Date.now() / 1000) } = {}
) {
  if (!User || !User.sequelize) return { users: 0, entries: 0 };
  const candidates = await User.findAll({
    attributes: ['id'],
    where: where(fn('JSON_LENGTH', col('revokedSessions')), { [Op.gt]: 0 })
  });
  let users = 0;
  let entries = 0;
  for (const { id } of candidates) {
    await User.sequelize.transaction(async (transaction) => {
      const user = await User.findByPk(id, {
        transaction,
        lock: transaction.LOCK.UPDATE
      });
      if (!user) return;
      const current = Array.isArray(user.revokedSessions) ? user.revokedSessions : [];
      const active = activeRevokedSessions(current, nowSeconds);
      if (active.length === current.length) return;
      user.revokedSessions = active;
      user.changed('revokedSessions', true);
      await user.save({ transaction });
      users += 1;
      entries += current.length - active.length;
    });
  }
  return { users, entries };
}

async function revokeRequestSessions(req, User) {
  const token = sessionTokenFromRequest(req);
  const claims = verifiedSessionClaims(token);
  if (!claims || !Number.isInteger(claims.id) ||
    typeof claims.jti !== 'string' || !claims.jti) return;
  const exp = Number.isFinite(claims.exp)
    ? claims.exp
    : Math.floor(Date.now() / 1000) + 3 * 24 * 60 * 60;

  let newlyRevoked = false;
  await User.sequelize.transaction(async (transaction) => {
    const user = await User.findByPk(claims.id, {
      transaction,
      lock: transaction.LOCK.UPDATE
    });
    if (!user) return;
    const now = Math.floor(Date.now() / 1000);
    const merged = new Map(
      activeRevokedSessions(user.revokedSessions, now).map((entry) => [entry.jti, entry.exp])
    );
    if (!merged.has(claims.jti)) newlyRevoked = true;
    merged.set(claims.jti, exp);
    user.revokedSessions = [...merged].map(([jti, entryExp]) => ({ jti, exp: entryExp }));
    user.changed('revokedSessions', true);
    await user.save({ transaction });
  });
  if (newlyRevoked) {
    await logSecurityEvent(req, {
      type: 'session_revoked',
      severity: 'info',
      reason: 'Session révoquée lors de la déconnexion.',
      userId: claims.id,
      metadata: { jti: claims.jti }
    });
  }
}

module.exports = {
  activeRevokedSessions,
  cleanupExpiredRevokedSessions,
  isSessionRevoked,
  revokeRequestSessions
};
