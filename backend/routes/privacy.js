const crypto = require('node:crypto');
const express = require('express');
const { Op } = require('sequelize');
const { z } = require('zod');
const router = express.Router();
const {
  sequelize,
  User,
  StoreOrder,
  StoreOrderItem,
  Donation,
  RecurringDonation,
  Subscription,
  StoryReview,
  ReadingProgress,
  Entitlement,
  ReturnRequest,
  MysteryBoxPurchase,
  BadgeAward,
  Certificate,
  StoreCart,
  DownloadToken,
  Notification
} = require('../models');
const { authenticate, allowRoles } = require('../middleware/authorization');
const { recordAudit } = require('../utils/audit');
const { logSecurityEvent } = require('../utils/securityEvents');
const { hashPassword, verifyPassword } = require('../utils/security');
const { createStripeClient } = require('../utils/stripe');
const { clearSessionCookies } = require('../utils/sessionCookies');

const readers = [authenticate, allowRoles('READER')];

const accountDeletionSchema = z.object({
  password: z.string().min(1).max(200),
  acceptDeletion: z.literal(true)
}).strict();

/* Champs techniques ou de paiement retirés de l'export (aucun secret). */
const PRIVATE_ORDER_FIELDS = [
  'idempotencyKey', 'lastStripeSyncAt', 'stripeCheckoutSessionId', 'stripePaymentIntentId',
  'stripeInvoiceId', 'stripeRefundId', 'stripePriceId', 'stripeProductId',
  'paypalOrderId', 'paypalCaptureId', 'paypalRefundId', 'stripeCustomerId',
  // Identifiant d'abonnement Stripe (abonnements et dons récurrents) :
  // référence technique de paiement, jamais exportée.
  'stripeSubscriptionId'
];

function plain(instance) {
  return instance && typeof instance.toJSON === 'function' ? instance.toJSON() : instance;
}

function stripFields(row, fields = PRIVATE_ORDER_FIELDS) {
  const value = { ...plain(row) };
  for (const field of fields) delete value[field];
  return value;
}

function publicProfile(user) {
  const value = plain(user) || {};
  delete value.passwordHash;
  delete value.tokenVersion;
  delete value.revokedSessions;
  delete value.adminLoginFailedAttempts;
  delete value.adminLockedUntil;
  delete value.loginFailedAttempts;
  delete value.loginLockedUntil;
  delete value.stripeCustomerId;
  return value;
}

/**
 * Construit l'export JSON des données personnelles du lecteur.
 * Fonction pure (testée sans base) : aucun mot de passe ni identifiant de
 * paiement n'est inclus.
 */
function buildPersonalDataExport(user, data = {}, generatedAt = new Date()) {
  const orders = (data.orders || []).map((order) => ({
    ...stripFields(order, [...PRIVATE_ORDER_FIELDS, 'taxMinor']),
    items: (data.orderItems || [])
      .filter((item) => Number(plain(item)?.orderId) === Number(plain(order)?.id))
      .map((item) => stripFields(item, []))
  }));
  return {
    formatVersion: 1,
    generatedAt: generatedAt.toISOString(),
    profile: publicProfile(user),
    orders,
    donations: (data.donations || []).map((row) => stripFields(row)),
    recurringDonations: (data.recurringDonations || []).map((row) => stripFields(row)),
    subscriptions: (data.subscriptions || []).map((row) => stripFields(row)),
    reviews: (data.reviews || []).map((row) => stripFields(row, ['moderationNote'])),
    readingProgress: (data.readingProgress || []).map((row) => stripFields(row, [])),
    entitlements: (data.entitlements || []).map((row) => stripFields(row, [])),
    returns: (data.returns || []).map((row) => stripFields(row, ['internalNotes', 'createdByAdminId'])),
    mysteryBoxPurchases: (data.mysteryBoxPurchases || []).map((row) => stripFields(row)),
    badges: (data.badges || []).map((row) => stripFields(row, [])),
    certificates: (data.certificates || []).map((row) => stripFields(row, []))
  };
}

