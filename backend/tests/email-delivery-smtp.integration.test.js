'use strict';

/**
 * Étape 6 — e-mails réels (confirmation, reçu, échec) vers un serveur SMTP de
 * capture local.
 *
 * Aucune vraie adresse : les destinataires et l'expéditeur sont en `.test`
 * (TLD réservé), et le transport pointe sur 127.0.0.1. Le serveur SMTP capture
 * les messages bruts ; le test décode les en-têtes MIME et vérifie
 * destinataire, objet, langue et contenu, ainsi que l'unicité (un seul message
 * malgré les rejeux et les doubles passages de la file).
 *
 * Base MySQL jetable dédiée (nom en `_test`, supprimée à la fin) préparée par
 * les migrations du projet : les gabarits d'e-mail sont ceux de production.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const crypto = require('node:crypto');
const mysql = require('mysql2/promise');
const { PDFDocument } = require('pdf-lib');

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

/* ── Serveur SMTP de capture ──────────────────────────────────────────── */

function startSmtpCapture() {
  const messages = [];
  const server = net.createServer((socket) => {
    socket.setEncoding('utf8');
    socket.write('220 capture.test ESMTP ready\r\n');
    let buffer = '';
    let inData = false;
    let data = '';
    let envelope = { from: null, to: [] };

    const handleLine = (line) => {
      const upper = line.toUpperCase();
      if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
        socket.write('250-capture.test\r\n250-8BITMIME\r\n250 SMTPUTF8\r\n');
      } else if (upper.startsWith('MAIL FROM')) {
        envelope.from = line;
        socket.write('250 2.1.0 Ok\r\n');
      } else if (upper.startsWith('RCPT TO')) {
        envelope.to.push(line);
        socket.write('250 2.1.5 Ok\r\n');
      } else if (upper.startsWith('DATA')) {
        inData = true;
        data = '';
        socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
      } else if (upper.startsWith('QUIT')) {
        socket.write('221 Bye\r\n');
        socket.end();
      } else {
        socket.write('250 Ok\r\n');
      }
    };

    const processBuffer = () => {
      for (;;) {
        if (inData) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end === -1) {
            data += buffer;
            buffer = '';
            return;
          }
          data += buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          messages.push({ envelope: { ...envelope, to: [...envelope.to] }, raw: data });
          inData = false;
          data = '';
          envelope = { from: null, to: [] };
          socket.write('250 2.0.0 Ok: queued as CAPTURE\r\n');
          continue;
        }
        const index = buffer.indexOf('\r\n');
        if (index === -1) return;
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        handleLine(line);
      }
    };

    socket.on('data', (chunk) => {
      buffer += chunk;
      processBuffer();
    });
    socket.on('error', () => {});
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        messages,
        close: () => new Promise((done) => { server.close(done); server.closeAllConnections?.(); })
      });
    });
  });
}

/* ── Décodage MIME minimal (en-têtes + parties texte) ─────────────────── */

function decodeQuotedPrintable(input) {
  const text = String(input).replace(/=\r?\n/g, '');
  const bytes = [];
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '=' && /^[0-9A-Fa-f]{2}$/.test(text.slice(index + 1, index + 3))) {
      bytes.push(parseInt(text.slice(index + 1, index + 3), 16));
      index += 2;
    } else {
      const code = text.charCodeAt(index);
      if (code < 128) bytes.push(code);
      else bytes.push(...Buffer.from(char, 'utf8'));
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

function decodeEncodedWords(value) {
  return String(value || '').replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (match, charset, encoding, data) => {
    const raw = encoding.toUpperCase() === 'B'
      ? Buffer.from(data, 'base64')
      : Buffer.from(decodeQuotedPrintable(data.replace(/_/g, ' ')), 'utf8');
    return raw.toString('utf8');
  });
}

function parseHeaders(block) {
  const headers = {};
  let current = null;
  for (const line of block.split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && current) {
      headers[current] += ` ${line.trim()}`;
      continue;
    }
    const match = /^([^:]+):\s*(.*)$/.exec(line);
    if (!match) continue;
    current = match[1].toLowerCase();
    headers[current] = match[2];
  }
  return headers;
}

