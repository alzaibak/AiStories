'use strict';

const { Op } = require('sequelize');
const {
  sequelize,
  StoreOrder,
  StoreOrderItem,
  StoreOrderEvent,
  Subscription,
  SubscriptionPayment,
  Plan,
  Entitlement,
  ReadingProgress,
  ReturnRequest,
  ReturnRefund,
  User,
  RefundReason,
  RefundRequest,
  RefundRequestEvent
} = require('../../models');
const { createStripeClient } = require('../stripe');
const paypal = require('../paypal');
const {
  DAY_MS,
  calculateRefundProposal,
  explainProposal,
  localizedLabel,
  fromMinor,
  toMinor,
  roundMinor
} = require('./calculator');
const { notifyRefundProcessed } = require('./emails');

const LANGUAGES = ['ar', 'en', 'fr'];
const OPEN_STATUSES = ['pending', 'processing', 'refund_failed'];
const FINAL_STATUSES = ['refunded', 'partially_refunded'];
const ORDER_REFUNDABLE_STATUSES = ['paid', 'fulfilled', 'partially_refunded'];

const DEFAULT_REFUND_REASONS = [
  {
    code: 'withdrawal_14d',
    category: 'withdrawal',
    prorationBasis: 'auto',
    legalWindowDays: 14,
    sortOrder: 1,
    translations: {
      ar: 'العدول خلال 14 يومًا',
      en: '14-day right of withdrawal',
      fr: 'Rétractation dans les 14 jours'
    }
  },
  {
    code: 'service_failure',
    category: 'service_failure',
    prorationBasis: 'none',
    legalWindowDays: null,
    sortOrder: 2,
    translations: {
      ar: 'مشكلة تقنية أو خدمة غير مقدمة',
      en: 'Technical problem or service not provided',
      fr: 'Problème technique ou service non fourni'
    }
  },
  {
    code: 'unwanted_subscription_charge',
    category: 'unwanted_charge',
    prorationBasis: 'none',
    legalWindowDays: null,
    sortOrder: 3,
    translations: {
      ar: 'خصم اشتراك غير مرغوب فيه',
      en: 'Unwanted subscription charge',
      fr: 'Prélèvement d’abonnement non voulu'
    }
  },
  {
    code: 'commercial_gesture',
    category: 'commercial_gesture',
    prorationBasis: 'none',
    legalWindowDays: null,
    sortOrder: 4,
    translations: {
      ar: 'بادرة تجارية',
      en: 'Commercial gesture',
      fr: 'Geste commercial'
    }
  }
];

function httpError(status, message, code) {
  const error = new Error(message);
  error.status = status;
  if (code) error.code = code;
  return error;
}

function pickLanguage(language, fallback = 'fr') {
  if (LANGUAGES.includes(language)) return language;
  if (LANGUAGES.includes(fallback)) return fallback;
  return 'fr';
}

function normalizeTranslations(translations) {
  const source = translations && typeof translations === 'object' ? translations : {};
  return {
    ar: String(source.ar || '').trim(),
    en: String(source.en || '').trim(),
    fr: String(source.fr || '').trim()
  };
}

function serializeReason(reason, language = 'fr') {
  const translations = normalizeTranslations(reason.translations);
  return {
    id: reason.id,
    code: reason.code,
    category: reason.category,
    translations,
    label: translations[pickLanguage(language)] || translations.fr || translations.en || translations.ar || reason.code,
    prorationBasis: reason.prorationBasis,
    legalWindowDays: reason.legalWindowDays,
    isActive: Boolean(reason.isActive),
    sortOrder: reason.sortOrder,
    createdAt: reason.createdAt,
    updatedAt: reason.updatedAt
  };
}

function snapshotReason(reason) {
  const source = reason?.reasonSnapshot || reason;
  return {
    code: source.code,
    category: source.category,
    translations: normalizeTranslations(source.translations),
    prorationBasis: source.prorationBasis,
    legalWindowDays: source.legalWindowDays ?? null
  };
}

function providerErrorMessage(error) {
  const raw = error?.message || 'Payment provider error';
  return String(raw).replace(/\s+/g, ' ').trim().slice(0, 500);
}

function paidAmountMinor(order) {
  const paid = order.paidAmount === null || order.paidAmount === undefined ? order.total : order.paidAmount;
  return Math.max(0, toMinor(paid));
}

function paymentReferenceForOrder(order) {
  const rawProvider = String(order.paymentProvider || '').toLowerCase();
  const provider = rawProvider.includes('paypal')
    ? 'paypal'
    : rawProvider.includes('stripe')
      ? 'stripe'
      : (order.stripePaymentIntentId || !order.paypalCaptureId ? 'stripe' : 'paypal');
  return {
    provider,
    paymentReference: provider === 'paypal' ? order.paypalCaptureId || null : order.stripePaymentIntentId || null
  };
}

/* ------------------------------------------------------------------ */
/* Provider state (retry safety)                                       */
/* ------------------------------------------------------------------ */

const REFUND_TAG_PREFIX = 'aistories-refund';
const STRIPE_REFUND_STATUSES_IGNORED = ['failed', 'canceled'];
const PAYPAL_REFUND_STATUSES_IGNORED = ['FAILED', 'CANCELLED'];

function paypalRefundTag(requestId) {
  return `${REFUND_TAG_PREFIX}-${requestId}`;
}

/** Stable key for the first attempt, brand-new key for each retry. */
function idempotencyKeyForAttempt(requestId, attemptNumber) {
  const attempt = Math.max(1, Math.trunc(Number(attemptNumber) || 1));
  return attempt === 1
    ? `${REFUND_TAG_PREFIX}-${requestId}`
    : `${REFUND_TAG_PREFIX}-${requestId}-r${attempt}`;
}

function stripeRefundIsActive(refund) {
  if (!refund?.id) return false;
  return !STRIPE_REFUND_STATUSES_IGNORED.includes(String(refund.status || '').toLowerCase());
}

function paypalRefundIsActive(refund) {
  if (!refund?.id) return false;
  return !PAYPAL_REFUND_STATUSES_IGNORED.includes(String(refund.status || '').toUpperCase());
}

function providerRefundAmountMinor(refund, provider) {
  if (provider === 'paypal') {
    const raw = refund?.amount?.value;
    if (raw === undefined || raw === null || raw === '') return null;
    const minor = toMinor(Number(raw));
    return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
  }
  const minor = Math.round(Number(refund?.amount));
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
}

async function listStripeRefundsForPaymentIntent(stripe, paymentIntentId) {
  const refunds = [];
  let startingAfter = null;
  for (let page = 0; page < 20; page += 1) {
    const response = await stripe.refunds.list({
      payment_intent: paymentIntentId,
      limit: 100,
      ...(startingAfter ? { starting_after: startingAfter } : {})
    });
    const data = Array.isArray(response?.data) ? response.data : [];
    refunds.push(...data);
    if (!response?.has_more || !data.length) break;
    startingAfter = data[data.length - 1]?.id || null;
    if (!startingAfter) break;
  }
  return refunds;
}

/**
 * Reads the real state at the payment provider before a retry. Returns the
 * refund already created for this request (pending or succeeded), or null when
 * no refund exists. Throws when the state cannot be verified or when a refund
 * exists but cannot be matched to this request: the caller must then stop
 * instead of sending a second refund.
 */
async function findExistingProviderRefund({ request, target }) {
  if (!target?.paymentReference) return null;
  const knownProviderRefundId = request.providerRefundId ? String(request.providerRefundId) : null;

  if (target.provider === 'paypal') {
    if (target.targetType !== 'order') return null;
    const order = target.order;
    const tag = paypalRefundTag(request.id);
    const refunds = [];
    if (order?.paypalOrderId) {
      const details = await paypal.getOrder(order.paypalOrderId);
      const units = Array.isArray(details?.purchase_units) ? details.purchase_units : [];
      for (const unit of units) {
        const list = Array.isArray(unit?.payments?.refunds) ? unit.payments.refunds : [];
        refunds.push(...list);
      }
    }
    const match = refunds.find((refund) => {
      if (!paypalRefundIsActive(refund)) return false;
      if (knownProviderRefundId && String(refund.id) === knownProviderRefundId) return true;
      return String(refund.custom_id || '') === tag;
    });
    if (match) {
      const amountMinor = providerRefundAmountMinor(match, 'paypal');
      if (amountMinor === null) {
        throw new Error('PayPal returned a refund with an invalid amount; retry stopped to avoid a double refund.');
      }
      return {
        provider: 'paypal',
        id: String(match.id),
        amountMinor,
        status: String(match.status || 'completed').toLowerCase()
      };
    }
    // No refund is attached to this request in the PayPal order: the capture
    // status confirms whether any refund exists at all on the capture.
    const capture = await paypal.getCapture(order.paypalCaptureId);
    const captureStatus = String(capture?.status || '').toUpperCase();
    if (['REFUNDED', 'PARTIALLY_REFUNDED'].includes(captureStatus)) {
      throw new Error('PayPal reports a refund for this capture that cannot be matched to this request; retry stopped to avoid a double refund.');
    }
    if (captureStatus !== 'COMPLETED') {
      throw new Error(`PayPal capture status "${captureStatus || 'unknown'}" does not allow a safe retry.`);
    }
    return null;
  }

  if (target.provider === 'stripe') {
    const stripe = createStripeClient();
    if (!stripe || typeof stripe.refunds?.list !== 'function') {
      throw new Error('Stripe refund lookup is unavailable; retry stopped to avoid a double refund.');
    }
    const refunds = await listStripeRefundsForPaymentIntent(stripe, target.paymentReference);
    const match = refunds.find((refund) => {
      if (!stripeRefundIsActive(refund)) return false;
      if (knownProviderRefundId && String(refund.id) === knownProviderRefundId) return true;
      return String(refund?.metadata?.refundRequestId || '') === String(request.id);
    });
    if (!match) return null;
    const amountMinor = providerRefundAmountMinor(match, 'stripe');
    if (amountMinor === null) {
      throw new Error('Stripe returned a refund with an invalid amount; retry stopped to avoid a double refund.');
    }
    return {
      provider: 'stripe',
      id: String(match.id),
      amountMinor,
      status: String(match.status || 'succeeded').toLowerCase()
    };
  }

  return null;
}

