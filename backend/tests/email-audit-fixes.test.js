const test = require('node:test');
const assert = require('node:assert/strict');

process.env.JWT_SECRET_KEY = process.env.JWT_SECRET_KEY || 'test-secret-key-that-is-long-enough-for-hmac-signing';
delete process.env.EMAIL_UNSUBSCRIBE_SECRET;

const unsubscribe = require('../utils/unsubscribe');
const { composeEmail, escapeHtml, templateCopy } = require('../utils/emailLayout');
const { preferencesFor, familyEnabled } = require('../utils/notifications');
const migration = require('../migrations/063-email-copy-security-and-renewals');
const shippedMigration = require('../migrations/068-order-shipped-email');

test('un jeton de désinscription est signé, nominatif et à durée limitée', () => {
  const now = Date.now();
  const token = unsubscribe.sign(42, 'marketing', now);
  assert.ok(token);
  assert.deepEqual(unsubscribe.verify(token, { now }), { userId: 42, category: 'marketing' });
  assert.equal(unsubscribe.verify(`${token}x`, { now }), null, 'signature altérée refusée');
  const expired = unsubscribe.verify(token, { now: now + 91 * 24 * 60 * 60 * 1000 });
  assert.equal(expired, null, 'jeton expiré après 90 jours');
});

test('le pied de page marketing contient un lien de désinscription, en HTML et en texte', () => {
  const url = 'https://example.test/api/v1/email/unsubscribe?token=abc';
  const message = composeEmail({
    language: 'fr',
    title: 'Nouvelle histoire',
    intro: 'Bonjour',
    actionUrl: 'https://example.test/fr/stories/x',
    actionLabel: 'Lire',
    unsubscribeUrl: url,
    preferencesUrl: 'https://example.test/fr/account?tab=settings'
  });
  assert.match(message.html, /email\/unsubscribe\?token=abc/);
  assert.match(message.text, /Se désinscrire des annonces/);
  assert.match(message.text, /Gérer mes e-mails/);
});

test('les variables sont échappées dans le HTML', () => {
  assert.equal(escapeHtml('"><script>alert(1)</script>'), '&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;');
});

test('les préférences de notifications retombent sur activé et la sécurité reste toujours active', () => {
  assert.equal(preferencesFor({ emailPreferences: {} }).orders, true);
  assert.equal(preferencesFor({ emailPreferences: { inApp: { orders: false } } }).orders, false);
  assert.equal(familyEnabled({ emailPreferences: { inApp: { security: false } } }, 'security'), true);
  assert.equal(familyEnabled({ emailPreferences: { inApp: { orders: false } } }, 'order_paid'), false);
});

test('le modèle d’alerte de sécurité existe et les textes de commande contiennent le détail', () => {
  const codes = migration.ADDITIONS.map(([code]) => code);
  assert.ok(codes.includes('security_alert'));
  assert.ok(codes.includes('subscription_payment_failed'));
  const order = migration.UPDATES.find(([code]) => code === 'order_confirmation');
  assert.ok(order);
  assert.match(order[1].fr.body, /\{\{items\}\}/);
  assert.match(order[1].fr.body, /\{\{shippingAddress\}\}/);
  const renewal = migration.UPDATES.find(([code]) => code === 'subscription_renewal');
  assert.match(renewal[1].fr.body, /\{\{invoiceNumber\}\}/);
  assert.match(renewal[1].fr.body, /\{\{amount\}\}/);
});

test('le modèle d’expédition existe dans les trois langues avec le suivi et la facture', () => {
  const entry = shippedMigration.ADDITIONS.find(([code]) => code === 'order_shipped');
  assert.ok(entry);
  for (const language of ['ar', 'en', 'fr']) {
    const content = entry[1][language];
    assert.ok(content.subject.trim().length > 0, `objet ${language}`);
    assert.match(content.body, /\{\{trackingNumber\}\}/);
    assert.match(content.body, /\{\{actionUrl\}\}/);
  }
  assert.equal(templateCopy('order_shipped', 'fr').title, 'Commande expédiée');
  assert.equal(templateCopy('order_shipped', 'ar').action, 'عرض طلبي');
});