/** Identité anonyme appliquée au compte supprimé (aucune donnée d'origine). */
function anonymizedIdentity(userId, anonymizedPasswordHash) {
  const suffix = crypto.randomBytes(8).toString('hex');
  return {
    firstName: 'Compte',
    lastName: 'Supprimé',
    email: `deleted-${Number(userId)}-${suffix}@anonymized.invalid`,
    passwordHash: anonymizedPasswordHash,
    status: 'SUSPENDED',
    emailVerifiedAt: null,
    avatarUrl: null,
    shippingAddress: null,
    stripeCustomerId: null,
    emailPreferences: { marketing: false, reminders: false, inApp: { orders: false, donations: false, returns: false, badges: false, content: false } },
    twoFactorEnabled: false,
    mustChangePassword: false,
    loginFailedAttempts: 0,
    loginLockedUntil: null,
    adminLoginFailedAttempts: 0,
    adminLockedUntil: null,
    revokedSessions: [],
    tokenVersion: 1
  };
}

router.get('/me/export-data', ...readers, async (req, res, next) => {
  try {
    const userId = req.user.id;
    const [orders, donations, recurringDonations, subscriptions, reviews, readingProgress,
      entitlements, returns, mysteryBoxPurchases, badges, certificates] = await Promise.all([
      StoreOrder.findAll({ where: { userId }, order: [['createdAt', 'DESC']] }),
      Donation.findAll({ where: { userId }, order: [['createdAt', 'DESC']] }),
      RecurringDonation.findAll({ where: { userId }, order: [['createdAt', 'DESC']] }),
      Subscription.findAll({ where: { userId }, order: [['createdAt', 'DESC']] }),
      StoryReview.findAll({ where: { userId }, order: [['createdAt', 'DESC']] }),
      ReadingProgress.findAll({ where: { userId }, order: [['lastReadAt', 'DESC']] }),
      Entitlement.findAll({ where: { userId }, order: [['id', 'DESC']] }),
      ReturnRequest.findAll({ where: { userId }, order: [['createdAt', 'DESC']] }),
      MysteryBoxPurchase.findAll({ where: { userId }, order: [['createdAt', 'DESC']] }),
      BadgeAward.findAll({ where: { userId }, order: [['createdAt', 'DESC']] }),
      Certificate.findAll({ where: { userId }, order: [['createdAt', 'DESC']] })
    ]);
    const orderIds = orders.map((order) => order.id);
    const orderItems = orderIds.length
      ? await StoreOrderItem.findAll({ where: { orderId: { [Op.in]: orderIds } } })
      : [];
    const payload = buildPersonalDataExport(req.user, {
      orders, orderItems, donations, recurringDonations, subscriptions, reviews,
      readingProgress, entitlements, returns, mysteryBoxPurchases, badges, certificates
    });
    await recordAudit(req, 'EXPORT_PERSONAL_DATA', 'User', userId, {
      orders: orders.length,
      donations: donations.length,
      reviews: reviews.length
    });
    res.set('Cache-Control', 'private, no-store');
    res.set('Content-Disposition', `attachment; filename="mes-donnees-${userId}-${Date.now()}.json"`);
    res.json(payload);
  } catch (error) {
    next(error);
  }
});