async function recordProviderStateCheckFailure({ requestId, adminId, ip, provider, message }) {
  try {
    await RefundRequest.update(
      { failureReason: message },
      { where: { id: requestId, status: 'refund_failed' } }
    );
  } catch {
    /* L'échec de vérification reste remonté à l'admin. */
  }
  try {
    await RefundRequestEvent.create({
      refundRequestId: requestId,
      actorType: 'system',
      actorId: null,
      type: 'refund_failed',
      note: message,
      metadata: {
        adminId,
        ip: ip || null,
        provider: provider || null,
        error: message,
        retryable: true,
        providerStateUnchecked: true
      }
    });
  } catch {
    /* L'historique ne doit pas masquer l'échec de vérification. */
  }
}

/* ------------------------------------------------------------------ */
/* Reasons                                                             */
/* ------------------------------------------------------------------ */

/** Seeds the four editable default reasons when they are missing (idempotent). */
async function ensureDefaultReasons() {
  for (const reason of DEFAULT_REFUND_REASONS) {
    const existing = await RefundReason.findOne({ where: { code: reason.code } });
    if (existing) continue;
    try {
      await RefundReason.create({
        ...reason,
        translations: normalizeTranslations(reason.translations),
        isActive: true
      });
    } catch (error) {
      if (error?.name !== 'SequelizeUniqueConstraintError') throw error;
    }
  }
}

async function listReasons({ includeInactive = false, language = 'fr' } = {}) {
  await ensureDefaultReasons();
  const where = includeInactive ? {} : { isActive: true };
  const reasons = await RefundReason.findAll({
    where,
    order: [['sortOrder', 'ASC'], ['id', 'ASC']]
  });
  return reasons.map((reason) => serializeReason(reason, language));
}

async function createReason(data) {
  const code = String(data.code || '').trim().toLowerCase();
  const existing = await RefundReason.findOne({ where: { code } });
  if (existing) throw httpError(409, 'A refund reason with this code already exists.', 'REFUND_REASON_CODE_EXISTS');
  const reason = await RefundReason.create({
    code,
    category: data.category,
    translations: normalizeTranslations(data.translations),
    prorationBasis: data.prorationBasis || 'none',
    legalWindowDays: data.legalWindowDays ?? null,
    isActive: data.isActive !== false,
    sortOrder: Number.isFinite(Number(data.sortOrder)) ? Number(data.sortOrder) : 100
  });
  return serializeReason(reason);
}

async function updateReason(id, data) {
  const reason = await RefundReason.findByPk(id);
  if (!reason) throw httpError(404, 'Refund reason not found.', 'REFUND_REASON_NOT_FOUND');
  const changes = {};
  if (data.translations !== undefined) changes.translations = normalizeTranslations(data.translations);
  if (data.prorationBasis !== undefined) changes.prorationBasis = data.prorationBasis;
  if (data.legalWindowDays !== undefined) changes.legalWindowDays = data.legalWindowDays;
  if (data.isActive !== undefined) changes.isActive = Boolean(data.isActive);
  if (data.sortOrder !== undefined) changes.sortOrder = data.sortOrder;
  if (!Object.keys(changes).length) throw httpError(422, 'No field to update.', 'VALIDATION_FAILED');
  await reason.update(changes);
  return serializeReason(reason);
}

/* ------------------------------------------------------------------ */
/* Target loading (order or subscription installment)                  */
/* ------------------------------------------------------------------ */

async function orderAlreadyRefundedMinor(order, transaction) {
  const columnMinor = Math.max(0, roundMinor(toMinor(order.refundedAmount || 0)));
  const own = Number(await RefundRequest.sum('finalMinor', {
    where: { orderId: order.id, status: { [Op.in]: FINAL_STATUSES } },
    transaction
  })) || 0;
  let returnMinor = 0;
  try {
    const returnIds = (await ReturnRequest.findAll({
      where: { orderId: order.id },
      attributes: ['id'],
      transaction
    })).map((row) => row.id);
    if (returnIds.length) {
      const sum = await ReturnRefund.sum('amount', {
        where: { returnRequestId: { [Op.in]: returnIds }, status: 'succeeded' },
        transaction
      });
      returnMinor = Math.max(0, toMinor(sum || 0));
    }
  } catch {
    returnMinor = 0;
  }
  return Math.max(columnMinor, Math.max(0, own), returnMinor);
}

async function paymentAlreadyRefundedMinor(payment, transaction) {
  const columnMinor = Math.max(0, roundMinor(toMinor(payment.refundedAmount || 0)));
  const own = Number(await RefundRequest.sum('finalMinor', {
    where: { subscriptionPaymentId: payment.id, status: { [Op.in]: FINAL_STATUSES } },
    transaction
  })) || 0;
  return Math.max(columnMinor, own);
}

async function countStoriesRead(userId, since, transaction) {
  if (!userId) return 0;
  try {
    return await ReadingProgress.count({
      where: { userId, lastReadAt: { [Op.gte]: since } },
      transaction
    });
  } catch {
    return 0;
  }
}

async function loadTargetContext({
  targetType,
  orderId = null,
  subscriptionPaymentId = null,
  transaction = null,
  lock = false,
  now = new Date()
}) {
  const findOptions = transaction ? { transaction } : {};
  if (lock && transaction) findOptions.lock = transaction.LOCK.UPDATE;

  if (targetType === 'order') {
    const order = await StoreOrder.findByPk(orderId, findOptions);
    if (!order) throw httpError(404, 'Order not found.', 'ORDER_NOT_FOUND');
    const items = await StoreOrderItem.findAll({
      where: { orderId: order.id },
      order: [['id', 'ASC']],
      ...(transaction ? { transaction } : {})
    });
    const itemIds = items.map((item) => item.id);
    const entitlements = itemIds.length
      ? await Entitlement.findAll({
        where: { orderItemId: { [Op.in]: itemIds } },
        ...(transaction ? { transaction } : {})
      })
      : [];
    const byItem = new Map(entitlements.map((entitlement) => [entitlement.orderItemId, entitlement]));
    let downloadsUsed = 0;
    let downloadLimit = 0;
    let limitKnown = false;
    let limitUnknown = false;
    for (const item of items) {
      const entitlement = byItem.get(item.id);
      if (!entitlement) continue;
      downloadsUsed += Math.max(0, Number(entitlement.downloadCount) || 0);
      if (entitlement.downloadLimit === null || entitlement.downloadLimit === undefined) {
        limitUnknown = true;
      } else {
        downloadLimit += Math.max(0, Number(entitlement.downloadLimit) || 0);
        limitKnown = true;
      }
    }
    const paidAt = new Date(order.paidAt || order.date_paiement || order.createdAt);
    const paidMinor = paidAmountMinor(order);
    const daysElapsed = Math.max(0, Math.floor((now.getTime() - paidAt.getTime()) / DAY_MS));
    const storiesRead = await countStoriesRead(order.userId, paidAt, transaction);
    const alreadyRefundedMinor = await orderAlreadyRefundedMinor(order, transaction);
    const { provider, paymentReference } = paymentReferenceForOrder(order);
    return {
      targetType: 'order',
      order,
      payment: null,
      subscription: null,
      items,
      orderId: order.id,
      subscriptionId: null,
      subscriptionPaymentId: null,
      userId: order.userId || null,
      paidAt,
      paidMinor,
      currency: String(order.currency || 'EUR').toUpperCase(),
      alreadyRefundedMinor,
      provider,
      paymentReference,
      status: order.status,
      refundable: ORDER_REFUNDABLE_STATUSES.includes(order.status) && alreadyRefundedMinor < paidMinor,
      daysElapsed,
      periodDays: null,
      downloadsUsed,
      downloadLimit: limitUnknown ? null : (limitKnown ? downloadLimit : 0),
      storiesRead,
      immediateAccessConsent: Boolean(order.digitalConsentAt),
      plan: null
    };
  }

  if (targetType === 'subscription_payment') {
    const payment = await SubscriptionPayment.findByPk(subscriptionPaymentId, findOptions);
    if (!payment) throw httpError(404, 'Subscription payment not found.', 'PAYMENT_NOT_FOUND');
    const subscriptionOptions = transaction ? { transaction } : {};
    if (lock && transaction) subscriptionOptions.lock = transaction.LOCK.UPDATE;
    const subscription = await Subscription.findByPk(payment.subscriptionId, subscriptionOptions);
    if (!subscription) throw httpError(404, 'Subscription not found.', 'SUBSCRIPTION_NOT_FOUND');
    const plan = await Plan.findByPk(subscription.planId, transaction ? { transaction } : {});
    const paidAt = new Date(payment.paidAt || payment.createdAt);
    const paidMinor = Math.max(0, toMinor(payment.amount));
    const nextPayment = await SubscriptionPayment.findOne({
      where: { subscriptionId: subscription.id, paidAt: { [Op.gt]: paidAt } },
      order: [['paidAt', 'ASC']],
      ...(transaction ? { transaction } : {})
    });
    const periodDays = nextPayment
      ? Math.max(1, Math.round((new Date(nextPayment.paidAt).getTime() - paidAt.getTime()) / DAY_MS))
      : (plan?.interval === 'year' ? 365 : 30);
    const daysElapsed = Math.max(0, Math.floor((now.getTime() - paidAt.getTime()) / DAY_MS));
    const storiesRead = await countStoriesRead(subscription.userId, paidAt, transaction);
    const alreadyRefundedMinor = await paymentAlreadyRefundedMinor(payment, transaction);
    return {
      targetType: 'subscription_payment',
      order: null,
      payment,
      subscription,
      items: [],
      orderId: null,
      subscriptionId: subscription.id,
      subscriptionPaymentId: payment.id,
      userId: subscription.userId,
      paidAt,
      paidMinor,
      currency: String(payment.currency || 'EUR').toUpperCase(),
      alreadyRefundedMinor,
      provider: 'stripe',
      paymentReference: payment.stripePaymentIntentId || null,
      status: subscription.status,
      refundable: paidMinor > 0 && alreadyRefundedMinor < paidMinor,
      daysElapsed,
      periodDays,
      downloadsUsed: 0,
      downloadLimit: 0,
      storiesRead,
      immediateAccessConsent: true,
      plan
    };
  }

  throw httpError(422, 'Invalid refund target.', 'REFUND_TARGET_INVALID');
}

