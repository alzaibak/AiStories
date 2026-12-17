const express = require('express');
const router = express.Router();
const { authenticate, allowRoles } = require('../middleware/authorization');
const {
  findLegalDocument,
  resolveLegalDocument,
  legalDocumentDefaults
} = require('../utils/legalDocuments');
const { getLegalDocumentOverride, readSiteSettings } = require('../utils/localSettings');

/*
 * Pages légales (mentions légales, CGV, confidentialité, cookies).
 * Les textes personnalisés sont lus dans le fichier local
 * `backend/data/legal-pages.json` (ou l'ancien `site-settings.json`),
 * jamais en base de données. Si aucun texte local n'existe, le modèle par
 * défaut est renvoyé.
 */

router.get('/legal/:code', (req, res, next) => {
  try {
    const document = findLegalDocument(req.params.code);
    if (!document) return res.status(404).json({ message: 'Page introuvable.' });
    const localOverride = getLegalDocumentOverride(document.code);
    const resolved = resolveLegalDocument(document.code, {
      language: String(req.query.lang || 'ar'),
      stored: localOverride,
      settings: readSiteSettings()
    });
    if (!resolved) return res.status(404).json({ message: 'Page introuvable.' });
    res.set('Cache-Control', 'public, max-age=300');
    res.json({
      code: resolved.code,
      path: resolved.path,
      title: resolved.title,
      body: resolved.body,
      html: resolved.html === true,
      customized: Boolean(localOverride)
    });
  } catch (error) {
    next(error);
  }
});

router.get('/admin/system/policy-defaults', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  res.json(legalDocumentDefaults());
});

router.get('/admin/system/legal-overrides', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const codes = legalDocumentDefaults().map((document) => document.code);
  const overrides = {};
  for (const code of codes) {
    const value = getLegalDocumentOverride(code);
    if (value) overrides[code] = value;
  }
  res.json(overrides);
});

module.exports = router;