function decodePart(headers, body) {
  const encoding = String(headers['content-transfer-encoding'] || '').toLowerCase();
  if (encoding === 'base64') return Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8');
  if (encoding === 'quoted-printable') return decodeQuotedPrintable(body);
  return body;
}

function decodePartBuffer(headers, body) {
  const encoding = String(headers['content-transfer-encoding'] || '').toLowerCase();
  if (encoding === 'base64') return Buffer.from(body.replace(/\s+/g, ''), 'base64');
  if (encoding === 'quoted-printable') return Buffer.from(decodeQuotedPrintable(body), 'utf8');
  return Buffer.from(body, 'latin1');
}

// Les pièces jointes imposent un multipart/mixed qui contient lui-même le
// multipart/alternative : le parseur descend récursivement au lieu de ne lire
// que le premier niveau.
function collectPart(headers, body, result) {
  const contentType = String(headers['content-type'] || '');
  const boundary = /boundary="?([^";]+)"?/i.exec(contentType);
  if (/multipart\//i.test(contentType) && boundary) {
    for (const chunk of body.split(`--${boundary[1]}`)) {
      const cut = chunk.indexOf('\r\n\r\n');
      if (cut === -1) continue;
      const partHeaders = parseHeaders(chunk.slice(0, cut));
      const partBody = chunk.slice(cut + 4).replace(/\r\n$/, '');
      collectPart(partHeaders, partBody, result);
    }
    return;
  }
  const disposition = String(headers['content-disposition'] || '');
  const filename = /filename="?([^";]+)"?/i.exec(disposition)?.[1];
  if (/text\/plain/i.test(contentType)) {
    result.text = decodePart(headers, body);
  } else if (/text\/html/i.test(contentType)) {
    result.html = decodePart(headers, body);
  } else if (filename) {
    result.attachments.push({
      filename: decodeEncodedWords(filename),
      contentType: contentType.split(';')[0].trim(),
      content: decodePartBuffer(headers, body)
    });
  }
}

function parseMail(raw) {
  const split = raw.indexOf('\r\n\r\n');
  const head = split === -1 ? raw : raw.slice(0, split);
  const body = split === -1 ? '' : raw.slice(split + 4);
  const headers = parseHeaders(head);
  const result = {
    to: decodeEncodedWords(headers.to),
    from: decodeEncodedWords(headers.from),
    subject: decodeEncodedWords(headers.subject),
    text: '',
    html: '',
    attachments: []
  };
  collectPart(headers, body, result);
  return result;
}

/* ── Base de test dédiée + application ───────────────────────────────── */

function connectionOptions(database) {
  return {
    host: process.env.MYSQL_HOST || 'localhost',
    port: Number(process.env.MYSQL_PORT) || 3306,
    user: process.env.MYSQL_USER,
    password: process.env.MYSQL_PASSWORD,
    ...(database ? { database } : {}),
    connectTimeout: 5000
  };
}

