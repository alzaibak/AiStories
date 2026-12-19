'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const express = require('express');
const { PDFDocument } = require('pdf-lib');
process.env.JWT_SECRET_KEY = process.env.JWT_SECRET_KEY || 'invoice-test-secret-'.repeat(4);
const models = require('../models');
const archiveService = require('../utils/aistoriesArchives');
const email = require('../utils/email');
const {
  getOrCreateOrderInvoice,
  invoiceNumberFor,
  orderConfirmationAttachment
} = require('../utils/orderInvoice');

const { User, Book, StoreOrder, StoreOrderItem, ScheduledReminder } = models;

function suffix() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

async function createOrder({ title, quantity = 2, unitPrice = '12.40', shipping = '5.00' }) {
  const tag = suffix();
  const user = await User.create({
    email: `invoice-${tag}@example.test`,
    firstName: 'Yasmine',
    lastName: 'B.',
    passwordHash: 'invoice-test-hash',
    role: 'READER',
    status: 'ACTIVE',
    language: 'fr',
    emailVerifiedAt: new Date()
  });
  const book = await Book.create({
    title,
    slug: `invoice-book-${tag}`,
    description: 'Livre de test pour la facture.',
    format: 'ebook',
    availabilityMode: 'digital_only',
    price: unitPrice,
    currency: 'EUR',
    status: 'published',
    isPublished: true
  });
  const subtotal = (Number(unitPrice) * quantity).toFixed(2);
  const total = (Number(subtotal) + Number(shipping)).toFixed(2);
  const order = await StoreOrder.create({
    userId: user.id,
    orderNumber: `INV-${tag}`,
    status: 'paid',
    paymentProvider: 'stripe',
    currency: 'EUR',
    subtotal,
    shippingAmount: shipping,
    total,
    paidAt: new Date(),
    shippingAddress: {
      name: 'Yasmine B.',
      line1: '12 rue des Oliviers',
      postalCode: '75011',
      city: 'Paris',
      country: 'France'
    }
  });
  await StoreOrderItem.create({
    orderId: order.id,
    bookId: book.id,
    quantity,
    unitPrice,
    formatSnapshot: 'ebook',
    language: 'fr',
    titleSnapshot: title
  });
  return { user, book, order };
}

async function cleanup(rows) {
  for (const row of rows) {
    if (!row?.order) continue;
    await ScheduledReminder.destroy({
      where: {
        dedupeKey: [
          `invoice-test:${row.order.id}`,
          `order-shipped:${row.order.id}:${row.user.id}`
        ]
      }
    });
    // Commande payée protégée : passer par le retrait source prévu par l'archivage
    // (drapeau de session + options.aistoriesArchiveMove), qui laisse la base
    // supprimer en cascade la facture et les lignes de commande.
    await models.sequelize.transaction(async (transaction) => {
      await archiveService.deleteSourceOrder(row.order.id, transaction);
    });
    if (row.book) await Book.destroy({ where: { id: row.book.id } });
    if (row.user) await User.destroy({ where: { id: row.user.id } });
  }
}

