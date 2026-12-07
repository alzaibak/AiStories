const test = require('node:test');
const assert = require('node:assert/strict');
const { Op } = require('sequelize');

// Plafond réduit pour garder le test rapide ; la valeur par défaut est 5.
process.env.EMAIL_QUEUE_MAX_ATTEMPTS = '3';

const models = require('../models');
const email = require('../utils/email');

const reader = {
  id: 7,
  email: 'reader@example.test',
  firstName: 'Amina',
  lastName: 'B.',
  language: 'fr'
};

const queue = [];
let sends = 0;
let failuresRemaining = 0;
let currentNow = new Date();

function fakeTransaction() {
  return {
    LOCK: { UPDATE: 'UPDATE' },
    finished: false,
    commit: async function commit() { this.finished = true; },
    rollback: async function rollback() { this.finished = true; }
  };
}

const originals = {
  user: models.User,
  scheduledReminder: models.ScheduledReminder,
  transaction: models.sequelize.transaction,
  sendTemplateEmail: email.sendTemplateEmail
};

models.User = { findByPk: async () => reader };
models.ScheduledReminder = {
  async bulkCreate(rows) {
    for (const row of rows) {
      if (row.dedupeKey && queue.some((entry) => entry.dedupeKey === row.dedupeKey)) continue;
      queue.push({
        id: queue.length + 1,
        status: 'pending',
        attempts: 0,
        sentAt: null,
        ...row,
        async update(values) {
          Object.assign(this, values);
        }
      });
    }
    return rows;
  },
  async findAll({ where, limit = 100 } = {}) {
    const due = where?.scheduledAt?.[Op.lte] ?? currentNow;
    return queue
      .filter((row) => row.status === 'pending' && new Date(row.scheduledAt) <= new Date(due))
      .sort((a, b) => new Date(a.scheduledAt) - new Date(b.scheduledAt))
      .slice(0, limit)
      .map((row) => ({ id: row.id }));
  },
  async findByPk(id) {
    return queue.find((row) => row.id === id) || null;
  }
};
models.sequelize.transaction = async () => fakeTransaction();
email.sendTemplateEmail = async () => {
  sends += 1;
  if (failuresRemaining > 0) {
    failuresRemaining -= 1;
    throw new Error('SMTP down');
  }
  return true;
};

const {
  processDueReminders,
  MAX_ATTEMPTS,
  delayForAttempt,
  BASE_DELAY_MS,
  MAX_DELAY_MS
} = require('../utils/reminders');
const { enqueueTransactionalEmail } = require('../utils/emailQueue');

test.after(() => {
  models.User = originals.user;
  models.ScheduledReminder = originals.scheduledReminder;
  models.sequelize.transaction = originals.transaction;
  email.sendTemplateEmail = originals.sendTemplateEmail;
});

function resetQueue({ failures = 0 } = {}) {
  queue.length = 0;
  sends = 0;
  failuresRemaining = failures;
  currentNow = new Date(Date.now() + 1000);
}

async function poll(at) {
  currentNow = at;
  return processDueReminders({ now: at });
}

async function enqueue() {
  await enqueueTransactionalEmail({
    templateCode: 'order_confirmation',
    userId: 7,
    variables: { orderId: 42 },
    dedupeKey: 'order-confirmation:42',
    scheduledAt: currentNow
  });
  return queue[0];
}

test('le backoff double à chaque échec, plafonné à une heure', () => {
  assert.equal(delayForAttempt(1), BASE_DELAY_MS);
  assert.equal(delayForAttempt(2), BASE_DELAY_MS * 2);
  assert.equal(delayForAttempt(3), BASE_DELAY_MS * 4);
  assert.equal(delayForAttempt(10), MAX_DELAY_MS);
});

test('un envoi définitivement en échec est abandonné après le plafond, sans nouvel essai', async () => {
  resetQueue({ failures: Infinity });
  assert.equal(MAX_ATTEMPTS, 3);

  const row = await enqueue();
  const firstPoll = currentNow;

  // 1re tentative : échec, compteur à 1, prochaine tentative repoussée.
  await poll(firstPoll);
  assert.equal(row.attempts, 1);
  assert.equal(row.status, 'pending');
  const firstRetryAt = new Date(row.scheduledAt);
  assert.equal(firstRetryAt.getTime(), firstPoll.getTime() + delayForAttempt(1));

  // Avant l'échéance du backoff, la ligne n'est pas reprise.
  const early = await poll(new Date(firstRetryAt.getTime() - 1000));
  assert.equal(early.processed, 0);
  assert.equal(sends, 1);

  // 2e tentative : nouvel échec, délai doublé.
  await poll(firstRetryAt);
  assert.equal(row.attempts, 2);
  assert.equal(row.status, 'pending');
  const secondRetryAt = new Date(row.scheduledAt);
  assert.equal(secondRetryAt.getTime(), firstRetryAt.getTime() + delayForAttempt(2));

  // 3e échec : plafond atteint, la ligne est abandonnée.
  await poll(secondRetryAt);
  assert.equal(row.attempts, 3);
  assert.equal(row.status, 'failed');
  assert.equal(sends, 3);

  // Plus jamais retentée, même longtemps après.
  const later = await poll(new Date(secondRetryAt.getTime() + 24 * 60 * 60 * 1000));
  assert.equal(later.processed, 0);
  assert.equal(later.failed, 0);
  assert.equal(sends, 3);
  assert.equal(row.status, 'failed');
});

test('un envoi qui échoue puis réussit est repris une seule fois, avec son compteur', async () => {
  resetQueue({ failures: 2 });

  const row = await enqueue();
  const start = currentNow;

  await poll(start);
  assert.equal(row.attempts, 1);
  assert.equal(row.status, 'pending');

  const retryAt = new Date(row.scheduledAt);
  await poll(retryAt);
  assert.equal(row.attempts, 2);
  assert.equal(row.status, 'pending');

  const recoveryAt = new Date(row.scheduledAt);
  const recovered = await poll(recoveryAt);
  assert.equal(recovered.sent, 1);
  assert.equal(recovered.failed, 0);
  assert.equal(row.status, 'sent');
  assert.equal(row.attempts, 2, 'le compteur conserve l’historique des échecs');
  assert.equal(sends, 3);

  // Rien n'est renvoyé ensuite.
  const after = await poll(new Date(recoveryAt.getTime() + 60 * 60 * 1000));
  assert.equal(after.processed, 0);
  assert.equal(sends, 3);
});
