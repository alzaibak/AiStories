const jwt = require('jsonwebtoken');
const { User } = require('../models');

// Rôles du portail administrateur : seuls eux sont soumis aux règles admin
// (session `aud: admin`, mot de passe à changer).
const ADMIN_ROLES = ['ADMIN', 'SUPER_ADMIN', 'EDITOR', 'REVIEWER'];

async function authenticate(req, res, next) {
  try {
    const authorization = req.headers.authorization;
    if (!authorization || !authorization.startsWith('Bearer ')) {
      return res.status(401).json({ message: 'Authentification requise.' });
    }
    const claims = jwt.verify(authorization.slice(7), process.env.JWT_SECRET_KEY);
    const user = await User.findByPk(claims.id);
    if (!user || user.status !== 'ACTIVE' || claims.status !== user.status || !user.emailVerifiedAt ||
      claims.role !== user.role || (claims.tokenVersion || 0) !== (user.tokenVersion || 0)) {
      return res.status(401).json({ message: 'Identifiants invalides ou compte indisponible.' });
    }
    const adminRequest = /^\/api\/(?:v1\/)?admin(?:\/|$)/.test(req.originalUrl);
    if (adminRequest && (claims.aud !== 'admin' || !ADMIN_ROLES.includes(user.role))) {
      return res.status(403).json({ message: 'Une session administrateur valide est requise.' });
    }
    // Read-only story preview: admins, editors and reviewers may open a part
    // (and its quiz) from the public reader to check their work.
    const previewRequest = req.method === 'GET' &&
      /\/stories\/[^/]+(?:\/parts\/[^/]+(?:\/quiz)?)?(?:\?|$)/.test(req.originalUrl);
    if (claims.aud === 'admin' && !adminRequest && !previewRequest && !/\/auth\/me(?:\?|$)/.test(req.originalUrl)) {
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
  if (!req.headers.authorization) return next();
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

module.exports = { authenticate, optionalAuthenticate, allowRoles };
