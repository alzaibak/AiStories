'use strict';

/**
 * Collecte des rapports CSP de la SPA (phase `Content-Security-Policy-Report-Only`).
 *
 * Le navigateur envoie ici chaque violation, sans authentification. On ne
 * stocke rien : on journalise une ligne normalisée, nettoyée des paramètres
 * d'URL (jetons, e-mails) et bornée en taille, pour pouvoir corriger la
 * politique avant de la passer en mode appliqué.
 */
const express = require('express');
const rateLimit = require('express-rate-limit');

const MAX_FIELD_LENGTH = 400;
const MAX_SAMPLE_LENGTH = 120;
const MAX_REPORTS_PER_REQUEST = 20;

const router = express.Router();

const reportRateLimit = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: 'draft-8',
  legacyHeaders: false
});

const reportBodyParser = express.json({
  type: ['application/csp-report', 'application/reports+json', 'application/json'],
  limit: '16kb'
});

function clean(value) {
  if (typeof value !== 'string') return '';
  // Les URL de document peuvent contenir des jetons ou des e-mails : on ne
  // garde que le chemin, et jamais plus de MAX_FIELD_LENGTH caractères.
  return value.split('#')[0].split('?')[0].trim().slice(0, MAX_FIELD_LENGTH);
}

function toNumber(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : null;
}

function normalize(entry) {
  // Format historique { "csp-report": {...} } ou Reporting API { type, body }.
  const body = entry && typeof entry === 'object' && entry.body && typeof entry.body === 'object'
    ? entry.body
    : entry;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;

  const report = {
    documentUri: clean(body['document-uri'] || body.documentURL),
    violatedDirective: clean(body['violated-directive'] || body.violatedDirective),
    effectiveDirective: clean(body['effective-directive'] || body.effectiveDirective),
    blockedUri: clean(body['blocked-uri'] || body.blockedURL),
    sourceFile: clean(body['source-file'] || body.sourceFile),
    line: toNumber(body['line-number'] ?? body.lineNumber),
    disposition: clean(body.disposition),
    sample: clean(body['script-sample'] || body.sample).slice(0, MAX_SAMPLE_LENGTH)
  };

  if (!report.violatedDirective && !report.effectiveDirective && !report.blockedUri) return null;
  return report;
}

router.post('/csp-report', reportRateLimit, reportBodyParser, (req, res) => {
  const payload = req.body;
  const entries = Array.isArray(payload)
    ? payload.slice(0, MAX_REPORTS_PER_REQUEST)
    : [payload && payload['csp-report'] ? payload['csp-report'] : payload];

  const reports = entries.map(normalize).filter(Boolean);
  if (!reports.length) {
    return res.status(400).json({ message: 'Rapport CSP illisible.' });
  }

  for (const report of reports) {
    console.warn(`[csp-report] ${JSON.stringify(report)}`);
  }

  res.set('Cache-Control', 'no-store');
  return res.status(204).end();
});

// Un rapport illisible ou trop gros est une erreur de client banale : on répond
// sans laisser remonter la pile au journal global, sinon quelques POST suffisent
// à noyer les logs.
router.use('/csp-report', (error, _req, res, next) => {
  if (error && (error.type === 'entity.too.large' || error.type === 'entity.parse.failed')) {
    return res.status(error.type === 'entity.too.large' ? 413 : 400).json({ message: 'Rapport CSP illisible.' });
  }
  return next(error);
});

module.exports = router;
