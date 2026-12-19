'use strict';

/**
 * Conservation et archivage des commandes AI stories.
 *
 * Règles :
 * - une commande payée reste dans les tables principales pendant 3 ans ;
 * - après 3 ans, elle est copiée dans les tables aistories_*_archive, la copie
 *   est vérifiée, une sauvegarde locale et distante est déclenchée/vérifiée,
 *   puis seulement la commande source est retirée (drapeau de session
 *   @aistories_archive_move = 1, utilisé uniquement ici) ;
 * - une commande liée à un abonnement actif ou en cours de résiliation attend ;
 * - après 10 ans (date_suppression_autorisee), l'admin peut supprimer une
 *   archive, seule ou en groupe ; le registre aistories_deleted_registry garde
 *   le numéro de commande, la date et l'id admin, sans donnée personnelle.
 *
 * Un seul prix est conservé : le prix total payé par le client (prix_total).
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { Op, literal, where: sequelizeWhere } = require('sequelize');
const {
  sequelize,
  StoreOrder,
  StoreOrderItem,
  StoreOrderEvent,
  OrderInvoice,
  Subscription,
  SubscriptionPayment,
  Plan,
  User,
  ReturnRequest,
  ReturnItem,
  ReturnRefund,
  ReturnEvent,
  PromoCodeRedemption,
  AiStoriesCommandeArchive,
  AiStoriesPaiementArchive,
  AiStoriesFactureArchive,
  AiStoriesConsentementArchive,
  AiStoriesRetractationArchive,
  AiStoriesResiliationArchive,
  AiStoriesDeletedRegistry,
  AiStoriesAuditLog
} = require('../models');

const ROOT = path.resolve(__dirname, '..', '..');
const PAID_DELETION_MESSAGE = 'Une commande payée ne peut pas être supprimée (obligation légale de conservation de 10 ans).';
const PAID_ORDER_STATUSES = ['paid', 'fulfilled', 'refunded', 'partially_refunded', 'amount_mismatch'];
const ACTIVE_SUBSCRIPTION_STATUSES = ['active', 'trialing', 'past_due', 'incomplete'];
const ENDED_SUBSCRIPTION_STATUSES = ['canceled', 'expired', 'unpaid'];
const { ARCHIVE_TABLES } = require('./aistoriesArchiveTables');

const ARCHIVE_AFTER_YEARS = 3;
const CONSERVATION_YEARS = 10;
const ARCHIVE_ACTOR = 'système';
const COMMANDES_ALIAS = AiStoriesCommandeArchive.name;
const PAIEMENTS_TABLE = AiStoriesPaiementArchive.getTableName();
const FACTURES_TABLE = AiStoriesFactureArchive.getTableName();

/**
 * Date de suppression effective : la plus tardive entre la commande archive
 * et ses paiements/factures (un abonnement peut avoir plusieurs échéances).
 * Expression SQL unique pour la liste, les filtres et la suppression.
 */
const EFFECTIVE_DELETION_DATE_SQL = `GREATEST(
  \`${COMMANDES_ALIAS}\`.\`date_suppression_autorisee\`,
  COALESCE((SELECT MAX(\`paiements\`.\`date_suppression_autorisee\`) FROM \`${PAIEMENTS_TABLE}\` AS \`paiements\` WHERE \`paiements\`.\`id_commande_archive\` = \`${COMMANDES_ALIAS}\`.\`id\`), \`${COMMANDES_ALIAS}\`.\`date_suppression_autorisee\`),
  COALESCE((SELECT MAX(\`factures\`.\`date_suppression_autorisee\`) FROM \`${FACTURES_TABLE}\` AS \`factures\` WHERE \`factures\`.\`id_commande_archive\` = \`${COMMANDES_ALIAS}\`.\`id\`), \`${COMMANDES_ALIAS}\`.\`date_suppression_autorisee\`)
)`;

function effectiveDeletionDateAttributes() {
  return { include: [[literal(EFFECTIVE_DELETION_DATE_SQL), 'date_suppression_effective']] };
}

function effectiveDeletionDateFilter(now = new Date()) {
  return sequelizeWhere(literal(EFFECTIVE_DELETION_DATE_SQL), { [Op.lte]: now });
}

function effectiveDeletionDateValue(commande) {
  const value = typeof commande.get === 'function'
    ? commande.get('date_suppression_effective')
    : commande.date_suppression_effective;
  return value || commande.date_suppression_autorisee;
}

function addYears(date, years) {
  const source = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(source.getTime())) return null;
  const result = new Date(source.getTime());
  result.setUTCFullYear(result.getUTCFullYear() + years);
  return result;
}

function toDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function isPaidOrder(order) {
  if (!order) return false;
  return Boolean(
    order.date_paiement ||
    order.date_conservation_fin ||
    order.paidAt ||
    PAID_ORDER_STATUSES.includes(order.status)
  );
}

function orderPaidDate(order) {
  if (!order) return null;
  const dates = [toDate(order.date_paiement), toDate(order.paidAt)].filter(Boolean);
  if (!dates.length) return null;
  return new Date(Math.max(...dates.map((date) => date.getTime())));
}

function subscriptionEndDate(subscription) {
  if (!subscription) return null;
  return toDate(subscription.expiresAt)
    || toDate(subscription.withdrawnAt)
    || toDate(subscription.updatedAt)
    || null;
}

function isPaidSubscription(subscription, paymentsCount = 0) {
  if (!subscription) return false;
  return Boolean(
    subscription.date_paiement ||
    subscription.date_conservation_fin ||
    paymentsCount > 0 ||
    ['active', 'trialing', 'past_due', 'unpaid'].includes(subscription.status)
  );
}

function subscriptionIsActiveOrCancelling(subscription, now = new Date()) {
  if (!subscription) return false;
  if (ACTIVE_SUBSCRIPTION_STATUSES.includes(subscription.status)) return true;
  const expiresAt = toDate(subscription.expiresAt);
  if (subscription.cancelAtPeriodEnd && (!expiresAt || expiresAt > now)) return true;
  if (subscription.status === 'canceled' && expiresAt && expiresAt > now) return true;
  return false;
}

function orderTotalPaid(order) {
  const raw = order?.paidAmount !== null && order?.paidAmount !== undefined
    ? order.paidAmount
    : order?.total;
  const value = Number(raw);
  return Number.isFinite(value) ? value.toFixed(2) : '0.00';
}

function subscriptionTotalPaid(payments = []) {
  const total = payments.reduce((sum, payment) => sum + (Number(payment.amount) || 0), 0);
  return total.toFixed(2);
}

function subscriptionFirstPaymentDate(subscription, payments = []) {
  const dates = payments
    .map((payment) => toDate(payment.paidAt))
    .filter(Boolean)
    .map((date) => date.getTime());
  if (dates.length) return new Date(Math.min(...dates));
  return toDate(subscription.date_paiement)
    || toDate(subscription.startedAt)
    || toDate(subscription.createdAt)
    || new Date();
}

function clientSnapshot(order, user) {
  const name = [user?.firstName, user?.lastName].filter(Boolean).join(' ').trim()
    || order?.shippingAddress?.name
    || order?.customerEmail
    || 'Client';
  return {
    client_id: user?.id || order?.userId || null,
    client_nom: name,
    client_email: order?.customerEmail || user?.email || null,
    adresse_facturation: order?.shippingAddress || user?.shippingAddress || null
  };
}