function buildProposalInput(target, reason, now) {
  const daysElapsed = Math.max(0, Math.floor((now.getTime() - target.paidAt.getTime()) / DAY_MS));
  return {
    targetType: target.targetType,
    paidMinor: target.paidMinor,
    alreadyRefundedMinor: target.alreadyRefundedMinor,
    category: reason.category,
    prorationBasis: reason.prorationBasis || 'auto',
    legalWindowDays: reason.legalWindowDays ?? null,
    daysElapsed,
    periodDays: target.periodDays,
    downloadsUsed: target.downloadsUsed,
    downloadLimit: target.downloadLimit,
    storiesRead: target.storiesRead,
    immediateAccessConsent: target.immediateAccessConsent
  };
}

function buildUsageSnapshot(target, proposal) {
  return {
    paidAt: target.paidAt.toISOString(),
    daysElapsed: proposal.usage.daysElapsed,
    periodDays: proposal.usage.periodDays,
    downloadsUsed: proposal.usage.downloadsUsed,
    downloadLimit: proposal.usage.downloadLimit,
    storiesRead: proposal.usage.storiesRead,
    storiesGenerated: null,
    creditsUsed: null,
    storiesGeneratedTracked: false,
    creditsTracked: false,
    immediateAccessConsent: proposal.usage.immediateAccessConsent,
    hasUsage: proposal.usage.hasUsage
  };
}

/* ------------------------------------------------------------------ */
/* Requests                                                            */
/* ------------------------------------------------------------------ */

async function createRefundRequest({
  userId = null,
  admin = null,
  targetType,
  orderId = null,
  subscriptionPaymentId = null,
  reasonCode,
  requestNote = null,
  now = new Date()
}) {
  const normalizedCode = String(reasonCode || '').trim().toLowerCase();
  const reason = await RefundReason.findOne({ where: { code: normalizedCode } });
  if (!reason) throw httpError(404, 'Refund reason not found.', 'REFUND_REASON_NOT_FOUND');
  if (!reason.isActive) throw httpError(409, 'This refund reason is inactive.', 'REFUND_REASON_INACTIVE');

  const created = await sequelize.transaction(async (transaction) => {
    const target = await loadTargetContext({
      targetType,
      orderId,
      subscriptionPaymentId,
      transaction,
      lock: true,
      now
    });
    if (userId !== null && Number(target.userId) !== Number(userId)) {
      throw httpError(403, 'This order does not belong to your account.', 'REFUND_TARGET_FORBIDDEN');
    }
    if (target.targetType === 'order') {
      if (target.status === 'refunded' || target.alreadyRefundedMinor >= target.paidMinor) {
        throw httpError(409, 'This order is already fully refunded.', 'ORDER_ALREADY_REFUNDED');
      }
      if (!ORDER_REFUNDABLE_STATUSES.includes(target.status)) {
        throw httpError(409, 'This order is not refundable.', 'ORDER_NOT_REFUNDABLE');
      }
    } else if (target.paidMinor <= 0 || target.alreadyRefundedMinor >= target.paidMinor) {
      throw httpError(409, 'This payment is already fully refunded.', 'REFUND_NOTHING_LEFT');
    }
    if (!admin && reason.category === 'withdrawal' && reason.legalWindowDays !== null && reason.legalWindowDays !== undefined
      && target.daysElapsed > Number(reason.legalWindowDays)) {
      throw httpError(409, 'The withdrawal period has expired for this payment.', 'OUTSIDE_WITHDRAWAL_WINDOW');
    }

    const open = await RefundRequest.findOne({
      where: {
        status: { [Op.in]: OPEN_STATUSES },
        ...(target.targetType === 'order'
          ? { orderId: target.orderId }
          : { subscriptionPaymentId: target.subscriptionPaymentId })
      },
      transaction
    });
    if (open) {
      const error = httpError(409, 'A refund request is already open for this payment.', 'REFUND_REQUEST_ALREADY_OPEN');
      error.refundRequestId = open.id;
      throw error;
    }

    const proposal = calculateRefundProposal(buildProposalInput(target, reason, now));
    if (proposal.remainingMinor <= 0) {
      throw httpError(409, 'Nothing is left to refund for this payment.', 'REFUND_NOTHING_LEFT');
    }

    const request = await RefundRequest.create({
      userId: target.userId,
      targetType: target.targetType,
      orderId: target.orderId,
      subscriptionId: target.subscriptionId,
      subscriptionPaymentId: target.subscriptionPaymentId,
      targetReference: target.targetType === 'order'
        ? (target.order.orderNumber || `order:${target.orderId}`)
        : (target.payment.stripeInvoiceId || `payment:${target.subscriptionPaymentId}`),
      reasonId: reason.id,
      reasonCode: reason.code,
      reasonSnapshot: snapshotReason(reason),
      status: 'pending',
      requestedByRole: admin ? 'admin' : 'reader',
      createdByAdminId: admin ? admin.id : null,
      requestedAt: now,
      requestNote: requestNote ? String(requestNote).trim().slice(0, 2000) || null : null,
      currency: target.currency,
      paidMinor: proposal.paidMinor,
      paidAmount: fromMinor(proposal.paidMinor),
      usageSnapshot: buildUsageSnapshot(target, proposal),
      proposedMinor: proposal.proposedMinor,
      proposedAmount: fromMinor(proposal.proposedMinor),
      deductionMinor: proposal.deductionMinor,
      deductionAmount: fromMinor(proposal.deductionMinor),
      calculationBreakdown: proposal,
      effects: {}
    }, { transaction });

    const explanation = explainProposal(proposal, 'fr', target.currency);
    await RefundRequestEvent.create({
      refundRequestId: request.id,
      actorType: admin ? 'admin' : 'reader',
      actorId: admin ? admin.id : target.userId,
      type: 'requested',
      note: request.requestNote,
      metadata: {
        reasonCode: reason.code,
        targetType: target.targetType,
        orderId: target.orderId,
        subscriptionPaymentId: target.subscriptionPaymentId,
        paidMinor: proposal.paidMinor,
        paidAmount: fromMinor(proposal.paidMinor),
        proposedMinor: proposal.proposedMinor,
        proposedAmount: fromMinor(proposal.proposedMinor),
        deductionMinor: proposal.deductionMinor,
        deductionAmount: fromMinor(proposal.deductionMinor),
        currency: target.currency,
        basis: proposal.basis,
        calculation: explanation.lines
      }
    }, { transaction });

    return request;
  });

  return getRefundRequestDetail(created.id, { language: 'fr', now });
}

