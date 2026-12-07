'use strict';

/**
 * Interprète `TRUST_PROXY` pour `app.set('trust proxy', …)`.
 *
 * Désactivé par défaut : sans configuration explicite, Express ignore
 * `X-Forwarded-For`/`X-Forwarded-Proto` et `req.ip` reste l'adresse de la
 * connexion TCP. Derrière un reverse proxy, il faut indiquer le nombre de
 * sauts de confiance (`TRUST_PROXY=1`) ou les plages des proxys
 * (`TRUST_PROXY=loopback,10.0.0.0/8`), jamais `true` en production : n'importe
 * quel client pourrait alors falsifier son IP et contourner les limiteurs.
 */
function parseTrustProxy(value) {
  const raw = String(value ?? '').trim();
  if (!raw || raw === '0' || raw.toLowerCase() === 'false') return false;
  if (raw.toLowerCase() === 'true') return true;
  if (/^\d+$/.test(raw)) return Number(raw);
  const entries = raw.split(',').map((entry) => entry.trim()).filter(Boolean);
  return entries.length ? entries : false;
}

/**
 * Valeur à passer à `app.set('trust proxy', …)`, avec un garde-fou de démarrage.
 *
 * `true` fait confiance à `X-Forwarded-For` quel que soit l'émetteur : en
 * production, n'importe quel client pourrait annoncer l'IP de son choix,
 * contourner les limiteurs de débit et fausser la journalisation. Express et
 * express-rate-limit le signalent d'ailleurs comme permissif.
 */
function resolveTrustProxy({ value, nodeEnv } = {}) {
  const parsed = parseTrustProxy(value);
  const production = String(nodeEnv || '').trim().toLowerCase() === 'production';
  if (parsed === true && production) {
    const error = new Error(
      'TRUST_PROXY=true est refusé quand NODE_ENV=production : l’IP serait falsifiable via X-Forwarded-For ' +
      'et les limiteurs de débit contournables. Indiquez le nombre de sauts du proxy (TRUST_PROXY=1) ' +
      'ou la liste des plages de confiance (TRUST_PROXY=loopback,10.0.0.0/8).'
    );
    error.code = 'TRUST_PROXY_PERMISSIVE';
    throw error;
  }
  return parsed;
}

module.exports = { parseTrustProxy, resolveTrustProxy };
