'use strict';

const router = require('express').Router();
const { authenticate, allowRoles } = require('../middleware/authorization');
const { validateBody } = require('../middleware/validation');
const schemas = require('../middleware/refundsValidation');
const service = require('../utils/refunds/service');
const { recordAudit } = require('../utils/audit');
const { logSecurityEvent } = require('../utils/securityEvents');
const { requestLanguage } = require('../utils/apiErrors');

const admins = [authenticate, allowRoles('ADMIN', 'SUPER_ADMIN')];
const readers = [authenticate, allowRoles('READER')];

const REQUEST_STATUSES = [
  'pending',
  'processing',
  'refunded',
  'partially_refunded',
  'refund_failed',
  'zero_amount',
  'rejected',
  'cancelled'
];

function requestError(status, message, code) {
  const error = new Error(message);
  error.status = status;
  if (code) error.code = code;
  return error;
}

function parseId(value, label = 'Identifiant') {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw requestError(400, `${label} invalide.`, 'INVALID_IDENTIFIER');
  }
  return parsed;
}

function languageOf(req) {
  const candidate = req.query.lang || req.user?.language;
  return ['ar', 'en', 'fr'].includes(candidate) ? candidate : 'fr';
}

function queryId(value, label) {
  if (value === undefined || value === null || value === '') return null;
  return parseId(value, label);
}

function resultSummary(detail) {
  return {
    status: detail.status,
    targetType: detail.targetType,
    orderId: detail.orderId,
    subscriptionPaymentId: detail.subscriptionPaymentId,
    currency: detail.currency,
    proposedAmount: detail.proposal?.proposedAmount ?? null,
    proposedMinor: detail.proposal?.proposedMinor ?? null,
    deductionAmount: detail.proposal?.deductionAmount ?? null,
    finalAmount: detail.finalAmount,
    finalMinor: detail.finalMinor,
    adjustmentReason: detail.adjustmentReason,
    provider: detail.provider,
    providerRefundId: detail.providerRefundId,
    effects: detail.effects
  };
}

/* ------------------------------------------------------------------ */
/* Admin                                                               */
/* ------------------------------------------------------------------ */

router.get('/admin/refund-reasons', admins, async (req, res, next) => {
  try {
    const includeInactive = ['1', 'true', 'yes'].includes(String(req.query.includeInactive || '').toLowerCase());
    const reasons = await service.listReasons({ includeInactive, language: languageOf(req) });
    res.json({ reasons });
  } catch (error) {
    next(error);
  }
});

router.post('/admin/refund-reasons', admins, validateBody(schemas.createRefundReasonSchema), async (req, res, next) => {
  try {
    const reason = await service.createReason(req.body);
    await recordAudit(req, 'REFUND_REASON_CREATED', 'RefundReason', reason.id, {
      adminId: req.user.id,
      code: reason.code,
      category: reason.category,
      prorationBasis: reason.prorationBasis,
      legalWindowDays: reason.legalWindowDays,
      isActive: reason.isActive
    });
    res.status(201).json({ reason });
  } catch (error) {
    next(error);
  }
});

router.patch('/admin/refund-reasons/:id', admins, validateBody(schemas.updateRefundReasonSchema), async (req, res, next) => {
  try {
    const id = parseId(req.params.id, 'Identifiant du motif');
    const beforeList = await service.listReasons({ includeInactive: true });
    const before = beforeList.find((reason) => reason.id === id) || null;
    const reason = await service.updateReason(id, req.body);
    await recordAudit(req, 'REFUND_REASON_UPDATED', 'RefundReason', reason.id, {
      adminId: req.user.id,
      code: reason.code,
      changes: req.body,
      before: before ? {
        translations: before.translations,
        prorationBasis: before.prorationBasis,
        legalWindowDays: before.legalWindowDays,
        isActive: before.isActive,
        sortOrder: before.sortOrder
      } : null
    });
    res.json({ reason });
  } catch (error) {
    next(error);
  }
});