test('facture PDF : contenu figé, numéro séquentiel et unique', async (t) => {
  const first = await createOrder({ title: 'Les jardins de Cordoue' });
  const second = await createOrder({ title: 'Le secret de la lanterne', quantity: 1, unitPrice: '18.00', shipping: '0.00' });
  t.after(() => cleanup([first, second]));

  const invoice = await getOrCreateOrderInvoice(first.order.id);
  const repeated = await getOrCreateOrderInvoice(first.order.id);
  assert.equal(repeated.id, invoice.id, 'une commande garde une seule facture');
  assert.equal(repeated.number, invoice.number, 'le numéro ne change pas');
  assert.match(invoice.number, /^IS-\d{4}-\d{6}$/);
  assert.equal(invoice.number, invoiceNumberFor(invoice));

  assert.equal(invoice.snapshot.buyer.name, 'Yasmine B.');
  assert.equal(invoice.snapshot.buyer.email, first.user.email);
  assert.equal(invoice.snapshot.items.length, 1);
  assert.equal(invoice.snapshot.items[0].title, 'Les jardins de Cordoue');
  assert.equal(invoice.snapshot.items[0].quantity, 2);
  assert.equal(invoice.snapshot.items[0].unitPrice, '12.40');
  assert.equal(invoice.snapshot.items[0].lineTotal, '24.80');
  assert.equal(invoice.snapshot.totals.subtotal, '24.80');
  assert.equal(invoice.snapshot.totals.shipping, '5.00');
  assert.equal(invoice.snapshot.totals.total, '29.80');

  // Une modification ultérieure de la commande ne réécrit pas la facture émise.
  await first.order.update({ total: '99.00' });
  const untouched = await getOrCreateOrderInvoice(first.order.id);
  assert.equal(untouched.snapshot.totals.total, '29.80');
  await first.order.update({ total: '29.80' });

  const other = await getOrCreateOrderInvoice(second.order.id);
  assert.notEqual(other.number, invoice.number, 'deux commandes ont deux numéros');
  const sequence = (value) => Number(String(value).split('-').at(-1));
  assert.ok(sequence(other.number) > sequence(invoice.number), 'les numéros sont croissants');

  const { attachment } = await orderConfirmationAttachment(first.order.id);
  assert.equal(attachment.filename, `facture-${invoice.number}.pdf`);
  assert.equal(attachment.contentType, 'application/pdf');
  assert.ok(Buffer.isBuffer(attachment.content));
  assert.ok(attachment.content.subarray(0, 5).toString('latin1') === '%PDF-');

  const document = await PDFDocument.load(attachment.content);
  assert.equal(document.getPageCount(), 1);
  assert.equal(document.getTitle(), `Facture ${invoice.number}`);
  const subject = String(document.getSubject() || '');
  const keywords = String(document.getKeywords() || '');
  assert.ok(subject.includes(first.order.orderNumber), 'référence de commande dans le PDF');
  assert.ok(subject.includes('29.80 EUR'), 'total dans le PDF');
  assert.ok(keywords.includes(invoice.number), 'numéro dans les métadonnées');
  assert.ok(keywords.includes('Les jardins de Cordoue'), 'titre de la ligne dans le PDF');
  assert.ok(keywords.includes(first.user.email), 'acheteur dans le PDF');
});

test('la facture n’est téléchargeable que par le propriétaire de la commande', async (t) => {
  const owner = await createOrder({ title: 'Facture privée' });
  const stranger = await createOrder({ title: 'Commande d’un autre lecteur' });
  t.after(() => cleanup([owner, stranger]));

  const { router: paymentsRouter } = require('../routes/payments');
  const { createSessionToken } = require('../utils/sessionToken');
  const { apiErrorResponse, requestLanguage } = require('../utils/apiErrors');
  const app = express();
  app.use(express.json());
  app.use('/api/v1', paymentsRouter);
  app.use('/api/v1', (req, res) => res.status(404).json({ message: 'Route API introuvable.' }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const response = apiErrorResponse(error, requestLanguage(req));
    res.status(response.status).json(response.body);
  });
  const server = http.createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeIdleConnections?.();
    setTimeout(() => server.closeAllConnections?.(), 50);
  }));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const ownerToken = createSessionToken(owner.user);
  const strangerToken = createSessionToken(stranger.user);
  const get = (path, token) => fetch(`${base}${path}`, {
    headers: {
      'Accept-Language': 'fr',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    signal: AbortSignal.timeout(15000)
  });

  const own = await get(`/orders/${owner.order.id}/invoice`, ownerToken);
  assert.equal(own.status, 200);
  assert.match(own.headers.get('content-type') || '', /application\/pdf/);
  assert.match(own.headers.get('content-disposition') || '', /attachment; filename="facture-IS-\d{4}-\d{6}\.pdf"/);
  const pdf = Buffer.from(await own.arrayBuffer());
  assert.equal(pdf.subarray(0, 5).toString('latin1'), '%PDF-');
  const document = await PDFDocument.load(pdf);
  assert.match(document.getTitle() || '', /^Facture IS-\d{4}-\d{6}$/);

  // Un autre lecteur ne doit ni obtenir le PDF ni apprendre que la commande existe.
  const foreign = await get(`/orders/${owner.order.id}/invoice`, strangerToken);
  assert.equal(foreign.status, 404);
  assert.equal((await foreign.json()).code, 'ORDER_NOT_FOUND');

  // Visiteur non connecté.
  const guest = await get(`/orders/${owner.order.id}/invoice`);
  assert.equal(guest.status, 401);
});

