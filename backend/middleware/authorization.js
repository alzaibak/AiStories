const jwt = require('jsonwebtoken');
const { User } = require('../models');
const {
  CSRF_HEADER,
  getSessionCookie,
  getCsrfCookie,
  sameToken
} = require('../utils/sessionCookies');
const { isSessionRevoked } = require('../utils/sessionRevocation');

// Rôles du portail administrateur : seuls eux sont soumis aux règles admin
// (session `aud: admin`, mot de passe à changer).
const ADMIN_ROLES = ['ADMIN', 'SUPER_ADMIN', 'EDITOR', 'REVIEWER'];
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function extractCredentials(req) {
  const authorization = req.headers.authorization;
  if (authorization !== undefined) {
    if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) {
      return { invalid: true };
    }
    return { token: authorization.slice(7), source: 'bearer' };
  }
  const cookieToken = getSessionCookie(req);
  return cookieToken ? { token: cookieToken, source: 'cookie' } : null;
}

function hasValidCsrf(req) {
  return sameToken(req.get(CSRF_HEADER), getCsrfCookie(req));
}

function requireCsrfForCookieAuth(req, res, next) {
  const credentials = extractCredentials(req);
  if (credentials && credentials.source === 'cookie' && !SAFE_METHODS.has(req.method) && !hasValidCsrf(req)) {
    return res.status(403).json({ message: 'Jeton CSRF manquant ou invalide.', code: 'CSRF_INVALID' });
  }
  next();
}

async function authenticate(req, res, next) {
  try {
    const credentials = extractCredentials(req);
    if (!credentials || credentials.invalid) {
      return res.status(401).json({ message: 'Authentification requise.' });
    }
    const claims = jwt.verify(credentials.token, process.env.JWT_SECRET_KEY);
    // Une session sans identifiant ne peut pas être révoquée individuellement.
    if (typeof claims?.jti !== 'string' || !claims.jti.trim()) {
      return res.status(401).json({ message: 'Jeton invalide ou expiré.' });
    }
    const user = await User.findByPk(claims.id);
    if (!user || user.status !== 'ACTIVE' || claims.status !== user.status || !user.emailVerifiedAt ||
      claims.role !== user.role || (claims.tokenVersion || 0) !== (user.tokenVersion || 0) ||
      isSessionRevoked(user, claims)) {
      return res.status(401).json({ message: 'Identifiants invalides ou compte indisponible.' });
    }
    if (credentials.source === 'cookie' && !SAFE_METHODS.has(req.method) && !hasValidCsrf(req)) {
      return res.status(403).json({ message: 'Jeton CSRF manquant ou invalide.', code: 'CSRF_INVALID' });
    }
    const adminRequest = /^\/api\/(?:v1\/)?admin(?:\/|$)/.test(req.originalUrl);
    // Le contrôle de sauvegarde reste hors du préfixe /admin pour être appelé
    // par les sondes, mais exige la même session administrateur.
    const backupHealthRequest = /^\/api\/(?:v1\/)?health\/backup(?:\/|\?|$)/.test(req.originalUrl);
    const adminAreaRequest = adminRequest || backupHealthRequest;
    if (adminAreaRequest && (claims.aud !== 'admin' || !ADMIN_ROLES.includes(user.role))) {
      return res.status(403).json({ message: 'Une session administrateur valide est requise.' });
    }
    // Code FA (TOTP) : un jeton en attente ou dont la vérification d'une heure
    // est expirée ne donne accès qu'aux routes de vérification et d'identité.
    const twoFactorRoute = /^\/api\/(?:v1\/)?admin\/(?:2fa(?:\/|$)|auth\/2fa\/verify(?:\?|$))/.test(req.originalUrl);
    const identityRoute = /\/auth\/(?:me|logout)(?:\?|$)/.test(req.originalUrl);
    if (claims.aud === 'admin' && ADMIN_ROLES.includes(user.role) && !twoFactorRoute && !identityRoute) {
      if (claims.twoFactorPending) {
        return res.status(403).json({
          message: 'Saisissez le code de votre application d’authentification.',
          code: 'TWO_FACTOR_REQUIRED',
          twoFactorRequired: true
        });
      }
      if (claims.twoFactorUntil !== undefined) {
        const nowSeconds = Math.floor(Date.now() / 1000);
        if (!Number.isFinite(Number(claims.twoFactorUntil)) || Number(claims.twoFactorUntil) <= nowSeconds) {
          return res.status(403).json({
            message: 'Votre vérification 2FA a expiré. Saisissez un nouveau code.',
            code: 'TWO_FACTOR_REQUIRED',
            twoFactorRequired: true,
            expired: true
          });
        }
      }
    }
    req.auth = claims;
    // Read-only story preview: admins, editors and reviewers may open a part
    // (and its quiz) from the public reader to check their work.
    const previewRequest = req.method === 'GET' &&
      /\/stories\/[^/]+(?:\/parts\/[^/]+(?:\/quiz)?)?(?:\?|$)/.test(req.originalUrl);
    if (claims.aud === 'admin' && !adminAreaRequest && !previewRequest && !/\/auth\/me(?:\?|$)/.test(req.originalUrl)) {
      return res.status(403).json({ message: 'Cette session est réservée au sous-domaine administrateur.' });
    }
    // Un compte marqué « mot de passe à changer » garde deux portes de sortie :
    // `/auth/password/change` (lecteur) et `/admin/superadmin/change-password`
    // (administrateur), qui lèvent le drapeau. Sans elles, le compte serait
    // bloqué partout, sans aucun moyen de satisfaire l'exigence.
    // `/auth/me` reste aussi ouvert pour que l'interface puisse guider.
    if (user.mustChangePassword &&
      !/\/(?:auth\/me|auth\/password\/change|superadmin\/change-password)(?:\?|$)/.test(req.originalUrl)) {
      return res.status(403).json({ message: 'Un changement de mot de passe est obligatoire avant de continuer.', code: 'PASSWORD_CHANGE_REQUIRED' });
    }
    // Un compte en attente de code FA ne peut pas non plus changer son mot de
    // passe : la vérification 2FA passe toujours en premier.
    req.user = user;
    next();
  } catch (error) {
    if (error.name === 'JsonWebTokenError' || error.name === 'TokenExpiredError') {
      return res.status(401).json({ message: 'Jeton invalide ou expiré.' });
    }
    next(error);
  }
}

function optionalAuthenticate(req, res, next) {
  if (!req.headers.authorization && !getSessionCookie(req)) return next();
  return authenticate(req, res, next);
}

function allowRoles(...roles) {
  return (req, res, next) => {
    const effectiveRoles = req.user?.role === 'SUPER_ADMIN' && roles.includes('ADMIN')
      ? [...roles, 'SUPER_ADMIN']
      : roles;
    if (!req.user || !effectiveRoles.includes(req.user.role)) {
      return res.status(403).json({ message: 'Rôle non autorisé.' });
    }
    next();
  };
}

module.exports = { authenticate, optionalAuthenticate, allowRoles, requireCsrfForCookieAuth };
