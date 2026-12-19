'use strict';

/**
 * Conservation et archivage des commandes AI stories.
 *
 * Couvre : refus de suppression d'une commande payée (route, modèle, trigger),
 * archivage après 3 ans sans perte, attente d'un abonnement actif, rollback si
 * la copie ou le backup échoue, archive en lecture seule, suppression avant et
 * après 10 ans (unique et groupe), registre réappliqué après restauration
 * locale et distante, routes réservées aux admins, prix total identique.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { spawnSync } = require('node:child_process');
const express = require('express');

process.env.JWT_SECRET_KEY = process.env.JWT_SECRET_KEY || 'aistories-archive-test-secret-'.repeat(4);

const models = require('../models');
const {
  sequelize,
  User,
  Book,
  StoreOrder,
  StoreOrderItem,
  OrderInvoice,
  StoreOrderEvent,
  Plan,
  Subscription,
  SubscriptionPayment,
  ReturnRequest,
  ReturnItem,
  ReturnRefund,
  ReturnEvent,
  AiStoriesCommandeArchive,
  AiStoriesPaiementArchive,
  AiStoriesFactureArchive,
  AiStoriesConsentementArchive,
  AiStoriesRetractationArchive,
  AiStoriesResiliationArchive,
  AiStoriesDeletedRegistry,
  AiStoriesAuditLog
} = models;
const archiveService = require('../utils/aistoriesArchives');
const { createSessionToken } = require('../utils/sessionToken');
const { apiErrorResponse, requestLanguage } = require('../utils/apiErrors');
const { findMysqlBinary, writeMysqlDefaultsFile } = require('../utils/backupArchive');

const PAID_DELETION_MESSAGE = 'Une commande payée ne peut pas être supprimée (obligation légale de conservation de 10 ans).';

function suffix() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function yearsAgo(years) {
  return archiveService.addYears(new Date(), -years);
}

async function createUser(role = 'READER') {
  const tag = suffix();
  return User.create({
    email: `archive-${tag}@example.test`,
    firstName: 'Amina',
    lastName: 'Archive',
    passwordHash: 'archive-test-hash',
    role,
    status: 'ACTIVE',
    language: 'fr',
    emailVerifiedAt: new Date()
  });
}

async function createBook() {
  const tag = suffix();
  return Book.create({
    title: 'Livre archivé',
    slug: `archive-book-${tag}`,
    description: 'Livre de test pour l’archivage.',
    format: 'ebook',
    availabilityMode: 'digital_only',
    price: '42.50',
    currency: 'EUR',
    status: 'published',
    isPublished: true
  });
}

async function createPaidOrder({
  paidYearsAgo = 4,
  status = 'paid',
  total = '42.50',
  withInvoice = true,
  withReturn = false,
  subscriptionId = null,
  user = null,
  book = null
} = {}) {
  const tag = suffix();
  const owner = user || await createUser();
  const bookRow = book || await createBook();
  const paidAt = yearsAgo(paidYearsAgo);
  const order = await StoreOrder.create({
    userId: owner.id,
    orderNumber: `ARC-${tag}`,
    status,
    paymentProvider: 'stripe',
    currency: 'EUR',
    subtotal: total,
    shippingAmount: '0.00',
    total,
    paidAmount: total,
    customerEmail: owner.email,
    shippingAddress: {
      name: 'Amina Archive',
      line1: '12 rue des Archives',
      postalCode: '75011',
      city: 'Paris',
      country: 'France'
    },
    digitalConsentAt: paidAt,
    consentIp: '203.0.113.10',
    termsVersion: 'CGV-2026-01',
    paidAt,
    date_paiement: paidAt,
    date_conservation_fin: archiveService.addYears(paidAt, 10),
    stripeCheckoutSessionId: `cs_${tag}`,
    stripePaymentIntentId: `pi_${tag}`,
    subscriptionId
  });
  const item = await StoreOrderItem.create({
    orderId: order.id,
    bookId: bookRow.id,
    quantity: 1,
    unitPrice: total,
    formatSnapshot: 'ebook',
    language: 'fr',
    titleSnapshot: 'Livre archivé',
    isReturnable: true,
    returnWindowDays: 30,
    legalWithdrawalDays: 14
  });
  await StoreOrderEvent.create({
    orderId: order.id,
    type: 'payment_succeeded',
    fromStatus: 'pending_payment',
    toStatus: 'paid',
    message: 'Paiement confirmé'
  });
  let invoice = null;
  if (withInvoice) {
    invoice = await OrderInvoice.create({
      orderId: order.id,
      number: `IS-2026-${String(Math.floor(Math.random() * 900000) + 100000)}`,
      issuedAt: paidAt,
      currency: 'EUR',
      total,
      snapshot: {
        order: { orderNumber: order.orderNumber, paidAt: paidAt.toISOString() },
        buyer: { name: 'Amina Archive', email: owner.email },
        items: [{ title: 'Livre archivé', quantity: 1, unitPrice: total, lineTotal: total }],
        totals: { subtotal: total, discount: '0.00', shipping: '0.00', total, currency: 'EUR' }
      }
    });
  }
  let returnRequest = null;
  if (withReturn) {
    returnRequest = await ReturnRequest.create({
      rmaNumber: `RMA-${tag}`,
      orderId: order.id,
      userId: owner.id,
      reason: 'changed_mind',
      reasonDetails: 'Je change d’avis',
      status: 'refunded',
      requestedAt: paidAt,
      approvedAt: paidAt,
      refundedAt: paidAt,
      refundAmount: total,
      currency: 'EUR'
    });
    await ReturnItem.create({
      returnRequestId: returnRequest.id,
      sourceType: 'order_item',
      orderItemId: item.id,
      titleSnapshot: 'Livre archivé',
      quantity: 1,
      itemPricePaid: total,
      refundAmount: total
    });
    await ReturnRefund.create({
      returnRequestId: returnRequest.id,
      amount: total,
      currency: 'EUR',
      idempotencyKey: `refund-${tag}`,
      status: 'succeeded',
      issuedAt: paidAt
    });
    await ReturnEvent.create({
      returnRequestId: returnRequest.id,
      actorType: 'admin',
      eventType: 'refund_issued',
      note: 'Remboursement effectué'
    });
  }
  return { user: owner, book: bookRow, order, item, invoice, returnRequest };
}

async function cleanupOrder(orderId) {
  const archives = await AiStoriesCommandeArchive.findAll({
    where: { type_commande: 'achat', id_commande_source: orderId }
  });
  for (const archive of archives) {
    await sequelize.transaction(async (transaction) => {
      await archiveService.deleteArchiveCommandeRows(archive.id, transaction);
    });
  }
  const source = await StoreOrder.findByPk(orderId);
  if (source) {
    await sequelize.transaction(async (transaction) => {
      await archiveService.deleteSourceOrder(orderId, transaction);
    });
  }
}

async function cleanupFixture(fixture) {
  if (!fixture) return;
  if (fixture.order) await cleanupOrder(fixture.order.id);
  if (fixture.subscription) {
    const archives = await AiStoriesCommandeArchive.findAll({
      where: { type_commande: 'abonnement', id_commande_source: fixture.subscription.id }
    });
    for (const archive of archives) {
      await sequelize.transaction(async (transaction) => {
        await archiveService.deleteArchiveCommandeRows(archive.id, transaction);
      });
    }
    const source = await Subscription.findByPk(fixture.subscription.id);
    if (source) {
      await sequelize.transaction(async (transaction) => {
        await archiveService.deleteSourceSubscription(fixture.subscription.id, transaction);
      });
    }
  }
  if (fixture.plan) await Plan.destroy({ where: { id: fixture.plan.id } }).catch(() => {});
  if (fixture.book) await Book.destroy({ where: { id: fixture.book.id } }).catch(() => {});
  if (fixture.user) await User.destroy({ where: { id: fixture.user.id } }).catch(() => {});
}

function fakeBackupOk() {
  return async () => ({
    ok: true,
    status: { remote: 'b2crypt:', archiveCountsMatch: true },
    counts: await archiveService.archiveTableCounts()
  });
}

function buildApp(router) {
  const app = express();
  app.use(express.json());
  app.use('/api/v1', router);
  app.use('/api/v1', (req, res) => res.status(404).json({ message: 'Route API introuvable.' }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const response = apiErrorResponse(error, requestLanguage(req));
    res.status(response.status).json(response.body);
  });
  return app;
}

async function startServer(router) {
  const server = http.createServer(buildApp(router));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    base: `http://127.0.0.1:${server.address().port}/api/v1`,
    close: () => new Promise((resolve) => {
      server.close(resolve);
      server.closeIdleConnections?.();
      setTimeout(() => server.closeAllConnections?.(), 50);
    })
  };
}

async function request(base, method, url, { token, body } = {}) {
  const response = await fetch(`${base}${url}`, {
    method,
    headers: {
      'Accept-Language': 'fr',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000)
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: response.status, data, headers: response.headers };
}

test('suppression d’une commande payée refusée par la route, le modèle et la base', async (t) => {
  const fixture = await createPaidOrder({ paidYearsAgo: 1 });
  const admin = await createUser('ADMIN');
  t.after(async () => {
    await cleanupFixture(fixture);
    await User.destroy({ where: { id: admin.id } }).catch(() => {});
  });

  await assert.rejects(
    () => fixture.order.destroy(),
    (error) => error.code === 'PAID_ORDER_DELETION_FORBIDDEN' && error.message === PAID_DELETION_MESSAGE
  );
  await assert.rejects(
    () => sequelize.query('DELETE FROM store_orders WHERE id = ?', { replacements: [fixture.order.id] }),
    (error) => String(error.message).includes(PAID_DELETION_MESSAGE)
  );

  const guardRouter = require('../routes/aistoriesDeletionGuard');
  const server = await startServer(guardRouter);
  t.after(() => server.close());
  const token = createSessionToken(admin);

  const refused = await request(server.base, 'DELETE', `/admin/store-orders/${fixture.order.id}`, { token });
  assert.equal(refused.status, 403);
  assert.equal(refused.data.message, PAID_DELETION_MESSAGE);
  assert.equal(refused.data.code, 'PAID_ORDER_DELETION_FORBIDDEN');
  assert.ok(await AiStoriesAuditLog.findOne({
    where: { action: 'DELETE_REFUSED', id_commande: fixture.order.orderNumber }
  }));

  const refusedChild = await request(server.base, 'DELETE', `/admin/store-orders/${fixture.order.id}/invoices`, { token });
  assert.equal(refusedChild.status, 403);
  assert.equal(refusedChild.data.message, PAID_DELETION_MESSAGE);

  // Seule une commande non payée peut être supprimée.
  const unpaid = await createPaidOrder({ paidYearsAgo: 0, status: 'pending_payment', withInvoice: false });
  await unpaid.order.update({ paidAt: null, date_paiement: null, date_conservation_fin: null });
  t.after(() => cleanupFixture(unpaid));
  const deleted = await request(server.base, 'DELETE', `/admin/store-orders/${unpaid.order.id}`, { token });
  assert.equal(deleted.status, 204);
  assert.equal(await StoreOrder.findByPk(unpaid.order.id), null);
});

test('archivage après 3 ans sans perte de données et prix total identique', async (t) => {
  const fixture = await createPaidOrder({ paidYearsAgo: 4, total: '42.50', withInvoice: true, withReturn: true });
  t.after(() => cleanupFixture(fixture));

  const result = await archiveService.archiveOrderById(fixture.order.id, {
    backupRunner: fakeBackupOk(),
    now: new Date()
  });
  assert.equal(result.archived, true, JSON.stringify(result));
  assert.equal(await StoreOrder.findByPk(fixture.order.id), null, 'commande retirée de la table principale');

  const archive = await AiStoriesCommandeArchive.findByPk(result.archiveId);
  assert.ok(archive);
  assert.equal(archive.numero_commande, fixture.order.orderNumber);
  assert.equal(archive.type_commande, 'achat');
  assert.equal(Number(archive.prix_total), 42.5, 'prix total identique');
  assert.equal(archive.devise, 'EUR');
  assert.equal(archive.client_email, fixture.user.email);
  assert.equal(archive.client_nom, 'Amina Archive');
  assert.equal(archive.archive_par, 'système');
  assert.ok(archive.date_archivage);
  assert.ok(
    Math.abs(
      new Date(archive.date_suppression_autorisee).getTime()
      - archiveService.addYears(fixture.order.date_paiement, 10).getTime()
    ) < 1000,
    'date de suppression autorisée = date de paiement + 10 ans'
  );
  assert.equal(archive.plan_ou_produit[0].titre, 'Livre archivé');
  assert.equal(archive.snapshot.articles.length, 1);
  assert.equal(archive.snapshot.historique.length, 1);
  assert.equal(archive.snapshot.client.email, fixture.user.email);
  assert.equal(archive.snapshot.commande.consentIp, '203.0.113.10');
  assert.equal(archive.snapshot.commande.termsVersion, 'CGV-2026-01');

  const paiements = await AiStoriesPaiementArchive.findAll({ where: { id_commande_archive: archive.id } });
  assert.equal(paiements.length, 1);
  assert.equal(Number(paiements[0].montant), 42.5);
  const factures = await AiStoriesFactureArchive.findAll({ where: { id_commande_archive: archive.id } });
  assert.equal(factures.length, 1);
  assert.equal(factures[0].numero_facture, fixture.invoice.number);
  assert.equal(factures[0].snapshot.totals.total, '42.50');
  const consentements = await AiStoriesConsentementArchive.findAll({ where: { id_commande_archive: archive.id } });
  assert.equal(consentements.length, 1);
  assert.equal(consentements[0].version_cgv, 'CGV-2026-01');
  assert.equal(consentements[0].adresse_ip, '203.0.113.10');
  const retractations = await AiStoriesRetractationArchive.findAll({ where: { id_commande_archive: archive.id } });
  assert.equal(retractations.length, 1);
  assert.equal(retractations[0].numero_rma, fixture.returnRequest.rmaNumber);
  assert.equal(retractations[0].snapshot.remboursements.length, 1);

  assert.ok(await AiStoriesAuditLog.findOne({ where: { action: 'ARCHIVE', id_commande: fixture.order.orderNumber } }));
  assert.ok(await AiStoriesAuditLog.findOne({ where: { action: 'ARCHIVE_BACKUP', id_commande: fixture.order.orderNumber } }));
});

test('commande liée à un abonnement actif ou en cours de résiliation non archivée', async (t) => {
  const user = await createUser();
  const plan = await Plan.create({
    name: 'Plan archive',
    slug: `plan-archive-${suffix()}`,
    price: '9.90',
    currency: 'EUR',
    interval: 'month'
  });
  const subscription = await Subscription.create({
    userId: user.id,
    planId: plan.id,
    status: 'active',
    startedAt: yearsAgo(4),
    expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    date_paiement: yearsAgo(4),
    date_conservation_fin: archiveService.addYears(yearsAgo(4), 10),
    stripeSubscriptionId: `sub_${suffix()}`
  });
  await SubscriptionPayment.create({
    subscriptionId: subscription.id,
    stripeInvoiceId: `in_${suffix()}`,
    amount: '9.90',
    currency: 'EUR',
    paidAt: yearsAgo(4)
  });
  const fixture = await createPaidOrder({ paidYearsAgo: 4, subscriptionId: subscription.id, user });
  const unrelated = await createPaidOrder({ paidYearsAgo: 4, user });
  t.after(async () => {
    await cleanupFixture(unrelated);
    await cleanupFixture({ ...fixture, subscription, plan, user });
  });

  // Une commande de livre du même lecteur n'est pas liée à son abonnement :
  // elle peut être archivée sans attendre la fin de l'abonnement.
  const unrelatedResult = await archiveService.archiveOrderById(unrelated.order.id, { skipBackup: true });
  assert.equal(unrelatedResult.archived, true, JSON.stringify(unrelatedResult));

  const active = await archiveService.archiveOrderById(fixture.order.id, { skipBackup: true });
  assert.equal(active.archived, false);
  assert.equal(active.reason, 'active_subscription');
  assert.ok(await StoreOrder.findByPk(fixture.order.id), 'commande conservée');
  assert.equal(await AiStoriesCommandeArchive.count({ where: { type_commande: 'achat', id_commande_source: fixture.order.id } }), 0);

  await subscription.update({ cancelAtPeriodEnd: true });
  const cancelling = await archiveService.archiveOrderById(fixture.order.id, { skipBackup: true });
  assert.equal(cancelling.archived, false);
  assert.equal(cancelling.reason, 'active_subscription');

  await subscription.update({
    status: 'canceled',
    cancelAtPeriodEnd: false,
    expiresAt: yearsAgo(1)
  });
  const ended = await archiveService.archiveOrderById(fixture.order.id, { skipBackup: true });
  assert.equal(ended.archived, true, JSON.stringify(ended));
  assert.equal(await StoreOrder.findByPk(fixture.order.id), null);
});

test('transaction annulée en cas d’erreur de copie', async (t) => {
  const fixture = await createPaidOrder({ paidYearsAgo: 4 });
  t.after(() => cleanupFixture(fixture));

  const result = await archiveService.archiveOrderById(fixture.order.id, {
    skipBackup: true,
    verifyCopy: async () => { throw new Error('copie incomplète'); }
  });
  assert.equal(result.archived, false);
  assert.equal(result.reason, 'copy_failed');
  assert.ok(await StoreOrder.findByPk(fixture.order.id), 'commande toujours dans la table principale');
  assert.equal(await AiStoriesCommandeArchive.count({ where: { type_commande: 'achat', id_commande_source: fixture.order.id } }), 0);
  assert.equal(await AiStoriesPaiementArchive.count({ where: { numero_commande: fixture.order.orderNumber } }), 0);
  assert.ok(await AiStoriesAuditLog.findOne({ where: { action: 'ARCHIVE_FAILED', id_commande: fixture.order.orderNumber } }));
});

test('commande non retirée si le backup échoue ou si ses compteurs diffèrent', async (t) => {
  const fixture = await createPaidOrder({ paidYearsAgo: 4 });
  t.after(() => cleanupFixture(fixture));

  const failed = await archiveService.archiveOrderById(fixture.order.id, {
    backupRunner: async () => ({ ok: false, error: 'backup distant indisponible' })
  });
  assert.equal(failed.archived, false);
  assert.equal(failed.reason, 'backup_failed');
  assert.ok(await StoreOrder.findByPk(fixture.order.id));
  assert.equal(await AiStoriesCommandeArchive.count({ where: { type_commande: 'achat', id_commande_source: fixture.order.id } }), 0);
  assert.ok(await AiStoriesAuditLog.findOne({
    where: { action: 'ARCHIVE_BACKUP', id_commande: fixture.order.orderNumber }
  }));

  const mismatch = await archiveService.archiveOrderById(fixture.order.id, {
    backupRunner: async () => ({
      ok: true,
      status: { remote: 'b2crypt:', archiveCountsMatch: false },
      counts: { aistories_commandes_archive: 999999 }
    })
  });
  assert.equal(mismatch.archived, false);
  assert.equal(mismatch.reason, 'backup_count_mismatch');
  assert.ok(await StoreOrder.findByPk(fixture.order.id));
  assert.equal(await AiStoriesCommandeArchive.count({ where: { type_commande: 'achat', id_commande_source: fixture.order.id } }), 0);

  const missingCounts = await archiveService.archiveOrderById(fixture.order.id, {
    backupRunner: async () => ({
      ok: true,
      status: { remote: 'b2crypt:', archiveCountsMatch: true },
      counts: null
    })
  });
  assert.equal(missingCounts.archived, false);
  assert.equal(missingCounts.reason, 'backup_count_mismatch');
  assert.ok(await StoreOrder.findByPk(fixture.order.id));
  assert.equal(await AiStoriesCommandeArchive.count({ where: { type_commande: 'achat', id_commande_source: fixture.order.id } }), 0);
});

test('archive en lecture seule (modèle et triggers)', async (t) => {
  const fixture = await createPaidOrder({ paidYearsAgo: 4 });
  t.after(() => cleanupFixture(fixture));
  const result = await archiveService.archiveOrderById(fixture.order.id, { backupRunner: fakeBackupOk() });
  assert.equal(result.archived, true);
  const archive = await AiStoriesCommandeArchive.findByPk(result.archiveId);

  await assert.rejects(
    () => archive.update({ client_nom: 'Modifié' }),
    (error) => error.code === 'ARCHIVE_READ_ONLY'
  );
  await assert.rejects(
    () => archive.destroy(),
    (error) => error.code === 'ARCHIVE_DELETE_FORBIDDEN'
  );
  await assert.rejects(
    () => sequelize.query('UPDATE aistories_commandes_archive SET client_nom = ? WHERE id = ?', {
      replacements: ['Modifié', archive.id]
    }),
    (error) => String(error.message).includes('lecture seule')
  );
  await assert.rejects(
    () => sequelize.query('DELETE FROM aistories_commandes_archive WHERE id = ?', { replacements: [archive.id] }),
    (error) => String(error.message).includes('lecture seule')
  );
  const paiement = await AiStoriesPaiementArchive.findOne({ where: { id_commande_archive: archive.id } });
  await assert.rejects(
    () => paiement.update({ montant: '1.00' }),
    (error) => error.code === 'ARCHIVE_READ_ONLY'
  );
});

test('suppression refusée avant 10 ans, acceptée après (unique et groupe)', async (t) => {
  const admin = await createUser('ADMIN');
  const recent = await createPaidOrder({ paidYearsAgo: 4 });
  const old = await createPaidOrder({ paidYearsAgo: 11 });
  const oldGroup = await createPaidOrder({ paidYearsAgo: 11 });
  t.after(async () => {
    await cleanupFixture(recent);
    await cleanupFixture(old);
    await cleanupFixture(oldGroup);
    await User.destroy({ where: { id: admin.id } }).catch(() => {});
  });

  const recentArchive = await archiveService.archiveOrderById(recent.order.id, { backupRunner: fakeBackupOk() });
  const oldArchive = await archiveService.archiveOrderById(old.order.id, { backupRunner: fakeBackupOk() });
  const oldGroupArchive = await archiveService.archiveOrderById(oldGroup.order.id, { backupRunner: fakeBackupOk() });
  assert.equal(recentArchive.archived, true);
  assert.equal(oldArchive.archived, true);
  assert.equal(oldGroupArchive.archived, true);

  await assert.rejects(
    () => archiveService.deleteArchivedCommandes({ ids: [recentArchive.archiveId], adminId: admin.id }),
    (error) => error.status === 409
      && error.code === 'ARCHIVE_DELETION_NOT_ALLOWED'
      && error.ineligible.some((entry) => entry.id === recentArchive.archiveId && entry.raison === 'conservation_obligatoire')
  );
  assert.ok(await AiStoriesCommandeArchive.findByPk(recentArchive.archiveId));

  const single = await archiveService.deleteArchivedCommandes({ ids: [oldArchive.archiveId], adminId: admin.id });
  assert.equal(single.deleted, 1);
  assert.equal(await AiStoriesCommandeArchive.findByPk(oldArchive.archiveId), null);
  const registry = await AiStoriesDeletedRegistry.findOne({ where: { numero_commande: old.order.orderNumber } });
  assert.ok(registry);
  assert.equal(registry.id_admin, admin.id);
  assert.ok(registry.date_suppression);
  const deleteLog = await AiStoriesAuditLog.findOne({
    where: { action: 'DELETE_AFTER_10_YEARS', id_commande: old.order.orderNumber }
  });
  assert.ok(deleteLog);
  assert.deepEqual(Object.keys(deleteLog.detail).sort(), ['date_suppression', 'numero_commande']);

  // Groupe : une seule commande inéligible refuse toute la requête.
  await assert.rejects(
    () => archiveService.deleteArchivedCommandes({
      ids: [oldGroupArchive.archiveId, recentArchive.archiveId],
      adminId: admin.id
    }),
    (error) => error.status === 409
      && error.ineligible.length === 1
      && error.ineligible[0].id === recentArchive.archiveId
  );
  assert.ok(await AiStoriesCommandeArchive.findByPk(oldGroupArchive.archiveId), 'aucune suppression partielle');
  assert.ok(await AiStoriesCommandeArchive.findByPk(recentArchive.archiveId));

  const group = await archiveService.deleteArchivedCommandes({
    ids: [oldGroupArchive.archiveId],
    adminId: admin.id
  });
  assert.equal(group.deleted, 1);
  assert.equal(await AiStoriesCommandeArchive.findByPk(oldGroupArchive.archiveId), null);

  // Option « toutes les commandes de plus de 10 ans ».
  const oldAll = await createPaidOrder({ paidYearsAgo: 11 });
  t.after(() => cleanupFixture(oldAll));
  const oldAllArchive = await archiveService.archiveOrderById(oldAll.order.id, { backupRunner: fakeBackupOk() });
  const all = await archiveService.deleteArchivedCommandes({ allOver10Years: true, adminId: admin.id });
  assert.ok(all.deleted >= 1);
  assert.equal(await AiStoriesCommandeArchive.findByPk(oldAllArchive.archiveId), null);
});

test('abonnement : chaque échéance archivée, prix total identique, résiliation conservée', async (t) => {
  const user = await createUser();
  const plan = await Plan.create({
    name: 'Plan archivé',
    slug: `plan-archive-${suffix()}`,
    price: '50.00',
    currency: 'EUR',
    interval: 'month',
    features: ['Accès illimité']
  });
  const subscription = await Subscription.create({
    userId: user.id,
    planId: plan.id,
    status: 'canceled',
    startedAt: yearsAgo(4),
    expiresAt: yearsAgo(3),
    date_paiement: yearsAgo(4),
    date_conservation_fin: archiveService.addYears(yearsAgo(4), 10),
    cancelAtPeriodEnd: false,
    stripeSubscriptionId: `sub_${suffix()}`
  });
  await SubscriptionPayment.create({
    subscriptionId: subscription.id,
    stripeInvoiceId: `in_${suffix()}`,
    stripePaymentIntentId: `pi_${suffix()}`,
    amount: '50.00',
    currency: 'EUR',
    paidAt: yearsAgo(4)
  });
  await SubscriptionPayment.create({
    subscriptionId: subscription.id,
    stripeInvoiceId: `in_${suffix()}`,
    stripePaymentIntentId: `pi_${suffix()}`,
    amount: '50.00',
    currency: 'EUR',
    paidAt: yearsAgo(3)
  });
  t.after(() => cleanupFixture({ subscription, plan, user }));

  const result = await archiveService.archiveSubscriptionById(subscription.id, {
    backupRunner: fakeBackupOk()
  });
  assert.equal(result.archived, true, JSON.stringify(result));
  assert.equal(await Subscription.findByPk(subscription.id), null);
  const archive = await AiStoriesCommandeArchive.findByPk(result.archiveId);
  assert.equal(archive.type_commande, 'abonnement');
  assert.equal(Number(archive.prix_total), 100, 'somme des échéances');
  assert.equal(archive.plan_ou_produit.nom, 'Plan archivé');
  const paiementsArchive = await AiStoriesPaiementArchive.findAll({
    where: { id_commande_archive: archive.id },
    order: [['date_paiement', 'ASC']]
  });
  assert.equal(paiementsArchive.length, 2);
  assert.equal(await AiStoriesFactureArchive.count({ where: { id_commande_archive: archive.id } }), 2);
  assert.equal(await AiStoriesResiliationArchive.count({ where: { id_commande_archive: archive.id } }), 1);
  for (const paiement of paiementsArchive) {
    assert.ok(
      Math.abs(
        new Date(paiement.date_suppression_autorisee).getTime()
        - archiveService.addYears(paiement.date_paiement, 10).getTime()
      ) < 1000,
      'chaque échéance a sa propre date de suppression à +10 ans'
    );
  }
  const lastPaymentDate = paiementsArchive[paiementsArchive.length - 1].date_paiement;
  assert.ok(
    Math.abs(
      new Date(archive.date_suppression_autorisee).getTime()
      - archiveService.addYears(lastPaymentDate, 10).getTime()
    ) < 1000,
    'la commande archive attend la dernière échéance'
  );
});

test('abonnement terminé depuis moins de 3 ans non archivé (sélection et service)', async (t) => {
  const user = await createUser();
  const plan = await Plan.create({
    name: 'Plan récent',
    slug: `plan-recent-${suffix()}`,
    price: '9.90',
    currency: 'EUR',
    interval: 'month'
  });
  const subscription = await Subscription.create({
    userId: user.id,
    planId: plan.id,
    status: 'canceled',
    startedAt: yearsAgo(4),
    expiresAt: yearsAgo(1),
    date_paiement: yearsAgo(4),
    date_conservation_fin: archiveService.addYears(yearsAgo(4), 10),
    cancelAtPeriodEnd: false,
    stripeSubscriptionId: `sub_${suffix()}`
  });
  await SubscriptionPayment.create({
    subscriptionId: subscription.id,
    stripeInvoiceId: `in_${suffix()}`,
    amount: '9.90',
    currency: 'EUR',
    paidAt: yearsAgo(4)
  });
  t.after(() => cleanupFixture({ subscription, plan, user }));

  const { subscriptions } = await archiveService.findArchiveCandidates();
  assert.equal(subscriptions.some((row) => row.id === subscription.id), false, 'abonnement récent exclu de la sélection');
  const result = await archiveService.archiveSubscriptionById(subscription.id, { skipBackup: true });
  assert.equal(result.archived, false);
  assert.equal(result.reason, 'too_recent');
  assert.ok(await Subscription.findByPk(subscription.id), 'abonnement source conservé');
});

test('suppression vérifie aussi la date des échéances enfants', async (t) => {
  const admin = await createUser('ADMIN');
  const numero = `ARC-CHILD-${suffix()}`;
  const past = yearsAgo(11);
  const future = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
  const commande = await AiStoriesCommandeArchive.create({
    id_commande_source: Math.floor(Date.now() / 1000) % 1000000000,
    type_commande: 'abonnement',
    numero_commande: numero,
    prix_total: '50.00',
    devise: 'EUR',
    date_paiement: past,
    date_conservation_fin: past,
    date_archivage: past,
    date_suppression_autorisee: past,
    archive_par: 'système'
  });
  await AiStoriesPaiementArchive.create({
    id_commande_archive: commande.id,
    type_commande: 'abonnement',
    numero_commande: numero,
    montant: '50.00',
    devise: 'EUR',
    date_paiement: future,
    date_archivage: past,
    date_suppression_autorisee: future,
    archive_par: 'système'
  });
  t.after(async () => {
    await sequelize.transaction(async (transaction) => {
      await archiveService.deleteArchiveCommandeRows(commande.id, transaction);
    });
    await User.destroy({ where: { id: admin.id } }).catch(() => {});
  });

  await assert.rejects(
    () => archiveService.deleteArchivedCommandes({ ids: [commande.id], adminId: admin.id }),
    (error) => error.status === 409
      && error.code === 'ARCHIVE_DELETION_NOT_ALLOWED'
      && error.ineligible.some((entry) => entry.id === commande.id)
  );
  assert.ok(await AiStoriesCommandeArchive.findByPk(commande.id));
});

test('suppression groupée allOver10Years : seules les archives de plus de 10 ans sont supprimées, registre et audits créés', async (t) => {
  const admin = await createUser('ADMIN');
  const prefix = `ARC-ALL10-${suffix()}`;
  const past = yearsAgo(11);
  const deletionDateForRecent = archiveService.addYears(yearsAgo(4), 10);
  const childFutureDeletion = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
  const createdArchives = [];

  async function createArchive(numero, {
    type = 'achat',
    deletionDate,
    datePaiement = past,
    paymentDates = [],
    invoiceDates = []
  }) {
    const archive = await AiStoriesCommandeArchive.create({
      id_commande_source: 900000000 + Math.floor(Math.random() * 90000000),
      type_commande: type,
      numero_commande: numero,
      statut: 'paid',
      prix_total: '50.00',
      devise: 'EUR',
      date_paiement: datePaiement,
      date_conservation_fin: deletionDate,
      date_archivage: yearsAgo(2),
      date_suppression_autorisee: deletionDate,
      archive_par: 'système'
    });
    for (let index = 0; index < paymentDates.length; index += 1) {
      await AiStoriesPaiementArchive.create({
        id_commande_archive: archive.id,
        type_commande: type,
        numero_commande: numero,
        montant: '50.00',
        devise: 'EUR',
        date_paiement: datePaiement,
        date_archivage: yearsAgo(2),
        date_suppression_autorisee: paymentDates[index],
        archive_par: 'système'
      });
    }
    for (let index = 0; index < invoiceDates.length; index += 1) {
      await AiStoriesFactureArchive.create({
        id_commande_archive: archive.id,
        numero_commande: numero,
        numero_facture: `${numero}-F${index + 1}`,
        date_facture: datePaiement,
        prix_total: '50.00',
        devise: 'EUR',
        snapshot: {},
        date_archivage: yearsAgo(2),
        date_suppression_autorisee: invoiceDates[index],
        archive_par: 'système'
      });
    }
    createdArchives.push(archive);
    return archive;
  }

  const eligiblePurchase = await createArchive(`${prefix}-OLD-ACHAT`, {
    deletionDate: past,
    paymentDates: [past],
    invoiceDates: [past]
  });
  const eligibleSubscription = await createArchive(`${prefix}-OLD-ABO`, {
    type: 'abonnement',
    deletionDate: past,
    paymentDates: [past, past],
    invoiceDates: [past, past]
  });
  const nonEligibleRecent = await createArchive(`${prefix}-RECENT`, {
    deletionDate: deletionDateForRecent,
    datePaiement: yearsAgo(4)
  });
  const nonEligibleChildFuture = await createArchive(`${prefix}-ENFANT-FUTUR`, {
    type: 'abonnement',
    deletionDate: past,
    paymentDates: [past, childFutureDeletion],
    invoiceDates: [past, childFutureDeletion]
  });
  const eligibleNumeros = [eligiblePurchase.numero_commande, eligibleSubscription.numero_commande];
  const nonEligibleNumeros = [nonEligibleRecent.numero_commande, nonEligibleChildFuture.numero_commande];
  const ourArchiveIds = createdArchives.map((archive) => archive.id);

  t.after(async () => {
    for (const archive of createdArchives) {
      const stillExists = await AiStoriesCommandeArchive.findByPk(archive.id);
      if (stillExists) {
        await sequelize.transaction(async (transaction) => {
          await archiveService.deleteArchiveCommandeRows(archive.id, transaction);
        });
      }
    }
    await User.destroy({ where: { id: admin.id } }).catch(() => {});
  });

  const router = require('../routes/aistoriesArchives');
  const server = await startServer(router);
  t.after(() => server.close());
  const adminToken = createSessionToken(admin);

  const now = new Date();
  const allBefore = await AiStoriesCommandeArchive.findAll({
    attributes: archiveService.effectiveDeletionDateAttributes()
  });
  const eligibleBefore = allBefore.filter((archive) =>
    new Date(archiveService.effectiveDeletionDateValue(archive)).getTime() <= now.getTime()
  );
  const nonEligibleBefore = allBefore.filter((archive) =>
    new Date(archiveService.effectiveDeletionDateValue(archive)).getTime() > now.getTime()
  );
  const eligibleBeforeIds = eligibleBefore.map((archive) => archive.id).sort((a, b) => a - b);
  const nonEligibleBeforeIds = nonEligibleBefore.map((archive) => archive.id).sort((a, b) => a - b);
  assert.ok(eligibleBeforeIds.includes(eligiblePurchase.id));
  assert.ok(eligibleBeforeIds.includes(eligibleSubscription.id));
  assert.ok(nonEligibleBeforeIds.includes(nonEligibleRecent.id));
  assert.ok(nonEligibleBeforeIds.includes(nonEligibleChildFuture.id));
  assert.equal(
    eligibleBeforeIds.length,
    2,
    'seules les deux archives de test créées sont éligibles ; aucune archive tierce ne doit être supprimée'
  );

  const batch = await request(server.base, 'POST', '/admin/aistories-archives/delete-batch', {
    token: adminToken,
    body: { ids: [], allOver10Years: true }
  });
  assert.equal(batch.status, 200, JSON.stringify(batch.data));
  assert.equal(batch.data.deleted, eligibleBeforeIds.length);
  assert.deepEqual(
    batch.data.commandes.map((commande) => commande.id).sort((a, b) => a - b),
    eligibleBeforeIds,
    'la réponse ne contient que les archives éligibles'
  );
  // Les deux archives de plus de 10 ans et leurs enfants sont supprimés.
  const remainingOurArchives = await AiStoriesCommandeArchive.findAll({
    where: { id: ourArchiveIds },
    attributes: ['id'],
    order: [['id', 'ASC']]
  });
  assert.deepEqual(
    remainingOurArchives.map((archive) => archive.id).sort((a, b) => a - b),
    [nonEligibleRecent.id, nonEligibleChildFuture.id].sort((a, b) => a - b),
    'il ne reste que les deux archives non éligibles'
  );
  for (const archive of [eligiblePurchase, eligibleSubscription]) {
    assert.equal(await AiStoriesCommandeArchive.findByPk(archive.id), null);
  }
  const eligibleIds = [eligiblePurchase.id, eligibleSubscription.id];
  assert.equal(await AiStoriesPaiementArchive.count({ where: { id_commande_archive: eligibleIds } }), 0);
  assert.equal(await AiStoriesFactureArchive.count({ where: { id_commande_archive: eligibleIds } }), 0);

  // Les archives non éligibles restent intactes, avec leurs enfants.
  assert.equal(
    await AiStoriesCommandeArchive.count({ where: { id: nonEligibleBeforeIds } }),
    nonEligibleBeforeIds.length,
    'toutes les archives non éligibles restent présentes'
  );
  const recentAfter = await AiStoriesCommandeArchive.findByPk(nonEligibleRecent.id);
  assert.ok(recentAfter);
  assert.equal(Number(recentAfter.prix_total), 50);
  assert.ok(
    Math.abs(new Date(recentAfter.date_suppression_autorisee).getTime() - deletionDateForRecent.getTime()) < 2000,
    'la date de suppression de l’archive récente est inchangée'
  );
  const childFutureAfter = await AiStoriesCommandeArchive.findByPk(nonEligibleChildFuture.id);
  assert.ok(childFutureAfter);
  assert.equal(Number(childFutureAfter.prix_total), 50);
  assert.ok(
    Math.abs(new Date(childFutureAfter.date_suppression_autorisee).getTime() - past.getTime()) < 2000,
    'la date de l’archive protégée par un enfant futur est inchangée'
  );
  assert.equal(await AiStoriesPaiementArchive.count({ where: { id_commande_archive: nonEligibleChildFuture.id } }), 2);
  assert.equal(await AiStoriesFactureArchive.count({ where: { id_commande_archive: nonEligibleChildFuture.id } }), 2);
  const childPayments = await AiStoriesPaiementArchive.findAll({
    where: { id_commande_archive: nonEligibleChildFuture.id }
  });
  assert.ok(
    childPayments.some((payment) =>
      Math.abs(new Date(payment.date_suppression_autorisee).getTime() - childFutureDeletion.getTime()) < 2000
    ),
    'le paiement futur de l’archive non éligible est conservé'
  );

  // Registre : une entrée par archive supprimée, aucune pour les non éligibles.
  assert.equal(await AiStoriesDeletedRegistry.count({ where: { numero_commande: eligibleNumeros } }), 2);
  for (const numero of eligibleNumeros) {
    const registry = await AiStoriesDeletedRegistry.findOne({ where: { numero_commande: numero } });
    assert.ok(registry, `entrée de registre attendue pour ${numero}`);
    assert.equal(registry.numero_commande, numero);
    assert.equal(Number(registry.id_admin), admin.id);
    assert.ok(Number.isFinite(new Date(registry.date_suppression).getTime()));
  }
  assert.equal(await AiStoriesDeletedRegistry.count({ where: { numero_commande: nonEligibleNumeros } }), 0);

  // Audit : une entrée DELETE_AFTER_10_YEARS par archive supprimée, aucune pour les non éligibles.
  const deleteLogs = await AiStoriesAuditLog.findAll({
    where: { action: 'DELETE_AFTER_10_YEARS', id_commande: eligibleNumeros }
  });
  assert.equal(deleteLogs.length, 2);
  for (const log of deleteLogs) {
    assert.ok(eligibleNumeros.includes(log.id_commande));
    assert.equal(Number(log.id_admin), admin.id);
    assert.deepEqual(Object.keys(log.detail).sort(), ['date_suppression', 'numero_commande']);
    assert.equal(log.detail.numero_commande, log.id_commande);
    assert.ok(Number.isFinite(Date.parse(log.detail.date_suppression)));
  }
  assert.equal(
    await AiStoriesAuditLog.count({
      where: { action: 'DELETE_AFTER_10_YEARS', id_commande: nonEligibleNumeros }
    }),
    0
  );
});

test('suppression groupée allOver10Years avec filtres : seules les archives filtrées éligibles sont supprimées', async (t) => {
  const admin = await createUser('ADMIN');
  const prefix = `ARC-ALL10F-${suffix()}`;
  const otherPrefix = `ARC-HORS-${suffix()}`;
  const past = yearsAgo(11);
  const futureDeletion = archiveService.addYears(yearsAgo(4), 10);
  const filterDay = past.toISOString().slice(0, 10);
  const outOfDatePayment = new Date(past.getTime() + 2 * 24 * 60 * 60 * 1000);
  const created = [];

  async function createArchive(numero, {
    type = 'achat',
    deletionDate = past,
    total = '35.00',
    datePaiement = past
  } = {}) {
    const archive = await AiStoriesCommandeArchive.create({
      id_commande_source: 880000000 + Math.floor(Math.random() * 80000000),
      type_commande: type,
      numero_commande: numero,
      statut: 'paid',
      prix_total: total,
      devise: 'EUR',
      date_paiement: datePaiement,
      date_conservation_fin: deletionDate,
      date_archivage: yearsAgo(2),
      date_suppression_autorisee: deletionDate,
      archive_par: 'système'
    });
    await AiStoriesPaiementArchive.create({
      id_commande_archive: archive.id,
      type_commande: type,
      numero_commande: numero,
      montant: total,
      devise: 'EUR',
      date_paiement: datePaiement,
      date_archivage: yearsAgo(2),
      date_suppression_autorisee: deletionDate,
      archive_par: 'système'
    });
    await AiStoriesFactureArchive.create({
      id_commande_archive: archive.id,
      numero_commande: numero,
      numero_facture: `${numero}-F1`,
      date_facture: datePaiement,
      prix_total: total,
      devise: 'EUR',
      snapshot: {},
      date_archivage: yearsAgo(2),
      date_suppression_autorisee: deletionDate,
      archive_par: 'système'
    });
    created.push(archive);
    return archive;
  }

  const matchingPurchase = await createArchive(`${prefix}-ACHAT`);
  const matchingSubscription = await createArchive(`${prefix}-ABO`, { type: 'abonnement' });
  const matchingRecent = await createArchive(`${prefix}-RECENT`, { deletionDate: futureDeletion });
  const otherPurchase = await createArchive(`${otherPrefix}-ACHAT`);
  const outOfAmount = await createArchive(`${prefix}-MONTANT`, { total: '80.00' });
  const outOfDate = await createArchive(`${prefix}-DATE`, { datePaiement: outOfDatePayment });
  const remainingArchives = [
    matchingSubscription,
    matchingRecent,
    otherPurchase,
    outOfAmount,
    outOfDate
  ];
  const ourArchives = [matchingPurchase, ...remainingArchives];
  const ourNumeros = ourArchives.map((archive) => archive.numero_commande);

  t.after(async () => {
    for (const archive of created) {
      const stillExists = await AiStoriesCommandeArchive.findByPk(archive.id);
      if (stillExists) {
        await sequelize.transaction(async (transaction) => {
          await archiveService.deleteArchiveCommandeRows(archive.id, transaction);
        });
      }
    }
    await User.destroy({ where: { id: admin.id } }).catch(() => {});
  });

  const router = require('../routes/aistoriesArchives');
  const server = await startServer(router);
  t.after(() => server.close());
  const adminToken = createSessionToken(admin);

  // Un filtre malformé est refusé et ne doit jamais élargir la suppression.
  const invalidBodies = [
    { body: { ids: [], allOver10Years: true, q: prefix, from: 'invalide' }, status: 400 },
    { body: { ids: [], allOver10Years: true, q: prefix, minAmount: 'abc' }, status: 400 },
    { body: { ids: [], allOver10Years: true, q: prefix, from: '2026-02-01', to: '2026-01-01' }, status: 400 },
    { body: { ids: [], allOver10Years: true, q: prefix, minAmount: 50, maxAmount: 20 }, status: 400 },
    { body: { ids: [], allOver10Years: true, q: prefix, type: 'invalide' }, status: 422 }
  ];
  for (const { body, status } of invalidBodies) {
    const rejected = await request(server.base, 'POST', '/admin/aistories-archives/delete-batch', {
      token: adminToken,
      body
    });
    assert.equal(rejected.status, status, JSON.stringify({ body, response: rejected.data }));
  }
  for (const archive of ourArchives) {
    assert.ok(await AiStoriesCommandeArchive.findByPk(archive.id), `${archive.numero_commande} conservée après filtre invalide`);
  }
  assert.equal(await AiStoriesDeletedRegistry.count({ where: { numero_commande: ourNumeros } }), 0);
  assert.equal(await AiStoriesAuditLog.count({
    where: { action: 'DELETE_AFTER_10_YEARS', id_commande: ourNumeros }
  }), 0);

  const batch = await request(server.base, 'POST', '/admin/aistories-archives/delete-batch', {
    token: adminToken,
    body: {
      ids: [],
      allOver10Years: true,
      q: prefix,
      type: 'achat',
      from: filterDay,
      to: filterDay,
      minAmount: 20,
      maxAmount: 50
    }
  });
  assert.equal(batch.status, 200, JSON.stringify(batch.data));
  assert.equal(batch.data.deleted, 1);
  assert.deepEqual(batch.data.commandes, [{
    id: matchingPurchase.id,
    numero_commande: matchingPurchase.numero_commande
  }]);

  // Seule l'archive qui correspond à tous les filtres ET à la conservation est supprimée.
  assert.equal(await AiStoriesCommandeArchive.findByPk(matchingPurchase.id), null);
  assert.equal(await AiStoriesPaiementArchive.count({ where: { id_commande_archive: matchingPurchase.id } }), 0);
  assert.equal(await AiStoriesFactureArchive.count({ where: { id_commande_archive: matchingPurchase.id } }), 0);
  for (const archive of remainingArchives) {
    assert.ok(await AiStoriesCommandeArchive.findByPk(archive.id), `${archive.numero_commande} conservée`);
    assert.equal(await AiStoriesPaiementArchive.count({ where: { id_commande_archive: archive.id } }), 1);
    assert.equal(await AiStoriesFactureArchive.count({ where: { id_commande_archive: archive.id } }), 1);
  }

  const registryRows = await AiStoriesDeletedRegistry.findAll({ where: { numero_commande: ourNumeros } });
  assert.equal(registryRows.length, 1);
  assert.equal(registryRows[0].numero_commande, matchingPurchase.numero_commande);
  assert.equal(Number(registryRows[0].id_admin), admin.id);
  const auditRows = await AiStoriesAuditLog.findAll({
    where: { action: 'DELETE_AFTER_10_YEARS', id_commande: ourNumeros }
  });
  assert.equal(auditRows.length, 1);
  assert.equal(auditRows[0].id_commande, matchingPurchase.numero_commande);
  assert.equal(Number(auditRows[0].id_admin), admin.id);
});

test('abonnement à plusieurs paiements : liste et compteur utilisent la date effective de suppression', async (t) => {
  const admin = await createUser('ADMIN');
  const owner = await createUser();
  const plan = await Plan.create({
    name: 'Plan multi-paiements',
    slug: `plan-multi-${suffix()}`,
    price: '9.90',
    currency: 'EUR',
    interval: 'month'
  });
  const past = yearsAgo(11);
  const future = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
  const prefix = `ARC-SUB-MULTI-${suffix()}`;

  async function createSubscriptionArchive(numero, paymentDeletionDates) {
    const subscription = await Subscription.create({
      userId: owner.id,
      planId: plan.id,
      status: 'canceled',
      startedAt: yearsAgo(12),
      expiresAt: yearsAgo(4),
      date_paiement: yearsAgo(12),
      date_conservation_fin: archiveService.addYears(yearsAgo(12), 10),
      cancelAtPeriodEnd: false,
      stripeSubscriptionId: `sub_${suffix()}`
    });
    const paymentDates = [yearsAgo(12), yearsAgo(11)];
    const payments = [];
    for (let index = 0; index < paymentDates.length; index += 1) {
      payments.push(await SubscriptionPayment.create({
        subscriptionId: subscription.id,
        stripeInvoiceId: `in_${suffix()}`,
        stripePaymentIntentId: `pi_${suffix()}`,
        amount: '9.90',
        currency: 'EUR',
        paidAt: paymentDates[index]
      }));
    }
    const archive = await AiStoriesCommandeArchive.create({
      id_commande_source: subscription.id,
      type_commande: 'abonnement',
      numero_commande: numero,
      statut: 'canceled',
      prix_total: '19.80',
      devise: 'EUR',
      date_paiement: paymentDates[0],
      date_conservation_fin: past,
      date_archivage: past,
      date_suppression_autorisee: past,
      archive_par: 'système'
    });
    for (let index = 0; index < paymentDates.length; index += 1) {
      await AiStoriesPaiementArchive.create({
        id_commande_archive: archive.id,
        id_paiement_source: payments[index].id,
        type_commande: 'abonnement',
        numero_commande: numero,
        montant: '9.90',
        devise: 'EUR',
        date_paiement: paymentDates[index],
        date_archivage: past,
        date_suppression_autorisee: paymentDeletionDates[index],
        archive_par: 'système'
      });
      await AiStoriesFactureArchive.create({
        id_commande_archive: archive.id,
        id_facture_source: payments[index].id,
        numero_commande: numero,
        numero_facture: `FAC-${suffix()}`,
        date_facture: paymentDates[index],
        prix_total: '9.90',
        devise: 'EUR',
        snapshot: {},
        date_archivage: past,
        date_suppression_autorisee: paymentDeletionDates[index],
        archive_par: 'système'
      });
    }
    return { subscription, archive };
  }

  const futureArchive = await createSubscriptionArchive(`${prefix}-FUTURE`, [past, future]);
  const pastArchive = await createSubscriptionArchive(`${prefix}-PAST`, [past, past]);
  t.after(async () => {
    await cleanupFixture({ subscription: futureArchive.subscription });
    await cleanupFixture({ subscription: pastArchive.subscription, plan, user: owner });
    await User.destroy({ where: { id: admin.id } }).catch(() => {});
  });

  const router = require('../routes/aistoriesArchives');
  const server = await startServer(router);
  t.after(() => server.close());
  const adminToken = createSessionToken(admin);

  const list = await request(server.base, 'GET', `/admin/aistories-archives?q=${encodeURIComponent(prefix)}`, { token: adminToken });
  assert.equal(list.status, 200, JSON.stringify(list.data));
  assert.equal(list.data.items.length, 2);
  const futureItem = list.data.items.find((item) => item.numero_commande === `${prefix}-FUTURE`);
  const pastItem = list.data.items.find((item) => item.numero_commande === `${prefix}-PAST`);
  assert.ok(futureItem);
  assert.ok(pastItem);
  assert.equal(futureItem.supprimable, false, 'un paiement futur bloque la suppression');
  assert.ok(
    Math.abs(new Date(futureItem.date_suppression_autorisee).getTime() - future.getTime()) < 1000,
    'la liste expose la date effective la plus tardive'
  );
  assert.equal(pastItem.supprimable, true);

  const over10 = await request(server.base, 'GET', `/admin/aistories-archives?over10Years=true&q=${encodeURIComponent(prefix)}&limit=1`, { token: adminToken });
  assert.equal(over10.status, 200, JSON.stringify(over10.data));
  assert.equal(over10.data.total, 1, 'le compteur exclut l’abonnement dont un paiement est futur');
  assert.equal(over10.data.items.length, 1);
  assert.equal(over10.data.items[0].numero_commande, `${prefix}-PAST`);

  const detail = await request(server.base, 'GET', `/admin/aistories-archives/${futureArchive.archive.id}`, { token: adminToken });
  assert.equal(detail.status, 200, JSON.stringify(detail.data));
  assert.equal(detail.data.commande.supprimable, false);
  assert.ok(
    Math.abs(new Date(detail.data.commande.date_suppression_autorisee).getTime() - future.getTime()) < 1000
  );

  const batch = await request(server.base, 'POST', '/admin/aistories-archives/delete-batch', {
    token: adminToken,
    body: { allOver10Years: true }
  });
  assert.equal(batch.status, 200, JSON.stringify(batch.data));
  assert.ok(batch.data.deleted >= 1);
  assert.ok(await AiStoriesCommandeArchive.findByPk(futureArchive.archive.id), 'archive avec paiement futur conservée');
  assert.equal(await AiStoriesCommandeArchive.findByPk(pastArchive.archive.id), null, 'archive éligible supprimée');
});

test('archive sans paiement ni facture : la date effective retombe sur celle de la commande (liste et suppression)', async (t) => {
  const admin = await createUser('ADMIN');
  const past = yearsAgo(11);
  const future = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
  const prefix = `ARC-SANS-ENFANTS-${suffix()}`;
  const pastNumber = `${prefix}-PAST`;
  const futureNumber = `${prefix}-FUTURE`;

  async function createEmptyArchive(numero, deletionDate) {
    const idSource = 900000000 + Math.floor(Math.random() * 100000000);
    const archive = await AiStoriesCommandeArchive.create({
      id_commande_source: idSource,
      type_commande: 'achat',
      numero_commande: numero,
      statut: 'paid',
      prix_total: '42.50',
      devise: 'EUR',
      date_paiement: yearsAgo(13),
      date_conservation_fin: deletionDate,
      date_archivage: yearsAgo(2),
      date_suppression_autorisee: deletionDate,
      archive_par: 'système'
    });
    assert.equal(await AiStoriesPaiementArchive.count({ where: { id_commande_archive: archive.id } }), 0);
    assert.equal(await AiStoriesFactureArchive.count({ where: { id_commande_archive: archive.id } }), 0);
    return archive;
  }

  const futureArchive = await createEmptyArchive(futureNumber, future);
  const pastArchive = await createEmptyArchive(pastNumber, past);
  t.after(async () => {
    for (const archive of [futureArchive, pastArchive]) {
      await sequelize.transaction(async (transaction) => {
        await archiveService.deleteArchiveCommandeRows(archive.id, transaction);
      });
    }
    await User.destroy({ where: { id: admin.id } }).catch(() => {});
  });

  const router = require('../routes/aistoriesArchives');
  const server = await startServer(router);
  t.after(() => server.close());
  const adminToken = createSessionToken(admin);

  const list = await request(server.base, 'GET', `/admin/aistories-archives?q=${encodeURIComponent(prefix)}`, { token: adminToken });
  assert.equal(list.status, 200, JSON.stringify(list.data));
  assert.equal(list.data.items.length, 2);
  const futureItem = list.data.items.find((item) => item.numero_commande === futureNumber);
  const pastItem = list.data.items.find((item) => item.numero_commande === pastNumber);
  assert.ok(futureItem);
  assert.ok(pastItem);
  assert.ok(
    Math.abs(new Date(futureItem.date_suppression_autorisee).getTime() - future.getTime()) < 1000,
    'sans lignes enfants, la liste expose la date de la commande pour l’archive future'
  );
  assert.equal(futureItem.supprimable, false);
  assert.ok(
    Math.abs(new Date(pastItem.date_suppression_autorisee).getTime() - past.getTime()) < 1000,
    'sans lignes enfants, la liste expose la date de la commande pour l’archive passée'
  );
  assert.equal(pastItem.supprimable, true);

  const over10 = await request(server.base, 'GET', `/admin/aistories-archives?over10Years=true&q=${encodeURIComponent(prefix)}`, { token: adminToken });
  assert.equal(over10.status, 200, JSON.stringify(over10.data));
  assert.equal(over10.data.total, 1, 'le filtre plus de 10 ans utilise la date de la commande');
  assert.equal(over10.data.items[0].numero_commande, pastNumber);

  const refused = await request(server.base, 'DELETE', `/admin/aistories-archives/${futureArchive.id}`, { token: adminToken });
  assert.equal(refused.status, 409);
  assert.equal(refused.data.code, 'ARCHIVE_DELETION_NOT_ALLOWED');
  assert.ok(refused.data.ineligible.some((entry) =>
    entry.id === futureArchive.id
      && entry.raison === 'conservation_obligatoire'
      && Math.abs(new Date(entry.date_suppression_autorisee).getTime() - future.getTime()) < 1000
  ), 'le refus expose la date de la commande comme date effective');
  assert.ok(await AiStoriesCommandeArchive.findByPk(futureArchive.id), 'archive future conservée');

  const deleted = await request(server.base, 'DELETE', `/admin/aistories-archives/${pastArchive.id}`, { token: adminToken });
  assert.equal(deleted.status, 200, JSON.stringify(deleted.data));
  assert.equal(deleted.data.deleted, 1);
  assert.equal(await AiStoriesCommandeArchive.findByPk(pastArchive.id), null, 'archive passée supprimée avec la date de la commande');
  assert.ok(await AiStoriesDeletedRegistry.findOne({ where: { numero_commande: pastNumber } }));
  assert.ok(await AiStoriesAuditLog.findOne({ where: { action: 'DELETE_AFTER_10_YEARS', id_commande: pastNumber } }));
});

test('routes Archives AI stories réservées aux admins, consultation et export journalisés', async (t) => {
  const fixture = await createPaidOrder({ paidYearsAgo: 4, withInvoice: true });
  const admin = await createUser('ADMIN');
  const reader = await createUser('READER');
  t.after(async () => {
    await cleanupFixture(fixture);
    await User.destroy({ where: { id: admin.id } }).catch(() => {});
    await User.destroy({ where: { id: reader.id } }).catch(() => {});
  });
  const archived = await archiveService.archiveOrderById(fixture.order.id, { backupRunner: fakeBackupOk() });
  assert.equal(archived.archived, true);

  const router = require('../routes/aistoriesArchives');
  const server = await startServer(router);
  t.after(() => server.close());
  const adminToken = createSessionToken(admin);
  const readerToken = createSessionToken(reader);

  assert.equal((await request(server.base, 'GET', '/admin/aistories-archives')).status, 401);
  assert.equal((await request(server.base, 'GET', '/admin/aistories-archives', { token: readerToken })).status, 403);
  assert.equal((await request(server.base, 'GET', '/admin/aistories-archives/export.csv', { token: readerToken })).status, 403);
  assert.equal((await request(server.base, 'POST', '/admin/aistories-archives/delete-batch', {
    token: readerToken,
    body: { ids: [archived.archiveId] }
  })).status, 403);

  const list = await request(server.base, 'GET', `/admin/aistories-archives?q=${encodeURIComponent(fixture.order.orderNumber)}`, { token: adminToken });
  assert.equal(list.status, 200, JSON.stringify(list.data));
  assert.equal(list.data.items.length, 1);
  assert.equal(list.data.items[0].numero_commande, fixture.order.orderNumber);
  assert.equal(Number(list.data.items[0].prix_total), 42.5);
  assert.ok(list.data.lastBackup);

  const detail = await request(server.base, 'GET', `/admin/aistories-archives/${archived.archiveId}`, { token: adminToken });
  assert.equal(detail.status, 200, JSON.stringify(detail.data));
  assert.equal(detail.data.commande.numero_commande, fixture.order.orderNumber);
  assert.equal(detail.data.factures.length, 1);
  assert.ok(await AiStoriesAuditLog.findOne({
    where: { action: 'ARCHIVE_VIEW', id_commande: fixture.order.orderNumber }
  }));

  const invoice = await request(server.base, 'GET', `/admin/aistories-archives/${archived.archiveId}/facture`, { token: adminToken });
  assert.equal(invoice.status, 200);
  assert.match(invoice.headers.get('content-type') || '', /application\/pdf/);
  assert.ok(Buffer.from(invoice.data, 'binary').subarray(0, 5).toString('latin1') === '%PDF-');

  const csv = await request(server.base, 'GET', `/admin/aistories-archives/export.csv?ids=${archived.archiveId}`, { token: adminToken });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type') || '', /text\/csv/);
  assert.ok(String(csv.data).includes(fixture.order.orderNumber));
  assert.ok(await AiStoriesAuditLog.findOne({
    where: { action: 'ARCHIVE_EXPORT', id_admin: admin.id }
  }));

  const refused = await request(server.base, 'DELETE', `/admin/aistories-archives/${archived.archiveId}`, { token: adminToken });
  assert.equal(refused.status, 409);
  assert.equal(refused.data.code, 'ARCHIVE_DELETION_NOT_ALLOWED');
});

test('commande remboursée avec demande de remboursement : archivage possible, historique conservé', async (t) => {
  const fixture = await createPaidOrder({ paidYearsAgo: 4 });
  const paidMinor = Math.round(Number(fixture.order.total) * 100);
  const reason = await models.RefundReason.create({
    code: `archive_refund_${suffix()}`,
    category: 'commercial_gesture',
    translations: { ar: 'بادرة', en: 'Gesture', fr: 'Geste' },
    prorationBasis: 'none',
    isActive: true,
    sortOrder: 999
  });
  const refundRequest = await models.RefundRequest.create({
    userId: fixture.user.id,
    targetType: 'order',
    orderId: fixture.order.id,
    targetReference: fixture.order.orderNumber,
    reasonId: reason.id,
    reasonCode: reason.code,
    reasonSnapshot: { code: reason.code, category: reason.category, translations: reason.translations, prorationBasis: 'none', legalWindowDays: null },
    status: 'refunded',
    requestedByRole: 'admin',
    currency: 'EUR',
    paidMinor,
    paidAmount: fixture.order.total,
    usageSnapshot: {},
    proposedMinor: paidMinor,
    proposedAmount: fixture.order.total,
    deductionMinor: 0,
    deductionAmount: '0.00',
    calculationBreakdown: { targetType: 'order', paidMinor, proposedMinor: paidMinor, remainingMinor: 0, basis: 'none', category: reason.category, lines: [] },
    finalMinor: paidMinor,
    finalAmount: fixture.order.total,
    provider: 'stripe',
    providerRefundId: `re_archive_${suffix()}`,
    effects: { providerCalled: true },
    decidedAt: new Date()
  });
  t.after(async () => {
    await models.RefundRequestEvent.destroy({ where: { refundRequestId: refundRequest.id } }).catch(() => {});
    await models.RefundRequest.destroy({ where: { id: refundRequest.id } }).catch(() => {});
    await models.RefundReason.destroy({ where: { id: reason.id } }).catch(() => {});
    await cleanupFixture(fixture);
  });

  await fixture.order.update({ status: 'refunded', refundedAmount: fixture.order.total });
  const archived = await archiveService.archiveOrderById(fixture.order.id, { skipBackup: true });
  assert.equal(archived.archived, true, JSON.stringify(archived));
  assert.equal(await StoreOrder.findByPk(fixture.order.id), null, 'source déplacée par l’archivage');
  const archiveRow = await AiStoriesCommandeArchive.findByPk(archived.archiveId);
  assert.ok(archiveRow);
  assert.equal(Number(archiveRow.prix_total).toFixed(2), Number(fixture.order.total).toFixed(2));
  const kept = await models.RefundRequest.findByPk(refundRequest.id);
  assert.ok(kept, 'historique de remboursement conservé');
  assert.equal(kept.orderId, null, 'clé étrangère libérée sans bloquer l’archivage');
  assert.equal(kept.targetReference, fixture.order.orderNumber);
  assert.equal(kept.status, 'refunded');
  assert.equal(Number(kept.finalAmount).toFixed(2), Number(fixture.order.total).toFixed(2));
});

test('backup : comptage des lignes du dump et vérification des tables d’archive', async (t) => {
  const backup = require('../../scripts/backup-all.cjs');
  const dump = [
    "INSERT INTO `aistories_commandes_archive` VALUES (1,'a(b);c','x\\'y'),(2,'z',NULL);",
    "INSERT INTO `aistories_commandes_archive` VALUES (3,'q',NULL);"
  ].join('\n');
  assert.equal(backup.countDumpRows(dump, 'aistories_commandes_archive'), 3);
  assert.equal(backup.countDumpRows(dump, 'aistories_paiements_archive'), 0);

  const fixture = await createPaidOrder({ paidYearsAgo: 4 });
  t.after(() => cleanupFixture(fixture));
  const archived = await archiveService.archiveOrderById(fixture.order.id, { backupRunner: fakeBackupOk() });
  assert.equal(archived.archived, true);

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aistories-backup-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const settings = {
    host: process.env.MYSQL_HOST || 'localhost',
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER,
    password: process.env.MYSQL_PASSWORD || '',
    name: process.env.MYSQL_DATABASE
  };
  const mysqldump = findMysqlBinary('mysqldump', 'MYSQLDUMP_PATH');
  const defaults = await writeMysqlDefaultsFile(settings);
  const dumpFile = path.join(directory, 'archives.sql');
  try {
    const result = spawnSync(mysqldump, [
      `--defaults-extra-file=${defaults.file}`,
      '--single-transaction',
      '--quick',
      '--skip-triggers',
      '--no-tablespaces',
      '--hex-blob',
      '--default-character-set=utf8mb4',
      `--result-file=${dumpFile}`,
      settings.name,
      ...backup.ARCHIVE_TABLES
    ], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
  } finally {
    await defaults.cleanup();
  }
  const verification = await backup.verifyArchiveBackup(dumpFile, settings);
  assert.equal(verification.match, true, JSON.stringify(verification.counts));
  assert.ok(verification.counts.aistories_commandes_archive.db >= 1);
  assert.equal(
    verification.counts.aistories_commandes_archive.db,
    verification.counts.aistories_commandes_archive.dump
  );

  const fakeDump = path.join(directory, 'fake.sql');
  fs.writeFileSync(fakeDump, backup.ARCHIVE_TABLES.map((table) => `CREATE TABLE \`${table}\` (id INT);`).join('\n'));
  const mismatch = await backup.verifyArchiveBackup(fakeDump, settings);
  assert.equal(mismatch.match, false);
  assert.equal(mismatch.counts.aistories_commandes_archive.match, false);
});

test('indicateur backup : le local reste valide si seul le distant échoue', () => {
  const file = path.join(os.tmpdir(), `backup-status-${suffix()}.json`);
  fs.writeFileSync(file, JSON.stringify({
    at: new Date().toISOString(),
    ok: false,
    remote: 'b2crypt:',
    dumps: [{ file: 'aiStories-test.sql' }],
    problems: ['Copie hors site impossible (b2crypt:aistories).']
  }));
  const previous = process.env.BACKUP_STATUS_FILE;
  process.env.BACKUP_STATUS_FILE = file;
  try {
    const { readBackupDetails } = require('../services/backupHealth');
    const details = readBackupDetails();
    assert.equal(details.local.ok, true);
    assert.equal(details.remote.ok, false);
  } finally {
    if (previous === undefined) delete process.env.BACKUP_STATUS_FILE;
    else process.env.BACKUP_STATUS_FILE = previous;
    fs.rmSync(file, { force: true });
  }
});

test('runArchiveJob avec des listes vides ne sélectionne rien', async () => {
  const result = await archiveService.runArchiveJob({ orderIds: [], subscriptionIds: [], log: null });
  assert.equal(result.archivedOrders, 0);
  assert.equal(result.archivedSubscriptions, 0);
  assert.equal(result.results.length, 0);
});

test('restauration : refuse un dump qui contient USE ou CREATE DATABASE', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aistories-restore-guard-'));
  try {
    const dumpFile = path.join(directory, 'unsafe.sql');
    fs.writeFileSync(dumpFile, '-- dump\nUSE autre_base;\n');
    const restore = require('../utils/aistoriesArchiveRestore');
    await assert.rejects(
      () => restore.restoreArchivesFromDump({
        dumpFile,
        targetDatabase: process.env.MYSQL_DATABASE,
        reapply: false
      }),
      /Dump refusé/
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('restauration locale et distante : registre des suppressions réappliqué', async (t) => {
  const admin = await createUser('ADMIN');
  const localFixture = await createPaidOrder({ paidYearsAgo: 11 });
  const remoteFixture = await createPaidOrder({ paidYearsAgo: 11 });
  t.after(async () => {
    await cleanupFixture(localFixture);
    await cleanupFixture(remoteFixture);
    await User.destroy({ where: { id: admin.id } }).catch(() => {});
  });

  const localArchive = await archiveService.archiveOrderById(localFixture.order.id, { backupRunner: fakeBackupOk() });
  const remoteArchive = await archiveService.archiveOrderById(remoteFixture.order.id, { backupRunner: fakeBackupOk() });
  assert.equal(localArchive.archived, true);
  assert.equal(remoteArchive.archived, true);

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aistories-restore-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const settings = {
    host: process.env.MYSQL_HOST || 'localhost',
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER,
    password: process.env.MYSQL_PASSWORD || '',
    name: process.env.MYSQL_DATABASE
  };
  const backup = require('../../scripts/backup-all.cjs');
  const mysqldump = findMysqlBinary('mysqldump', 'MYSQLDUMP_PATH');
  const defaults = await writeMysqlDefaultsFile(settings);
  const dumpFile = path.join(directory, 'local-archives.sql');
  try {
    const result = spawnSync(mysqldump, [
      `--defaults-extra-file=${defaults.file}`,
      '--single-transaction',
      '--quick',
      '--skip-triggers',
      '--no-tablespaces',
      '--hex-blob',
      '--default-character-set=utf8mb4',
      `--result-file=${dumpFile}`,
      settings.name,
      ...backup.ARCHIVE_TABLES
    ], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
  } finally {
    await defaults.cleanup();
  }

  // Suppression après 10 ans : les archives sont retirées, le registre reste.
  await archiveService.deleteArchivedCommandes({ ids: [localArchive.archiveId], adminId: admin.id });
  await archiveService.deleteArchivedCommandes({ ids: [remoteArchive.archiveId], adminId: admin.id });
  assert.equal(await AiStoriesCommandeArchive.findByPk(localArchive.archiveId), null);
  assert.equal(await AiStoriesCommandeArchive.findByPk(remoteArchive.archiveId), null);
  assert.ok(await AiStoriesDeletedRegistry.findOne({ where: { numero_commande: localFixture.order.orderNumber } }));
  assert.ok(await AiStoriesDeletedRegistry.findOne({ where: { numero_commande: remoteFixture.order.orderNumber } }));

  const restore = require('../utils/aistoriesArchiveRestore');
  const localResult = await restore.restoreFromBackup({
    source: 'local',
    backupDirectory: directory,
    targetDatabase: process.env.MYSQL_DATABASE,
    reapply: true
  });
  assert.equal(localResult.registryRemoved >= 2, true, JSON.stringify(localResult));
  assert.equal(await AiStoriesCommandeArchive.findByPk(localArchive.archiveId), null, 'commande locale non ressuscitée');
  assert.equal(await AiStoriesCommandeArchive.findByPk(remoteArchive.archiveId), null, 'commande distante non ressuscitée');
  assert.ok(await AiStoriesAuditLog.findOne({ where: { action: 'RESTORE' } }));

  // Restauration distante : le dump est « téléchargé » par un double local.
  const remoteDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'aistories-restore-remote-'));
  t.after(() => fs.rmSync(remoteDirectory, { recursive: true, force: true }));
  const remoteResult = await restore.restoreFromBackup({
    source: 'remote',
    remote: 'b2crypt:',
    remoteFolder: 'aistories',
    backupDirectory: remoteDirectory,
    targetDatabase: process.env.MYSQL_DATABASE,
    reapply: true,
    remoteDownloader: ({ localDirectory }) => {
      fs.mkdirSync(localDirectory, { recursive: true });
      const target = path.join(localDirectory, 'remote-archives.sql');
      fs.copyFileSync(dumpFile, target);
      return target;
    }
  });
  assert.equal(remoteResult.registryRemoved >= 2, true, JSON.stringify(remoteResult));
  assert.equal(await AiStoriesCommandeArchive.findByPk(localArchive.archiveId), null);
  assert.equal(await AiStoriesCommandeArchive.findByPk(remoteArchive.archiveId), null);
  const restoreLogs = await AiStoriesAuditLog.findAll({ where: { action: 'RESTORE' } });
  assert.ok(restoreLogs.some((log) => log.detail?.source === 'remote'));
});