async function boot() {
  process.env.NODE_ENV = 'test';
  require('../config/environment').loadEnvironment();
  if (!LOOPBACK_HOSTS.has(process.env.MYSQL_HOST || 'localhost')) {
    throw new Error('Tests refusés : MySQL doit être local.');
  }
  if (!process.env.MYSQL_USER) throw new Error('Tests refusés : MYSQL_USER absent.');

  const databaseName = `aistories_email_${Date.now()}_${process.pid}_test`;
  const admin = await mysql.createConnection(connectionOptions());
  try {
    await admin.query(`CREATE DATABASE \`${databaseName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  } finally {
    await admin.end();
  }

  process.env.MYSQL_DATABASE = databaseName;
  process.env.MYSQL_TEST_GUARD = '1';
  process.env.STRIPE_SECRET_KEY = 'sk_test_email_capture';
  process.env.PAYPAL_CLIENT_ID = 'paypal-email-client';
  process.env.PAYPAL_CLIENT_SECRET = 'paypal-email-secret';
  process.env.PAYPAL_WEBHOOK_ID = 'WH-EMAIL-CAPTURE';
  process.env.CLIENT_APP_URL = 'http://127.0.0.1:8080';

  const smtp = await startSmtpCapture();
  process.env.SMTP_HOST = '127.0.0.1';
  process.env.SMTP_PORT = String(smtp.port);
  process.env.SMTP_FROM = 'Histoires Islamiques <no-reply@exemple.test>';
  delete process.env.SMTP_USER;
  delete process.env.SMTP_PASSWORD;
  process.env.SMTP_SECURE = 'false';

  // Schéma + gabarits d'e-mail réels (migrations du projet).
  const { prepare } = require('./support/prepare-test-database');
  await prepare();

  const sequelize = require('../config/database');
  const models = require('../models');

  const stripeSessions = new Map();
  const stripe = require('../utils/stripe');
  stripe.createStripeClient = () => ({
    checkout: {
      sessions: {
        retrieve: async (sessionId) => {
          const session = stripeSessions.get(sessionId);
          if (!session) throw new Error(`No such checkout session: ${sessionId}`);
          return session;
        }
      }
    },
    webhooks: { constructEvent: () => { throw new Error('Signature non utilisée ici.'); } }
  });

  const paypal = require('../utils/paypal');
  let webhookEvent = null;
  paypal.verifyWebhook = async () => {
    if (!webhookEvent) throw new Error('Aucun webhook programmé.');
    return webhookEvent;
  };

  const payments = require('../routes/payments');
  const { processDueReminders } = require('../utils/reminders');

  function fakeResponse() {
    return {
      statusCode: 200,
      body: null,
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; }
    };
  }

  function paypalRequest(event) {
    return {
      method: 'POST',
      originalUrl: '/webhooks/paypal',
      ip: '127.0.0.1',
      body: Buffer.from(JSON.stringify(event)),
      headers: { 'paypal-transmission-id': 'transmission-email-test' },
      get(name) { return this.headers[String(name).toLowerCase()] || null; }
    };
  }

  async function createReader(language, email) {
    return models.User.create({
      firstName: language === 'ar' ? 'أمينة' : 'Amina',
      lastName: 'Test',
      email,
      passwordHash: 'hash-simule-non-verifie',
      role: 'READER',
      status: 'ACTIVE',
      language,
      emailVerifiedAt: new Date()
    });
  }

  async function createPendingOrder(user) {
    const slug = `livre-${crypto.randomUUID().slice(0, 10)}`;
    const book = await models.Book.create({
      title: 'Livre de test',
      slug,
      format: 'ebook',
      availabilityMode: 'digital_only',
      price: '9.90',
      currency: 'EUR',
      isPublished: true,
      status: 'published',
      bookFiles: { fr: { key: `local/books/${slug}-fr.pdf`, name: null } }
    });
    const order = await models.StoreOrder.create({
      userId: user.id,
      orderNumber: `CMD-${crypto.randomUUID().slice(0, 8)}`,
      status: 'pending_payment',
      currency: 'EUR',
      subtotal: '9.90',
      total: '9.90',
      totalMinor: 990,
      subtotalMinor: 990,
      createdAt: new Date(Date.now() - 30 * 60 * 1000)
    });
    await models.StoreOrderItem.create({
      orderId: order.id,
      bookId: book.id,
      quantity: 1,
      unitPrice: '9.90',
      lineTotalMinor: 990,
      formatSnapshot: 'ebook',
      language: 'fr',
      titleSnapshot: book.title
    });
    const sessionId = `cs_test_email_${order.id}`;
    order.stripeCheckoutSessionId = sessionId;
    await order.save();
    stripeSessions.set(sessionId, {
      id: sessionId,
      mode: 'payment',
      status: 'complete',
      payment_status: 'paid',
      amount_total: 990,
      currency: 'eur',
      payment_intent: `pi_email_${order.id}`,
      metadata: { orderId: String(order.id) }
    });
    return order;
  }

  async function createPendingDonation(user, { amount = '10.00', currency = 'EUR' } = {}) {
    return models.Donation.create({
      userId: user.id,
      amount,
      currency,
      source: 'paypal',
      status: 'pending',
      paypalOrderId: `PAY-EMAIL-${crypto.randomUUID().slice(0, 8)}`
    });
  }

  function captureEvent(donation, { id, status = 'COMPLETED' } = {}) {
    return {
      id: id || `WH-EMAIL-${crypto.randomUUID()}`,
      event_type: 'PAYMENT.CAPTURE.COMPLETED',
      resource: {
        id: `CAP-EMAIL-${donation.id}`,
        status,
        custom_id: String(donation.id),
        amount: { value: String(donation.amount), currency_code: donation.currency }
      }
    };
  }

  async function deliverPaypal(event) {
    webhookEvent = event;
    const response = fakeResponse();
    await payments.paypalWebhookHandler(paypalRequest(event), response);
    return response;
  }

  async function close() {
    await sequelize.close();
    await smtp.close();
    const cleanup = await mysql.createConnection(connectionOptions());
    try {
      await cleanup.query(`DROP DATABASE IF EXISTS \`${databaseName}\``);
    } finally {
      await cleanup.end();
    }
  }

  return {
    models,
    payments,
    processDueReminders,
    messages: smtp.messages,
    smtpPort: smtp.port,
    resetMessages: () => { smtp.messages.length = 0; },
    createReader,
    createPendingOrder,
    createPendingDonation,
    captureEvent,
    deliverPaypal,
    close
  };
}