async function listRefundRequests({
  userId = null,
  status = null,
  targetType = null,
  orderId = null,
  subscriptionPaymentId = null,
  limit = 50,
  offset = 0,
  language = 'fr'
} = {}) {
  const where = {};
  if (userId !== null && userId !== undefined) where.userId = userId;
  if (status && status !== 'all') where.status = status;
  if (targetType) where.targetType = targetType;
  if (orderId) where.orderId = orderId;
  if (subscriptionPaymentId) where.subscriptionPaymentId = subscriptionPaymentId;

  const safeLimit = Math.min(100, Math.max(1, Math.round(Number(limit) || 50)));
  const safeOffset = Math.max(0, Math.round(Number(offset) || 0));
  const { rows, count } = await RefundRequest.findAndCountAll({
    where,
    order: [['requestedAt', 'DESC'], ['id', 'DESC']],
    limit: safeLimit,
    offset: safeOffset
  });

  const userIds = [...new Set(rows.map((row) => row.userId).filter(Boolean))];
  const reasonIds = [...new Set(rows.map((row) => row.reasonId).filter(Boolean))];
  const [users, reasons] = await Promise.all([
    userIds.length ? User.findAll({ where: { id: { [Op.in]: userIds } }, attributes: ['id', 'firstName', 'lastName', 'email'] }) : [],
    reasonIds.length ? RefundReason.findAll({ where: { id: { [Op.in]: reasonIds } } }) : []
  ]);
  const userMap = new Map(users.map((user) => [user.id, user]));
  const reasonMap = new Map(reasons.map((reason) => [reason.id, reason]));

  return {
    items: rows.map((request) => {
      const user = userMap.get(request.userId);
      const reason = reasonMap.get(request.reasonId);
      const reasonData = reason ? snapshotReason(reason) : snapshotReason(request.reasonSnapshot);
      return {
        id: request.id,
        status: request.status,
        targetType: request.targetType,
        orderId: request.orderId,
        subscriptionId: request.subscriptionId,
        subscriptionPaymentId: request.subscriptionPaymentId,
        targetReference: request.targetReference || null,
        userId: request.userId,
        userName: user ? [user.firstName, user.lastName].filter(Boolean).join(' ').trim() : null,
        userEmail: user?.email || null,
        reasonCode: request.reasonCode,
        reasonLabel: localizedLabel(reasonData.translations, pickLanguage(language)),
        currency: request.currency,
        paidMinor: request.paidMinor,
        paidAmount: fromMinor(request.paidMinor),
        proposedMinor: request.proposedMinor,
        proposedAmount: fromMinor(request.proposedMinor),
        deductionMinor: request.deductionMinor,
        deductionAmount: fromMinor(request.deductionMinor),
        finalMinor: request.finalMinor,
        finalAmount: request.finalAmount === null || request.finalAmount === undefined ? null : fromMinor(request.finalMinor),
        requestedByRole: request.requestedByRole,
        requestedAt: request.requestedAt,
        createdAt: request.createdAt,
        providerRefundId: request.providerRefundId,
        failureReason: request.failureReason
      };
    }),
    total: count,
    limit: safeLimit,
    offset: safeOffset
  };
}

function serializeTarget(target) {
  if (!target) return null;
  if (target.targetType === 'order') {
    return {
      type: 'order',
      orderId: target.order.id,
      orderNumber: target.order.orderNumber,
      status: target.order.status,
      provider: target.provider,
      paymentReferencePresent: Boolean(target.paymentReference),
      paidMinor: target.paidMinor,
      paidAmount: fromMinor(target.paidMinor),
      refundedMinor: target.alreadyRefundedMinor,
      refundedAmount: fromMinor(target.alreadyRefundedMinor),
      remainingMinor: Math.max(0, target.paidMinor - target.alreadyRefundedMinor),
      remainingAmount: fromMinor(Math.max(0, target.paidMinor - target.alreadyRefundedMinor)),
      currency: target.currency,
      paidAt: target.paidAt,
      refundable: target.refundable,
      items: target.items.map((item) => ({
        id: item.id,
        title: item.titleSnapshot || null,
        format: item.formatSnapshot || null,
        quantity: item.quantity,
        bookId: item.bookId || null
      }))
    };
  }
  return {
    type: 'subscription_payment',
    subscriptionId: target.subscription.id,
    subscriptionPaymentId: target.payment.id,
    stripeInvoiceId: target.payment.stripeInvoiceId,
    subscriptionStatus: target.subscription.status,
    withdrawn: Boolean(target.subscription.withdrawnAt),
    withdrawnAt: target.subscription.withdrawnAt || null,
    cancelAtPeriodEnd: Boolean(target.subscription.cancelAtPeriodEnd),
    expiresAt: target.subscription.expiresAt,
    provider: target.provider,
    paymentReferencePresent: Boolean(target.paymentReference),
    paidMinor: target.paidMinor,
    paidAmount: fromMinor(target.paidMinor),
    refundedMinor: target.alreadyRefundedMinor,
    refundedAmount: fromMinor(target.alreadyRefundedMinor),
    remainingMinor: Math.max(0, target.paidMinor - target.alreadyRefundedMinor),
    remainingAmount: fromMinor(Math.max(0, target.paidMinor - target.alreadyRefundedMinor)),
    currency: target.currency,
    paidAt: target.paidAt,
    refundable: target.refundable,
    plan: target.plan ? { id: target.plan.id, interval: target.plan.interval } : null
  };
}