function productSnapshotForOrder(items = []) {
  return items.map((item) => ({
    titre: item.titleSnapshot || null,
    format: item.formatSnapshot || null,
    langue: item.language || null,
    quantite: Number(item.quantity) || 1,
    retournable: item.isReturnable ?? null,
    delai_retour_jours: item.returnWindowDays ?? null,
    delai_retractation_jours: item.legalWithdrawalDays ?? null
  }));
}

function productSnapshotForSubscription(plan) {
  if (!plan) return null;
  return {
    nom: plan.name,
    slug: plan.slug,
    intervalle: plan.interval,
    fonctionnalites: plan.features || [],
    traductions: plan.translations || {},
    famille: Boolean(plan.isFamily)
  };
}

function sanitizeOrderSnapshot(order, items, events, user) {
  return {
    commande: {
      id: order.id,
      orderNumber: order.orderNumber,
      status: order.status,
      fulfillmentStatus: order.fulfillmentStatus,
      trackingNumber: order.trackingNumber,
      shippedAt: order.shippedAt,
      deliveredAt: order.deliveredAt,
      returnStatus: order.returnStatus,
      currency: order.currency,
      customerEmail: order.customerEmail,
      digitalConsentAt: order.digitalConsentAt,
      consentIp: order.consentIp,
      termsVersion: order.termsVersion,
      paidAt: order.paidAt,
      date_paiement: order.date_paiement,
      date_conservation_fin: order.date_conservation_fin,
      canceledAt: order.canceledAt,
      expiresAt: order.expiresAt,
      paymentProvider: order.paymentProvider,
      stripeCheckoutSessionId: order.stripeCheckoutSessionId,
      stripePaymentIntentId: order.stripePaymentIntentId,
      paypalOrderId: order.paypalOrderId,
      paypalCaptureId: order.paypalCaptureId,
      paypalRefundId: order.paypalRefundId,
      refundedAmount: order.refundedAmount,
      createdAt: order.createdAt,
      updatedAt: order.updatedAt
    },
    articles: items.map((item) => ({
      id: item.id,
      bookId: item.bookId,
      titleSnapshot: item.titleSnapshot,
      quantity: item.quantity,
      formatSnapshot: item.formatSnapshot,
      language: item.language,
      isReturnable: item.isReturnable,
      returnWindowDays: item.returnWindowDays,
      legalWithdrawalDays: item.legalWithdrawalDays
    })),
    historique: events.map((event) => ({
      id: event.id,
      type: event.type,
      fromStatus: event.fromStatus,
      toStatus: event.toStatus,
      message: event.message,
      metadata: event.metadata,
      createdAt: event.createdAt
    })),
    client: user ? {
      id: user.id,
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      shippingAddress: user.shippingAddress || null
    } : null
  };
}

function resiliationSnapshot(subscription) {
  return {
    id: subscription.id,
    status: subscription.status,
    cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
    startedAt: subscription.startedAt,
    expiresAt: subscription.expiresAt,
    gracePeriodEndsAt: subscription.gracePeriodEndsAt,
    stripeSubscriptionId: subscription.stripeSubscriptionId
  };
}

function sanitizeSubscriptionSnapshot(subscription, plan, payments, user) {
  return {
    abonnement: {
      id: subscription.id,
      userId: subscription.userId,
      planId: subscription.planId,
      status: subscription.status,
      startedAt: subscription.startedAt,
      expiresAt: subscription.expiresAt,
      gracePeriodEndsAt: subscription.gracePeriodEndsAt,
      cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
      stripeSubscriptionId: subscription.stripeSubscriptionId,
      stripeCheckoutSessionId: subscription.stripeCheckoutSessionId,
      date_paiement: subscription.date_paiement,
      date_conservation_fin: subscription.date_conservation_fin,
      createdAt: subscription.createdAt,
      updatedAt: subscription.updatedAt
    },
    plan: productSnapshotForSubscription(plan),
    paiements: payments.map((payment) => ({
      id: payment.id,
      stripeInvoiceId: payment.stripeInvoiceId,
      stripePaymentIntentId: payment.stripePaymentIntentId,
      currency: payment.currency,
      paidAt: payment.paidAt,
      createdAt: payment.createdAt
    })),
    client: user ? {
      id: user.id,
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      shippingAddress: user.shippingAddress || null
    } : null
  };
}

function sanitizeReturnSnapshot(returnRequest, items, refunds, events) {
  return {
    demande: {
      id: returnRequest.id,
      rmaNumber: returnRequest.rmaNumber,
      orderId: returnRequest.orderId,
      userId: returnRequest.userId,
      reason: returnRequest.reason,
      reasonDetails: returnRequest.reasonDetails,
      isSellerFault: returnRequest.isSellerFault,
      status: returnRequest.status,
      requestedAt: returnRequest.requestedAt,
      windowStartAt: returnRequest.windowStartAt,
      windowEndAt: returnRequest.windowEndAt,
      approvedAt: returnRequest.approvedAt,
      rejectedAt: returnRequest.rejectedAt,
      rejectionReason: returnRequest.rejectionReason,
      shipBackDeadline: returnRequest.shipBackDeadline,
      trackingNumber: returnRequest.trackingNumber,
      carrier: returnRequest.carrier,
      shippedBackAt: returnRequest.shippedBackAt,
      receivedAt: returnRequest.receivedAt,
      inspectedAt: returnRequest.inspectedAt,
      inspectionResult: returnRequest.inspectionResult,
      inspectionNotes: returnRequest.inspectionNotes,
      photos: returnRequest.photos || [],
      refundAmount: returnRequest.refundAmount,
      currency: returnRequest.currency,
      refundedAt: returnRequest.refundedAt,
      closedAt: returnRequest.closedAt,
      cancelledAt: returnRequest.cancelledAt,
      expiredAt: returnRequest.expiredAt,
      internalNotes: returnRequest.internalNotes,
      createdByAdminId: returnRequest.createdByAdminId,
      createdAt: returnRequest.createdAt,
      updatedAt: returnRequest.updatedAt
    },
    articles: items.map((item) => ({
      id: item.id,
      sourceType: item.sourceType,
      orderItemId: item.orderItemId,
      titleSnapshot: item.titleSnapshot,
      quantity: item.quantity,
      itemPricePaid: item.itemPricePaid,
      deliveryFeeDeduction: item.deliveryFeeDeduction,
      refundAmount: item.refundAmount,
      calculationBreakdown: item.calculationBreakdown
    })),
    remboursements: refunds.map((refund) => ({
      id: refund.id,
      amount: refund.amount,
      currency: refund.currency,
      paymentIntentId: refund.paymentIntentId,
      stripeRefundId: refund.stripeRefundId,
      idempotencyKey: refund.idempotencyKey,
      status: refund.status,
      issuedAt: refund.issuedAt,
      failureReason: refund.failureReason,
      createdAt: refund.createdAt
    })),
    evenements: events.map((event) => ({
      id: event.id,
      actorType: event.actorType,
      actorId: event.actorId,
      eventType: event.eventType,
      note: event.note,
      metadata: event.metadata,
      createdAt: event.createdAt
    }))
  };
}

