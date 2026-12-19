'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const fetch = require('./support/localFetch');

const { app } = require('../index');
const models = require('../models');
const {
  PrivateDocument,
  StoreOrder,
  ReturnRequest,
  User,
  AuditLog
} = models;
const archiveService = require('../utils/aistoriesArchives');
const { createSessionToken } = require('../utils/sessionToken');
const { localStoragePath } = require('../utils/documentStorage');

let server;
let baseUrl;
let storageRoot;
let previousStorageRoot;
let admin;
let reader;
let adminToken;
let readerToken;
let order;
let returnRequest;

function suffix() {
  return crypto.randomUUID().slice(0, 8);
}

async function request(pathname, { token, method = 'GET', body, headers = {} } = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers
    },
    ...(body !== undefined ? { body } : {})
  });
  const text = await response.text();
  let payload = null;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = text; }
  return { response, payload };
}

function uploadForm({ entityType, entityId, fileName = 'facture.pdf', content = '%PDF-1.4\nprivate document' }) {
  const form = new FormData();
  form.append('file', new Blob([Buffer.from(content)], { type: 'application/pdf' }), fileName);
  form.append('entityType', entityType);
  form.append('entityId', String(entityId));
  return form;
}

test.before(async () => {
  storageRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'private-documents-'));
  previousStorageRoot = process.env.STORAGE_LOCAL_DIRECTORY;
  process.env.STORAGE_DRIVER = 'local';
  process.env.STORAGE_LOCAL_DIRECTORY = storageRoot;

  const tag = suffix();
  admin = await User.create({
    email: `documents-admin-${tag}@example.test`,
    firstName: 'Admin',
    lastName: 'Documents',
    passwordHash: 'documents-test-hash',
    role: 'ADMIN',
    status: 'ACTIVE',
    language: 'fr',
    emailVerifiedAt: new Date()
  });
  reader = await User.create({
    email: `documents-reader-${tag}@example.test`,
    firstName: 'Yasmine',
    lastName: 'Client',
    passwordHash: 'documents-test-hash',
    role: 'READER',
    status: 'ACTIVE',
    language: 'fr',
    emailVerifiedAt: new Date()
  });
  adminToken = createSessionToken(admin);
  readerToken = createSessionToken(reader);
  order = await StoreOrder.create({
    userId: reader.id,
    orderNumber: `DOC-${tag}`,
    status: 'paid',
    currency: 'EUR',
    subtotal: '10.00',
    total: '10.00'
  });
  returnRequest = await ReturnRequest.create({
    rmaNumber: `RMA-DOC-${tag}`,
    orderId: order.id,
    userId: reader.id,
    reason: 'damaged'
  });

  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;
});

test.after(async () => {
  if (order) await PrivateDocument.destroy({ where: { entityType: 'order', entityId: order.id } });
  if (returnRequest) await PrivateDocument.destroy({ where: { entityType: 'return', entityId: returnRequest.id } });
  if (reader) await PrivateDocument.destroy({ where: { entityType: 'customer', entityId: reader.id } });
  if (order) {
    // Commande payée protégée : passer par le retrait source prévu par l'archivage
    // (drapeau de session + options.aistoriesArchiveMove), qui laisse la base
    // supprimer en cascade la demande de retour liée.
    await models.sequelize.transaction(async (transaction) => {
      await archiveService.deleteSourceOrder(order.id, transaction);
    });
  }
  if (reader) await AuditLog.destroy({ where: { userId: reader.id } });
  if (admin) {
    await AuditLog.destroy({ where: { userId: admin.id } });
    await User.destroy({ where: { id: admin.id } });
  }
  if (reader) await User.destroy({ where: { id: reader.id } });
  if (server) await new Promise((resolve) => server.close(resolve));
  if (previousStorageRoot === undefined) delete process.env.STORAGE_LOCAL_DIRECTORY;
  else process.env.STORAGE_LOCAL_DIRECTORY = previousStorageRoot;
  if (storageRoot) await fs.rm(storageRoot, { recursive: true, force: true }).catch(() => {});
});