async function getRefundRequestDetail(requestId, { language = 'fr', now = new Date() } = {}) {
  const request = await RefundRequest.findByPk(requestId);
  if (!request) throw httpError(404, 'Refund request not found.', 'REFUND_REQUEST_NOT_FOUND');
  const locale = pickLanguage(language);

  const [events, currentReason, user, decidedByAdmin] = await Promise.all([
    RefundRequestEvent.findAll({ where: { refundRequestId: request.id }, order: [['id', 'ASC']] }),
    RefundReason.findByPk(request.reasonId),
    request.userId ? User.findByPk(request.userId, { attributes: ['id', 'firstName', 'lastName', 'email', 'language'] }) : null,
    request.decidedByAdminId ? User.findByPk(request.decidedByAdminId, { attributes: ['id', 'firstName', 'lastName', 'email'] }) : null
  ]);

  let target;
  try {
    target = await loadTargetContext({
      targetType: request.targetType,
      orderId: request.orderId,
      subscriptionPaymentId: request.subscriptionPaymentId,
      now
    });
  } catch {
    target = null;
  }

  const reasonData = currentReason
    ? snapshotReason(currentReason)
    : snapshotReason(request.reasonSnapshot);

  const storedProposal = request.calculationBreakdown && typeof request.calculationBreakdown === 'object'
    && Array.isArray(request.calculationBreakdown.lines)
    ? request.calculationBreakdown
    : null;

  let proposal = null;
  if (target && OPEN_STATUSES.includes(request.status)) {
    proposal = calculateRefundProposal(buildProposalInput(target, reasonData, now));
  } else if (storedProposal) {
    proposal = {
      ...storedProposal,
      alreadyRefundedMinor: target ? target.alreadyRefundedMinor : storedProposal.alreadyRefundedMinor,
      alreadyRefundedAmount: fromMinor(target ? target.alreadyRefundedMinor : storedProposal.alreadyRefundedMinor),
      remainingMinor: target ? Math.max(0, target.paidMinor - target.alreadyRefundedMinor) : storedProposal.remainingMinor,
      remainingAmount: fromMinor(target ? Math.max(0, target.paidMinor - target.alreadyRefundedMinor) : storedProposal.remainingMinor)
    };
  }
  if (!proposal) {
    proposal = {
      targetType: request.targetType,
      category: reasonData.category,
      prorationBasis: reasonData.prorationBasis,
      resolvedBasis: 'none',
      basis: 'none',
      legalWindowDays: reasonData.legalWindowDays ?? null,
      withinLegalWindow: true,
      immediateAccessConsent: Boolean(request.usageSnapshot?.immediateAccessConsent),
      noUsage: false,
      paidMinor: request.paidMinor,
      paidAmount: fromMinor(request.paidMinor),
      alreadyRefundedMinor: 0,
      alreadyRefundedAmount: '0.00',
      remainingMinor: 0,
      remainingAmount: '0.00',
      deductionMinor: request.deductionMinor,
      deductionAmount: fromMinor(request.deductionMinor),
      usageRatio: 0,
      usagePercent: 0,
      uncappedProposedMinor: request.proposedMinor,
      proposedMinor: request.proposedMinor,
      proposedAmount: fromMinor(request.proposedMinor),
      cappedByRemaining: false,
      usage: request.usageSnapshot || {},
      lines: []
    };
  }

  const explanation = explainProposal(proposal, locale, request.currency);
  const adminIds = [...new Set([
    ...events.filter((event) => event.actorType === 'admin' && event.actorId).map((event) => event.actorId),
    ...(request.requestedByRole === 'admin' && request.createdByAdminId ? [request.createdByAdminId] : [])
  ])];
  const adminMap = new Map();
  if (adminIds.length) {
    const admins = await User.findAll({ where: { id: { [Op.in]: adminIds } }, attributes: ['id', 'firstName', 'lastName', 'email'] });
    for (const admin of admins) adminMap.set(admin.id, admin);
  }

  const targetRefundable = target ? target.refundable : false;
  const targetAlreadyFullyRefunded = Boolean(target)
    && (target.status === 'refunded' || target.alreadyRefundedMinor >= target.paidMinor);
  const canValidate = OPEN_STATUSES.includes(request.status)
    && request.status !== 'processing'
    && (
      (targetRefundable && proposal.remainingMinor > 0)
      // Relance après échec : le webhook a pu marquer la cible remboursée
      // avant la relance ; le backend vérifie l'état réel chez le prestataire.
      || (request.status === 'refund_failed' && targetAlreadyFullyRefunded)
    );

  return {
    id: request.id,
    status: request.status,
    targetType: request.targetType,
    orderId: request.orderId,
    subscriptionId: request.subscriptionId,
    subscriptionPaymentId: request.subscriptionPaymentId,
    targetReference: request.targetReference || null,
    currency: request.currency,
    paidMinor: request.paidMinor,
    paidAmount: fromMinor(request.paidMinor),
    requestedByRole: request.requestedByRole,
    requestedAt: request.requestedAt,
    createdAt: request.createdAt,
    requestNote: request.requestNote,
    reason: {
      id: request.reasonId,
      code: request.reasonCode,
      category: reasonData.category,
      translations: reasonData.translations,
      label: localizedLabel(reasonData.translations, locale),
      prorationBasis: currentReason ? currentReason.prorationBasis : reasonData.prorationBasis,
      legalWindowDays: currentReason ? currentReason.legalWindowDays : reasonData.legalWindowDays,
      isActive: currentReason ? Boolean(currentReason.isActive) : false
    },
    user: user ? {
      id: user.id,
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      language: user.language
    } : null,
    target: serializeTarget(target),
    usage: proposal.usage || request.usageSnapshot || {},
    proposal: {
      paidMinor: proposal.paidMinor,
      paidAmount: fromMinor(proposal.paidMinor),
      deductionMinor: proposal.deductionMinor,
      deductionAmount: fromMinor(proposal.deductionMinor),
      proposedMinor: proposal.proposedMinor,
      proposedAmount: fromMinor(proposal.proposedMinor),
      remainingMinor: proposal.remainingMinor,
      remainingAmount: fromMinor(proposal.remainingMinor),
      alreadyRefundedMinor: proposal.alreadyRefundedMinor,
      alreadyRefundedAmount: fromMinor(proposal.alreadyRefundedMinor),
      basis: proposal.basis,
      resolvedBasis: proposal.resolvedBasis,
      usagePercent: proposal.usagePercent,
      noUsage: Boolean(proposal.noUsage),
      cappedByRemaining: Boolean(proposal.cappedByRemaining),
      deductionDetail: proposal.deductionDetail || null,
      withinLegalWindow: proposal.withinLegalWindow !== false,
      legalWindowDays: proposal.legalWindowDays ?? null,
      lines: explanation.lines,
      text: explanation.text,
      raw: {
        paidMinor: proposal.paidMinor,
        deductionMinor: proposal.deductionMinor,
        proposedMinor: proposal.proposedMinor,
        remainingMinor: proposal.remainingMinor
      }
    },
    finalMinor: request.finalMinor,
    finalAmount: request.finalMinor === null || request.finalMinor === undefined ? null : fromMinor(request.finalMinor),
    adjustmentReason: request.adjustmentReason,
    provider: request.provider,
    providerRefundId: request.providerRefundId,
    attempts: request.attempts,
    failureReason: request.failureReason,
    cancelSubscription: Boolean(request.cancelSubscription),
    revokeAccess: Boolean(request.revokeAccess),
    effects: request.effects || {},
    decidedAt: request.decidedAt,
    decidedByAdmin: decidedByAdmin ? {
      id: decidedByAdmin.id,
      firstName: decidedByAdmin.firstName,
      lastName: decidedByAdmin.lastName,
      email: decidedByAdmin.email
    } : null,
    canValidate,
    canRetry: request.status === 'refund_failed',
    history: events.map((event) => {
      const actorAdmin = event.actorType === 'admin' && event.actorId ? adminMap.get(event.actorId) : null;
      return {
        id: event.id,
        type: event.type,
        actorType: event.actorType,
        actorId: event.actorId,
        admin: actorAdmin ? {
          id: actorAdmin.id,
          firstName: actorAdmin.firstName,
          lastName: actorAdmin.lastName,
          email: actorAdmin.email
        } : null,
        note: event.note,
        metadata: event.metadata || {},
        createdAt: event.createdAt
      };
    })
  };
}

async function rejectRefundRequest({ requestId, admin, reason }) {
  await sequelize.transaction(async (transaction) => {
    const request = await RefundRequest.findByPk(requestId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!request) throw httpError(404, 'Refund request not found.', 'REFUND_REQUEST_NOT_FOUND');
    if (FINAL_STATUSES.includes(request.status)) {
      throw httpError(409, 'This refund request is already finalised.', 'REFUND_REQUEST_ALREADY_REFUNDED');
    }
    if (!['pending', 'refund_failed'].includes(request.status)) {
      throw httpError(409, 'This refund request cannot be rejected in its current status.', 'REFUND_REQUEST_STATUS_INVALID');
    }
    const cleanReason = String(reason || '').trim().slice(0, 2000);
    await request.update({
      status: 'rejected',
      decidedByAdminId: admin.id,
      decidedAt: new Date(),
      effects: { ...(request.effects || {}), rejectionReason: cleanReason }
    }, { transaction });
    await RefundRequestEvent.create({
      refundRequestId: request.id,
      actorType: 'admin',
      actorId: admin.id,
      type: 'rejected',
      note: cleanReason,
      metadata: { adminId: admin.id }
    }, { transaction });
  });
  return getRefundRequestDetail(requestId);
}

/* ------------------------------------------------------------------ */
/* Validation + automatic provider refund                              */
/* ------------------------------------------------------------------ */

/**
 * Les échéances historiques créées par la reprise 071 peuvent ne pas avoir de
 * `stripePaymentIntentId`. On tente alors de le retrouver via la facture Stripe
 * avant la validation (sans jamais deviner ni accepter une valeur du client).
 */
async function ensureSubscriptionPaymentReference(requestId) {
  try {
    const request = await RefundRequest.findByPk(requestId, {
      attributes: ['id', 'targetType', 'subscriptionPaymentId']
    });
    if (!request || request.targetType !== 'subscription_payment' || !request.subscriptionPaymentId) return;
    const payment = await SubscriptionPayment.findByPk(request.subscriptionPaymentId);
    if (!payment || payment.stripePaymentIntentId || !payment.stripeInvoiceId) return;
    const stripe = createStripeClient();
    if (!stripe?.invoices?.retrieve) return;
    const invoice = await stripe.invoices.retrieve(payment.stripeInvoiceId);
    const raw = invoice?.payment_intent;
    const paymentIntentId = typeof raw === 'string' ? raw : raw?.id || null;
    if (paymentIntentId) await payment.update({ stripePaymentIntentId: paymentIntentId });
  } catch {
    /* La validation renverra un 409 explicite si la référence reste introuvable. */
  }
}

async function markRefundFailed({ requestId, adminId, finalMinor, provider, message, ip, withdrawalStarted }) {
  await sequelize.transaction(async (transaction) => {
    const locked = await RefundRequest.findByPk(requestId, { transaction, lock: transaction.LOCK.UPDATE });
    if (locked && locked.status === 'processing') {
      await locked.update({
        status: 'refund_failed',
        failureReason: message,
        effects: {
          ...(locked.effects || {}),
          providerCalled: true,
          failed: true,
          subscriptionWithdrawn: Boolean(withdrawalStarted && locked.effects?.subscriptionWithdrawn)
        }
      }, { transaction });
    }
    await RefundRequestEvent.create({
      refundRequestId: requestId,
      actorType: 'system',
      actorId: null,
      type: 'refund_failed',
      note: message,
      metadata: {
        adminId,
        ip: ip || null,
        finalMinor,
        finalAmount: fromMinor(finalMinor),
        provider,
        error: message,
        retryable: true
      }
    }, { transaction });
  });
}

