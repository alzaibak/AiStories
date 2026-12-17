const express = require('express');
const router = express.Router();
const { PolicyPage } = require('../models');
const { authenticate, allowRoles } = require('../middleware/authorization');
const {
  findLegalDocument,
  resolveLegalDocument,
  legalDocumentDefaults
} = require('../utils/legalDocuments');
const { getLegalDocumentOverride, readSiteSettings } = require('../utils/localSettings');

/*
 * Pages légales (mentions légales, CGV, confidentialité, cookies).
 * Les textes sont stockés dans `policy_pages` et modifiables depuis
 * l'administration (PUT /admin/system/policy/:code, route existante).
 * Si aucune version n'est enregistrée, le modèle par défaut est renvoyé.
 */

router.get('/legal/:code', async (req, res, next) => {
  try {
    const document = findLegalDocument(req.params.code);
    if (!document) return res.status(404).json({ message: 'Page introuvable.' });
    // Les textes légaux modifiés par l'admin vivent dans le fichier local
    // (`site-settings.json`). La table `policy_pages` reste lue en repli pour
    // les versions déjà enregistrées avant la bascule, sans être modifiée.
    const localOverride = getLegalDocumentOverride(document.code);
    let storedTranslations = localOverride;
    if (!storedTranslations) {
      const stored = await PolicyPage.findOne({ where: { code: document.code } });
      storedTranslations = stored?.translations || null;
    }
    const resolved = resolveLegalDocument(document.code, {
      language: String(req.query.lang || 'ar'),
      stored: storedTranslations,
      settings: readSiteSettings()
    });
    res.set('Cache-Control', 'public, max-age=300');
    res.json({
      code: resolved.code,
      path: resolved.path,
      title: resolved.title,
      body: resolved.body,
      customized: Boolean(storedTranslations && storedTranslations[resolved.language]?.body)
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
  const { readSiteSettings } = require('../utils/localSettings');
  const overrides = readSiteSettings().legalDocuments || {};
  res.set('Cache-Control', 'private, no-store');
  res.json(overrides);
});

module.exports = router;