function buildSubscriptionInvoiceSnapshot({ subscription, plan, payment, numeroCommande, client }) {
  const amount = Number(payment.amount || 0).toFixed(2);
  const currency = String(payment.currency || plan?.currency || 'EUR').toUpperCase();
  const planName = plan?.name || 'Abonnement';
  return {
    order: {
      id: subscription.id,
      orderNumber: numeroCommande,
      paidAt: payment.paidAt ? new Date(payment.paidAt).toISOString() : null,
      paymentProvider: 'stripe',
      shippingAddress: null
    },
    buyer: {
      name: client.client_nom || 'Client',
      email: client.client_email || '',
      address: ['Aucune expédition postale (produit numérique).']
    },
    seller: {
      name: process.env.EMAIL_LEGAL_NAME || 'Islamic Stories',
      address: process.env.EMAIL_POSTAL_ADDRESS || '',
      email: process.env.SUPPORT_EMAIL || process.env.EMAIL_REPLY_TO || ''
    },
    items: [{
      title: `${planName} (${plan?.interval || 'abonnement'})`,
      quantity: 1,
      unitPrice: amount,
      lineTotal: amount,
      format: 'abonnement',
      language: null
    }],
    totals: {
      subtotal: amount,
      discount: '0.00',
      shipping: '0.00',
      total: amount,
      currency
    }
  };
}

async function linkedSubscriptionIdsForOrder(order, transaction) {
  const linkedIds = new Set();
  if (order.subscriptionId) linkedIds.add(order.subscriptionId);
  const redemptions = await PromoCodeRedemption.findAll({
    where: { orderId: order.id, subscriptionId: { [Op.ne]: null } },
    attributes: ['subscriptionId'],
    transaction
  });
  for (const redemption of redemptions) linkedIds.add(redemption.subscriptionId);
  return [...linkedIds];
}

async function orderHasActiveSubscription(order, transaction, now = new Date()) {
  // Seules les commandes réellement liées à un abonnement attendent : une
  // commande de livre d'un lecteur abonné n'est pas liée à son abonnement.
  const linkedIds = await linkedSubscriptionIdsForOrder(order, transaction);
  if (!linkedIds.length) return false;
  const linkedSubscriptions = await Subscription.findAll({
    where: { id: { [Op.in]: linkedIds } },
    transaction
  });
  return linkedSubscriptions.some((subscription) => subscriptionIsActiveOrCancelling(subscription, now));
}

async function logAudit({ action, idCommande = null, idAdmin = null, ip = null, detail = null, transaction } = {}) {
  return AiStoriesAuditLog.create({
    action,
    id_commande: idCommande === null || idCommande === undefined ? null : String(idCommande).slice(0, 255),
    id_admin: idAdmin === null || idAdmin === undefined ? null : Number(idAdmin),
    date: new Date(),
    adresse_ip: ip || null,
    detail: detail || null
  }, { transaction });
}

async function archiveOrder(order, { transaction, now = new Date(), archivePar = ARCHIVE_ACTOR } = {}) {
  const [items, events, invoice, returnRequests, user] = await Promise.all([
    StoreOrderItem.findAll({ where: { orderId: order.id }, order: [['id', 'ASC']], transaction }),
    StoreOrderEvent.findAll({ where: { orderId: order.id }, order: [['createdAt', 'ASC'], ['id', 'ASC']], transaction }),
    OrderInvoice.findOne({ where: { orderId: order.id }, transaction }),
    ReturnRequest.findAll({ where: { orderId: order.id }, order: [['id', 'ASC']], transaction }),
    order.userId ? User.findByPk(order.userId, { transaction }) : null
  ]);

  const datePaiement = toDate(order.date_paiement) || toDate(order.paidAt) || toDate(order.updatedAt) || toDate(order.createdAt) || now;
  const computedConservationFin = addYears(datePaiement, CONSERVATION_YEARS);
  const existingConservationFin = toDate(order.date_conservation_fin);
  const dateConservationFin = existingConservationFin && existingConservationFin > computedConservationFin
    ? existingConservationFin
    : computedConservationFin;
  const dateSuppressionAutorisee = dateConservationFin;
  const prixTotal = orderTotalPaid(order);
  const numeroCommande = order.orderNumber || `CMD-${String(order.id).padStart(6, '0')}`;
  const client = clientSnapshot(order, user);
  const historique = events.map((event) => ({
    type: event.type,
    fromStatus: event.fromStatus,
    toStatus: event.toStatus,
    message: event.message,
    createdAt: event.createdAt
  }));

  const commandeArchive = await AiStoriesCommandeArchive.create({
    id_commande_source: order.id,
    type_commande: 'achat',
    numero_commande: numeroCommande,
    statut: order.status,
    historique_statuts: historique,
    client_id: client.client_id,
    client_nom: client.client_nom,
    client_email: client.client_email,
    adresse_facturation: client.adresse_facturation,
    plan_ou_produit: productSnapshotForOrder(items),
    prix_total: prixTotal,
    devise: String(order.currency || 'EUR').toUpperCase(),
    mode_paiement: order.paymentProvider || 'stripe',
    reference_transaction: order.stripePaymentIntentId || order.paypalCaptureId || order.stripeCheckoutSessionId || order.paypalOrderId || null,
    numero_facture: invoice?.number || null,
    date_paiement: datePaiement,
    date_conservation_fin: dateConservationFin,
    date_archivage: now,
    date_suppression_autorisee: dateSuppressionAutorisee,
    archive_par: archivePar,
    snapshot: sanitizeOrderSnapshot(order, items, events, user),
    created_at_source: order.createdAt || null,
    updated_at_source: order.updatedAt || null
  }, { transaction });

  await AiStoriesPaiementArchive.create({
    id_commande_archive: commandeArchive.id,
    id_paiement_source: order.id,
    type_commande: 'achat',
    numero_commande: numeroCommande,
    montant: prixTotal,
    devise: String(order.currency || 'EUR').toUpperCase(),
    mode_paiement: order.paymentProvider || 'stripe',
    reference_transaction: order.stripePaymentIntentId || order.paypalCaptureId || order.stripeCheckoutSessionId || order.paypalOrderId || null,
    reference_facture: invoice?.number || null,
    date_paiement: datePaiement,
    statut: order.status,
    details: {
      provider: order.paymentProvider || 'stripe',
      checkoutSessionId: order.stripeCheckoutSessionId || null,
      paymentIntentId: order.stripePaymentIntentId || null,
      paypalOrderId: order.paypalOrderId || null,
      paypalCaptureId: order.paypalCaptureId || null,
      paypalRefundId: order.paypalRefundId || null
    },
    date_archivage: now,
    date_suppression_autorisee: dateSuppressionAutorisee,
    archive_par: archivePar
  }, { transaction });

  let factureCount = 0;
  if (invoice) {
    await AiStoriesFactureArchive.create({
      id_commande_archive: commandeArchive.id,
      id_facture_source: invoice.id,
      numero_commande: numeroCommande,
      numero_facture: invoice.number || null,
      date_facture: invoice.issuedAt || invoice.createdAt || now,
      prix_total: prixTotal,
      devise: String(invoice.currency || order.currency || 'EUR').toUpperCase(),
      snapshot: invoice.snapshot || {},
      date_archivage: now,
      date_suppression_autorisee: dateSuppressionAutorisee,
      archive_par: archivePar
    }, { transaction });
    factureCount = 1;
  }

  let consentementCount = 0;
  if (order.digitalConsentAt || order.termsVersion || order.consentIp) {
    await AiStoriesConsentementArchive.create({
      id_commande_archive: commandeArchive.id,
      id_commande_source: order.id,
      numero_commande: numeroCommande,
      type_consentement: 'contenu_numerique',
      consenti: Boolean(order.digitalConsentAt),
      date_consentement: order.digitalConsentAt || null,
      version_cgv: order.termsVersion || null,
      adresse_ip: order.consentIp || null,
      preuve: {
        digitalConsentAt: order.digitalConsentAt || null,
        termsVersion: order.termsVersion || null,
        consentIp: order.consentIp || null,
        customerEmail: order.customerEmail || null
      },
      date_archivage: now,
      date_suppression_autorisee: dateSuppressionAutorisee,
      archive_par: archivePar
    }, { transaction });
    consentementCount = 1;
  }

  let retractationCount = 0;
  for (const returnRequest of returnRequests) {
    const [returnItems, refunds, returnEvents] = await Promise.all([
      ReturnItem.findAll({ where: { returnRequestId: returnRequest.id }, order: [['id', 'ASC']], transaction }),
      ReturnRefund.findAll({ where: { returnRequestId: returnRequest.id }, order: [['id', 'ASC']], transaction }),
      ReturnEvent.findAll({ where: { returnRequestId: returnRequest.id }, order: [['createdAt', 'ASC'], ['id', 'ASC']], transaction })
    ]);
    await AiStoriesRetractationArchive.create({
      id_commande_archive: commandeArchive.id,
      id_demande_source: returnRequest.id,
      id_commande_source: order.id,
      numero_commande: numeroCommande,
      numero_rma: returnRequest.rmaNumber || null,
      statut: returnRequest.status || null,
      motif: returnRequest.reason || null,
      details_motif: returnRequest.reasonDetails || null,
      date_demande: returnRequest.requestedAt || returnRequest.createdAt || null,
      date_decision: returnRequest.approvedAt || returnRequest.rejectedAt || null,
      date_remboursement: returnRequest.refundedAt || null,
      snapshot: sanitizeReturnSnapshot(returnRequest, returnItems, refunds, returnEvents),
      date_archivage: now,
      date_suppression_autorisee: dateSuppressionAutorisee,
      archive_par: archivePar
    }, { transaction });
    retractationCount += 1;
  }

  let resiliationCount = 0;
  const linkedSubscriptionIds = await linkedSubscriptionIdsForOrder(order, transaction);
  if (linkedSubscriptionIds.length) {
    const linkedSubscriptions = await Subscription.findAll({
      where: { id: { [Op.in]: linkedSubscriptionIds } },
      transaction
    });
    for (const subscription of linkedSubscriptions) {
      if (subscriptionIsActiveOrCancelling(subscription, now)) continue;
      await AiStoriesResiliationArchive.create({
        id_commande_archive: commandeArchive.id,
        id_abonnement_source: subscription.id,
        numero_commande: numeroCommande,
        statut: subscription.status,
        resilie: Boolean(subscription.cancelAtPeriodEnd || ENDED_SUBSCRIPTION_STATUSES.includes(subscription.status)),
        date_resiliation: subscription.updatedAt || subscription.expiresAt || null,
        date_fin_acces: subscription.expiresAt || null,
        motif: subscription.cancelAtPeriodEnd ? 'cancel_at_period_end' : subscription.status,
        snapshot: resiliationSnapshot(subscription),
        date_archivage: now,
        date_suppression_autorisee: dateSuppressionAutorisee,
        archive_par: archivePar
      }, { transaction });
      resiliationCount += 1;
    }
  }

  return {
    commandeArchive,
    expectedCounts: {
      paiements: 1,
      factures: factureCount,
      consentements: consentementCount,
      retractations: retractationCount,
      resiliations: resiliationCount
    },
    sourceTotal: prixTotal
  };
}