async function validateRefundRequest({
  requestId,
  finalAmount = undefined,
  adjustmentReason = undefined,
  cancelSubscription = false,
  revokeAccess = false,
  admin,
  req = null,
  now = new Date()
}) {
  if (!admin || !['ADMIN', 'SUPER_ADMIN'].includes(String(admin.role || ''))) {
    throw httpError(403, 'Only an administrator can validate a refund.', 'REFUND_ADMIN_REQUIRED');
  }
  const ip = req?.ip || null;
  await ensureSubscriptionPaymentReference(requestId);

  // Avant toute relance, lire l'état réel chez le prestataire : un
  // remboursement déjà créé est repris tel quel, et une nouvelle clé
  // d'idempotence n'est utilisée que si aucun remboursement n'existe.
  let existingProviderRefund = null;
  const preflight = await RefundRequest.findByPk(requestId);
  const knownProviderRefundId = preflight?.providerRefundId
    && preflight.finalMinor !== null && preflight.finalMinor !== undefined;
  const needsProviderCheck = Boolean(preflight) && (
    preflight.status === 'refund_failed'
    || (preflight.status === 'processing' && preflight.effects?.providerConfirmed === true)
  );
  if (needsProviderCheck && knownProviderRefundId) {
    // Confirmation déjà connue (écriture locale interrompue) : on reprend la
    // référence sans redemander un remboursement au prestataire.
    existingProviderRefund = {
      provider: preflight.provider || null,
      id: String(preflight.providerRefundId),
      amountMinor: Number(preflight.finalMinor),
      status: 'succeeded',
      recoveredLocally: true
    };
  } else if (needsProviderCheck) {
    const preflightTarget = await loadTargetContext({
      targetType: preflight.targetType,
      orderId: preflight.orderId,
      subscriptionPaymentId: preflight.subscriptionPaymentId,
      now
    });
    try {
      existingProviderRefund = await findExistingProviderRefund({ request: preflight, target: preflightTarget });
    } catch (error) {
      const message = providerErrorMessage(error);
      await recordProviderStateCheckFailure({
        requestId,
        adminId: admin.id,
        ip,
        provider: preflight.provider || preflightTarget.provider || null,
        message
      });
      const wrapped = httpError(
        502,
        'The refund state at the payment provider could not be checked. The retry was stopped to avoid a double refund.',
        'REFUND_FAILED'
      );
      wrapped.refundFailed = true;
      wrapped.refundRequestId = requestId;
      wrapped.providerMessage = message;
      throw wrapped;
    }
  }

  const claim = await sequelize.transaction(async (transaction) => {
    const request = await RefundRequest.findByPk(requestId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!request) throw httpError(404, 'Refund request not found.', 'REFUND_REQUEST_NOT_FOUND');
    if (FINAL_STATUSES.includes(request.status)) {
      throw httpError(409, 'This refund request has already been finalised.', 'REFUND_REQUEST_ALREADY_REFUNDED');
    }
    // Une demande restée en « processing » après confirmation du prestataire
    // (incident d'écriture locale) peut être finalisée par une relance
    // idempotente ; un vrai appel en cours reste verrouillé.
    const resumable = request.status === 'processing' && request.effects?.providerConfirmed === true;
    if (request.status === 'processing' && !resumable) {
      throw httpError(409, 'A refund is already in progress for this request.', 'REFUND_IN_PROGRESS');
    }
    if (request.status === 'zero_amount') {
      throw httpError(409, 'This refund request was already validated with a zero amount.', 'REFUND_REQUEST_ALREADY_VALIDATED');
    }
    if (!['pending', 'refund_failed'].includes(request.status)) {
      throw httpError(409, 'This refund request cannot be validated in its current status.', 'REFUND_REQUEST_STATUS_INVALID');
    }

    const target = await loadTargetContext({
      targetType: request.targetType,
      orderId: request.orderId,
      subscriptionPaymentId: request.subscriptionPaymentId,
      transaction,
      lock: true,
      now
    });
    const adopted = Boolean(existingProviderRefund);
    // Un remboursement adopté peut déjà avoir été compté localement par le
    // webhook du prestataire (PayPal met paypalRefundId et refundedAmount à
    // jour avant la relance) : dans ce cas on ne l'ajoute pas une seconde fois.
    const adoptedAlreadyRecorded = adopted
      && target.targetType === 'order'
      && Boolean(target.order.paypalRefundId)
      && String(target.order.paypalRefundId) === String(existingProviderRefund.id);
    if (target.targetType === 'order') {
      if ((target.status === 'refunded' || target.alreadyRefundedMinor >= target.paidMinor) && !adopted) {
        throw httpError(409, 'This order is already fully refunded.', 'ORDER_ALREADY_REFUNDED');
      }
      if (!ORDER_REFUNDABLE_STATUSES.includes(target.status) && !(adopted && target.status === 'refunded')) {
        throw httpError(409, 'This order is not refundable.', 'ORDER_NOT_REFUNDABLE');
      }
    } else if (target.paidMinor <= 0 || (target.alreadyRefundedMinor >= target.paidMinor && !adopted)) {
      throw httpError(409, 'This payment is already fully refunded.', 'REFUND_NOTHING_LEFT');
    }

    const currentReason = await RefundReason.findByPk(request.reasonId, { transaction });
    const reasonData = currentReason ? snapshotReason(currentReason) : snapshotReason(request.reasonSnapshot);
    const proposal = calculateRefundProposal(buildProposalInput(target, reasonData, now));
    if (proposal.remainingMinor <= 0 && !adopted) {
      throw httpError(409, 'Nothing is left to refund for this payment.', 'REFUND_NOTHING_LEFT');
    }

    let finalMinor = proposal.proposedMinor;
    if (existingProviderRefund) {
      // Le remboursement existe déjà chez le prestataire : on enregistre son
      // montant réel, pas un montant différent saisi lors de la relance.
      finalMinor = Number(existingProviderRefund.amountMinor);
    } else if (resumable) {
      // Le prestataire a déjà confirmé ce montant : on le reprend tel quel.
      finalMinor = Number(request.finalMinor);
    } else if (finalAmount !== undefined && finalAmount !== null) {
      const parsed = Number(finalAmount);
      if (!Number.isFinite(parsed) || parsed < 0) {
        throw httpError(422, 'The refund amount is invalid.', 'REFUND_AMOUNT_INVALID');
      }
      finalMinor = Math.round(parsed * 100);
    }
    if (!Number.isSafeInteger(finalMinor) || finalMinor < 0) {
      throw httpError(422, 'The refund amount is invalid.', 'REFUND_AMOUNT_INVALID');
    }
    if (finalMinor > proposal.paidMinor || (!adoptedAlreadyRecorded && finalMinor > proposal.remainingMinor)) {
      throw httpError(
        409,
        `The refund amount exceeds the remaining refundable amount (${fromMinor(proposal.remainingMinor)} ${request.currency}).`,
        'REFUND_AMOUNT_TOO_HIGH'
      );
    }

    const cleanAdjustmentReason = typeof adjustmentReason === 'string'
      ? adjustmentReason.trim().slice(0, 2000) || null
      : null;
    const storedAdjustmentReason = cleanAdjustmentReason || request.adjustmentReason || null;
    const usageSnapshot = buildUsageSnapshot(target, proposal);
    const baseUpdate = {
      reasonSnapshot: reasonData,
      currency: target.currency,
      targetReference: target.targetType === 'order'
        ? (target.order.orderNumber || `order:${target.orderId}`)
        : (target.payment.stripeInvoiceId || `payment:${target.subscriptionPaymentId}`),
      paidMinor: proposal.paidMinor,
      paidAmount: fromMinor(proposal.paidMinor),
      usageSnapshot,
      proposedMinor: proposal.proposedMinor,
      proposedAmount: fromMinor(proposal.proposedMinor),
      deductionMinor: proposal.deductionMinor,
      deductionAmount: fromMinor(proposal.deductionMinor),
      calculationBreakdown: proposal,
      finalMinor,
      finalAmount: fromMinor(finalMinor),
      adjustmentReason: storedAdjustmentReason,
      decidedByAdminId: admin.id,
      decidedAt: now,
      provider: target.provider,
      failureReason: null,
      cancelSubscription: Boolean(cancelSubscription),
      revokeAccess: Boolean(revokeAccess)
    };
    const amountModified = finalMinor !== proposal.proposedMinor;
    const eventMetadata = {
      adminId: admin.id,
      ip,
      previousStatus: request.status,
      previousFinalMinor: request.finalMinor ?? null,
      previousFinalAmount: request.finalAmount === null || request.finalAmount === undefined ? null : fromMinor(request.finalMinor),
      proposedMinor: proposal.proposedMinor,
      proposedAmount: fromMinor(proposal.proposedMinor),
      deductionMinor: proposal.deductionMinor,
      deductionAmount: fromMinor(proposal.deductionMinor),
      oldMinor: proposal.proposedMinor,
      oldAmount: fromMinor(proposal.proposedMinor),
      oldProposedMinor: proposal.proposedMinor,
      newMinor: finalMinor,
      newAmount: fromMinor(finalMinor),
      newFinalMinor: finalMinor,
      newFinalAmount: fromMinor(finalMinor),
      amountModified,
      amountChanged: amountModified,
      adjustmentReason: storedAdjustmentReason,
      reason: storedAdjustmentReason,
      basis: proposal.basis,
      attemptNumber: (Number(request.attempts) || 0) + 1,
      providerRefundAdopted: Boolean(existingProviderRefund),
      adoptedProviderRefundId: existingProviderRefund?.id || null,
      usage: proposal.usage,
      calculation: explainProposal(proposal, 'fr', target.currency).lines
    };

    if (finalMinor === 0) {
      const [updated] = await RefundRequest.update({
        ...baseUpdate,
        status: 'zero_amount',
        idempotencyKey: null,
        providerRefundId: null,
        effects: { providerCalled: false, zeroAmount: true, adminId: admin.id }
      }, {
        where: { id: request.id, status: { [Op.in]: ['pending', 'refund_failed'] } },
        transaction
      });
      if (!updated) throw httpError(409, 'A refund is already in progress for this request.', 'REFUND_IN_PROGRESS');
      await RefundRequestEvent.create({
        refundRequestId: request.id,
        actorType: 'admin',
        actorId: admin.id,
        type: 'validated',
        note: storedAdjustmentReason,
        metadata: eventMetadata
      }, { transaction });
      await RefundRequestEvent.create({
        refundRequestId: request.id,
        actorType: 'admin',
        actorId: admin.id,
        type: 'zero_amount',
        note: storedAdjustmentReason,
        metadata: { ...eventMetadata, providerCalled: false, zeroAmount: true }
      }, { transaction });
      return { zero: true, requestId: request.id, finalMinor: 0, proposedMinor: proposal.proposedMinor };
    }

    if (!target.paymentReference) {
      throw httpError(
        409,
        'The original payment reference is missing; the refund cannot be sent to the payment provider.',
        'REFUND_PAYMENT_REFERENCE_MISSING'
      );
    }

    // Premier essai : clé historique `aistories-refund-<id>`. Chaque relance
    // reçoit une nouvelle clé, car Stripe rejoue l'ancienne erreur ou refuse
    // un montant modifié avec une clé déjà utilisée. L'état réel chez le
    // prestataire a été vérifié avant (findExistingProviderRefund).
    const attemptNumber = (Number(request.attempts) || 0) + 1;
    const idempotencyKey = idempotencyKeyForAttempt(request.id, attemptNumber);
    const withdrawal = target.targetType === 'subscription_payment'
      && reasonData.category === 'withdrawal'
      && (proposal.alreadyRefundedMinor + finalMinor >= proposal.paidMinor);
    const subscriptionAlreadyWithdrawn = Boolean(request.effects?.subscriptionWithdrawn);
    const [updated] = await RefundRequest.update({
      ...baseUpdate,
      status: 'processing',
      idempotencyKey,
      providerRefundId: existingProviderRefund ? String(existingProviderRefund.id) : null,
      attempts: attemptNumber,
      effects: {
        providerCalled: false,
        adminId: admin.id,
        withdrawal,
        providerRefundAdopted: Boolean(existingProviderRefund),
        subscriptionWithdrawn: withdrawal && (subscriptionAlreadyWithdrawn || (target.subscription && !target.subscription.stripeSubscriptionId))
      }
    }, {
      where: { id: request.id, status: { [Op.in]: resumable ? ['processing'] : ['pending', 'refund_failed'] } },
      transaction
    });
    if (!updated) throw httpError(409, 'A refund is already in progress for this request.', 'REFUND_IN_PROGRESS');

    await RefundRequestEvent.create({
      refundRequestId: request.id,
      actorType: 'admin',
      actorId: admin.id,
      type: 'validated',
      note: storedAdjustmentReason,
      metadata: eventMetadata
    }, { transaction });

    return {
      zero: false,
      requestId: request.id,
      targetType: target.targetType,
      orderId: target.orderId,
      subscriptionId: target.subscriptionId,
      subscriptionPaymentId: target.subscriptionPaymentId,
      userId: target.userId,
      currency: target.currency,
      paidMinor: proposal.paidMinor,
      alreadyRefundedMinor: proposal.alreadyRefundedMinor,
      remainingMinor: proposal.remainingMinor,
      proposedMinor: proposal.proposedMinor,
      finalMinor,
      deductionMinor: proposal.deductionMinor,
      provider: target.provider,
      paymentReference: target.paymentReference,
      idempotencyKey,
      attemptNumber,
      existingProviderRefund,
      providerRefundAdopted: Boolean(existingProviderRefund),
      adjustmentReason: storedAdjustmentReason,
      adminId: admin.id,
      cancelSubscription: Boolean(cancelSubscription),
      revokeAccess: Boolean(revokeAccess),
      withdrawal,
      subscriptionAlreadyWithdrawn,
      subscription: target.subscription ? {
        id: target.subscription.id,
        stripeSubscriptionId: target.subscription.stripeSubscriptionId || null,
        status: target.subscription.status,
        expiresAt: target.subscription.expiresAt,
        cancelAtPeriodEnd: Boolean(target.subscription.cancelAtPeriodEnd)
      } : null,
      usage: proposal.usage,
      calculation: explainProposal(proposal, 'fr', target.currency).lines
    };
  });

  if (claim.zero) {
    const detail = await getRefundRequestDetail(claim.requestId);
    return {
      ...detail,
      providerCalled: false,
      zeroAmount: true,
      emailSent: false,
      message: 'Montant nul : aucun appel au prestataire de paiement n’a été effectué.'
    };
  }

  let providerRefundId = null;
  let subscriptionWithdrawn = false;
  let subscriptionCanceled = false;
  let cancelSubscriptionError = null;

  try {
    if (claim.existingProviderRefund) {
      // Remboursement déjà présent chez le prestataire : aucun second appel.
      providerRefundId = String(claim.existingProviderRefund.id);
      if (claim.provider === 'stripe' && claim.withdrawal) {
        if (!claim.subscriptionAlreadyWithdrawn && claim.subscription?.stripeSubscriptionId) {
          try {
            const stripe = createStripeClient();
            await stripe.subscriptions.cancel(claim.subscription.stripeSubscriptionId);
          } catch (error) {
            cancelSubscriptionError = providerErrorMessage(error);
          }
        }
        subscriptionWithdrawn = true;
      }
    } else if (claim.provider === 'paypal') {
      if (claim.targetType !== 'order') {
        throw new Error('PayPal refund is only available for one-off orders.');
      }
      const result = await paypal.refundCapture({
        captureId: claim.paymentReference,
        amountMinor: claim.finalMinor,
        currency: claim.currency,
        note: `AI stories refund #${claim.requestId}`,
        requestId: claim.idempotencyKey,
        customId: paypalRefundTag(claim.requestId)
      });
      const status = String(result?.status || '').toUpperCase();
      if (!result || !result.id || ['FAILED', 'CANCELLED', 'DENIED'].includes(status)) {
        throw new Error('PayPal did not confirm the refund.');
      }
      providerRefundId = String(result.id);
    } else {
      const stripe = createStripeClient();
      if (claim.withdrawal) {
        if (!claim.subscriptionAlreadyWithdrawn && claim.subscription?.stripeSubscriptionId) {
          await stripe.subscriptions.cancel(claim.subscription.stripeSubscriptionId);
        }
        subscriptionWithdrawn = true;
        await RefundRequest.update(
          { effects: { providerCalled: false, adminId: claim.adminId, withdrawal: true, subscriptionWithdrawn: true } },
          { where: { id: claim.requestId, status: 'processing' } }
        );
      }
      const metadata = {
        refundRequestId: String(claim.requestId),
        adminId: String(claim.adminId)
      };
      if (claim.targetType === 'order') {
        metadata.orderId = String(claim.orderId);
      } else {
        metadata.subscriptionId = String(claim.subscriptionId);
        metadata.subscriptionPaymentId = String(claim.subscriptionPaymentId);
      }
      const refund = await stripe.refunds.create({
        payment_intent: claim.paymentReference,
        amount: claim.finalMinor,
        reason: 'requested_by_customer',
        metadata
      }, { idempotencyKey: claim.idempotencyKey });
      const stripeStatus = String(refund?.status || '').toLowerCase();
      if (!refund || !refund.id || ['failed', 'canceled'].includes(stripeStatus)) {
        throw new Error('Stripe did not confirm the refund.');
      }
      providerRefundId = String(refund.id);

      if (claim.cancelSubscription && !claim.withdrawal && claim.subscription?.stripeSubscriptionId) {
        try {
          // Même mécanisme que la résiliation existante (cancel_at_period_end).
          const { setSubscriptionRenewal } = require('../../routes/payments');
          const freshSubscription = await Subscription.findByPk(claim.subscription.id);
          if (freshSubscription && !['canceled', 'expired'].includes(freshSubscription.status)) {
            await setSubscriptionRenewal(freshSubscription, true);
            subscriptionCanceled = true;
          }
        } catch (error) {
          cancelSubscriptionError = providerErrorMessage(error);
        }
      }
    }
  } catch (error) {
    const message = providerErrorMessage(error);
    await markRefundFailed({
      requestId: claim.requestId,
      adminId: claim.adminId,
      finalMinor: claim.finalMinor,
      provider: claim.provider,
      message,
      ip,
      withdrawalStarted: subscriptionWithdrawn
    });
    const wrapped = httpError(
      502,
      'The refund could not be completed by the payment provider. You can retry.',
      'REFUND_FAILED'
    );
    wrapped.refundFailed = true;
    wrapped.refundRequestId = claim.requestId;
    wrapped.providerMessage = message;
    throw wrapped;
  }

  // Trace immédiate de la confirmation prestataire : si l'écriture locale
  // échouait, la demande ne resterait pas bloquée en « processing » et une
  // relance idempotente pourrait terminer l'enregistrement.
  try {
    await RefundRequest.update({
      providerRefundId,
      effects: {
        providerCalled: true,
        providerConfirmed: true,
        provider: claim.provider,
        providerRefundId,
        providerRefundAdopted: claim.providerRefundAdopted,
        withdrawal: claim.withdrawal,
        subscriptionWithdrawn: claim.withdrawal && subscriptionWithdrawn
      }
    }, { where: { id: claim.requestId, status: 'processing' } });
  } catch (error) {
    console.error('[refunds] confirmation prestataire non enregistrée avant transaction :', error.message);
  }

  let outcome;
  try {
  outcome = await sequelize.transaction(async (transaction) => {
    const request = await RefundRequest.findByPk(claim.requestId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!request) throw httpError(404, 'Refund request not found.', 'REFUND_REQUEST_NOT_FOUND');
    if (FINAL_STATUSES.includes(request.status)) {
      return { alreadyRecorded: true, status: request.status, full: request.status === 'refunded', cumulativeMinor: request.paidMinor - (request.calculationBreakdown?.remainingMinor || 0) };
    }
    if (request.status !== 'processing') {
      throw httpError(409, 'The refund request is no longer in progress.', 'REFUND_REQUEST_STATUS_INVALID');
    }

    const completedAt = new Date();
    let full = false;
    let cumulativeMinor = 0;
    let accessRevoked = false;

    if (claim.targetType === 'order') {
      const target = await loadTargetContext({
        targetType: 'order',
        orderId: claim.orderId,
        transaction,
        lock: true,
        now: completedAt
      });
      if (request.revokeAccess) {
        const itemIds = target.items.map((item) => item.id);
        if (itemIds.length) {
          const [revoked] = await Entitlement.update(
            { revokedAt: completedAt },
            { where: { orderItemId: { [Op.in]: itemIds }, revokedAt: null }, transaction }
          );
          accessRevoked = Number(revoked) > 0;
        }
      }
      const adoptedRefundId = claim.existingProviderRefund ? String(claim.existingProviderRefund.id) : null;
      const adoptedAlreadyRecorded = Boolean(adoptedRefundId && target.order.paypalRefundId
        && String(target.order.paypalRefundId) === adoptedRefundId);
      cumulativeMinor = adoptedAlreadyRecorded
        ? target.alreadyRefundedMinor
        : target.alreadyRefundedMinor + claim.finalMinor;
      full = cumulativeMinor >= target.paidMinor;
      const fromStatus = target.order.status;
      const toStatus = full ? 'refunded' : 'partially_refunded';
      await target.order.update({
        refundedAmount: fromMinor(cumulativeMinor),
        status: toStatus,
        ...(claim.provider === 'paypal' && providerRefundId ? { paypalRefundId: providerRefundId } : {})
      }, { transaction });
      // Éviter un doublon d'événement quand le webhook (PayPal ou Stripe) a
      // déjà enregistré ce remboursement sur la commande avant la relance.
      let alreadyRecordedByWebhook = adoptedAlreadyRecorded;
      if (!alreadyRecordedByWebhook) {
        const webhookEvents = await StoreOrderEvent.findAll({
          where: {
            orderId: target.order.id,
            type: { [Op.in]: ['payment_refunded', 'payment_partially_refunded'] }
          },
          transaction
        });
        alreadyRecordedByWebhook = webhookEvents.some((event) => Number(event.metadata?.refundedMinor) === cumulativeMinor);
      }
      if (!alreadyRecordedByWebhook) {
        await StoreOrderEvent.create({
          orderId: target.order.id,
          type: full ? 'refund_request_refunded' : 'refund_request_partially_refunded',
          fromStatus,
          toStatus,
          message: `Refund request #${request.id} (${fromMinor(claim.finalMinor)} ${claim.currency}) confirmed by ${claim.provider}.`,
          metadata: {
            refundRequestId: request.id,
            adminId: claim.adminId,
            provider: claim.provider,
            providerRefundId,
            finalMinor: claim.finalMinor,
            cumulativeRefundedMinor: cumulativeMinor,
            accessRevoked
          }
        }, { transaction });
      }
    } else {
      const target = await loadTargetContext({
        targetType: 'subscription_payment',
        subscriptionPaymentId: claim.subscriptionPaymentId,
        transaction,
        lock: true,
        now: completedAt
      });
      cumulativeMinor = target.alreadyRefundedMinor + claim.finalMinor;
      full = cumulativeMinor >= target.paidMinor;
      await target.payment.update({
        refundedAmount: fromMinor(cumulativeMinor)
      }, { transaction });
      if (claim.withdrawal && subscriptionWithdrawn) {
        await target.subscription.update({
          status: 'canceled',
          cancelAtPeriodEnd: false,
          expiresAt: completedAt,
          withdrawnAt: completedAt
        }, { transaction });
      }
    }

    const newStatus = full ? 'refunded' : 'partially_refunded';
    const effects = {
      providerCalled: true,
      zeroAmount: false,
      full,
      provider: claim.provider,
      providerRefundId,
      providerRefundAdopted: claim.providerRefundAdopted,
      subscriptionWithdrawn: claim.withdrawal && subscriptionWithdrawn,
      subscriptionCanceled: !claim.withdrawal && claim.cancelSubscription ? subscriptionCanceled : false,
      cancelSubscriptionError,
      accessRevoked
    };
    await request.update({
      status: newStatus,
      providerRefundId,
      failureReason: null,
      effects
    }, { transaction });

    await RefundRequestEvent.create({
      refundRequestId: request.id,
      actorType: 'admin',
      actorId: claim.adminId,
      type: newStatus,
      note: claim.adjustmentReason,
      metadata: {
        adminId: claim.adminId,
        ip,
        proposedMinor: claim.proposedMinor,
        proposedAmount: fromMinor(claim.proposedMinor),
        deductionMinor: claim.deductionMinor,
        deductionAmount: fromMinor(claim.deductionMinor),
        oldMinor: claim.proposedMinor,
        oldAmount: fromMinor(claim.proposedMinor),
        oldProposedMinor: claim.proposedMinor,
        newMinor: claim.finalMinor,
        newAmount: fromMinor(claim.finalMinor),
        newFinalMinor: claim.finalMinor,
        newFinalAmount: fromMinor(claim.finalMinor),
        finalMinor: claim.finalMinor,
        finalAmount: fromMinor(claim.finalMinor),
        amountModified: claim.finalMinor !== claim.proposedMinor,
        amountChanged: claim.finalMinor !== claim.proposedMinor,
        adjustmentReason: claim.adjustmentReason,
        reason: claim.adjustmentReason,
        provider: claim.provider,
        providerRefundId,
        providerRefundAdopted: claim.providerRefundAdopted,
        cumulativeRefundedMinor: cumulativeMinor,
        cumulativeRefundedAmount: fromMinor(cumulativeMinor),
        full,
        subscriptionWithdrawn: effects.subscriptionWithdrawn,
        subscriptionCanceled: effects.subscriptionCanceled,
        accessRevoked,
        usage: claim.usage,
        calculation: claim.calculation
      }
    }, { transaction });

    return { alreadyRecorded: false, status: newStatus, full, cumulativeMinor, accessRevoked };
  });
  } catch (error) {
    try {
      await RefundRequest.update({
        status: 'refund_failed',
        failureReason: `Provider confirmed refund ${providerRefundId}, but the local update failed. Retry to finish recording it.`
      }, { where: { id: claim.requestId, status: 'processing' } });
    } catch {
      /* L'erreur initiale reste remontée ; la confirmation est déjà tracée. */
    }
    throw error;
  }

  // Customer e-mail: after the provider confirmation AND the database commit.
  let emailSent = false;
  try {
    const [freshRequest, user] = await Promise.all([
      RefundRequest.findByPk(claim.requestId),
      claim.userId ? User.findByPk(claim.userId, { attributes: ['id', 'firstName', 'lastName', 'email', 'language'] }) : null
    ]);
    if (freshRequest && user?.email) {
      const storedProposal = freshRequest.calculationBreakdown || {};
      const explanation = explainProposal(
        { ...storedProposal, paidMinor: storedProposal.paidMinor ?? freshRequest.paidMinor, remainingMinor: storedProposal.remainingMinor ?? 0, lines: storedProposal.lines || [] },
        pickLanguage(user.language),
        freshRequest.currency
      );
      const targetForEmail = freshRequest.targetType === 'order'
        ? { order: await StoreOrder.findByPk(freshRequest.orderId, { attributes: ['id', 'orderNumber'] }) }
        : { payment: await SubscriptionPayment.findByPk(freshRequest.subscriptionPaymentId, { attributes: ['id', 'stripeInvoiceId'] }) };
      emailSent = await notifyRefundProcessed({
        request: freshRequest,
        target: targetForEmail,
        reason: { reasonSnapshot: freshRequest.reasonSnapshot },
        user,
        language: user.language,
        breakdownText: explanation.text
      });
    }
  } catch (error) {
    console.warn('[refunds] notification e-mail non envoyée :', error.message);
    emailSent = false;
  }

  const detail = await getRefundRequestDetail(claim.requestId);
  return {
    ...detail,
    providerCalled: true,
    zeroAmount: false,
    providerRefundAdopted: claim.providerRefundAdopted,
    emailSent: Boolean(emailSent),
    alreadyRecorded: Boolean(outcome.alreadyRecorded)
  };
}

module.exports = {
  DEFAULT_REFUND_REASONS,
  ensureDefaultReasons,
  listReasons,
  createReason,
  updateReason,
  createRefundRequest,
  listRefundRequests,
  getRefundRequestDetail,
  rejectRefundRequest,
  validateRefundRequest,
  loadTargetContext,
  calculateRefundProposal,
  toMinor,
  fromMinor
};
