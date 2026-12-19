const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

/**
 * AI stories refunds (digital orders and subscription installments).
 *
 * Kept separate from the physical-store returns tables (`returns.js`): these
 * rows never represent a parcel, a return label or a restocking fee. A refund
 * request is attached to an existing order or subscription payment and is
 * never deleted; history stays reachable from the order.
 */

const id = {
  type: DataTypes.INTEGER,
  autoIncrement: true,
  primaryKey: true
};

const timestamps = { timestamps: true };

const RefundReason = sequelize.define('RefundReason', {
  id,
  code: { type: DataTypes.STRING(60), allowNull: false, unique: true },
  category: {
    type: DataTypes.ENUM('withdrawal', 'service_failure', 'unwanted_charge', 'commercial_gesture'),
    allowNull: false,
    defaultValue: 'service_failure'
  },
  translations: { type: DataTypes.JSON, allowNull: false, defaultValue: {} },
  // auto => days for a subscription installment, downloads for a one-off order.
  prorationBasis: {
    type: DataTypes.ENUM('auto', 'days', 'downloads', 'none'),
    allowNull: false,
    defaultValue: 'none'
  },
  legalWindowDays: { type: DataTypes.INTEGER, allowNull: true },
  isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  sortOrder: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 100 }
}, {
  ...timestamps,
  tableName: 'refund_reasons',
  indexes: [{ fields: ['isActive', 'sortOrder'] }]
});

const RefundRequest = sequelize.define('RefundRequest', {
  id,
  userId: {
    type: DataTypes.INTEGER,
    allowNull: true,
    references: { model: 'users', key: 'id' },
    onDelete: 'SET NULL'
  },
  targetType: {
    type: DataTypes.ENUM('order', 'subscription_payment'),
    allowNull: false
  },
  // SET NULL : l'archivage existant déplace puis supprime la source sans être bloqué ;
  // `targetReference` conserve le numéro de commande / de facture dans l'historique.
  orderId: {
    type: DataTypes.INTEGER,
    allowNull: true,
    references: { model: 'store_orders', key: 'id' },
    onDelete: 'SET NULL'
  },
  subscriptionId: {
    type: DataTypes.INTEGER,
    allowNull: true,
    references: { model: 'subscriptions', key: 'id' },
    onDelete: 'SET NULL'
  },
  subscriptionPaymentId: {
    type: DataTypes.INTEGER,
    allowNull: true,
    references: { model: 'subscription_payments', key: 'id' },
    onDelete: 'SET NULL'
  },
  targetReference: { type: DataTypes.STRING(255), allowNull: true },
  reasonId: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: { model: 'refund_reasons', key: 'id' },
    onDelete: 'RESTRICT'
  },
  reasonCode: { type: DataTypes.STRING(60), allowNull: false },
  // Snapshot of the reason at request/decision time so past history stays readable
  // even if the admin renames or deactivates the reason later.
  reasonSnapshot: { type: DataTypes.JSON, allowNull: false, defaultValue: {} },
  status: {
    type: DataTypes.ENUM(
      'pending',
      'processing',
      'refunded',
      'partially_refunded',
      'refund_failed',
      'zero_amount',
      'rejected',
      'cancelled'
    ),
    allowNull: false,
    defaultValue: 'pending'
  },
  requestedByRole: {
    type: DataTypes.ENUM('reader', 'admin'),
    allowNull: false,
    defaultValue: 'reader'
  },
  createdByAdminId: {
    type: DataTypes.INTEGER,
    allowNull: true,
    references: { model: 'users', key: 'id' },
    onDelete: 'SET NULL'
  },
  requestedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  requestNote: { type: DataTypes.TEXT, allowNull: true },
  currency: { type: DataTypes.STRING(3), allowNull: false, defaultValue: 'EUR' },
  paidMinor: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  paidAmount: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0 },
  usageSnapshot: { type: DataTypes.JSON, allowNull: false, defaultValue: {} },
  proposedMinor: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  proposedAmount: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0 },
  deductionMinor: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  deductionAmount: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0 },
  calculationBreakdown: { type: DataTypes.JSON, allowNull: false, defaultValue: {} },
  finalMinor: { type: DataTypes.INTEGER, allowNull: true },
  finalAmount: { type: DataTypes.DECIMAL(10, 2), allowNull: true },
  adjustmentReason: { type: DataTypes.TEXT, allowNull: true },
  decidedByAdminId: {
    type: DataTypes.INTEGER,
    allowNull: true,
    references: { model: 'users', key: 'id' },
    onDelete: 'SET NULL'
  },
  decidedAt: { type: DataTypes.DATE, allowNull: true },
  provider: { type: DataTypes.STRING(20), allowNull: true },
  providerRefundId: { type: DataTypes.STRING(255), allowNull: true },
  idempotencyKey: { type: DataTypes.STRING(255), allowNull: true, unique: true },
  attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  failureReason: { type: DataTypes.TEXT, allowNull: true },
  cancelSubscription: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  revokeAccess: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  effects: { type: DataTypes.JSON, allowNull: false, defaultValue: {} }
}, {
  ...timestamps,
  tableName: 'refund_requests',
  indexes: [
    { fields: ['userId'] },
    { fields: ['status'] },
    { fields: ['orderId'] },
    { fields: ['subscriptionPaymentId'] },
    { fields: ['requestedAt'] }
  ]
});

const RefundRequestEvent = sequelize.define('RefundRequestEvent', {
  id,
  refundRequestId: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: { model: 'refund_requests', key: 'id' },
    onDelete: 'CASCADE'
  },
  actorType: {
    type: DataTypes.ENUM('reader', 'admin', 'system'),
    allowNull: false,
    defaultValue: 'system'
  },
  actorId: {
    type: DataTypes.INTEGER,
    allowNull: true,
    references: { model: 'users', key: 'id' },
    onDelete: 'SET NULL'
  },
  type: { type: DataTypes.STRING(60), allowNull: false },
  note: { type: DataTypes.TEXT, allowNull: true },
  metadata: { type: DataTypes.JSON, allowNull: false, defaultValue: {} }
}, {
  timestamps: true,
  updatedAt: false,
  tableName: 'refund_request_events',
  indexes: [{ fields: ['refundRequestId', 'createdAt'] }]
});

RefundReason.hasMany(RefundRequest, { foreignKey: 'reasonId', as: 'refundRequests' });
RefundRequest.belongsTo(RefundReason, { foreignKey: 'reasonId', as: 'refundReason' });
RefundRequest.hasMany(RefundRequestEvent, { foreignKey: 'refundRequestId', as: 'events' });
RefundRequestEvent.belongsTo(RefundRequest, { foreignKey: 'refundRequestId', as: 'refundRequest' });

module.exports = {
  RefundReason,
  RefundRequest,
  RefundRequestEvent
};
