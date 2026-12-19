'use strict';

const { z } = require('zod');

const codeSchema = z.string().trim().regex(/^[a-z][a-z0-9_]{1,59}$/, 'Invalid code.');
const translationsSchema = z.object({
  ar: z.string().trim().min(1).max(200),
  en: z.string().trim().min(1).max(200),
  fr: z.string().trim().min(1).max(200)
}).strict();
const categorySchema = z.enum(['withdrawal', 'service_failure', 'unwanted_charge', 'commercial_gesture']);
const prorationBasisSchema = z.enum(['auto', 'days', 'downloads', 'none']);
const targetIdSchema = z.number().int().positive().max(2147483647);

const createRefundReasonSchema = z.object({
  code: codeSchema,
  category: categorySchema,
  translations: translationsSchema,
  prorationBasis: prorationBasisSchema.default('none'),
  legalWindowDays: z.number().int().min(0).max(60).nullable().optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(999).optional()
}).strict();

const updateRefundReasonSchema = z.object({
  translations: translationsSchema.optional(),
  prorationBasis: prorationBasisSchema.optional(),
  legalWindowDays: z.number().int().min(0).max(60).nullable().optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(999).optional()
}).strict().refine((value) => Object.keys(value).length > 0, {
  message: 'At least one field must be provided.'
});

const adminCreateRefundRequestSchema = z.object({
  targetType: z.enum(['order', 'subscription_payment']),
  orderId: targetIdSchema.optional(),
  subscriptionPaymentId: targetIdSchema.optional(),
  reasonCode: codeSchema,
  requestNote: z.string().trim().max(2000).optional()
}).strict().refine((value) => {
  if (value.targetType === 'order') return Boolean(value.orderId) && !value.subscriptionPaymentId;
  return Boolean(value.subscriptionPaymentId) && !value.orderId;
}, { message: 'The target identifier does not match the target type.' });

const readerCreateRefundRequestSchema = z.object({
  orderId: targetIdSchema.optional(),
  subscriptionPaymentId: targetIdSchema.optional(),
  reasonCode: codeSchema,
  requestNote: z.string().trim().max(2000).optional()
}).strict().refine((value) => Boolean(value.orderId) !== Boolean(value.subscriptionPaymentId), {
  message: 'Provide exactly one target: orderId or subscriptionPaymentId.'
});

const finalAmountSchema = z.number().finite().min(0).max(1000000)
  .refine((value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6, {
    message: 'The amount must have at most two decimal places.'
  });

const validateRefundRequestSchema = z.object({
  finalAmount: finalAmountSchema.nullable().optional(),
  adjustmentReason: z.string().trim().max(2000).optional(),
  cancelSubscription: z.boolean().optional(),
  revokeAccess: z.boolean().optional()
}).strict();

const rejectRefundRequestSchema = z.object({
  reason: z.string().trim().min(3).max(2000)
}).strict();

module.exports = {
  createRefundReasonSchema,
  updateRefundReasonSchema,
  adminCreateRefundRequestSchema,
  readerCreateRefundRequestSchema,
  validateRefundRequestSchema,
  rejectRefundRequestSchema
};
