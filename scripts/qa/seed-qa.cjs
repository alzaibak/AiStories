// QA fixtures. Creates dedicated @qa.test accounts for every role/status plus a
// plan and a donation campaign, so no real account or real mailbox is involved.
// Idempotent: safe to re-run. Writes scripts/qa/qa-data.json for the Playwright specs.
const fs = require('node:fs');
const path = require('node:path');
const sequelize = require('../../backend/config/database');
const models = require('../../backend/models');
const { hashPassword } = require('../../backend/utils/security');

// Le mot de passe des comptes QA n'est jamais versionné : il vient de
// l'environnement (backend/.env ou variable de shell), comme pour les specs.
const QA_PASSWORD = String(process.env.QA_SEED_PASSWORD || '').trim();
if (process.env.NODE_ENV === 'production') {
  console.error('[seed-qa] Refusé : ce script crée des comptes de test et ne doit jamais être exécuté en production (NODE_ENV=production).');
  process.exit(1);
}
if (QA_PASSWORD.length < 12) {
  console.error('[seed-qa] QA_SEED_PASSWORD est absent ou trop court (12 caractères minimum). Définissez-le dans l’environnement ; aucune valeur par défaut n’est fournie.');
  process.exit(1);
}
const accounts = [
  { key: 'reader', email: 'qa.reader@qa.test', role: 'READER', status: 'ACTIVE', verified: true, firstName: 'Qa', lastName: 'Lecteur' },
  { key: 'unverified', email: 'qa.unverified@qa.test', role: 'READER', status: 'ACTIVE', verified: false, firstName: 'Qa', lastName: 'NonVerifie' },
  { key: 'pending', email: 'qa.pending@qa.test', role: 'READER', status: 'PENDING', verified: false, firstName: 'Qa', lastName: 'EnAttente' },
  { key: 'suspended', email: 'qa.suspended@qa.test', role: 'READER', status: 'SUSPENDED', verified: true, firstName: 'Qa', lastName: 'Suspendu' },
  { key: 'editor', email: 'qa.editor@qa.test', role: 'EDITOR', status: 'ACTIVE', verified: true, firstName: 'Qa', lastName: 'Editeur' },
  { key: 'reviewer', email: 'qa.reviewer@qa.test', role: 'REVIEWER', status: 'ACTIVE', verified: true, firstName: 'Qa', lastName: 'Relecteur' },
  { key: 'admin', email: 'qa.admin@qa.test', role: 'ADMIN', status: 'ACTIVE', verified: true, firstName: 'Qa', lastName: 'Admin' },
  { key: 'superadmin', email: 'qa.superadmin@qa.test', role: 'SUPER_ADMIN', status: 'ACTIVE', verified: true, firstName: 'Qa', lastName: 'SuperAdmin' }
];

const DAY_MS = 24 * 60 * 60 * 1000;
const RETURN_FIXTURE = {
  orderNumber: 'QA-RETOUR-0001',
  bookSlug: 'qa-retour-livre-papier',
  title: 'QA retour — Livre papier'
};

/** Commande livrée il y a 5 jours, avec un livre papier retournable. */
async function seedReturnFixture(readerId) {
  const [policy] = await models.ReturnPolicySettings.findOrCreate({
    where: { id: 1 },
    defaults: { id: 1 }
  });
  if (!policy.returnsEnabled) await policy.update({ returnsEnabled: true });

  const [book] = await models.Book.findOrCreate({
    where: { slug: RETURN_FIXTURE.bookSlug },
    defaults: {
      title: RETURN_FIXTURE.title,
      description: 'Livre papier de test pour le parcours de retour QA.',
      slug: RETURN_FIXTURE.bookSlug,
      format: 'print',
      price: '20.00',
      currency: 'EUR',
      stockQuantity: 50,
      isReturnable: true,
      returnWindowDays: 30,
      status: 'published',
      isPublished: true,
      publishedAt: new Date()
    }
  });
  await book.update({
    title: RETURN_FIXTURE.title,
    format: 'print',
    price: '20.00',
    currency: 'EUR',
    isReturnable: true,
    returnWindowDays: 30,
    status: 'published',
    isPublished: true
  });

  const deliveredAt = new Date(Date.now() - 5 * DAY_MS);
  const shippedAt = new Date(Date.now() - 7 * DAY_MS);
  const orderValues = {
    userId: readerId,
    orderNumber: RETURN_FIXTURE.orderNumber,
    status: 'paid',
    fulfillmentStatus: 'delivered',
    returnStatus: 'none',
    currency: 'EUR',
    subtotal: '20.00',
    discountAmount: '0.00',
    shippingAmount: '0.00',
    total: '20.00',
    paidAmount: '20.00',
    customerEmail: 'qa.reader@qa.test',
    shippingAddress: {
      name: 'Qa Lecteur',
      line1: '1 rue des Tests QA',
      postalCode: '75001',
      city: 'Paris',
      country: 'FR'
    },
    paidAt: deliveredAt,
    shippedAt,
    deliveredAt
  };
  let order = await models.StoreOrder.findOne({ where: { orderNumber: RETURN_FIXTURE.orderNumber } });
  if (order) await order.update(orderValues);
  else order = await models.StoreOrder.create(orderValues);

  // Remet la commande à l'état éligible à chaque lancement du seed.
  const previousReturns = await models.ReturnRequest.findAll({
    where: { orderId: order.id },
    attributes: ['id']
  });
  const returnIds = previousReturns.map((request) => request.id);
  if (returnIds.length) {
    await models.ReturnRefund.destroy({ where: { returnRequestId: returnIds } });
    await models.ReturnEvent.destroy({ where: { returnRequestId: returnIds } });
    await models.ReturnItem.destroy({ where: { returnRequestId: returnIds } });
    await models.ReturnRequest.destroy({ where: { id: returnIds } });
  }

  const itemValues = {
    orderId: order.id,
    bookId: book.id,
    quantity: 1,
    unitPrice: '20.00',
    lineTotalMinor: 2000,
    formatSnapshot: 'print',
    titleSnapshot: RETURN_FIXTURE.title,
    isReturnable: true,
    returnWindowDays: 30,
    legalWithdrawalDays: 14,
    definedShippingFee: '0.00',
    shippingFeeCharged: '0.00',
    pricePaidAfterDiscount: '20.00'
  };
  const existingItem = await models.StoreOrderItem.findOne({
    where: { orderId: order.id, bookId: book.id }
  });
  if (existingItem) await existingItem.update(itemValues);
  else await models.StoreOrderItem.create(itemValues);

  console.log(`[seed-qa] return fixture order #${order.id} (${RETURN_FIXTURE.orderNumber}) delivered 5 days ago, eligible`);
  return {
    orderId: order.id,
    orderNumber: RETURN_FIXTURE.orderNumber,
    bookSlug: RETURN_FIXTURE.bookSlug,
    title: RETURN_FIXTURE.title
  };
}