async function archiveSubscription(subscription, { transaction, now = new Date(), archivePar = ARCHIVE_ACTOR } = {}) {
  const [plan, payments, user] = await Promise.all([
    subscription.planId ? Plan.findByPk(subscription.planId, { transaction }) : null,
    SubscriptionPayment.findAll({ where: { subscriptionId: subscription.id }, order: [['paidAt', 'ASC'], ['id', 'ASC']], transaction }),
    subscription.userId ? User.findByPk(subscription.userId, { transaction }) : null
  ]);
  if (!payments.length && !subscription.date_paiement) return null;

  const datePaiement = subscriptionFirstPaymentDate(subscription, payments);
  const paymentDates = payments
    .map((payment) => toDate(payment.paidAt))
    .filter(Boolean)
    .map((date) => date.getTime());
  const lastPaymentDate = paymentDates.length ? new Date(Math.max(...paymentDates)) : datePaiement;
  const computedConservationFin = addYears(lastPaymentDate, CONSERVATION_YEARS);
  const existingConservationFin = toDate(subscription.date_conservation_fin);
  const dateConservationFin = existingConservationFin && existingConservationFin > computedConservationFin
    ? existingConservationFin
    : computedConservationFin;
  const dateSuppressionAutorisee = dateConservationFin;
  const prixTotal = subscriptionTotalPaid(payments);
  const numeroCommande = `SUB-${String(subscription.id).padStart(6, '0')}`;
  const client = clientSnapshot({ userId: subscription.userId, shippingAddress: null, customerEmail: user?.email || null }, user);
  const planSnapshot = productSnapshotForSubscription(plan);
  const devise = String(plan?.currency || payments[0]?.currency || 'EUR').toUpperCase();

  const commandeArchive = await AiStoriesCommandeArchive.create({
    id_commande_source: subscription.id,
    type_commande: 'abonnement',
    numero_commande: numeroCommande,
    statut: subscription.status,
    historique_statuts: [{
      statut: subscription.status,
      cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
      date: subscription.updatedAt || subscription.expiresAt || now
    }],
    client_id: client.client_id,
    client_nom: client.client_nom,
    client_email: client.client_email,
    adresse_facturation: client.adresse_facturation,
    plan_ou_produit: planSnapshot,
    prix_total: prixTotal,
    devise,
    mode_paiement: payments.length ? 'stripe' : 'gratuit',
    reference_transaction: subscription.stripeSubscriptionId || subscription.stripeCheckoutSessionId || null,
    numero_facture: payments.length ? payments[payments.length - 1].stripeInvoiceId : null,
    date_paiement: datePaiement,
    date_conservation_fin: dateConservationFin,
    date_archivage: now,
    date_suppression_autorisee: dateSuppressionAutorisee,
    archive_par: archivePar,
    snapshot: sanitizeSubscriptionSnapshot(subscription, plan, payments, user),
    created_at_source: subscription.createdAt || null,
    updated_at_source: subscription.updatedAt || null
  }, { transaction });

  for (const payment of payments) {
    const paymentDate = toDate(payment.paidAt) || datePaiement;
    const paymentDeletionDate = addYears(paymentDate, CONSERVATION_YEARS);
    await AiStoriesPaiementArchive.create({
      id_commande_archive: commandeArchive.id,
      id_paiement_source: payment.id,
      type_commande: 'abonnement',
      numero_commande: numeroCommande,
      montant: Number(payment.amount || 0).toFixed(2),
      devise: String(payment.currency || devise).toUpperCase(),
      mode_paiement: 'stripe',
      reference_transaction: payment.stripePaymentIntentId || null,
      reference_facture: payment.stripeInvoiceId || null,
      date_paiement: paymentDate,
      statut: 'paid',
      details: {
        stripeInvoiceId: payment.stripeInvoiceId || null,
        stripePaymentIntentId: payment.stripePaymentIntentId || null
      },
      date_archivage: now,
      date_suppression_autorisee: paymentDeletionDate,
      archive_par: archivePar
    }, { transaction });

    await AiStoriesFactureArchive.create({
      id_commande_archive: commandeArchive.id,
      id_facture_source: payment.id,
      numero_commande: numeroCommande,
      numero_facture: payment.stripeInvoiceId || null,
      date_facture: paymentDate,
      prix_total: Number(payment.amount || 0).toFixed(2),
      devise: String(payment.currency || devise).toUpperCase(),
      snapshot: buildSubscriptionInvoiceSnapshot({ subscription, plan, payment, numeroCommande, client }),
      date_archivage: now,
      date_suppression_autorisee: paymentDeletionDate,
      archive_par: archivePar
    }, { transaction });
  }

  await AiStoriesResiliationArchive.create({
    id_commande_archive: commandeArchive.id,
    id_abonnement_source: subscription.id,
    numero_commande: numeroCommande,
    statut: subscription.status,
    resilie: Boolean(subscription.cancelAtPeriodEnd || ENDED_SUBSCRIPTION_STATUSES.includes(subscription.status)),
    date_resiliation: subscription.updatedAt || subscription.expiresAt || null,
    date_fin_acces: subscription.expiresAt || null,
    motif: subscription.cancelAtPeriodEnd ? 'cancel_at_period_end' : subscription.status,
    snapshot: resiliationSnapshot(subscription),
    date_archivage: now,
    date_suppression_autorisee: dateSuppressionAutorisee,
    archive_par: archivePar
  }, { transaction });

  return {
    commandeArchive,
    expectedCounts: {
      paiements: payments.length,
      factures: payments.length,
      consentements: 0,
      retractations: 0,
      resiliations: 1
    },
    sourceTotal: prixTotal
  };
}

