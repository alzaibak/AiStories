'use strict';

const fetch = require('../support/localFetch');

/**
 * Tests d'attaque HTTP — requêtes falsifiées contre l'API réelle.
 *
 * Chaque attaque vérifie DEUX choses : le code de refus attendu ET l'état de la
 * base de données après la requête (aucune écriture, aucune valeur falsifiée).
 *
 * Exécution : npm run test:attack
 * (équivalent : node --test --test-force-exit tests/attack/api-attacks.attack.js)
 * (extension .attack.js volontaire : la suite `node --test` globale ne la lance
 * pas, car elle exige MySQL et prend quelques minutes.)
 * La base utilisée est jetable et localisée dans harness.js.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { boot } = require('./harness');
const { localStoragePath } = require('../../utils/documentStorage');

// Le secret réellement chargé par l'application (le harnais le fixe à
// whsec_attack_suite, mais .env peut le redéfinir).
const webhookSecret = () => process.env.STRIPE_WEBHOOK_SECRET;

let ctx;
let api;
let models;
let tokenFor;
let seed;

test.before(async () => {
  ctx = await boot('http');
  api = ctx.api;
  models = ctx.models;
  tokenFor = ctx.tokenFor;
  seed = ctx.seed;
}, { timeout: 300000 });

test.after(async () => {
  if (ctx) await ctx.close();
});

function tokens() {
  return {
    a: tokenFor(seed.users.a),
    b: tokenFor(seed.users.b),
    admin: tokenFor(seed.users.admin),
    editor: tokenFor(seed.users.editor),
    reviewer: tokenFor(seed.users.reviewer)
  };
}

// ---------------------------------------------------------------------------
// 1. Authentification et jetons
// ---------------------------------------------------------------------------

test('1.1 jeton absent : 401 sur une route d’écriture et aucune ligne créée', async () => {
  const before = await models.StoreCartItem.count();
  const response = await api.request('POST', '/cart/items', { body: { bookId: seed.book.id, quantity: 1 } });
  assert.equal(response.status, 401);
  assert.equal(await models.StoreCartItem.count(), before);
});

test('1.2 jeton expiré : 401', async () => {
  const expired = require('jsonwebtoken').sign(
    { id: seed.users.a.id, role: 'READER', status: 'ACTIVE', aud: 'client', tokenVersion: 0 },
    process.env.JWT_SECRET_KEY,
    { expiresIn: -60 }
  );
  const response = await api.request('POST', '/cart/items', { token: expired, body: { bookId: seed.book.id, quantity: 1 } });
  assert.equal(response.status, 401);
});

test('1.3 jeton altéré (rôle changé sans re-signature) : 401', async () => {
  const valid = tokens().a;
  const parts = valid.split('.');
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  payload.role = 'ADMIN';
  const forged = `${parts[0]}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${parts[2]}`;

  const response = await api.request('POST', '/stories/1/reviews', { token: forged, body: { rating: 5, body: 'Avis' } });
  assert.equal(response.status, 401);
  assert.equal(await models.StoryReview.count(), 0);
});

test('1.4 rôle gonflé mais re-signé : 401 (le rôle de la base fait foi)', async () => {
  const forged = tokenFor(seed.users.a, { role: 'ADMIN', aud: 'admin' });
  const response = await api.request('POST', '/cart/items', { token: forged, body: { bookId: seed.book.id, quantity: 1 } });
  assert.equal(response.status, 401);
});

test('1.5 ancien jeton après changement de mot de passe : 401', async () => {
  const oldToken = tokenFor(seed.users.b);
  await models.User.update({ tokenVersion: 1 }, { where: { id: seed.users.b.id } });
  try {
    const response = await api.request('POST', '/cart/items', { token: oldToken, body: { bookId: seed.book.id, quantity: 1 } });
    assert.equal(response.status, 401);
  } finally {
    await models.User.update({ tokenVersion: 0 }, { where: { id: seed.users.b.id } });
  }
});

test('1.6 comptes SUSPENDED et PENDING : 401 malgré un jeton ACTIVE valide', async () => {
  for (const user of [seed.users.suspended, seed.users.pending]) {
    const response = await api.request('POST', '/cart/items', {
      token: tokenFor(user),
      body: { bookId: seed.book.id, quantity: 1 }
    });
    assert.equal(response.status, 401, `compte ${user.status} accepté`);
    assert.equal(await models.StoreCartItem.count(), 0);
  }
});

test('1.7 compte supprimé : 401', async () => {
  const ghost = await models.User.create({
    firstName: 'Ghost', lastName: 'User', email: 'ghost@example.test',
    passwordHash: seed.users.a.passwordHash, role: 'READER', status: 'ACTIVE',
    language: 'fr', emailVerifiedAt: new Date(), tokenVersion: 0
  });
  const token = tokenFor(ghost);
  await ghost.destroy();
  const response = await api.request('POST', '/cart/items', { token, body: { bookId: seed.book.id, quantity: 1 } });
  assert.equal(response.status, 401);
});

// ---------------------------------------------------------------------------
// 2. Rôles
// ---------------------------------------------------------------------------

test('2.1 READER sur une route d’administration : 403', async () => {
  const response = await api.request('GET', '/admin/store-orders', {
    token: tokenFor(seed.users.a, { aud: 'admin' })
  });
  assert.equal(response.status, 403);
});

test('2.2 EDITOR sur une route réservée aux super-admins : 403', async () => {
  const response = await api.request('PATCH', `/admin/users/${seed.users.b.id}/role`, {
    token: tokenFor(seed.users.editor, { aud: 'admin' }),
    body: { role: 'ADMIN' }
  });
  assert.equal(response.status, 403);
  const victim = await models.User.findByPk(seed.users.b.id);
  assert.equal(victim.role, 'READER');
});

test('2.3 REVIEWER ne peut pas modérer/publier : 403', async () => {
  const moderate = await api.request('POST', '/admin/content/stories/1/review', {
    token: tokenFor(seed.users.reviewer, { aud: 'admin' }),
    body: { decision: 'approved' }
  });
  assert.equal(moderate.status, 403);

  const publish = await api.request('POST', '/admin/content/stories/1/publish', {
    token: tokenFor(seed.users.editor, { aud: 'admin' }),
    body: {}
  });
  assert.equal(publish.status, 403);
});

test('2.4 EDITOR et REVIEWER ne peuvent pas publier d’avis lecteur : 403 sans écriture', async () => {
  for (const user of [seed.users.editor, seed.users.reviewer]) {
    const response = await api.request('POST', '/stories/1/reviews', {
      token: tokenFor(user, { aud: 'client' }),
      body: { rating: 5, body: 'Avis éditorial' }
    });
    assert.equal(response.status, 403, `rôle ${user.role} accepté sur un avis lecteur`);
  }
  assert.equal(await models.StoryReview.count(), 0);
});

// ---------------------------------------------------------------------------
// 3. IDOR — l'utilisateur A vise les ressources de B
// ---------------------------------------------------------------------------

test('3.1 commande d’autrui : lecture 404, aucune fuite', async () => {
  const response = await api.request('GET', `/orders/${seed.orderB.id}`, { token: tokens().a });
  assert.equal(response.status, 404);

  const own = await api.request('GET', `/orders/${seed.orderA.id}`, { token: tokens().a });
  assert.equal(own.status, 200, 'contrôle positif : sa propre commande reste lisible');
});

test('3.2 retour d’autrui : lecture et annulation 404, statut inchangé en base', async () => {
  const read = await api.request('GET', `/me/returns/${seed.returnB.id}`, { token: tokens().a });
  assert.equal(read.status, 404);

  const cancel = await api.request('POST', `/me/returns/${seed.returnB.id}/cancel`, { token: tokens().a, body: {} });
  assert.equal(cancel.status, 404);

  const stored = await models.ReturnRequest.findByPk(seed.returnB.id);
  assert.equal(stored.status, 'requested');
});

test('3.3 achat Mystery Box d’autrui : 404', async () => {
  const response = await api.request('GET', `/mystery-box/purchases/${seed.boxPurchaseB.id}`, { token: tokens().a });
  assert.equal(response.status, 404);
});

test('3.4 changement d’adresse de livraison d’un tiers impossible', async () => {
  const before = await models.User.findByPk(seed.users.b.id);
  const response = await api.request('PUT', '/me/shipping-address', {
    token: tokens().a,
    body: { fullName: 'Attaquant', line1: '1 rue Pirate', city: 'Paris', postalCode: '75001', country: 'FR' }
  });
  // La route n'écrit que pour le porteur du jeton : la victime reste intacte.
  const after = await models.User.findByPk(seed.users.b.id);
  assert.deepEqual(after.shippingAddress, before.shippingAddress);
  assert.ok([200, 201, 400, 422].includes(response.status));
});

// ---------------------------------------------------------------------------
// 4. Montants, prix et statuts imposés par le client
// ---------------------------------------------------------------------------

test('4.1 panier : prix, total et userId injectés → 422, prix serveur seul', async () => {
  const created = await api.request('POST', '/cart/items', {
    token: tokens().a,
    body: { bookId: seed.book.id, quantity: 1 }
  });
  assert.ok([200, 201].includes(created.status), `panier valide refusé (${created.status})`);

  const baseline = await models.StoreCartItem.count();
  const attacks = [
    { bookId: seed.book.id, quantity: 1, price: 0.01 },
    { bookId: seed.book.id, quantity: 1, unitPrice: 0.01 },
    { bookId: seed.book.id, quantity: 1, total: 0.01 },
    { bookId: seed.book.id, quantity: 1, userId: seed.users.b.id }
  ];
  for (const body of attacks) {
    const response = await api.request('POST', '/cart/items', { token: tokens().a, body });
    assert.equal(response.status, 422, `champ injecté accepté : ${JSON.stringify(body)}`);
  }
  assert.equal(await models.StoreCartItem.count(), baseline);
});

test('4.2 quantités falsifiées (0, négative, énorme, texte, nulle, tableau, scientifique) : 422', async () => {
  const baseline = await models.StoreCartItem.count();
  const quantities = [0, -1, 1000, '2', null, [], 1e21];
  for (const quantity of quantities) {
    const response = await api.request('POST', '/cart/items', {
      token: tokens().a,
      body: { bookId: seed.book.id, quantity }
    });
    assert.equal(response.status, 422, `quantité acceptée : ${JSON.stringify(quantity)}`);
  }
  assert.equal(await models.StoreCartItem.count(), baseline);
});

test('4.3 paiement : prix/total/statut/devise imposés → refus et aucune commande créée', async () => {
  const baseline = await models.StoreOrder.count();
  const token = tokens().a;

  const itemLevel = [
    { items: [{ bookId: seed.book.id, quantity: 1, price: 0.01 }] },
    { items: [{ bookId: seed.book.id, quantity: 1, unitPrice: 0.01 }] },
    { items: [{ bookId: seed.book.id, quantity: 1, total: 0.01 }] },
    { items: [{ bookId: seed.book.id, quantity: -1 }] },
    { items: [{ bookId: seed.book.id, quantity: 1e21 }] },
    { items: [{ bookId: seed.book.id, quantity: '1' }] },
    { items: [{ bookId: seed.book.id, quantity: 1, currency: 'USD' }] }
  ];
  for (const body of itemLevel) {
    const response = await api.request('POST', '/payments/books/checkout', { token, body });
    assert.equal(response.status, 422, `ligne de paiement falsifiée acceptée : ${JSON.stringify(body)}`);
  }

  // bookCheckoutSchema est strict au premier niveau : toute clé inconnue est
  // rejetée en 422 avant tout appel au prestataire.
  const topLevel = [
    { items: [{ bookId: seed.book.id, quantity: 1 }], total: 0.01 },
    { items: [{ bookId: seed.book.id, quantity: 1 }], status: 'paid' },
    { items: [{ bookId: seed.book.id, quantity: 1 }], currency: 'USD' },
    { items: [{ bookId: seed.book.id, quantity: 1 }], userId: seed.users.b.id }
  ];
  for (const body of topLevel) {
    const response = await api.request('POST', '/payments/books/checkout', { token, body });
    assert.equal(response.status, 422, `champ de tête accepté : ${JSON.stringify(body)}`);
  }

  assert.equal(await models.StoreOrder.count(), baseline, 'une commande a été créée par une requête falsifiée');
  const forged = await models.StoreOrder.count({ where: { userId: seed.users.a.id } });
  assert.equal(forged, 1, 'seule la commande de seed doit exister pour A');
});

test('4.4 impossible de faire évoluer sa propre commande vers « payée » ou « livrée »', async () => {
  const token = tokens().a;
  const attempts = [
    ['PATCH', `/orders/${seed.orderA.id}`],
    ['PUT', `/orders/${seed.orderA.id}`],
    ['POST', `/orders/${seed.orderA.id}/status`],
    ['PATCH', `/admin/store-orders/${seed.orderA.id}/fulfillment`]
  ];
  for (const [method, route] of attempts) {
    const response = await api.request(method, route, { token, body: { status: 'fulfilled', fulfillmentStatus: 'delivered' } });
    assert.ok([403, 404, 405].includes(response.status), `${method} ${route} a répondu ${response.status}`);
  }
  const stored = await models.StoreOrder.findByPk(seed.orderA.id);
  assert.equal(stored.status, 'paid');
  assert.equal(stored.fulfillmentStatus, 'unfulfilled');
});

// ---------------------------------------------------------------------------
// 5. Attribution de masse et injection
// ---------------------------------------------------------------------------

test('5.1 équipes : ownerId/userId injectés → 422, aucune équipe créée', async () => {
  const before = await models.Team.count();
  const attacks = [
    { name: 'Équipe', displayName: 'Pirate', ownerId: seed.users.b.id },
    { name: 'Équipe', displayName: 'Pirate', userId: seed.users.b.id },
    { name: 'Équipe', displayName: 'Pirate', score: 9999 }
  ];
  for (const body of attacks) {
    const response = await api.request('POST', '/teams', { token: tokens().a, body });
    assert.equal(response.status, 422, `champ injecté accepté : ${JSON.stringify(body)}`);
  }
  assert.equal(await models.Team.count(), before);
});

test('5.2 demande d’histoire : statut et propriétaire imposés → 422, aucune ligne', async () => {
  const before = await models.StoryRequest.count();
  const response = await api.request('POST', '/story-requests', {
    body: {
      title: 'Demande piégée',
      description: 'Description suffisamment longue pour passer la validation.',
      source: 'Test',
      contactEmail: 'attaquant@example.test',
      status: 'accepted',
      userId: seed.users.b.id
    }
  });
  assert.equal(response.status, 422);
  assert.equal(await models.StoryRequest.count(), before);
});

test('5.3 injection SQL et HTML : valeurs stockées littéralement, aucune ligne parasite', async () => {
  const before = await models.StoryRequest.count();
  const payloads = {
    title: `' OR 1=1 -- ${Date.now()}`,
    description: `<script>alert(1)</script> {"$gt":""} '; DROP TABLE users; --`,
    source: 'http://evil.test/?q=<img src=x onerror=alert(1)>',
    contactEmail: 'injection@example.test'
  };
  const response = await api.request('POST', '/story-requests', { body: payloads });
  assert.equal(response.status, 201, `demande légitime refusée (${response.status})`);
  assert.equal(await models.StoryRequest.count(), before + 1, 'une injection a créé des lignes supplémentaires');

  const stored = await models.StoryRequest.findOne({ where: { contactEmail: payloads.contactEmail } });
  assert.equal(stored.title, payloads.title);
  assert.equal(stored.description, payloads.description);
  const users = await models.User.count();
  assert.ok(users >= 7, 'la table users a été altérée');
});

// ---------------------------------------------------------------------------
// 6. Webhooks Stripe
// ---------------------------------------------------------------------------

function sign(payload, secret = webhookSecret()) {
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = crypto.createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex');
  return `t=${timestamp},v1=${signature}`;
}

function checkoutEvent({ id, sessionId, orderId, amountTotal, currency = 'eur' }) {
  return JSON.stringify({
    id,
    object: 'event',
    type: 'checkout.session.completed',
    data: {
      object: {
        id: sessionId,
        object: 'checkout.session',
        mode: 'payment',
        payment_status: 'paid',
        payment_intent: `pi_${id}`,
        amount_total: amountTotal,
        currency,
        customer_details: { email: 'attaquant@example.test' },
        metadata: { orderId: String(orderId) }
      }
    }
  });
}

async function pendingOrder(label, { total = 20, withDigitalItem = false } = {}) {
  const order = await models.StoreOrder.create({
    userId: seed.users.a.id, orderNumber: `ATK-WH-${label}`, status: 'pending_payment',
    currency: 'EUR', subtotal: total, total, subtotalMinor: Math.round(total * 100),
    totalMinor: Math.round(total * 100), customerEmail: seed.users.a.email,
    stripeCheckoutSessionId: `cs_attack_wh_${label}`
  });
  if (withDigitalItem) {
    await models.StoreOrderItem.create({
      orderId: order.id, bookId: seed.book.id, quantity: 1, unitPrice: 20,
      lineTotalMinor: 2000, formatSnapshot: 'ebook', language: 'ar',
      titleSnapshot: seed.book.title, pricePaidAfterDiscount: 20
    });
  }
  return order;
}

test('6.1 webhook sans signature : 400 et commande intacte', async () => {
  const order = await pendingOrder('nosig');
  const payload = checkoutEvent({ id: 'evt_nosig', sessionId: order.stripeCheckoutSessionId, orderId: order.id, amountTotal: 2000 });
  const response = await api.request('POST', '/payments/webhook', { rawBody: payload });
  assert.equal(response.status, 400);
  const stored = await models.StoreOrder.findByPk(order.id);
  assert.equal(stored.status, 'pending_payment');
});

test('6.2 webhook avec signature invalide : 400 et commande intacte', async () => {
  const order = await pendingOrder('badsig');
  const payload = checkoutEvent({ id: 'evt_badsig', sessionId: order.stripeCheckoutSessionId, orderId: order.id, amountTotal: 2000 });
  const response = await api.request('POST', '/payments/webhook', {
    rawBody: payload,
    headers: { 'stripe-signature': sign(payload, 'whsec_mauvais_secret') }
  });
  assert.equal(response.status, 400);
  const stored = await models.StoreOrder.findByPk(order.id);
  assert.equal(stored.status, 'pending_payment');
  assert.equal(await models.Entitlement.count({ where: { userId: seed.users.a.id } }), 0);
});

test('6.3 webhook signé mais montant falsifié : commande en anomalie, aucun droit créé', async () => {
  const order = await pendingOrder('mismatch');
  const payload = checkoutEvent({ id: 'evt_mismatch', sessionId: order.stripeCheckoutSessionId, orderId: order.id, amountTotal: 100 });
  const response = await api.request('POST', '/payments/webhook', {
    rawBody: payload,
    headers: { 'stripe-signature': sign(payload) }
  });
  assert.ok([200, 202].includes(response.status), `webhook refusé : ${response.status}`);

  const stored = await models.StoreOrder.findByPk(order.id);
  assert.equal(stored.status, 'amount_mismatch');
  assert.equal(await models.Entitlement.count({ where: { userId: seed.users.a.id } }), 0);
});

test('6.4 webhook signé valide : une seule écriture, rejeu dédupliqué', async () => {
  const order = await pendingOrder('ok', { withDigitalItem: true });
  const payload = checkoutEvent({ id: 'evt_ok_1', sessionId: order.stripeCheckoutSessionId, orderId: order.id, amountTotal: 2000 });
  const headers = { 'stripe-signature': sign(payload) };

  const first = await api.request('POST', '/payments/webhook', { rawBody: payload, headers });
  assert.ok([200, 202].includes(first.status), `webhook valide refusé : ${first.status}`);

  const stored = await models.StoreOrder.findByPk(order.id);
  // Une commande 100 % numérique passe directement en « fulfilled ».
  assert.ok(['paid', 'fulfilled'].includes(stored.status), `statut inattendu : ${stored.status}`);
  assert.equal(await models.Entitlement.count({ where: { userId: seed.users.a.id, resourceId: seed.book.id } }), 1);

  const replay = await api.request('POST', '/payments/webhook', { rawBody: payload, headers });
  assert.ok([200, 202].includes(replay.status));
  assert.equal(await models.Entitlement.count({ where: { userId: seed.users.a.id, resourceId: seed.book.id } }), 1, 'le rejeu a dupliqué le droit');
});

// ---------------------------------------------------------------------------
// 7. Concurrence — 20 requêtes simultanées sur une action critique
// ---------------------------------------------------------------------------

// Course TOCTOU fermée par une transaction avec verrou : la vérification et
// l'écriture sont sérialisées sur la ligne du livre. Ce test est bloquant : il
// échoue si la règle « un avis par lecteur » redevient non atomique.
test('7.1 20 avis simultanés du même lecteur : un seul effet en base', async () => {
  const token = tokens().b;
  const attempts = await Promise.all(
    Array.from({ length: 20 }, (_, index) => api.request('POST', `/books/${seed.book.id}/reviews`, {
      token,
      body: { rating: 5, title: `Avis ${index}`, body: 'Avis concurrent du même lecteur.' },
      timeoutMs: 60000
    }))
  );
  const successes = attempts.filter((item) => item.status < 300);
  assert.equal(successes.length, 1, `succès multiples : ${successes.length} (codes ${attempts.map((i) => i.status).join(',')})`);

  const stored = await models.StoryReview.count({ where: { userId: seed.users.b.id } });
  assert.equal(stored, 1, `la course a créé ${stored} avis`);
});

test('7.2 20 avis simultanés sur la même histoire : un seul effet en base', async () => {
  const collection = await models.Collection.create({
    title: 'Collection concurrence',
    slug: `collection-concurrence-${Date.now()}`,
    description: 'Collection du test de concurrence.'
  });
  const story = await models.Story.create({
    collectionId: collection.id,
    title: 'Histoire concurrence',
    slug: `histoire-concurrence-${Date.now()}`,
    summary: 'Histoire du test de concurrence.',
    type: 'history',
    sourceBadge: 'historical_source',
    status: 'published',
    isFree: true
  });

  const attempts = await Promise.all(
    Array.from({ length: 20 }, (_, index) => api.request('POST', `/stories/${story.id}/reviews`, {
      token: tokens().b,
      body: { rating: 5, title: `Avis ${index}`, body: 'Avis concurrent sur l’histoire.' },
      timeoutMs: 60000
    }))
  );
  const successes = attempts.filter((item) => item.status < 300);
  assert.equal(successes.length, 1, `succès multiples : ${successes.length} (codes ${attempts.map((i) => i.status).join(',')})`);

  const stored = await models.StoryReview.count({ where: { storyId: story.id, userId: seed.users.b.id } });
  assert.equal(stored, 1, `la course a créé ${stored} avis`);
});

// ---------------------------------------------------------------------------
// 8. Fichiers
// ---------------------------------------------------------------------------

async function uploadFile(token, buffer, filename, type) {
  const form = new FormData();
  form.append('kind', 'cover');
  form.append('depictionPolicyConfirmed', 'true');
  form.append('file', new Blob([buffer], { type }), filename);
  const response = await fetch(`${api.baseUrl}/admin/content/images`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: form
  });
  const text = await response.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: response.status, body: parsed };
}

test('8.1 fichier texte renommé en .png : refusé, rien n’est écrit', async () => {
  const before = fs.readdirSync(process.env.PUBLIC_IMAGE_DIRECTORY).length;
  const response = await uploadFile(tokens().editor, Buffer.from('pas une image du tout'), 'faux.png', 'image/png');
  assert.ok([400, 415, 422].includes(response.status), `faux fichier accepté (${response.status})`);
  assert.equal(fs.readdirSync(process.env.PUBLIC_IMAGE_DIRECTORY).length, before);
});

test('8.2 fichier géant : refusé avant écriture', async () => {
  const before = fs.readdirSync(process.env.PUBLIC_IMAGE_DIRECTORY).length;
  const response = await uploadFile(tokens().editor, Buffer.alloc(9 * 1024 * 1024, 0x41), 'geant.png', 'image/png');
  assert.equal(response.status, 413, `code attendu 413, reçu ${response.status}`);
  assert.equal(response.body?.code, 'UPLOAD_TOO_LARGE');
  assert.equal(fs.readdirSync(process.env.PUBLIC_IMAGE_DIRECTORY).length, before);
});

test('8.3 nom de fichier avec ../ : le nom est ignoré, aucune écriture hors dossier', async () => {
  const sharp = require('sharp');
  const png = await sharp({ create: { width: 700, height: 700, channels: 3, background: '#ffffff' } }).png().toBuffer();
  const response = await uploadFile(tokens().editor, png, '../../evil.png', 'image/png');
  assert.ok([200, 201].includes(response.status), `image valide refusée (${response.status})`);

  const directory = process.env.PUBLIC_IMAGE_DIRECTORY;
  assert.equal(fs.existsSync(path.join(directory, 'evil.png')), false);
  assert.equal(fs.existsSync(path.join(directory, '..', 'evil.png')), false);
  const files = fs.readdirSync(directory);
  assert.ok(files.length >= 1);
  assert.ok(files.every((name) => !name.includes('..') && !name.includes('/') && !name.includes('\\')));
});

// ---------------------------------------------------------------------------
// 10. Fichiers privés : accès croisé, jeton rejoué, PDF corrompu, cascade disque
// (placé avant la section 9, qui sature volontairement les limiteurs de débit)
// ---------------------------------------------------------------------------

async function createPrivateMedia({
  userId,
  buffer,
  name,
  bookId = null,
  storyId = null,
  mediaType = 'ebook',
  mimeType = 'application/pdf'
}) {
  const key = `local/private-story-media/${crypto.randomUUID()}`;
  const target = localStoragePath(key);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, buffer);
  const media = await models.MediaAsset.create({
    storyId,
    bookId,
    uploadedBy: userId,
    mediaType,
    fileName: name,
    storageKey: key,
    mimeType,
    size: buffer.length,
    depictionPolicyConfirmed: true,
    metadata: {}
  });
  return { media, target, key };
}

test('10.1 accès croisé : un lecteur sans droit ne lit pas le fichier média d’un autre', async () => {
  const { media, target } = await createPrivateMedia({
    userId: seed.users.b.id,
    bookId: seed.book.id,
    name: 'media-prive-b.pdf',
    buffer: Buffer.from('%PDF-1.4\nmedia prive de B\n%%EOF\n')
  });

  // Lecteur tout neuf : aucun droit sur le livre, contrairement au compte A qui
  // a reçu un droit lors du test 6.4.
  const stranger = await models.User.create({
    firstName: 'Inconnu',
    lastName: 'Sans droit',
    email: `inconnu-${Date.now()}@example.test`,
    passwordHash: seed.users.a.passwordHash,
    role: 'READER',
    status: 'ACTIVE',
    language: 'fr',
    emailVerifiedAt: new Date(),
    tokenVersion: 0
  });
  await models.Entitlement.update(
    { downloadCount: 0, revokedAt: null },
    { where: { id: seed.entitlementB.id } }
  );

  const denied = await api.request('GET', `/media-assets/${media.id}/file`, { token: tokenFor(stranger) });
  assert.equal(denied.status, 403, `lecteur sans droit : ${denied.status}`);
  assert.equal(denied.body?.code, 'CONTENT_LOCKED');

  const anonymous = await api.request('GET', `/media-assets/${media.id}/file`);
  assert.equal(anonymous.status, 403, `visiteur : ${anonymous.status}`);

  const allowed = await api.request('GET', `/media-assets/${media.id}/file`, { token: tokens().b });
  assert.equal(allowed.status, 200, `lecteur avec droit refusé : ${allowed.status}`);
  assert.ok(String(allowed.text).startsWith('%PDF-'), 'contenu servi inattendu');
  assert.ok(fs.existsSync(target), 'le fichier du propriétaire ne doit pas être altéré');
});

test('10.2 jeton de téléchargement rejoué : le second appel est refusé', async () => {
  await models.Entitlement.update(
    { downloadCount: 0, revokedAt: null, expiresAt: null },
    { where: { id: seed.entitlementB.id } }
  );
  const key = `local/private-story-media/${crypto.randomUUID()}`;
  const target = localStoragePath(key);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, '%PDF-1.4\nlivre de test attaque\n%%EOF\n');
  await models.Book.update(
    { fileStorageKey: key, bookFiles: { ar: { key, name: 'livre-ar.pdf' } } },
    { where: { id: seed.book.id } }
  );

  const issued = await api.request('POST', `/books/${seed.book.slug}/download-token`, { token: tokens().b });
  assert.equal(issued.status, 201, `jeton non délivré : ${issued.status} ${JSON.stringify(issued.body)}`);
  const url = String(issued.body.url).replace('/api/v1', '');

  const first = await api.request('GET', url);
  assert.equal(first.status, 200, `premier téléchargement : ${first.status}`);

  const logs = await models.DownloadLog.count({ where: { bookId: seed.book.id } });
  assert.equal(logs, 1, `journal de téléchargement : ${logs}`);

  const replay = await api.request('GET', url);
  assert.ok([403, 409].includes(replay.status), `jeton rejoué accepté : ${replay.status}`);
  assert.equal(
    await models.DownloadLog.count({ where: { bookId: seed.book.id } }),
    1,
    'le rejeu a créé un second téléchargement'
  );
});

test('10.3 PDF corrompu : 422 INVALID_PDF et aucun fichier stocké', async () => {
  const issued = await api.request('POST', '/admin/content/media/upload-url', {
    token: tokens().editor,
    body: {
      mediaType: 'ebook',
      fileName: 'corrompu.pdf',
      mimeType: 'application/pdf',
      depictionPolicyConfirmed: true
    }
  });
  assert.equal(issued.status, 201, `dépôt non autorisé : ${issued.status} ${JSON.stringify(issued.body)}`);
  const mediaId = issued.body.mediaId;

  const broken = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(4096, 0x41)]);
  const form = new FormData();
  form.append('file', new Blob([broken], { type: 'application/pdf' }), 'corrompu.pdf');
  const response = await fetch(`${api.baseUrl}/admin/content/media/${mediaId}/upload`, {
    method: 'POST',
    headers: { authorization: `Bearer ${tokens().editor}` },
    body: form
  });
  const body = await response.json();

  assert.equal(response.status, 422, `code inattendu : ${response.status}`);
  assert.equal(body.code, 'INVALID_PDF');

  const stored = await models.MediaAsset.findByPk(mediaId);
  assert.equal(stored?.metadata?.uploadPending, true, 'le dépôt ne doit pas être finalisé');
  assert.equal(fs.existsSync(localStoragePath(stored.metadata.uploadKey)), false, 'le PDF corrompu a été écrit');

  await stored.destroy();
});

test('10.4 suppression en cascade : le fichier privé disparaît du disque', async () => {
  const collection = await models.Collection.create({
    title: 'Collection cascade',
    slug: `collection-cascade-${Date.now()}`,
    description: 'Collection de test pour la suppression en cascade.'
  });
  const story = await models.Story.create({
    collectionId: collection.id,
    title: 'Histoire cascade',
    slug: `histoire-cascade-${Date.now()}`,
    summary: 'Histoire de test pour la suppression en cascade.',
    type: 'history',
    sourceBadge: 'historical_source',
    status: 'draft',
    isFree: true
  });
  const { media, target } = await createPrivateMedia({
    userId: seed.users.editor.id,
    storyId: story.id,
    name: 'cascade.pdf',
    buffer: Buffer.from('%PDF-1.4\ncascade\n%%EOF\n')
  });
  assert.ok(fs.existsSync(target), 'le fichier doit exister avant la suppression');

  const response = await api.request('DELETE', `/admin/content/stories/${story.id}`, { token: tokens().editor });
  assert.equal(response.status, 204, `suppression refusée : ${response.status} ${JSON.stringify(response.body)}`);

  assert.equal(fs.existsSync(target), false, 'le fichier privé est resté sur le disque');
  assert.equal(await models.MediaAsset.count({ where: { id: media.id } }), 0, 'la ligne MediaAsset survit');
});

// ---------------------------------------------------------------------------
// 9. Limitation du débit et force brute (en dernier : ces tests saturent les compteurs)
// ---------------------------------------------------------------------------

test('9.1 force brute sur la connexion : 429 après 10 tentatives', async () => {
  const statuses = [];
  for (let attempt = 0; attempt < 11; attempt += 1) {
    // Adresses inconnues : on teste le limiteur par IP, pas le verrouillage
    // par compte (couvert par le test d'intégration de l'authentification).
    const response = await api.request('POST', '/auth/login', {
      body: { email: `limite-login-${attempt}@example.test`, password: `MauvaisMotDePasse${attempt}!` }
    });
    statuses.push(response.status);
  }
  assert.ok(statuses.slice(0, 10).every((status) => status === 401), `codes inattendus : ${statuses.join(',')}`);
  assert.equal(statuses[10], 429);
});

test('9.2 force brute sur la connexion administrateur : verrouillage du compte', async () => {
  const statuses = [];
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const response = await api.request('POST', '/admin/auth/login', {
      body: { email: seed.users.admin.email, password: `MauvaisMotDePasse${attempt}!` }
    });
    statuses.push(response.status);
  }
  const locked = await models.User.findByPk(seed.users.admin.id);
  assert.ok(locked.adminLockedUntil, 'le compte admin doit être verrouillé');
  assert.ok(statuses.includes(429), `aucun 429 : ${statuses.join(',')}`);
});

test('9.3 envoi de codes : 429 après 5 demandes', async () => {
  const statuses = [];
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const response = await api.request('POST', '/reader/auth/register/request-code', {
      body: { email: `limite-${attempt}@example.test` }
    });
    statuses.push(response.status);
  }
  assert.equal(statuses[5], 429, `pas de limitation : ${statuses.join(',')}`);
});
