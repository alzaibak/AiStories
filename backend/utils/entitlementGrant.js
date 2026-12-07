/**
 * Règles de l'attribution manuelle d'un droit de téléchargement e-book.
 *
 * Un droit déjà actif ne doit jamais être réécrit : ses compteurs de
 * téléchargement appartiennent au lecteur. Seul un droit absent, révoqué,
 * expiré ou pas encore commencé est créé ou rouvert, avec un compteur neuf.
 */

/** Vrai pour un droit utilisable maintenant : non révoqué, commencé, non expiré. */
function entitlementIsActive(entitlement, now = new Date()) {
  return Boolean(entitlement && !entitlement.revokedAt &&
    (!entitlement.startsAt || new Date(entitlement.startsAt) <= now) &&
    (!entitlement.expiresAt || new Date(entitlement.expiresAt) > now));
}

/**
 * Valeurs écrites par une attribution manuelle, ou `null` quand le droit est
 * déjà actif : rien n'est alors modifié, compteurs compris.
 */
function entitlementGrantValues(item, existing, now = new Date()) {
  if (entitlementIsActive(existing, now)) return null;
  const values = {
    revokedAt: null,
    startsAt: now,
    downloadCount: 0,
    downloadLimit: 1,
    contentLanguage: item.language || existing?.contentLanguage || null
  };
  // A right whose end date already passed would stay unusable with a fresh
  // counter, so reopening it also clears that end date.
  if (existing?.expiresAt && new Date(existing.expiresAt) <= now) values.expiresAt = null;
  return values;
}

module.exports = { entitlementIsActive, entitlementGrantValues };