router.get('/admin/refund-requests', admins, async (req, res, next) => {
  try {
    const status = typeof req.query.status === 'string' && req.query.status && req.query.status !== 'all'
      ? req.query.status
      : null;
    if (status && !REQUEST_STATUSES.includes(status)) {
      throw requestError(422, 'Statut de demande invalide.', 'VALIDATION_FAILED');
    }
    const targetType = typeof req.query.targetType === 'string' && req.query.targetType
      ? req.query.targetType
      : null;
    if (targetType && !['order', 'subscription_payment'].includes(targetType)) {
      throw requestError(422, 'Type de cible invalide.', 'VALIDATION_FAILED');
    }
    const result = await service.listRefundRequests({
      status,
      targetType,
      orderId: queryId(req.query.orderId, 'Identifiant de commande'),
      subscriptionPaymentId: queryId(req.query.subscriptionPaymentId, 'Identifiant d’échéance'),
      limit: req.query.limit,
      offset: req.query.offset,
      language: languageOf(req)
    });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

router.post('/admin/refund-requests', admins, validateBody(schemas.adminCreateRefundRequestSchema), async (req, res, next) => {
  try {
    const created = await service.createRefundRequest({
      admin: req.user,
      targetType: req.body.targetType,
      orderId: req.body.orderId ?? null,
      subscriptionPaymentId: req.body.subscriptionPaymentId ?? null,
      reasonCode: req.body.reasonCode,
      requestNote: req.body.requestNote ?? null
    });
    await recordAudit(req, 'REFUND_REQUEST_CREATED', 'RefundRequest', created.id, {
      actorRole: 'admin',
      adminId: req.user.id,
      targetType: created.targetType,
      orderId: created.orderId,
      subscriptionPaymentId: created.subscriptionPaymentId,
      reasonCode: created.reason.code,
      paidAmount: created.paidAmount,
      proposedAmount: created.proposal.proposedAmount,
      deductionAmount: created.proposal.deductionAmount,
      currency: created.currency,
      calculation: created.proposal.lines
    });
    res.status(201).json(created);
  } catch (error) {
    next(error);
  }
});

router.get('/admin/refund-requests/:id', admins, async (req, res, next) => {
  try {
    const id = parseId(req.params.id, 'Identifiant de la demande');
    const detail = await service.getRefundRequestDetail(id, { language: languageOf(req) });
    res.json(detail);
  } catch (error) {
    next(error);
  }
});

router.post('/admin/refund-requests/:id/validate', admins, validateBody(schemas.validateRefundRequestSchema), async (req, res, next) => {
  const id = parseId(req.params.id, 'Identifiant de la demande');
  try {
    const result = await service.validateRefundRequest({
      requestId: id,
      finalAmount: req.body.finalAmount,
      adjustmentReason: req.body.adjustmentReason,
      cancelSubscription: req.body.cancelSubscription === true,
      revokeAccess: req.body.revokeAccess === true,
      admin: req.user,
      req
    });
    if (result.zeroAmount) {
      await recordAudit(req, 'REFUND_REQUEST_VALIDATED_ZERO_AMOUNT', 'RefundRequest', id, {
        adminId: req.user.id,
        zeroAmount: true,
        providerCalled: false,
        proposedAmount: result.proposal?.proposedAmount ?? null,
        finalAmount: '0.00',
        adjustmentReason: result.adjustmentReason || null,
        ...resultSummary(result)
      });
    } else {
      await recordAudit(req, 'REFUND_REQUEST_REFUNDED', 'RefundRequest', id, {
        adminId: req.user.id,
        amountModified: result.finalMinor !== result.proposal?.proposedMinor,
        oldAmount: result.proposal?.proposedAmount ?? null,
        oldMinor: result.proposal?.proposedMinor ?? null,
        newAmount: result.finalAmount,
        newMinor: result.finalMinor,
        adjustmentReason: result.adjustmentReason || null,
        ...resultSummary(result)
      });
    }
    res.json(result);
  } catch (error) {
    if (error?.refundFailed) {
      try {
        await recordAudit(req, 'REFUND_REQUEST_FAILED', 'RefundRequest', id, {
          adminId: req.user.id,
          retryable: true,
          requestedAmount: req.body.finalAmount ?? null,
          providerMessage: error.providerMessage || null
        });
        await logSecurityEvent(req, {
          type: 'refund_provider_failure',
          severity: 'warning',
          reason: 'REFUND_FAILED',
          metadata: { refundRequestId: id, adminId: req.user.id }
        });
      } catch {
        /* L'échec du remboursement ne doit jamais être masqué par l'audit. */
      }
      const language = requestLanguage(req);
      const messages = {
        fr: 'Le remboursement n’a pas pu être effectué par le prestataire. La demande est en échec : vous pouvez réessayer.',
        en: 'The payment provider could not complete the refund. The request is marked as failed and can be retried.',
        ar: 'تعذّر تنفيذ الاسترداد لدى مزوّد الدفع. الطلب في حالة فشل ويمكن إعادة المحاولة.'
      };
      return res.status(502).json({ code: 'REFUND_FAILED', message: messages[language] || messages.fr });
    }
    if (['REFUND_AMOUNT_TOO_HIGH', 'ORDER_ALREADY_REFUNDED', 'REFUND_IN_PROGRESS', 'REFUND_REQUEST_ALREADY_REFUNDED',
      'REFUND_PAYMENT_REFERENCE_MISSING', 'REFUND_REQUEST_STATUS_INVALID', 'REFUND_NOTHING_LEFT', 'REFUND_AMOUNT_INVALID'].includes(error?.code)) {
      try {
        await recordAudit(req, 'REFUND_REQUEST_VALIDATION_REFUSED', 'RefundRequest', id, {
          adminId: req.user.id,
          reason: error.code,
          requestedAmount: req.body.finalAmount ?? null
        });
      } catch {
        /* même principe : ne pas masquer l'erreur initiale. */
      }
    }
    next(error);
  }
});

router.post('/admin/refund-requests/:id/reject', admins, validateBody(schemas.rejectRefundRequestSchema), async (req, res, next) => {
  try {
    const id = parseId(req.params.id, 'Identifiant de la demande');
    const detail = await service.rejectRefundRequest({ requestId: id, admin: req.user, reason: req.body.reason });
    await recordAudit(req, 'REFUND_REQUEST_REJECTED', 'RefundRequest', id, {
      adminId: req.user.id,
      reason: req.body.reason,
      targetType: detail.targetType,
      orderId: detail.orderId,
      subscriptionPaymentId: detail.subscriptionPaymentId
    });
    res.json(detail);
  } catch (error) {
    next(error);
  }
});

/* ------------------------------------------------------------------ */
/* Reader: own requests only                                           */
/* ------------------------------------------------------------------ */

router.get('/me/refund-requests', readers, async (req, res, next) => {
  try {
    const result = await service.listRefundRequests({
      userId: req.user.id,
      status: typeof req.query.status === 'string' && req.query.status !== 'all' ? req.query.status : null,
      limit: req.query.limit,
      offset: req.query.offset,
      language: languageOf(req)
    });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

router.post('/me/refund-requests', readers, validateBody(schemas.readerCreateRefundRequestSchema), async (req, res, next) => {
  try {
    const targetType = req.body.orderId ? 'order' : 'subscription_payment';
    const created = await service.createRefundRequest({
      userId: req.user.id,
      targetType,
      orderId: req.body.orderId ?? null,
      subscriptionPaymentId: req.body.subscriptionPaymentId ?? null,
      reasonCode: req.body.reasonCode,
      requestNote: req.body.requestNote ?? null
    });
    await recordAudit(req, 'REFUND_REQUEST_CREATED', 'RefundRequest', created.id, {
      actorRole: 'reader',
      targetType: created.targetType,
      orderId: created.orderId,
      subscriptionPaymentId: created.subscriptionPaymentId,
      reasonCode: created.reason.code,
      paidAmount: created.paidAmount,
      proposedAmount: created.proposal.proposedAmount,
      deductionAmount: created.proposal.deductionAmount,
      currency: created.currency
    });
    res.status(201).json(created);
  } catch (error) {
    next(error);
  }
});

module.exports = router;
