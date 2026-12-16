const { Op } = require('sequelize');
const { Subscription, Entitlement } = require('../models');

const privilegedRoles = new Set(['ADMIN', 'SUPER_ADMIN', 'EDITOR', 'REVIEWER']);
const subscriptionStatuses = ['active', 'trialing', 'past_due', 'canceled'];

function subscriptionIsActive(subscription, now = new Date()) {
  const expiresAt = subscription.expiresAt ? new Date(subscription.expiresAt) : null;
  if (expiresAt && expiresAt <= now) return false;

  if (subscription.status === 'active' || subscription.status === 'trialing') return true;
  if (subscription.status === 'past_due') {
    return Boolean(subscription.gracePeriodEndsAt && new Date(subscription.gracePeriodEndsAt) > now);
  }
  return subscription.status === 'canceled' && Boolean(expiresAt && expiresAt > now);
}

function guestCanReadPart(story, part) {
  return part.partNumber === 1 && Boolean(story.isFree || story.collection?.isFree);
}

async function hasPremiumEntitlement(userId, now = new Date(), entitlementModel = Entitlement) {
  if (!userId) return false;
  const entitlements = await entitlementModel.findAll({
    where: {
      userId,
      resourceType: 'premium',
      revokedAt: null,
      startsAt: { [Op.lte]: now }
    }
  });
  return entitlements.some((entitlement) =>
    !entitlement.revokedAt &&
    new Date(entitlement.startsAt) <= now &&
    (!entitlement.expiresAt || new Date(entitlement.expiresAt) > now)
  );
}

async function hasActiveSubscription(userId, now = new Date(), subscriptionModel = Subscription) {
  const subscriptions = await subscriptionModel.findAll({
    where: { userId, status: { [Op.in]: subscriptionStatuses } }
  });
  return subscriptions.some((subscription) => subscriptionIsActive(subscription, now));
}

/**
 * Charge en deux requêtes tout ce qui décide de l'accès d'un lecteur à une
 * histoire : droits actifs (histoire, parties, premium) et abonnements. Le
 * résultat se réutilise pour toutes les parties et vidéos d'une même réponse,
 * au lieu d'interroger la base pour chacune (cf. docs/rapidite-serveur.md O1).
 */
async function loadAccessContext({
  userId,
  storyId,
  partIds = [],
  now = new Date(),
  subscriptionModel = Subscription,
  entitlementModel = Entitlement
}) {
  if (!userId) return null;
  const [entitlements, subscriptions] = await Promise.all([
    entitlementModel.findAll({
      where: {
        userId,
        revokedAt: null,
        startsAt: { [Op.lte]: now },
        [Op.or]: [
          { resourceType: 'story', resourceId: storyId },
          { resourceType: 'part', resourceId: { [Op.in]: partIds.length ? partIds : [null] } },
          { resourceType: 'premium' }
        ]
      }
    }),
    subscriptionModel.findAll({ where: { userId, status: { [Op.in]: subscriptionStatuses } } })
  ]);
  const active = entitlements.filter((entitlement) =>
    !entitlement.revokedAt &&
    new Date(entitlement.startsAt) <= now &&
    (!entitlement.expiresAt || new Date(entitlement.expiresAt) > now)
  );
  return {
    storyEntitled: active.some((entitlement) =>
      entitlement.resourceType === 'story' && Number(entitlement.resourceId) === Number(storyId)),
    entitledPartIds: new Set(
      active.filter((entitlement) => entitlement.resourceType === 'part')
        .map((entitlement) => Number(entitlement.resourceId))
    ),
    premium: active.some((entitlement) => entitlement.resourceType === 'premium'),
    subscribed: subscriptions.some((subscription) => subscriptionIsActive(subscription, now))
  };
}

/**
 * Décision d'accès à une partie, calculée à partir d'un contexte déjà chargé.
 * Mêmes règles, dans le même ordre, que `canAccessPart` : droit sur l'histoire
 * ou la partie, accès anticipé, gratuité, abonnement ou droit premium.
 */
function evaluatePartAccess(context, { userId, role, story, part, now = new Date() }) {
  if (privilegedRoles.has(role)) return true;

  const entitled = Boolean(userId && context &&
    (context.storyEntitled || context.entitledPartIds.has(Number(part.id))));
  if (entitled) return true;

  if (part.releaseAt && new Date(part.releaseAt) > now) {
    if (!userId || !part.earlyAccessUntil || new Date(part.earlyAccessUntil) <= now) return false;
    return Boolean(context && (context.subscribed || context.premium));
  }

  const free = Boolean(story.isFree || story.collection?.isFree || part.isFree);
  if (!userId) return free && guestCanReadPart(story, part);
  if (free) return true;

  return Boolean(context && (context.subscribed || context.premium));
}

/**
 * Accès d'un lecteur à une partie. Fournir `context` (voir `loadAccessContext`)
 * évite une à trois requêtes par partie quand plusieurs sont évaluées d'un coup.
 */
async function canAccessPart({
  userId,
  role,
  story,
  part,
  now = new Date(),
  subscriptionModel = Subscription,
  entitlementModel = Entitlement,
  context = null
}) {
  if (privilegedRoles.has(role)) return true;

  const access = context || (userId
    ? await loadAccessContext({ userId, storyId: story.id, partIds: [part.id], now, subscriptionModel, entitlementModel })
    : null);
  return evaluatePartAccess(access, { userId, role, story, part, now });
}

function hasDownloadQuota(entitlement) {
  const limit = entitlement.downloadLimit;
  if (limit === null || limit === undefined) return true;
  return Number(entitlement.downloadCount || 0) < Number(limit);
}

async function canAccessBook({
  userId,
  role,
  book,
  now = new Date(),
  entitlementModel = Entitlement,
  allowExhausted = false
}) {
  if (privilegedRoles.has(role)) return true;
  if (!userId) return false;
  const entitlements = await entitlementModel.findAll({
    where: {
      userId,
      // Les anciens achats peuvent porter le type legacy « ebook » : ils
      // ouvrent le même livre que les droits plus récents de type « book ».
      resourceType: { [Op.in]: ['book', 'ebook'] },
      resourceId: book.id,
      revokedAt: null,
      startsAt: { [Op.lte]: now }
    }
  });
  const active = entitlements.filter((entitlement) =>
    !entitlement.revokedAt &&
    new Date(entitlement.startsAt) <= now &&
    (!entitlement.expiresAt || new Date(entitlement.expiresAt) > now)
  );
  if (!active.length) return false;
  if (allowExhausted) return true;
  // One usable right is enough: an unlimited right (rental, subscription) keeps
  // access open, and a re-bought book comes with a fresh entitlement that hands
  // out a new download while the previous, spent right stays in the library.
  return active.some((entitlement) => hasDownloadQuota(entitlement));
}

module.exports = {
  subscriptionIsActive,
  guestCanReadPart,
  hasActiveSubscription,
  hasPremiumEntitlement,
  loadAccessContext,
  evaluatePartAccess,
  canAccessPart,
  canAccessBook,
  hasDownloadQuota
};