test('le passage au statut shipped met en file l’e-mail d’expédition avec la facture', async (t) => {
  const row = await createOrder({ title: 'Commande à expédier' });
  await StoreOrderItem.update({ formatSnapshot: 'print' }, { where: { orderId: row.order.id } });
  const admin = await User.create({
    email: `ship-admin-${suffix()}@example.test`,
    firstName: 'Admin',
    lastName: 'Test',
    passwordHash: 'invoice-test-hash',
    role: 'ADMIN',
    status: 'ACTIVE',
    language: 'fr',
    emailVerifiedAt: new Date()
  });
  t.after(async () => {
    await cleanup([row]);
    await User.destroy({ where: { id: admin.id } });
  });

  const { router: paymentsRouter } = require('../routes/payments');
  const { createSessionToken } = require('../utils/sessionToken');
  const { apiErrorResponse, requestLanguage } = require('../utils/apiErrors');
  const app = express();
  app.use(express.json());
  app.use('/api/v1', paymentsRouter);
  app.use('/api/v1', (req, res) => res.status(404).json({ message: 'Route API introuvable.' }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const response = apiErrorResponse(error, requestLanguage(req));
    res.status(response.status).json(response.body);
  });
  const server = http.createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeIdleConnections?.();
    setTimeout(() => server.closeAllConnections?.(), 50);
  }));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const token = createSessionToken(admin);
  const patchFulfillment = (body) => fetch(`${base}/admin/store-orders/${row.order.id}/fulfillment`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'Accept-Language': 'fr',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000)
  });

  const processing = await patchFulfillment({ fulfillmentStatus: 'processing' });
  assert.equal(processing.status, 200);
  assert.equal(await ScheduledReminder.count({
    where: { dedupeKey: `order-shipped:${row.order.id}:${row.user.id}` }
  }), 0, 'aucun e-mail avant l’expédition');

  const shipped = await patchFulfillment({ fulfillmentStatus: 'shipped', trackingNumber: 'SUIVI-42' });
  assert.equal(shipped.status, 200);
  const shippedOrder = await shipped.json();
  assert.equal(shippedOrder.fulfillmentStatus, 'shipped');
  assert.ok(shippedOrder.shippedAt);

  const queued = await ScheduledReminder.findOne({
    where: { dedupeKey: `order-shipped:${row.order.id}:${row.user.id}` }
  });
  assert.ok(queued, 'l’e-mail d’expédition est dans la file');
  assert.equal(queued.code, 'order_shipped');
  assert.equal(queued.preferenceCategory, 'transactional');
  assert.equal(queued.status, 'pending');
  assert.equal(queued.metadata.orderId, row.order.id);
  assert.equal(queued.metadata.trackingNumber, 'SUIVI-42');
  assert.equal(queued.metadata.attachInvoice, true);
  assert.equal(queued.metadata.currency, 'EUR');
  assert.match(queued.metadata.actionUrl, new RegExp(`/fr/orders/${row.order.id}/thank-you$`));

  const repeated = await patchFulfillment({ fulfillmentStatus: 'shipped', trackingNumber: 'SUIVI-42' });
  assert.equal(repeated.status, 200);
  assert.equal(await ScheduledReminder.count({
    where: { code: 'order_shipped', dedupeKey: `order-shipped:${row.order.id}:${row.user.id}` }
  }), 1, 'un seul e-mail pour la même expédition');
});