async function verifyArchiveCopy(commandeArchive, expectedCounts, sourceTotal, transaction) {
  const counts = {
    paiements: await AiStoriesPaiementArchive.count({ where: { id_commande_archive: commandeArchive.id }, transaction }),
    factures: await AiStoriesFactureArchive.count({ where: { id_commande_archive: commandeArchive.id }, transaction }),
    consentements: await AiStoriesConsentementArchive.count({ where: { id_commande_archive: commandeArchive.id }, transaction }),
    retractations: await AiStoriesRetractationArchive.count({ where: { id_commande_archive: commandeArchive.id }, transaction }),
    resiliations: await AiStoriesResiliationArchive.count({ where: { id_commande_archive: commandeArchive.id }, transaction })
  };
  const mismatches = Object.entries(expectedCounts)
    .filter(([key, expected]) => Number(counts[key]) !== Number(expected))
    .map(([key, expected]) => ({ table: key, expected, actual: counts[key] }));
  if (mismatches.length) {
    const error = new Error(`Copie d'archive incomplète pour la commande ${commandeArchive.numero_commande}.`);
    error.code = 'ARCHIVE_VERIFICATION_FAILED';
    error.details = { mismatches };
    throw error;
  }
  const archivedTotal = Number(commandeArchive.prix_total).toFixed(2);
  const expectedTotal = Number(sourceTotal).toFixed(2);
  if (archivedTotal !== expectedTotal) {
    const error = new Error(`Prix total différent entre la commande et l'archive (${expectedTotal} ≠ ${archivedTotal}).`);
    error.code = 'ARCHIVE_PRICE_MISMATCH';
    error.details = { expectedTotal, archivedTotal };
    throw error;
  }
  return { counts, prixTotal: archivedTotal };
}

async function withSessionFlag(transaction, flag, callback) {
  await sequelize.query(`SET @${flag} = 1`, { transaction });
  try {
    return await callback();
  } finally {
    await sequelize.query(`SET @${flag} = NULL`, { transaction });
  }
}

async function deleteArchiveCommandeRows(commandeArchiveId, transaction) {
  return withSessionFlag(transaction, 'aistories_archive_delete', async () => {
    return AiStoriesCommandeArchive.destroy({
      where: { id: commandeArchiveId },
      transaction,
      aistoriesArchiveDelete: true
    });
  });
}

async function deleteSourceOrder(orderId, transaction) {
  return withSessionFlag(transaction, 'aistories_archive_move', async () => {
    await StoreOrder.destroy({
      where: { id: orderId },
      transaction,
      aistoriesArchiveMove: true
    });
  });
}

async function deleteSourceSubscription(subscriptionId, transaction) {
  return withSessionFlag(transaction, 'aistories_archive_move', async () => {
    await Subscription.destroy({
      where: { id: subscriptionId },
      transaction,
      aistoriesArchiveMove: true
    });
  });
}

function backupStatusFile() {
  return String(process.env.BACKUP_STATUS_FILE || '').trim()
    || path.join(os.homedir(), 'ai-stories-secrets', 'backup-status.json');
}

function runBackupForArchive() {
  const startedAt = Date.now();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'backup-all.cjs')], {
      cwd: ROOT,
      env: process.env
    });
    child.stderr.on('data', () => {});
    child.on('error', (error) => resolve({ ok: false, code: 'backup_process_error', error: error.code || 'backup_process_error' }));
    child.on('close', (code) => {
      if (code !== 0) {
        resolve({ ok: false, code: 'backup_exit_nonzero', error: `sauvegarde terminée avec le code ${code}` });
        return;
      }
      try {
        const record = JSON.parse(fs.readFileSync(backupStatusFile(), 'utf8'));
        if (!record.ok) {
          resolve({ ok: false, code: 'backup_failed', error: 'sauvegarde en échec', status: record });
          return;
        }
        const at = new Date(record.at).getTime();
        if (!Number.isFinite(at) || at < startedAt - 2000) {
          resolve({ ok: false, code: 'backup_stale', error: 'statut de sauvegarde périmé', status: record });
          return;
        }
        if (record.archiveCountsMatch !== true) {
          resolve({
            ok: false,
            code: record.archiveCountsMatch === false ? 'backup_counts_mismatch' : 'backup_counts_missing',
            error: record.archiveCountsMatch === false
              ? 'le nombre de lignes des archives diffère entre la base et la sauvegarde'
              : 'vérification des compteurs des archives absente',
            status: record
          });
          return;
        }
        if (!record.archiveCounts || typeof record.archiveCounts !== 'object') {
          resolve({ ok: false, code: 'backup_counts_missing', error: 'compteurs des archives absents du statut de sauvegarde', status: record });
          return;
        }
        resolve({ ok: true, status: record, counts: record.archiveCounts });
      } catch {
        resolve({ ok: false, code: 'backup_status_unreadable', error: 'statut de sauvegarde illisible' });
      }
    });
  });
}

