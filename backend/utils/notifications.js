const FAMILIES = ['orders', 'donations', 'returns', 'badges', 'content', 'security'];
const DEFAULT_PREFERENCES = Object.fromEntries(FAMILIES.map((family) => [family, true]));

const FAMILY_BY_TYPE = {
  order_paid: 'orders',
  order_shipped: 'orders',
  donation_received: 'donations',
  donation_failed: 'donations',
  campaign_completed: 'donations',
  return_requested: 'returns',
  return_approved: 'returns',
  return_rejected: 'returns',
  return_refunded: 'returns',
  badge_awarded: 'badges',
  badge_revoked: 'badges',
  new_part: 'content',
  story_published: 'content',
  quiz_result: 'content',
  security: 'security'
};

function preferencesFor(user) {
  const stored = user?.emailPreferences?.inApp;
  const result = { ...DEFAULT_PREFERENCES };
  if (stored && typeof stored === 'object') {
    for (const family of FAMILIES) {
      if (typeof stored[family] === 'boolean') result[family] = stored[family];
    }
  }
  return result;
}

function familyEnabled(user, type) {
  const family = FAMILY_BY_TYPE[type];
  if (!family) return true;
  // Security notices are never silenced.
  if (family === 'security') return true;
  return preferencesFor(user)[family] !== false;
}

/**
 * Creates one notification. Best-effort: a missing row must never fail the
 * business action that triggered it (payment, return, badge…).
 */
async function createNotification({
  userId,
  type,
  title,
  body = null,
  link = null,
  groupKey = null,
  user = null,
  transaction = null
} = {}) {
  try {
    const recipientId = Number(userId);
    if (!Number.isSafeInteger(recipientId) || recipientId < 1) return null;
    const { User, Notification } = require('../models');
    const owner = user || await User.findByPk(recipientId, { attributes: ['id', 'emailPreferences'] });
    if (!owner || !familyEnabled(owner, type)) return null;
    return await Notification.create({
      userId: recipientId,
      type: String(type).slice(0, 60),
      title: String(title || '').slice(0, 255),
      body: body ? String(body).slice(0, 2000) : null,
      data: {
        ...(link ? { link: String(link).slice(0, 500) } : {}),
        ...(groupKey ? { groupKey: String(groupKey).slice(0, 120) } : {})
      }
    }, transaction ? { transaction } : undefined);
  } catch (error) {
    return null;
  }
}

module.exports = { createNotification, preferencesFor, familyEnabled, FAMILIES, DEFAULT_PREFERENCES, FAMILY_BY_TYPE };