const ready = boot();
test.after(async () => (await ready).close());

const ALL_TEST_ADDRESSES = /@exemple\.test>?$/;

/** Remplissage identique à utils/email.js (`fillTemplate` + `safeVariables`). */
function fillTemplate(text, variables) {
  return String(text || '').replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key) =>
    String(variables[key] ?? '').replace(/[\r\n]+/g, ' ').trim());
}

async function templateContent(env, code, language) {
  const template = await env.models.EmailTemplate.findOne({ where: { code, isActive: true } });
  assert.ok(template, `gabarit ${code} absent`);
  return template.translations[language] || template.translations.ar;
}

/* ── Confirmation de commande ─────────────────────────────────────────── */

test('confirmation de commande : français, contenu complet, un seul e-mail malgré les rejeux', async () => {
  const env = await ready;
  env.resetMessages();
  const reader = await env.createReader('fr', 'confirm-fr@exemple.test');
  const order = await env.createPendingOrder(reader);

  // Webhook perdu : la réconciliation règle et met la confirmation en file.
  const first = await env.payments.reconcileStalePayments({ olderThanMinutes: 10 });
  assert.equal(first.orders, 1);
  const second = await env.payments.reconcileStalePayments({ olderThanMinutes: 10 });
  assert.equal(second.orders, 0);

  await env.processDueReminders();
  await env.processDueReminders();

  const mails = env.messages.map(({ raw }) => parseMail(raw));
  assert.equal(mails.length, 1, 'une seule confirmation doit partir');
  const mail = mails[0];
  assert.match(mail.to, ALL_TEST_ADDRESSES);
  assert.equal(mail.to, 'confirm-fr@exemple.test');
  assert.doesNotMatch(mail.subject, /[\u0600-\u06FF]/, 'objet en français');

  // Objet exact du gabarit localisé, lu en base et rempli avec les variables
  // réellement envoyées par la réconciliation.
  const content = await templateContent(env, 'order_confirmation', 'fr');
  const variables = {
    firstName: reader.firstName,
    orderId: order.id,
    total: order.total,
    currency: order.currency
  };
  assert.equal(mail.subject, fillTemplate(content.subject, variables));
  assert.ok(mail.subject.includes(String(order.id)), 'objet porteur de la référence');

  const bodyLines = content.body
    .replace(/\{\{\s*actionUrl\s*\}\}/g, '')
    .split('\n')
    .map((line) => fillTemplate(line, variables).trim())
    .filter(Boolean);
  assert.ok(bodyLines.length >= 3);
  for (const line of bodyLines) {
    assert.ok(mail.text.includes(line), `ligne attendue absente du corps : ${line}`);
  }
  assert.ok(mail.text.includes(`Commande : ${order.id}`), 'référence de commande réelle');
  assert.ok(mail.text.includes(`Total : ${order.total} ${order.currency}`));
  // Le lien pointe vers la vraie commande, pas vers une page générique.
  assert.ok(mail.html.includes(`/fr/orders/${order.id}/thank-you`), 'lien de la commande absent');

  // La facture est réellement jointe au message SMTP, avec son numéro.
  const invoiceAttachment = mail.attachments.find((entry) => entry.contentType === 'application/pdf');
  assert.ok(invoiceAttachment, 'facture PDF jointe à la confirmation');
  assert.match(invoiceAttachment.filename, /^facture-IS-\d{4}-\d{6}\.pdf$/);
  const invoiceNumber = invoiceAttachment.filename.replace(/^facture-/, '').replace(/\.pdf$/, '');
  const invoiceDocument = await PDFDocument.load(invoiceAttachment.content);
  assert.equal(invoiceDocument.getTitle(), `Facture ${invoiceNumber}`);
  assert.ok(String(invoiceDocument.getSubject()).includes(order.orderNumber), 'référence de commande dans la facture');
});

