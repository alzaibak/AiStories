const router = require('express').Router();
const { z } = require('zod');
const { AdminTwoFactor } = require('../models');
const { authenticate, allowRoles } = require('../middleware/authorization');
const { validateBody } = require('../middleware/validation');
const { verifyPassword } = require('../utils/security');
const { setSessionCookies } = require('../utils/sessionCookies');
const { recordAudit } = require('../utils/audit');
const { logSecurityEvent } = require('../utils/securityEvents');
const totp = require('../utils/totp');
const { readSiteSettings } = require('../utils/localSettings');

/*
 * Code FA (TOTP) du tableau de bord administrateur.
 * Une fois le code validé, la session reste vérifiée pendant une heure
 * (`twoFactorUntil` dans le jeton). Passé ce délai, l'API répond 403
 * `TWO_FACTOR_REQUIRED` et l'interface redemande un code.
 */
const ADMIN_ROLES = ['ADMIN', 'SUPER_ADMIN', 'EDITOR', 'REVIEWER'];
const VERIFICATION_TTL_MS = 60 * 60 * 1000;
const codeSchema = z.object({ code: z.string().trim().regex(/^\d{6}$/) }).strict();
const disableSchema = z.object({
  password: z.string().min(1).max(200),
  code: z.string().trim().regex(/^\d{6}$/)
}).strict();

function publicUser(user) {
  const result = typeof user.toJSON === 'function' ? user.toJSON() : { ...user };
  for (const key of [
    'passwordHash', 'tokenVersion', 'revokedSessions', 'adminLoginFailedAttempts',
    'adminLockedUntil', 'loginFailedAttempts', 'loginLockedUntil'
  ]) delete result[key];
  return result;
}

async function findRecord(userId) {
  if (!AdminTwoFactor || typeof AdminTwoFactor.findByPk !== 'function') return null;
  return AdminTwoFactor.findByPk(userId);
}

function issuerName() {
  try {
    return readSiteSettings().siteName.en || 'Islamic Stories';
  } catch {
    return 'Islamic Stories';
  }
}

function statusFor(req, record) {
  const enabled = Boolean(record?.enabled);
  const verifiedUntil = req.auth?.twoFactorUntil ? Number(req.auth.twoFactorUntil) * 1000 : null;
  const now = Date.now();
  const verified = enabled ? Boolean(verifiedUntil && verifiedUntil > now) : true;
  return {
    enabled,
    verified,
    verifiedUntil: enabled && verifiedUntil ? new Date(verifiedUntil).toISOString() : null,
    remainingSeconds: enabled && verifiedUntil ? Math.max(0, Math.floor((verifiedUntil - now) / 1000)) : enabled ? 0 : null,
    serverTime: new Date(now).toISOString()
  };
}

router.get('/admin/2fa/status', authenticate, allowRoles(...ADMIN_ROLES), async (req, res, next) => {
  try {
    const record = await findRecord(req.user.id);
    res.set('Cache-Control', 'private, no-store');
    res.json(statusFor(req, record));
  } catch (error) {
    next(error);
  }
});

router.post('/admin/2fa/setup', authenticate, allowRoles(...ADMIN_ROLES), async (req, res, next) => {
  try {
    const existing = await findRecord(req.user.id);
    if (existing?.enabled) {
      return res.status(409).json({
        message: 'La double authentification est déjà activée.',
        code: 'TWO_FACTOR_ALREADY_ENABLED'
      });
    }
    const secret = totp.generateSecret();
    const encrypted = totp.encryptSecret(secret);
    if (existing) {
      await existing.update({ secretEncrypted: encrypted, enabled: false, lastUsedStep: null, enabledAt: null });
    } else {
      await AdminTwoFactor.create({ userId: req.user.id, secretEncrypted: encrypted, enabled: false });
    }
    const otpauthUrl = totp.otpauthUrl({ issuer: issuerName(), accountName: req.user.email, secret });
    const qrCodeDataUrl = await totp.qrDataUrl(otpauthUrl);
    await recordAudit(req, 'ADMIN_2FA_SETUP', 'AdminTwoFactor', req.user.id);
    res.set('Cache-Control', 'private, no-store');
    res.json({ secret, otpauthUrl, qrCodeDataUrl });
  } catch (error) {
    next(error);
  }
});