async function archiveTableCounts(transaction) {
  const counts = {};
  for (const table of ARCHIVE_TABLES) {
    try {
      const [rows] = await sequelize.query(`SELECT COUNT(*) AS count FROM \`${table}\``, { transaction });
      counts[table] = Number(rows?.[0]?.count ?? 0);
    } catch {
      counts[table] = null;
    }
  }
  return counts;
}

async function verifyBackupCounts(backupResult, transaction) {
  if (!backupResult?.counts || typeof backupResult.counts !== 'object') {
    const error = new Error('Compteurs des archives absents du résultat de sauvegarde.');
    error.code = 'ARCHIVE_BACKUP_COUNTS_MISSING';
    throw error;
  }
  const dbCounts = await archiveTableCounts(transaction);
  const mismatches = [];
  for (const table of ARCHIVE_TABLES) {
    if (!Object.prototype.hasOwnProperty.call(backupResult.counts, table)) {
      mismatches.push({ table, database: dbCounts[table], backup: null });
      continue;
    }
    const backupCount = backupResult.counts[table];
    const normalized = backupCount && typeof backupCount === 'object'
      ? Number(backupCount.dump ?? 0)
      : Number(backupCount ?? 0);
    const markedMismatch = backupCount && typeof backupCount === 'object' && backupCount.match === false;
    if (dbCounts[table] === null || markedMismatch || Number(dbCounts[table]) !== normalized) {
      mismatches.push({ table, database: dbCounts[table], backup: normalized });
    }
  }
  if (mismatches.length) {
    const error = new Error('Le nombre de lignes des archives diffère entre la base et la sauvegarde.');
    error.code = 'ARCHIVE_BACKUP_COUNT_MISMATCH';
    error.details = { mismatches };
    throw error;
  }
  return { skipped: false, counts: dbCounts };
}

async function rollbackArchiveCopy(commandeArchiveId, orderNumber, { idAdmin = null, ip = null, reason = 'backup_failed' } = {}) {
  await sequelize.transaction(async (transaction) => {
    await deleteArchiveCommandeRows(commandeArchiveId, transaction);
  });
  await logAudit({
    action: 'ARCHIVE_BACKUP',
    idCommande: orderNumber,
    idAdmin,
    ip,
    detail: { ok: false, raison: reason }
  });
}

function queryConnection(connection, sql, values) {
  return new Promise((resolve, reject) => {
    connection.query(sql, values, (error, results) => {
      if (error) reject(error);
      else resolve(results);
    });
  });
}

/**
 * Verrou MySQL consultatif par commande/abonnement : le job planifié et un
 * lancement manuel ne traitent jamais deux fois la même source en parallèle.
 */
async function withAdvisoryLock(lockName, callback) {
  const connection = await sequelize.connectionManager.getConnection();
  try {
    const rows = await queryConnection(connection, 'SELECT GET_LOCK(?, 30) AS acquired', [lockName]);
    if (Number(rows?.[0]?.acquired) !== 1) return { acquired: false };
    const value = await callback();
    return { acquired: true, value };
  } finally {
    await queryConnection(connection, 'SELECT RELEASE_LOCK(?)', [lockName]).catch(() => {});
    await Promise.resolve(sequelize.connectionManager.releaseConnection(connection)).catch(() => {});
  }
}

async function finalizeArchive({
  commandeArchive,
  sourceType,
  sourceId,
  numeroCommande,
  createdNow,
  backupRunner,
  backupTarget,
  skipBackup,
  idAdmin,
  ip,
  deleteSource
}) {
  if (!skipBackup) {
    let backup;
    try {
      backup = await backupRunner({ commandeArchive, ...backupTarget });
    } catch {
      backup = { ok: false, code: 'backup_runner_error', error: 'backup_runner_error' };
    }
    if (!backup?.ok) {
      const reason = backup?.code || 'backup_failed';
      await rollbackArchiveCopy(commandeArchive.id, numeroCommande, {
        idAdmin,
        ip,
        reason
      });
      return { archived: false, reason: 'backup_failed', error: reason, numeroCommande };
    }
    try {
      await verifyBackupCounts(backup, undefined);
    } catch (error) {
      await rollbackArchiveCopy(commandeArchive.id, numeroCommande, {
        idAdmin,
        ip,
        reason: error.code || 'backup_count_mismatch'
      });
      return { archived: false, reason: 'backup_count_mismatch', error, numeroCommande };
    }
    await logAudit({
      action: 'ARCHIVE_BACKUP',
      idCommande: numeroCommande,
      idAdmin,
      ip,
      detail: {
        ok: true,
        local: true,
        remote: backup.status?.remote || null,
        archiveCountsMatch: backup.status?.archiveCountsMatch ?? null
      }
    });
  }

  try {
    await sequelize.transaction(async (transaction) => {
      await deleteSource(sourceId, transaction);
      await logAudit({
        action: 'ARCHIVE',
        idCommande: numeroCommande,
        idAdmin,
        ip,
        detail: {
          archiveId: commandeArchive.id,
          type: sourceType,
          createdNow,
          backupOk: skipBackup ? null : true
        },
        transaction
      });
    });
  } catch (error) {
    await logAudit({
      action: 'ARCHIVE_DELETE_SOURCE_FAILED',
      idCommande: numeroCommande,
      idAdmin,
      ip,
      detail: { raison: error.code || 'source_delete_failed' }
    });
    return { archived: false, reason: 'source_delete_failed', error, numeroCommande, archiveId: commandeArchive.id };
  }

  return { archived: true, archiveId: commandeArchive.id, numeroCommande };
}

async function archiveOrderByIdLocked(orderId, options = {}) {
  const {
    now = new Date(),
    backupRunner = runBackupForArchive,
    verifyCopy = verifyArchiveCopy,
    archivePar = ARCHIVE_ACTOR,
    skipBackup = false,
    idAdmin = null,
    ip = null
  } = options;

  const order = await StoreOrder.findByPk(orderId);
  if (!order) return { archived: false, reason: 'not_found' };
  const numeroCommande = order.orderNumber || `CMD-${String(order.id).padStart(6, '0')}`;
  if (!isPaidOrder(order)) return { archived: false, reason: 'not_paid', numeroCommande };
  const cutoff = addYears(now, -ARCHIVE_AFTER_YEARS);
  const paidDate = orderPaidDate(order);
  if (!paidDate || paidDate > cutoff) return { archived: false, reason: 'too_recent', numeroCommande };

  const activeSubscription = await orderHasActiveSubscription(order, undefined, now);
  if (activeSubscription) {
    return { archived: false, reason: 'active_subscription', numeroCommande };
  }

  let commandeArchive = null;
  let createdNow = false;
  let blockedReason = null;

  try {
    await sequelize.transaction(async (transaction) => {
      // Verrou sur la commande source : deux jobs concurrents ne peuvent pas
      // archiver deux fois la même commande.
      const lockedOrder = await StoreOrder.findByPk(order.id, {
        transaction,
        lock: transaction.LOCK.UPDATE
      });
      if (!lockedOrder) return;
      // Recontrôle sous verrou : le paiement ou l'abonnement lié a pu changer
      // entre la première lecture et la transaction.
      if (!isPaidOrder(lockedOrder)) {
        blockedReason = 'not_paid';
        return;
      }
      const lockedPaidDate = orderPaidDate(lockedOrder);
      if (!lockedPaidDate || lockedPaidDate > cutoff) {
        blockedReason = 'too_recent';
        return;
      }
      if (await orderHasActiveSubscription(lockedOrder, transaction, now)) {
        blockedReason = 'active_subscription';
        return;
      }
      const existing = await AiStoriesCommandeArchive.findOne({
        where: { type_commande: 'achat', id_commande_source: order.id },
        transaction
      });
      if (existing) {
        commandeArchive = existing;
        return;
      }
      const result = await archiveOrder(lockedOrder, { transaction, now, archivePar });
      await verifyCopy(result.commandeArchive, result.expectedCounts, result.sourceTotal, transaction);
      commandeArchive = result.commandeArchive;
      createdNow = true;
    });
  } catch (error) {
    await logAudit({
      action: 'ARCHIVE_FAILED',
      idCommande: numeroCommande,
      idAdmin,
      ip,
      detail: { raison: error.code || 'copy_failed' }
    });
    return { archived: false, reason: 'copy_failed', error, numeroCommande };
  }
  if (blockedReason) return { archived: false, reason: blockedReason, numeroCommande };
  if (!commandeArchive) return { archived: false, reason: 'not_found', numeroCommande };

  return finalizeArchive({
    commandeArchive,
    sourceType: 'achat',
    sourceId: order.id,
    numeroCommande,
    createdNow,
    backupRunner,
    backupTarget: { order },
    skipBackup,
    idAdmin,
    ip,
    deleteSource: deleteSourceOrder
  });
}

