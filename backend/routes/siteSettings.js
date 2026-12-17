const router = require('express').Router();
const { authenticate, allowRoles } = require('../middleware/authorization');
const { validateBody } = require('../middleware/validation');
const { recordAudit } = require('../utils/audit');
const {
  readSiteSettings,
  writeSiteSettings,
  siteSettingsPayloadSchema
} = require('../utils/localSettings');

/*
 * Nom de la boutique et informations légales : stockés dans un fichier JSON
 * local (`backend/data/shop-settings.json`, ou l'ancien `site-settings.json`),
 * jamais en base de données. Les routes d'écriture restent disponibles pour
 * compatibilité ; l'administration ne propose plus de formulaire.
 */
router.get('/site-settings', (req, res) => {
  const settings = readSiteSettings();
  res.set('Cache-Control', 'public, max-age=60');
  res.json({
    siteName: settings.siteName,
    contactEmail: settings.contactEmail,
    legal: settings.legal
  });
});

const admins = [authenticate, allowRoles('ADMIN', 'SUPER_ADMIN')];

router.get('/admin/system/site-settings', ...admins, (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  res.json(readSiteSettings());
});

router.put('/admin/system/site-settings', ...admins, validateBody(siteSettingsPayloadSchema), async (req, res, next) => {
  try {
    const saved = writeSiteSettings({
      siteName: req.body.siteName,
      contactEmail: req.body.contactEmail,
      legal: req.body.legal
    }, req.user.id);
    await recordAudit(req, 'UPDATE_SITE_SETTINGS', 'SiteSettings', 'local-file', {
      language: req.body.language || null
    }).catch(() => {});
    res.set('Cache-Control', 'private, no-store');
    res.json(saved);
  } catch (error) {
    next(error);
  }
});

module.exports = router;