router.post('/admin/2fa/enable', authenticate, allowRoles(...ADMIN_ROLES), validateBody(codeSchema), async (req, res, next) => {
  try {
    const record = await findRecord(req.user.id);
    if (!record?.secretEncrypted) {
      return res.status(400).json({ message: 'Lancez d’abord la configuration du code FA.', code: 'TWO_FACTOR_SETUP_REQUIRED' });
    }
    if (record.enabled) {
      return res.status(409).json({ message: 'La double authentification est déjà activée.', code: 'TWO_FACTOR_ALREADY_ENABLED' });
    }
    const secret = totp.decryptSecret(record.secretEncrypted);
    const verification = totp.verifyTotp({
      secret,
      token: req.body.code,
      lastUsedStep: record.lastUsedStep
    });
    if (!verification.ok) {
      await logSecurityEvent(req, {
        type: 'admin_2fa_failed',
        severity: 'warning',
        reason: 'enable_invalid_code',
        metadata: { accountId: req.user.id, role: req.user.role }
      });
      return res.status(400).json({ message: 'Code de vérification invalide.', code: 'TWO_FACTOR_INVALID_CODE' });
    }
    await record.update({
      enabled: true,
      enabledAt: new Date(),
      lastUsedStep: verification.step
    });
    // Toute ancienne session est invalidée ; la session courante est réémise
    // avec une validité de code FA d'une heure.
    req.user.tokenVersion = (req.user.tokenVersion || 0) + 1;
    await req.user.save();
    const verifiedUntil = Date.now() + VERIFICATION_TTL_MS;
    const csrfToken = setSessionCookies(req, res, req.user, { twoFactorUntil: verifiedUntil });
    await recordAudit(req, 'ADMIN_2FA_ENABLED', 'AdminTwoFactor', req.user.id);
    await logSecurityEvent(req, {
      type: 'admin_2fa_enabled',
      severity: 'info',
      reason: 'totp_activated',
      metadata: { accountId: req.user.id, role: req.user.role }
    });
    res.json({ ...statusFor({ ...req, auth: { twoFactorUntil: Math.floor(verifiedUntil / 1000) } }, record), csrfToken });
  } catch (error) {
    next(error);
  }
});

router.post('/admin/auth/2fa/verify', authenticate, allowRoles(...ADMIN_ROLES), validateBody(codeSchema), async (req, res, next) => {
  try {
    const record = await findRecord(req.user.id);
    if (!record?.enabled || !record.secretEncrypted) {
      return res.status(400).json({ message: 'La double authentification n’est pas activée.', code: 'TWO_FACTOR_NOT_ENABLED' });
    }
    const secret = totp.decryptSecret(record.secretEncrypted);
    const verification = totp.verifyTotp({
      secret,
      token: req.body.code,
      lastUsedStep: record.lastUsedStep
    });
    if (!verification.ok) {
      await logSecurityEvent(req, {
        type: 'admin_2fa_failed',
        severity: 'warning',
        reason: verification.reason === 'replay' ? 'code_replay' : 'invalid_code',
        metadata: { accountId: req.user.id, role: req.user.role }
      });
      return res.status(400).json({ message: 'Code de vérification invalide.', code: 'TWO_FACTOR_INVALID_CODE' });
    }
    await record.update({ lastUsedStep: verification.step });
    const verifiedUntil = Date.now() + VERIFICATION_TTL_MS;
    const csrfToken = setSessionCookies(req, res, req.user, { twoFactorUntil: verifiedUntil });
    await recordAudit(req, 'ADMIN_2FA_VERIFIED', 'AdminTwoFactor', req.user.id);
    res.json({
      ...statusFor({ ...req, auth: { twoFactorUntil: Math.floor(verifiedUntil / 1000) } }, record),
      user: publicUser(req.user),
      csrfToken
    });
  } catch (error) {
    next(error);
  }
});

router.post('/admin/2fa/disable', authenticate, allowRoles(...ADMIN_ROLES), validateBody(disableSchema), async (req, res, next) => {
  try {
    const record = await findRecord(req.user.id);
    if (!record?.enabled) {
      return res.status(400).json({ message: 'La double authentification n’est pas activée.', code: 'TWO_FACTOR_NOT_ENABLED' });
    }
    const passwordOk = await verifyPassword(req.body.password, req.user.passwordHash);
    const secret = totp.decryptSecret(record.secretEncrypted);
    const verification = passwordOk
      ? totp.verifyTotp({ secret, token: req.body.code, lastUsedStep: record.lastUsedStep })
      : { ok: false, reason: 'password' };
    if (!verification.ok) {
      await logSecurityEvent(req, {
        type: 'admin_2fa_failed',
        severity: 'warning',
        reason: 'disable_invalid_credentials',
        metadata: { accountId: req.user.id, role: req.user.role }
      });
      return res.status(400).json({ message: 'Mot de passe ou code invalide.', code: 'TWO_FACTOR_INVALID_CODE' });
    }
    await record.update({
      enabled: false,
      secretEncrypted: null,
      lastUsedStep: null,
      enabledAt: null
    });
    req.user.tokenVersion = (req.user.tokenVersion || 0) + 1;
    await req.user.save();
    const csrfToken = setSessionCookies(req, res, req.user, {});
    await recordAudit(req, 'ADMIN_2FA_DISABLED', 'AdminTwoFactor', req.user.id);
    await logSecurityEvent(req, {
      type: 'admin_2fa_disabled',
      severity: 'warning',
      reason: 'totp_deactivated',
      metadata: { accountId: req.user.id, role: req.user.role }
    });
    res.json({ enabled: false, verified: true, csrfToken });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
module.exports.VERIFICATION_TTL_MS = VERIFICATION_TTL_MS;
