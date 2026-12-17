'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const express = require('express');
const fetch = require('./support/localFetch');
const { PDFDocument } = require('pdf-lib');

process.env.JWT_SECRET_KEY = process.env.JWT_SECRET_KEY || 'order-shipped-preview-test-secret-'.repeat(3);

const email = require('../utils/email');
const sentEmails = [];
const originalDeliverEmail = email.deliverEmail;
email.deliverEmail = async (payload) => {
  sentEmails.push(payload);
};
const storyPlatformRouter = require('../routes/storyPlatform');
const { escapeHtml } = require('../utils/emailLayout');
const {
  AuditLog,
  EmailTemplate,
  StoreOrder,
  User
} = require('../models');
const { createSessionToken } = require('../utils/sessionToken');
const { apiErrorResponse, requestLanguage } = require('../utils/apiErrors');

function suffix() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

async function request(baseUrl, path, { method = 'GET', token, body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Accept-Language': 'fr',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15000)
  });
  const text = await response.text();
  let payload = null;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = text; }
  return { response, payload };
}

test('aperçu et envoi test order_shipped avec une commande fictive', async (t) => {
  const tag = suffix();
  const admin = await User.create({
    email: `shipped-preview-admin-${tag}@example.test`,
    firstName: 'Admin',
    lastName: 'Aperçu',
    passwordHash: 'preview-test-hash',
    role: 'ADMIN',
    status: 'ACTIVE',
    language: 'fr',
    emailVerifiedAt: new Date()
  });
  const reader = await User.create({
    email: `shipped-preview-reader-${tag}@example.test`,
    firstName: 'Lecteur',
    lastName: 'Test',
    passwordHash: 'preview-test-hash',
    role: 'READER',
    status: 'ACTIVE',
    language: 'fr',
    emailVerifiedAt: new Date()
  });
  const template = await EmailTemplate.findOne({ where: { code: 'order_shipped' } });
  assert.ok(template, 'le modèle order_shipped existe en base de test');

  const app = express();
  app.use(express.json());
  app.use('/api/v1', storyPlatformRouter);
  app.use('/api/v1', (req, res) => res.status(404).json({ message: 'Route API introuvable.' }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const response = apiErrorResponse(error, requestLanguage(req));
    res.status(response.status).json(response.body);
  });
  let server = null;
  t.after(async () => {
    email.deliverEmail = originalDeliverEmail;
    if (server) {
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeIdleConnections?.();
        setTimeout(() => server.closeAllConnections?.(), 50);
      });
    }
    await AuditLog.destroy({ where: { userId: admin.id } }).catch(() => {});
    await User.destroy({ where: { id: admin.id } }).catch(() => {});
    await User.destroy({ where: { id: reader.id } }).catch(() => {});
  });
  server = http.createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const adminToken = createSessionToken(admin);
  const readerToken = createSessionToken(reader);

  const anonymous = await request(base, '/admin/system/email-templates/order-shipped/preview?language=fr');
  assert.equal(anonymous.response.status, 401);
  const forbiddenPreview = await request(base, '/admin/system/email-templates/order-shipped/preview?language=fr', { token: readerToken });
  assert.equal(forbiddenPreview.response.status, 403);
  const forbiddenTest = await request(base, `/admin/system/email-templates/${template.id}/test`, {
    method: 'POST',
    token: readerToken,
    body: { language: 'fr' }
  });
  assert.equal(forbiddenTest.response.status, 403);

  const previewFr = await request(base, '/admin/system/email-templates/order-shipped/preview?language=fr', { token: adminToken });
  assert.equal(previewFr.response.status, 200);
  const preview = previewFr.payload;
  assert.equal(preview.template.code, 'order_shipped');
  assert.equal(preview.template.id, template.id);
  assert.equal(preview.language, 'fr');
  assert.equal(preview.contentLanguage, 'fr');
  assert.deepEqual(preview.availableLanguages, ['ar', 'en', 'fr']);
  assert.equal(preview.subject, 'Votre commande TEST-1042 a été expédiée');
  assert.equal(preview.testSubject, '[TEST] Votre commande TEST-1042 a été expédiée');
  assert.equal(preview.fakeOrder.orderId, 'TEST-1042');
  assert.equal(preview.fakeOrder.orderNumber, 'CMD-TEST-1042');
  assert.equal(preview.fakeOrder.trackingNumber, 'TEST-TRACK-1042');
  assert.equal(preview.fakeOrder.total, '49.80 EUR');
  assert.equal(preview.fakeOrder.attachmentFilename, 'facture-FACT-TEST-1042.pdf');
  assert.match(preview.fakeOrder.actionUrl, /\/fr\/orders\/TEST-1042\/thank-you$/);
  assert.deepEqual(preview.missingVariables, []);
  assert.match(preview.text, /TEST-1042/);
  assert.match(preview.text, /TEST-TRACK-1042/);
  assert.match(preview.text, /12 rue des Oliviers/);
  assert.match(preview.text, /Les jardins de Cordoue/);
  assert.ok(preview.html.includes(`href="${escapeHtml(preview.fakeOrder.actionUrl)}"`));
  const usedNames = preview.variables.filter((variable) => variable.used).map((variable) => variable.name);
  for (const required of ['firstName', 'orderId', 'trackingNumber', 'items', 'shippingAddress', 'total', 'currency', 'actionUrl']) {
    assert.ok(usedNames.includes(required), `variable utilisée : ${required}`);
  }
  for (const variable of preview.variables.filter((entry) => entry.used)) {
    assert.ok(variable.value.trim().length > 0, `valeur non vide pour ${variable.name}`);
  }
  assert.ok(preview.variables.some((variable) => variable.name === 'orderNumber' && variable.value === 'CMD-TEST-1042'));
  assert.equal(preview.attachment.filename, 'facture-FACT-TEST-1042.pdf');
  assert.equal(sentEmails.length, 0, 'un aperçu ne doit envoyer aucun e-mail');

  const previewEn = await request(base, '/admin/system/email-templates/order-shipped/preview?language=en', { token: adminToken });
  assert.equal(previewEn.response.status, 200);
  assert.equal(previewEn.payload.subject, 'Your order TEST-1042 has shipped');
  assert.match(previewEn.payload.text, /The Gardens of Cordoba/);
  assert.match(previewEn.payload.text, /TEST-TRACK-1042/);

  const sent = await request(base, `/admin/system/email-templates/${template.id}/test`, {
    method: 'POST',
    token: adminToken,
    body: { language: 'fr' }
  });
  assert.equal(sent.response.status, 200);
  assert.deepEqual(sent.payload, {
    sent: true,
    email: admin.email,
    fakeOrderId: 'TEST-1042',
    attachmentCount: 1
  });
  assert.equal(sentEmails.length, 1, 'un seul e-mail test envoyé');
  const payload = sentEmails[0];
  assert.equal(payload.to, admin.email);
  assert.equal(payload.subject, '[TEST] Votre commande TEST-1042 a été expédiée');
  assert.equal(payload.purpose, 'template-test:order_shipped');
  assert.equal(payload.templateCode, 'order_shipped');
  assert.match(payload.html, /TEST-TRACK-1042/);
  assert.match(payload.html, /12 rue des Oliviers/);
  assert.equal(payload.attachments.length, 1);
  const attachment = payload.attachments[0];
  assert.equal(attachment.filename, 'facture-FACT-TEST-1042.pdf');
  assert.equal(attachment.contentType, 'application/pdf');
  assert.ok(Buffer.isBuffer(attachment.content));
  assert.equal(attachment.content.subarray(0, 5).toString('latin1'), '%PDF-');
  const pdf = await PDFDocument.load(attachment.content);
  assert.equal(pdf.getPageCount(), 1);
  assert.equal(pdf.getTitle(), 'Facture d’essai TEST-1042');
  assert.match(String(pdf.getSubject() || ''), /CMD-TEST-1042 - 49\.80 EUR/);
  assert.equal(await StoreOrder.count({ where: { orderNumber: 'CMD-TEST-1042' } }), 0, 'aucune commande réelle créée');

  const sentAr = await request(base, `/admin/system/email-templates/${template.id}/test`, {
    method: 'POST',
    token: adminToken,
    body: { language: 'ar' }
  });
  assert.equal(sentAr.response.status, 200);
  assert.equal(sentAr.payload.fakeOrderId, 'TEST-1042');
  assert.equal(sentAr.payload.attachmentCount, 1);
  assert.equal(sentEmails.length, 2);
  assert.equal(sentEmails[1].subject, '[TEST] تم شحن طلبك TEST-1042');
  assert.match(sentEmails[1].html, /TEST-TRACK-1042/);
  assert.match(sentEmails[1].html, /شارع الزيتون/);
  const pdfAr = await PDFDocument.load(sentEmails[1].attachments[0].content);
  assert.equal(pdfAr.getPageCount(), 1);
  assert.equal(pdfAr.getTitle(), 'فاتورة تجريبية TEST-1042');

  const originalTranslations = JSON.parse(JSON.stringify(template.translations));
  try {
    await template.update({
      translations: {
        ...originalTranslations,
        fr: { ...originalTranslations.fr, body: `${originalTranslations.fr.body}\n{{missingVariable}}` }
      }
    });
    const previewMissing = await request(base, '/admin/system/email-templates/order-shipped/preview?language=fr', { token: adminToken });
    assert.equal(previewMissing.response.status, 200);
    assert.deepEqual(previewMissing.payload.missingVariables, ['missingVariable']);
    const beforeBlocked = sentEmails.length;
    const blocked = await request(base, `/admin/system/email-templates/${template.id}/test`, {
      method: 'POST',
      token: adminToken,
      body: { language: 'fr' }
    });
    assert.equal(blocked.response.status, 409);
    assert.equal(blocked.payload.code, 'TEMPLATE_VARIABLES_MISSING');
    assert.deepEqual(blocked.payload.missingVariables, ['missingVariable']);
    assert.equal(sentEmails.length, beforeBlocked, 'aucun e-mail envoyé avec des variables manquantes');

    await template.update({
      translations: {
        ...originalTranslations,
        fr: { subject: '', body: '' }
      }
    });
    const fallback = await request(base, '/admin/system/email-templates/order-shipped/preview?language=fr', { token: adminToken });
    assert.equal(fallback.response.status, 200);
    assert.equal(fallback.payload.language, 'fr');
    assert.equal(fallback.payload.contentLanguage, 'ar');
    assert.equal(fallback.payload.subject, 'تم شحن طلبك TEST-1042');
    assert.match(fallback.payload.fakeOrder.customerName, /ياسمين/);
    assert.ok(fallback.payload.variables.some((variable) => variable.name === 'shippingAddress' && variable.value.includes('شارع الزيتون')));
  } finally {
    await template.update({ translations: originalTranslations });
  }

  const confirmationTemplate = await EmailTemplate.findOne({ where: { code: 'order_confirmation' } });
  if (confirmationTemplate) {
    const generic = await request(base, `/admin/system/email-templates/${confirmationTemplate.id}/test`, {
      method: 'POST',
      token: adminToken,
      body: { language: 'fr' }
    });
    assert.equal(generic.response.status, 200);
    assert.equal(generic.payload.fakeOrderId, undefined);
    assert.equal(sentEmails.length, 3);
    assert.equal(sentEmails[2].attachments.length, 0, 'les autres modèles gardent leur envoi test sans facture');
    assert.equal(sentEmails[2].to, admin.email);
  }
});