router.delete('/me/account', ...readers, async (req, res, next) => {
  try {
    const parsed = accountDeletionSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(422).json({
        message: 'Confirmation de suppression invalide.',
        fields: Object.fromEntries(parsed.error.issues.map((issue) => [issue.path.join('.'), issue.message]))
      });
    }
    if (!await verifyPassword(parsed.data.password, req.user.passwordHash)) {
      await logSecurityEvent(req, {
        type: 'account_deletion_failed',
        severity: 'warning',
        reason: 'invalid_password',
        metadata: { accountId: req.user.id }
      });
      return res.status(401).json({ message: 'Mot de passe incorrect.' });
    }

    const activeSubscriptions = await Subscription.findAll({
      where: { userId: req.user.id, status: { [Op.in]: ['active', 'trialing', 'past_due', 'incomplete'] } }
    });
    const activeRecurring = await RecurringDonation.findAll({
      where: { userId: req.user.id, status: { [Op.in]: ['pending', 'active', 'past_due'] } }
    });

    const stripeManaged = [
      ...activeSubscriptions.filter((subscription) => subscription.stripeSubscriptionId)
        .map((subscription) => ({ type: 'subscription', id: subscription.stripeSubscriptionId })),
      ...activeRecurring.filter((record) => record.stripeSubscriptionId)
        .map((record) => ({ type: 'recurring_donation', id: record.stripeSubscriptionId }))
    ];
    if (stripeManaged.length && process.env.STRIPE_SECRET_KEY) {
      try {
        const stripe = createStripeClient();
        for (const item of stripeManaged) {
          await stripe.subscriptions.cancel(item.id);
        }
      } catch (error) {
        console.error('Annulation des abonnements avant suppression impossible :', error.message);
        return res.status(502).json({
          message: 'La suppression du compte est momentanément indisponible. Réessayez plus tard.'
        });
      }
    }

    const userId = req.user.id;
    const anonymizedHash = await hashPassword(crypto.randomBytes(32).toString('hex'));
    const currentTokenVersion = Number(req.user.tokenVersion) || 0;
    const identity = anonymizedIdentity(userId, anonymizedHash);
    identity.tokenVersion = currentTokenVersion + 1;

    await sequelize.transaction(async (transaction) => {
      const now = new Date();
      await StoreOrder.update(
        { customerEmail: null, shippingAddress: null },
        { where: { userId }, transaction }
      );
      await MysteryBoxPurchase.update(
        { shippingAddress: null },
        { where: { userId }, transaction }
      );
      await Donation.update(
        { displayName: null, message: null, isAnonymous: true },
        { where: { userId }, transaction }
      );
      if (activeRecurring.length) {
        await RecurringDonation.update(
          { status: 'canceled', cancelAtPeriodEnd: true },
          { where: { id: { [Op.in]: activeRecurring.map((record) => record.id) } }, transaction }
        );
      }
      if (activeSubscriptions.length) {
        await Subscription.update(
          { status: 'canceled', cancelAtPeriodEnd: true },
          { where: { id: { [Op.in]: activeSubscriptions.map((subscription) => subscription.id) } }, transaction }
        );
      }
      await Entitlement.update(
        { revokedAt: now },
        { where: { userId, revokedAt: null }, transaction }
      );
      await DownloadToken.destroy({ where: { userId }, transaction });
      await StoreCart.destroy({ where: { userId }, transaction });
      await ReadingProgress.destroy({ where: { userId }, transaction });
      await Notification.destroy({ where: { userId }, transaction });
      await User.update(identity, { where: { id: userId }, transaction });
    });

    await recordAudit(req, 'DELETE_ACCOUNT', 'User', userId, {
      ordersAnonymized: true,
      subscriptionsCanceled: activeSubscriptions.length,
      recurringDonationsCanceled: activeRecurring.length
    });
    await logSecurityEvent(req, {
      type: 'account_deleted',
      severity: 'info',
      reason: 'reader_requested_deletion',
      userId,
      metadata: {
        subscriptionsCanceled: activeSubscriptions.length,
        recurringDonationsCanceled: activeRecurring.length
      }
    });
    clearSessionCookies(req, res);
    res.json({ deleted: true });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
module.exports.buildPersonalDataExport = buildPersonalDataExport;
module.exports.anonymizedIdentity = anonymizedIdentity;
module.exports.accountDeletionSchema = accountDeletionSchema;