/* ── Reçu de don ──────────────────────────────────────────────────────── */

test('reçu de don : arabe, montant et devise du don réel, un seul e-mail malgré le webhook rejoué', async () => {
  const env = await ready;
  env.resetMessages();
  const donor = await env.createReader('ar', 'donateur-ar@exemple.test');
  const donation = await env.createPendingDonation(donor, { amount: '37.42' });
  const event = env.captureEvent(donation);

  const first = await env.deliverPaypal(event);
  assert.equal(first.statusCode, 200, JSON.stringify(first.body));
  // Même événement relivré par PayPal : doublon reconnu, rien de plus en file.
  const replay = await env.deliverPaypal(event);
  assert.equal(replay.statusCode, 200);
  assert.deepEqual(replay.body, { received: true, duplicate: true });

  await env.processDueReminders();
  await env.processDueReminders();

  const mails = env.messages.map(({ raw }) => parseMail(raw));
  assert.equal(mails.length, 1, 'un seul reçu pour un don');
  const mail = mails[0];
  assert.equal(mail.to, 'donateur-ar@exemple.test');
  assert.match(mail.subject, /[\u0600-\u06FF]/, 'objet en arabe');

  const content = await templateContent(env, 'donation_receipt', 'ar');
  const variables = {
    firstName: donor.firstName,
    amount: donation.amount,
    currency: donation.currency
  };
  assert.equal(mail.subject, fillTemplate(content.subject, variables));
  const expectedBody = fillTemplate(
    content.body.replace(/\{\{\s*actionUrl\s*\}\}/g, ''),
    variables
  ).trim();
  assert.ok(mail.text.includes(expectedBody), `corps attendu absent : ${expectedBody}`);
  // Montant exact du don réel (37.42), pas un chiffre quelconque.
  assert.ok(mail.text.includes(`${donation.amount} ${donation.currency}`));
  assert.ok(mail.html.includes('/ar/donations'), 'lien de don absent');
});

/* ── Échec de don ─────────────────────────────────────────────────────── */

test('échec de don : français, aucun montant débité, un seul e-mail malgré le webhook rejoué', async () => {
  const env = await ready;
  env.resetMessages();
  const donor = await env.createReader('fr', 'donateur-fr@exemple.test');
  const donation = await env.createPendingDonation(donor, { amount: '21.50' });
  const event = {
    ...env.captureEvent(donation, { status: 'DECLINED' }),
    event_type: 'PAYMENT.CAPTURE.DENIED'
  };

  const first = await env.deliverPaypal(event);
  assert.equal(first.statusCode, 200, JSON.stringify(first.body));
  const replay = await env.deliverPaypal(event);
  assert.deepEqual(replay.body, { received: true, duplicate: true });

  await env.processDueReminders();

  const mails = env.messages.map(({ raw }) => parseMail(raw));
  assert.equal(mails.length, 1, 'un seul avis d’échec');
  const mail = mails[0];
  assert.equal(mail.to, 'donateur-fr@exemple.test');
  assert.doesNotMatch(mail.subject, /[\u0600-\u06FF]/, 'objet en français');

  const content = await templateContent(env, 'donation_failed', 'fr');
  const variables = {
    firstName: donor.firstName,
    amount: donation.amount,
    currency: donation.currency
  };
  assert.equal(mail.subject, fillTemplate(content.subject, variables));
  const expectedBody = fillTemplate(
    content.body.replace(/\{\{\s*actionUrl\s*\}\}/g, ''),
    variables
  ).trim();
  assert.ok(mail.text.includes(expectedBody), `corps attendu absent : ${expectedBody}`);
  assert.ok(mail.text.includes('Aucun montant n’a été débité'));
  assert.ok(mail.text.includes(`${donation.amount} ${donation.currency}`));
  assert.ok(mail.html.includes('/fr/donations'), 'lien de don absent');
});