async function archiveOrderById(orderId, options = {}) {
  const lock = await withAdvisoryLock(
    `aistories_archive_order_${orderId}`,
    () => archiveOrderByIdLocked(orderId, options)
  );
  if (!lock.acquired) return { archived: false, reason: 'locked' };
  return lock.value;
}

async function archiveSubscriptionByIdLocked(subscriptionId, options = {}) {
  const {
    now = new Date(),
    backupRunner = runBackupForArchive,
    verifyCopy = verifyArchiveCopy,
    archivePar = ARCHIVE_ACTOR,
    skipBackup = false,
    idAdmin = null,
    ip = null
  } = options;

  const subscription = await Subscription.findByPk(subscriptionId);
  if (!subscription) return { archived: false, reason: 'not_found' };
  const numeroCommande = `SUB-${String(subscription.id).padStart(6, '0')}`;
  if (subscriptionIsActiveOrCancelling(subscription, now)) {
    return { archived: false, reason: 'active_subscription', numeroCommande };
  }
  if (!ENDED_SUBSCRIPTION_STATUSES.includes(subscription.status)) {
    return { archived: false, reason: 'not_ended', numeroCommande };
  }
  const cutoff = addYears(now, -ARCHIVE_AFTER_YEARS);
  const endDate = subscriptionEndDate(subscription);
  if (!endDate || endDate > cutoff) return { archived: false, reason: 'too_recent', numeroCommande };
  const paymentsCount = await SubscriptionPayment.count({ where: { subscriptionId: subscription.id } });
  if (!paymentsCount && !subscription.date_paiement) {
    return { archived: false, reason: 'not_paid', numeroCommande };
  }

  let commandeArchive = null;
  let createdNow = false;
  let blockedReason = null;

  try {
    await sequelize.transaction(async (transaction) => {
      const lockedSubscription = await Subscription.findByPk(subscription.id, {
        transaction,
        lock: transaction.LOCK.UPDATE
      });
      if (!lockedSubscription) return;
      // Recontrôle sous verrou : l'abonnement a pu être réactivé ou prolongé
      // entre la première lecture et la transaction.
      if (subscriptionIsActiveOrCancelling(lockedSubscription, now)) {
        blockedReason = 'active_subscription';
        return;
      }
      if (!ENDED_SUBSCRIPTION_STATUSES.includes(lockedSubscription.status)) {
        blockedReason = 'not_ended';
        return;
      }
      const lockedEndDate = subscriptionEndDate(lockedSubscription);
      if (!lockedEndDate || lockedEndDate > cutoff) {
        blockedReason = 'too_recent';
        return;
      }
      const existing = await AiStoriesCommandeArchive.findOne({
        where: { type_commande: 'abonnement', id_commande_source: subscription.id },
        transaction
      });
      if (existing) {
        commandeArchive = existing;
        return;
      }
      const result = await archiveSubscription(lockedSubscription, { transaction, now, archivePar });
      if (!result) {
        blockedReason = 'not_paid';
        return;
      }
      await verifyCopy(result.commandeArchive, result.expectedCounts, result.sourceTotal, transaction);
      commandeArchive = result.commandeArchive;
      createdNow = true;
    });
  } catch (error) {
    await logAudit({
      action: 'ARCHIVE_FAILED',
      idCommande: numeroCommande,
      idAdmin,
      ip,
      detail: { raison: error.code || 'copy_failed' }
    });
    return { archived: false, reason: 'copy_failed', error, numeroCommande };
  }
  if (blockedReason) return { archived: false, reason: blockedReason, numeroCommande };
  if (!commandeArchive) return { archived: false, reason: 'not_found', numeroCommande };

  return finalizeArchive({
    commandeArchive,
    sourceType: 'abonnement',
    sourceId: subscription.id,
    numeroCommande,
    createdNow,
    backupRunner,
    backupTarget: { subscription },
    skipBackup,
    idAdmin,
    ip,
    deleteSource: deleteSourceSubscription
  });
}

async function archiveSubscriptionById(subscriptionId, options = {}) {
  const lock = await withAdvisoryLock(
    `aistories_archive_sub_${subscriptionId}`,
    () => archiveSubscriptionByIdLocked(subscriptionId, options)
  );
  if (!lock.acquired) return { archived: false, reason: 'locked' };
  return lock.value;
}

async function findArchiveCandidates({ now = new Date(), orderIds = null, subscriptionIds = null } = {}) {
  const cutoff = addYears(now, -ARCHIVE_AFTER_YEARS);
  let orders = [];
  if (!Array.isArray(orderIds) || orderIds.length) {
    const orderWhere = {
      status: { [Op.in]: PAID_ORDER_STATUSES },
      [Op.or]: [
        { date_paiement: { [Op.lte]: cutoff } },
        { paidAt: { [Op.lte]: cutoff } }
      ]
    };
    if (Array.isArray(orderIds)) orderWhere.id = { [Op.in]: orderIds };
    orders = await StoreOrder.findAll({ where: orderWhere, order: [['id', 'ASC']] });
  }
  let subscriptions = [];
  if (!Array.isArray(subscriptionIds) || subscriptionIds.length) {
    const subscriptionWhere = {
      status: { [Op.in]: ENDED_SUBSCRIPTION_STATUSES },
      [Op.or]: [
        { expiresAt: { [Op.lte]: cutoff } },
        { expiresAt: null, withdrawnAt: { [Op.lte]: cutoff } },
        { expiresAt: null, withdrawnAt: null, updatedAt: { [Op.lte]: cutoff } }
      ]
    };
    if (Array.isArray(subscriptionIds)) subscriptionWhere.id = { [Op.in]: subscriptionIds };
    subscriptions = await Subscription.findAll({ where: subscriptionWhere, order: [['id', 'ASC']] });
  }
  return { cutoff, orders, subscriptions };
}