test('dépose, liste, télécharge et supprime un document privé de commande', async () => {
  const content = '%PDF-1.4\nfacture privée de commande';
  const uploaded = await request('/admin/documents', {
    token: adminToken,
    method: 'POST',
    body: uploadForm({ entityType: 'order', entityId: order.id, fileName: 'facture test.pdf', content })
  });
  assert.equal(uploaded.response.status, 201);
  const document = uploaded.payload.document;
  assert.ok(document.id > 0);
  assert.equal(document.entityType, 'order');
  assert.equal(document.entityId, order.id);
  assert.equal(document.fileName, 'facture test.pdf');
  assert.equal(document.mimeType, 'application/pdf');
  assert.equal(document.fileSize, Buffer.byteLength(content));

  const stored = await PrivateDocument.findByPk(document.id);
  assert.equal(stored.storageKey.startsWith('local/private-documents/'), true);
  assert.equal(await fs.readFile(localStoragePath(stored.storageKey), 'utf8'), content);
  const auditUpload = await AuditLog.findOne({ where: { action: 'UPLOAD_PRIVATE_DOCUMENT', entityId: String(document.id) } });
  assert.ok(auditUpload);

  const listed = await request(`/admin/documents?entityType=order&entityId=${order.id}`, { token: adminToken });
  assert.equal(listed.response.status, 200);
  assert.equal(listed.payload.items.length, 1);
  assert.equal(listed.payload.items[0].id, document.id);

  const targets = await request('/admin/documents/targets?entityType=order', { token: adminToken });
  assert.equal(targets.response.status, 200);
  assert.ok(targets.payload.items.some((item) => item.id === order.id));

  const download = await request(`/admin/documents/${document.id}/download`, { token: adminToken });
  assert.equal(download.response.status, 200);
  assert.equal(download.response.headers.get('content-type'), 'application/pdf');
  assert.match(download.response.headers.get('content-disposition') || '', /^attachment;.*facture test\.pdf/);
  assert.equal(download.response.buffer.toString('utf8'), content);

  const forbidden = await request(`/admin/documents/${document.id}/download`, { token: readerToken });
  assert.equal(forbidden.response.status, 403);

  const deleted = await request(`/admin/documents/${document.id}`, { token: adminToken, method: 'DELETE' });
  assert.equal(deleted.response.status, 204);
  assert.equal(await PrivateDocument.findByPk(document.id), null);
  await assert.rejects(fs.access(localStoragePath(stored.storageKey)));
  const missing = await request(`/admin/documents/${document.id}/download`, { token: adminToken });
  assert.equal(missing.response.status, 404);
});

test('accepte les documents liés à un retour ou à un client et refuse les cibles invalides', async () => {
  const forReturn = await request('/admin/documents', {
    token: adminToken,
    method: 'POST',
    body: uploadForm({ entityType: 'return', entityId: returnRequest.id, fileName: 'preuve-retour.pdf' })
  });
  assert.equal(forReturn.response.status, 201);
  assert.equal(forReturn.payload.document.entityType, 'return');
  assert.equal(forReturn.payload.document.entityId, returnRequest.id);

  const returnTargets = await request('/admin/documents/targets?entityType=return', { token: adminToken });
  assert.equal(returnTargets.response.status, 200);
  assert.ok(returnTargets.payload.items.some((item) => item.id === returnRequest.id));

  const forCustomer = await request('/admin/documents', {
    token: adminToken,
    method: 'POST',
    body: uploadForm({ entityType: 'customer', entityId: reader.id, fileName: 'justificatif-client.pdf' })
  });
  assert.equal(forCustomer.response.status, 201);
  assert.equal(forCustomer.payload.document.entityType, 'customer');
  assert.equal(forCustomer.payload.document.entityId, reader.id);

  const customers = await request('/admin/documents/targets?entityType=customer&q=Yasmine', { token: adminToken });
  assert.equal(customers.response.status, 200);
  assert.ok(customers.payload.items.some((item) => item.id === reader.id));

  const invalidType = await request('/admin/documents', {
    token: adminToken,
    method: 'POST',
    body: uploadForm({ entityType: 'invoice', entityId: order.id })
  });
  assert.equal(invalidType.response.status, 400);
  assert.equal(invalidType.payload.code, 'INVALID_ENTITY_TYPE');

  const missingTarget = await request('/admin/documents', {
    token: adminToken,
    method: 'POST',
    body: uploadForm({ entityType: 'order', entityId: 99999999 })
  });
  assert.equal(missingTarget.response.status, 404);
  assert.equal(missingTarget.payload.code, 'DOCUMENT_TARGET_NOT_FOUND');

  const anonymous = await request('/admin/documents/targets?entityType=order');
  assert.equal(anonymous.response.status, 401);
});
