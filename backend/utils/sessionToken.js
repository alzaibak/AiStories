const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');

function createSessionToken(user, options = {}) {
  const secret = process.env.JWT_SECRET_KEY;
  if (!secret || secret.length < 32) {
    const error = new Error('La configuration JWT du serveur est manquante ou trop courte.');
    error.status = 503;
    throw error;
  }
  const isAdminRole = ['ADMIN', 'SUPER_ADMIN', 'EDITOR', 'REVIEWER'].includes(user.role);
  const payload = {
    id: user.id,
    role: user.role,
    status: user.status,
    isAdmin: ['ADMIN', 'SUPER_ADMIN'].includes(user.role),
    aud: isAdminRole ? 'admin' : 'client',
    tokenVersion: user.tokenVersion || 0,
    jti: crypto.randomUUID()
  };
  // Jeton en attente du code FA : aucun accès admin tant que le TOTP n'est pas validé.
  if (options.twoFactorPending) payload.twoFactorPending = true;
  // Validation TOTP valable une heure (epoch en secondes).
  if (options.twoFactorUntil) payload.twoFactorUntil = Math.floor(Number(options.twoFactorUntil) / 1000);
  return jwt.sign(payload, secret, {
    expiresIn: isAdminRole ? (options.twoFactorPending ? '10m' : '3h') : '3d'
  });
}

module.exports = { createSessionToken };
