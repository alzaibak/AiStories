const test = require('node:test');
const assert = require('node:assert/strict');

process.env.CLIENT_APP_URL = 'https://stories.example';

// Patch the e-mail module *before* requiring the payments router: it
// destructures sendTemplateEmail at load time, so the stub must exist first.
const emailModule = require('../utils/email');
const sent = [];
emailModule.sendTemplateEmail = async (options) => {
  sent.push(options);
  return true;
};

const models = require('../models');
const { sendDonationFailedEmail, sendCampaignCompletedEmail } = require('../routes/payments');
const { recomputeCampaignProgress } = require('../utils/donationService');

function stub(model, method, implementation, context) {
  const original = model[method];
  model[method] = implementation;
  context.after(() => {
    model[method] = original;
  });
}

function fakeTransaction() {
  return {
    LOCK: { UPDATE: 'UPDATE' },
    finished: false,
    commit: async () => {},
    rollback: async () => {}
  };
}

test('template bodies keep real newlines and render the action button', () => {
  const { TEMPLATES } = require('../migrations/059-donation-emails');
  for (const [code, translations] of TEMPLATES) {
    for (const language of ['ar', 'en', 'fr']) {
      const body = translations[language].body;
      assert.ok(body.includes('\n'), `${code}/${language} keeps a real newline`);
      assert.ok(!body.includes('\\n'), `${code}/${language} has no literal backslash-n`);
      assert.ok(body.includes('{{actionUrl}}'), `${code}/${language} renders the action button`);
    }
  }
});

test('a template that renders a button refuses to send without its action URL', () => {
  const { composeTemplateMessage } = require('../utils/email');
  const template = { translations: { fr: { subject: 'Reçu de don', body: 'Merci.\n{{actionUrl}}' } } };

  assert.throws(() => composeTemplateMessage({
    templateCode: 'donation_receipt',
    template,
    language: 'fr',
    variables: { firstName: 'Amina' }
  }), /action URL/);

  const message = composeTemplateMessage({
    templateCode: 'donation_receipt',
    template,
    language: 'fr',
    variables: { firstName: 'Amina', actionUrl: 'https://stories.example/fr/donations' }
  });
  assert.ok(!message.text.includes('{{actionUrl}}'));
  assert.match(message.html, /https:\/\/stories\.example\/fr\/donations/);
});

test('a failed donation sends one localized failure e-mail', async (context) => {
  sent.length = 0;
  stub(models.Donation, 'findByPk', async () => ({
    id: 9, status: 'failed', userId: 4, amount: '10.00', currency: 'EUR', campaign: null
  }), context);
  stub(models.User, 'findByPk', async () => ({
    id: 4, firstName: 'Amina', email: 'amina@example.test', language: 'fr'
  }), context);

  await sendDonationFailedEmail(9);

  assert.equal(sent.length, 1);
  assert.equal(sent[0].templateCode, 'donation_failed');
  assert.equal(sent[0].to, 'amina@example.test');
  assert.equal(sent[0].language, 'fr');
  assert.equal(sent[0].variables.amount, '10.00');
  assert.equal(sent[0].variables.currency, 'EUR');
  assert.equal(sent[0].variables.actionUrl, 'https://stories.example/fr/donations');
});

test('a paid or anonymous donation never receives a failure e-mail', async (context) => {
  sent.length = 0;
  let donation = null;
  stub(models.Donation, 'findByPk', async () => donation, context);
  stub(models.User, 'findByPk', async () => ({
    id: 4, email: 'amina@example.test', language: 'fr'
  }), context);

  donation = { id: 9, status: 'paid', userId: 4 };
  await sendDonationFailedEmail(9);
  donation = { id: 9, status: 'failed', userId: null };
  await sendDonationFailedEmail(9);

  assert.equal(sent.length, 0);
});

test('a completed campaign notifies its creator with the final totals', async (context) => {
  sent.length = 0;
  stub(models.DonationCampaign, 'findByPk', async () => ({
    id: 12,
    slug: 'livres-pour-yunus',
    status: 'completed',
    createdBy: 2,
    goalAmount: '800.00',
    raisedAmount: '820.00',
    currency: 'EUR',
    translations: { fr: { title: 'Des livres pour Yunus' } }
  }), context);
  stub(models.User, 'findByPk', async () => ({
    id: 2, firstName: 'Youssef', email: 'youssef@example.test', language: 'fr'
  }), context);

  await sendCampaignCompletedEmail(12);

  assert.equal(sent.length, 1);
  assert.equal(sent[0].templateCode, 'campaign_completed');
  assert.equal(sent[0].to, 'youssef@example.test');
  assert.equal(sent[0].variables.campaign, 'Des livres pour Yunus');
  assert.equal(sent[0].variables.raised, '820.00');
  assert.equal(sent[0].variables.goal, '800.00');
  assert.equal(sent[0].variables.currency, 'EUR');
  assert.equal(sent[0].variables.actionUrl, 'https://stories.example/fr/donation-campaigns/livres-pour-yunus');
});

test('an unfinished campaign or one without a creator sends nothing', async (context) => {
  sent.length = 0;
  let campaign = null;
  stub(models.DonationCampaign, 'findByPk', async () => campaign, context);
  stub(models.User, 'findByPk', async () => ({
    id: 2, email: 'youssef@example.test', language: 'fr'
  }), context);

  campaign = { id: 12, slug: 'brouillon', status: 'active', createdBy: 2, translations: {} };
  await sendCampaignCompletedEmail(12);
  campaign = { id: 12, slug: 'terminee', status: 'completed', createdBy: null, translations: {} };
  await sendCampaignCompletedEmail(12);

  assert.equal(sent.length, 0);
});

test('progress recompute reports completedNow only on the transition', async (context) => {
  const updates = [];
  let status = 'active';
  const campaign = {
    id: 12,
    goalAmount: '100.00',
    currency: 'EUR',
    campaignType: 'amount_goal',
    targetUnits: 10,
    costPerUnit: '10.00',
    extraCosts: '0',
    overfundingPolicy: 'close',
    startsAt: null,
    endsAt: null,
    allowCustomAmount: true,
    minAmount: '1',
    maxAmount: null,
    get status() { return status; },
    update: async (values) => {
      updates.push(values);
      if (values.status) status = values.status;
    }
  };
  stub(models.DonationCampaign, 'findByPk', async () => campaign, context);
  stub(models.CampaignItem, 'findAll', async () => [], context);
  stub(models.Donation, 'findAll', async () => ([
    {
      id: 1, status: 'paid', amount: '100.00', currency: 'EUR',
      unitsSponsored: 10, userId: 3, paidAt: new Date(), createdAt: new Date()
    }
  ]), context);
  stub(models.sequelize, 'transaction', async () => fakeTransaction(), context);

  const first = await recomputeCampaignProgress(12);
  const second = await recomputeCampaignProgress(12);

  assert.equal(first.completedNow, true);
  assert.equal(second.completedNow, false);
  assert.equal(updates.filter((values) => values.status === 'completed').length, 1);
});
