'use strict';

/**
 * En-têtes de cache des réponses de l'API.
 *
 * Deux règles seulement :
 *   - `setPublicCache` pour une réponse identique pour tous (listes publiées,
 *     plans, événements) : le navigateur et un éventuel CDN peuvent la réutiliser
 *     quelques dizaines de secondes ;
 *   - `setReaderAwareCache` pour une réponse qui change selon le lecteur : cache
 *     public pour un invité, mais `private, no-store` dès qu'un `Authorization`
 *     est présent, et `Vary: Authorization` pour qu'un cache partagé ne serve
 *     jamais la variante invité à un lecteur identifié.
 *
 * L'ETag d'Express continue de fournir les 304 quand la fenêtre est dépassée.
 */

const DEFAULT_MAX_AGE_SECONDS = 30;
const DEFAULT_STALE_SECONDS = 120;

function setPublicCache(res, { maxAge = DEFAULT_MAX_AGE_SECONDS, staleWhileRevalidate = DEFAULT_STALE_SECONDS } = {}) {
  res.set('Cache-Control', `public, max-age=${maxAge}, stale-while-revalidate=${staleWhileRevalidate}`);
  return res;
}

function setReaderAwareCache(req, res, options = {}) {
  if (req.headers.authorization) {
    // La réponse contient la progression, les droits ou l'abonnement du lecteur.
    res.set('Cache-Control', 'private, no-store');
    return res;
  }
  res.vary('Authorization');
  return setPublicCache(res, options);
}

module.exports = { setPublicCache, setReaderAwareCache };