test('les e-mails de commande joignent la facture avec le même numéro', async (t) => {
  const row = await createOrder({ title: 'Un titre arabe : حكاية القمر' });
  t.after(() => cleanup([row]));

  const fakeUser = {
    id: row.user.id,
    email: row.user.email,
    firstName: 'Yasmine',
    lastName: 'B.',
    language: 'fr',
    emailPreferences: {}
  };
  const reminder = {
    id: 1,
    userId: fakeUser.id,
    code: 'order_confirmation',
    preferenceCategory: 'transactional',
    status: 'pending',
    attempts: 0,
    scheduledAt: new Date(Date.now() - 60_000),
    metadata: {
      orderId: row.order.id,
      attachInvoice: true,
      firstName: fakeUser.firstName,
      orderIdDisplay: row.order.id,
      actionUrl: 'http://127.0.0.1:8080/fr/orders/1/thank-you'
    },
    async update(values) {
      Object.assign(this, values);
    }
  };
  const shippedReminder = {
    id: 2,
    userId: fakeUser.id,
    code: 'order_shipped',
    preferenceCategory: 'transactional',
    status: 'pending',
    attempts: 0,
    scheduledAt: new Date(Date.now() - 60_000),
    metadata: {
      orderId: row.order.id,
      attachInvoice: true,
      trackingNumber: 'SUIVI-42',
      actionUrl: 'http://127.0.0.1:8080/fr/orders/1/thank-you'
    },
    async update(values) {
      Object.assign(this, values);
    }
  };
  const original = {
    user: models.User,
    scheduledReminder: models.ScheduledReminder,
    transaction: models.sequelize.transaction,
    sendTemplateEmail: email.sendTemplateEmail
  };
  const captured = [];
  models.User = { findByPk: async () => fakeUser };
  models.ScheduledReminder = {
    async findAll() { return [{ id: reminder.id }, { id: shippedReminder.id }]; },
    async findByPk(id) { return id === reminder.id ? reminder : shippedReminder; }
  };
  models.sequelize.transaction = async () => ({
    LOCK: { UPDATE: 'UPDATE' },
    finished: false,
    async commit() { this.finished = true; },
    async rollback() { this.finished = true; }
  });
  email.sendTemplateEmail = async (options) => {
    captured.push(options);
    return true;
  };

  try {
    // Import après les doublures : le processeur capture `sendTemplateEmail`.
    const { processDueReminders } = require('../utils/reminders');
    const result = await processDueReminders({ now: new Date() });
    assert.equal(result.sent, 2);
    assert.equal(reminder.status, 'sent');
    assert.equal(shippedReminder.status, 'sent');
    const confirmation = captured.find((options) => options.templateCode === 'order_confirmation');
    const shipping = captured.find((options) => options.templateCode === 'order_shipped');
    assert.ok(confirmation);
    assert.ok(shipping);
    assert.equal(confirmation.attachments.length, 1, 'la confirmation porte la facture');
    assert.match(confirmation.attachments[0].filename, /^facture-IS-\d{4}-\d{6}\.pdf$/);
    assert.equal(confirmation.variables.invoiceNumber, confirmation.attachments[0].filename
      .replace(/^facture-/, '')
      .replace(/\.pdf$/, ''));
    assert.equal(shipping.attachments.length, 1, 'l’expédition porte la facture');
    assert.equal(shipping.attachments[0].filename, confirmation.attachments[0].filename, 'même facture');
    assert.equal(shipping.variables.invoiceNumber, confirmation.variables.invoiceNumber);
    assert.equal(shipping.variables.trackingNumber, 'SUIVI-42');

    const invoice = await getOrCreateOrderInvoice(row.order.id);
    assert.equal(confirmation.variables.invoiceNumber, invoice.number);
    const document = await PDFDocument.load(confirmation.attachments[0].content);
    assert.equal(document.getTitle(), `Facture ${invoice.number}`);
    assert.ok(String(document.getKeywords() || '').includes('حكاية القمر'), 'titre arabe présent');
    const shippingDocument = await PDFDocument.load(shipping.attachments[0].content);
    assert.equal(shippingDocument.getTitle(), `Facture ${invoice.number}`);
    assert.ok(String(shippingDocument.getKeywords() || '').includes('حكاية القمر'), 'titre arabe présent dans l’expédition');
  } finally {
    models.User = original.user;
    models.ScheduledReminder = original.scheduledReminder;
    models.sequelize.transaction = original.transaction;
    email.sendTemplateEmail = original.sendTemplateEmail;
  }
});