async function main() {
  await sequelize.authenticate();
  const passwordHash = await hashPassword(QA_PASSWORD);
  const created = {};
  for (const account of accounts) {
    const values = {
      firstName: account.firstName,
      lastName: account.lastName,
      email: account.email,
      passwordHash,
      role: account.role,
      status: account.status,
      language: 'ar',
      emailVerifiedAt: account.verified ? new Date() : null,
      mustChangePassword: false,
      tokenVersion: 0
    };
    const existing = await models.User.findOne({ where: { email: account.email } });
    if (existing) {
      await existing.update(values);
      created[account.key] = existing.id;
    } else {
      const user = await models.User.create(values);
      created[account.key] = user.id;
    }
    console.log(`[seed-qa] ${account.email} role=${account.role} status=${account.status} verified=${account.verified}`);
  }

  const [plan] = await models.Plan.findOrCreate({
    where: { slug: 'qa-mensuel' },
    defaults: {
      name: 'Abonnement QA',
      price: '9.90',
      currency: 'EUR',
      interval: 'month',
      features: ['Accès illimité', 'Sans publicité'],
      translations: {
        ar: { name: 'اشتراك تجريبي', features: ['وصول كامل', 'بدون إعلانات'] },
        en: { name: 'QA subscription', features: ['Unlimited access', 'No ads'] },
        fr: { name: 'Abonnement QA', features: ['Accès illimité', 'Sans publicité'] }
      },
      isActive: true
    }
  });
  await plan.update({ isActive: true });
  console.log(`[seed-qa] plan ${plan.slug} id=${plan.id}`);

  const [campaign] = await models.DonationCampaign.findOrCreate({
    where: { slug: 'qa-campagne' },
    defaults: {
      goalAmount: '5000.00',
      currency: 'EUR',
      status: 'active',
      startsAt: new Date(Date.now() - 86400000),
      endsAt: new Date(Date.now() + 30 * 86400000),
      translations: {
        ar: { title: 'حملة تجريبية', description: 'حملة اختبار للتبرعات.' },
        en: { title: 'QA campaign', description: 'Test campaign for donations.' },
        fr: { title: 'Campagne QA', description: 'Campagne de test pour les dons.' }
      }
    }
  });
  await campaign.update({ status: 'active' });
  console.log(`[seed-qa] campaign ${campaign.slug} id=${campaign.id}`);

  const returnFixture = await seedReturnFixture(created.reader);

  const stories = await models.Story.findAll({ attributes: ['id', 'slug', 'status', 'isFree'] });
  const collections = await models.Collection.findAll({ attributes: ['id', 'slug', 'title'] });
  const books = await models.Book.findAll({ attributes: ['id', 'slug', 'title', 'status', 'format', 'price'] });
  const boxes = await models.MysteryBox.findAll({ attributes: ['id', 'slug', 'status', 'price'] });

  const data = {
    accounts: created,
    emails: Object.fromEntries(accounts.map((a) => [a.key, a.email])),
    planSlug: plan.slug,
    campaignSlug: campaign.slug,
    returnFixture,
    stories: stories.map((s) => s.toJSON()),
    collections: collections.map((c) => c.toJSON()),
    books: books.map((b) => b.toJSON()),
    boxes: boxes.map((b) => b.toJSON())
  };
  fs.writeFileSync(path.join(__dirname, 'qa-data.json'), JSON.stringify(data, null, 2));
  console.log('[seed-qa] wrote qa-data.json');
}

main()
  .catch((error) => {
    console.error('[seed-qa] failed:', error);
    process.exitCode = 1;
  })
  .finally(() => sequelize.close());