async function runArchiveJob(options = {}) {
  const {
    now = new Date(),
    orderIds = null,
    subscriptionIds = null,
    log = console
  } = options;
  const { orders, subscriptions } = await findArchiveCandidates({ now, orderIds, subscriptionIds });

  const results = [];
  let archivedOrders = 0;
  let archivedSubscriptions = 0;
  let skipped = 0;
  let failed = 0;

  for (const order of orders) {
    const result = await archiveOrderById(order.id, { ...options, now });
    results.push({ type: 'achat', id: order.id, ...result });
    if (result.archived) archivedOrders += 1;
    else if (['active_subscription', 'not_paid', 'too_recent', 'not_found', 'locked'].includes(result.reason)) skipped += 1;
    else failed += 1;
    if (log?.info) log.info(`Archivage commande ${result.numeroCommande || order.id} : ${result.archived ? 'archivée' : result.reason}`);
  }

  for (const subscription of subscriptions) {
    const result = await archiveSubscriptionById(subscription.id, { ...options, now });
    results.push({ type: 'abonnement', id: subscription.id, ...result });
    if (result.archived) archivedSubscriptions += 1;
    else if (['active_subscription', 'not_ended', 'not_paid', 'too_recent', 'not_found', 'locked'].includes(result.reason)) skipped += 1;
    else failed += 1;
    if (log?.info) log.info(`Archivage abonnement ${result.numeroCommande || subscription.id} : ${result.archived ? 'archivé' : result.reason}`);
  }

  return { archivedOrders, archivedSubscriptions, skipped, failed, results };
}

async function deleteArchivedCommandes({
  ids = null,
  allOver10Years = false,
  filterWhere = null,
  adminId = null,
  ip = null,
  now = new Date()
} = {}) {
  let commandes;
  const ineligible = [];

  if (allOver10Years) {
    // Même filtre que la liste : une archive dont un paiement ou une facture
    // est encore conservé n'est pas candidate, sans bloquer les autres. Quand
    // des filtres de liste sont actifs, ils limitent aussi la sélection.
    const where = filterWhere
      ? { [Op.and]: [effectiveDeletionDateFilter(now), filterWhere] }
      : effectiveDeletionDateFilter(now);
    commandes = await AiStoriesCommandeArchive.findAll({
      where,
      attributes: effectiveDeletionDateAttributes(),
      order: [['id', 'ASC']]
    });
  } else {
    const normalizedIds = [...new Set((Array.isArray(ids) ? ids : []).map((value) => Number(value)).filter((value) => Number.isSafeInteger(value) && value > 0))];
    if (!normalizedIds.length) {
      const error = new Error('Aucune commande sélectionnée.');
      error.status = 400;
      error.code = 'ARCHIVE_SELECTION_EMPTY';
      throw error;
    }
    commandes = await AiStoriesCommandeArchive.findAll({
      where: { id: { [Op.in]: normalizedIds } },
      attributes: effectiveDeletionDateAttributes(),
      order: [['id', 'ASC']]
    });
    const foundIds = new Set(commandes.map((commande) => commande.id));
    for (const id of normalizedIds) {
      if (!foundIds.has(id)) ineligible.push({ id, numero_commande: null, raison: 'introuvable' });
    }
    for (const commande of commandes) {
      const effective = toDate(effectiveDeletionDateValue(commande));
      if (!effective || effective > now) {
        ineligible.push({
          id: commande.id,
          numero_commande: commande.numero_commande,
          date_suppression_autorisee: effective,
          raison: effective ? 'conservation_obligatoire' : 'date_inconnue'
        });
      }
    }
  }

  if (ineligible.length) {
    const error = new Error('Suppression refusée : certaines commandes ne sont pas éligibles.');
    error.status = 409;
    error.code = 'ARCHIVE_DELETION_NOT_ALLOWED';
    error.ineligible = ineligible;
    throw error;
  }

  if (!commandes.length) return { deleted: 0, commandes: [] };

  let deleted = 0;
  const deletedCommandes = [];
  await sequelize.transaction(async (transaction) => {
    for (const commande of commandes) {
      const destroyed = await deleteArchiveCommandeRows(commande.id, transaction);
      if (!destroyed) continue;
      deleted += 1;
      deletedCommandes.push({ id: commande.id, numero_commande: commande.numero_commande });
      await AiStoriesDeletedRegistry.findOrCreate({
        where: { numero_commande: commande.numero_commande },
        defaults: {
          numero_commande: commande.numero_commande,
          date_suppression: now,
          id_admin: adminId
        },
        transaction
      });
      await logAudit({
        action: 'DELETE_AFTER_10_YEARS',
        idCommande: commande.numero_commande,
        idAdmin: adminId,
        ip,
        detail: {
          numero_commande: commande.numero_commande,
          date_suppression: now.toISOString()
        },
        transaction
      });
    }
  });

  return { deleted, commandes: deletedCommandes };
}

async function reapplyDeletedRegistry({ transaction = null, log = console } = {}) {
  const run = async (activeTransaction) => {
    const registry = await AiStoriesDeletedRegistry.findAll({ order: [['id', 'ASC']], transaction: activeTransaction });
    let removed = 0;
    for (const entry of registry) {
      const commandes = await AiStoriesCommandeArchive.findAll({
        where: { numero_commande: entry.numero_commande },
        transaction: activeTransaction
      });
      for (const commande of commandes) {
        const destroyed = await deleteArchiveCommandeRows(commande.id, activeTransaction);
        if (!destroyed) continue;
        await logAudit({
          action: 'DELETE_AFTER_10_YEARS',
          idCommande: commande.numero_commande,
          idAdmin: entry.id_admin || null,
          detail: {
            numero_commande: commande.numero_commande,
            date_suppression: entry.date_suppression
          },
          transaction: activeTransaction
        });
        removed += 1;
      }
    }
    if (log?.info) log.info(`Registre des suppressions réappliqué : ${removed} commande(s) retirée(s) sur ${registry.length} entrée(s).`);
    return { checked: registry.length, removed };
  };

  if (transaction) return run(transaction);
  return sequelize.transaction(run);
}

module.exports = {
  PAID_DELETION_MESSAGE,
  PAID_ORDER_STATUSES,
  ACTIVE_SUBSCRIPTION_STATUSES,
  ENDED_SUBSCRIPTION_STATUSES,
  ARCHIVE_AFTER_YEARS,
  CONSERVATION_YEARS,
  ARCHIVE_ACTOR,
  ARCHIVE_TABLES,
  addYears,
  isPaidOrder,
  isPaidSubscription,
  subscriptionIsActiveOrCancelling,
  orderTotalPaid,
  subscriptionTotalPaid,
  orderHasActiveSubscription,
  logAudit,
  archiveOrder,
  archiveSubscription,
  verifyArchiveCopy,
  deleteArchiveCommandeRows,
  deleteSourceOrder,
  deleteSourceSubscription,
  runBackupForArchive,
  archiveTableCounts,
  verifyBackupCounts,
  archiveOrderById,
  archiveSubscriptionById,
  findArchiveCandidates,
  runArchiveJob,
  effectiveDeletionDateAttributes,
  effectiveDeletionDateFilter,
  effectiveDeletionDateValue,
  deleteArchivedCommandes,
  reapplyDeletedRegistry
};
