const test = require('node:test');
const assert = require('node:assert/strict');
const models = require('../models');
const email = require('../utils/email');

// Le processeur de file est importé APRÈS les doublures : il capture
// `sendTemplateEmail` et `ScheduledReminder` au chargement du module.
const reader = {
  id: 7,
  email: 'reader@example.test',
  firstName: 'Amina',
  lastName: 'B.',
  language: 'fr'
};

const queue = [];
let sends = 0;
let failNextSend = true;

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
    // Même contrat que `ignoreDuplicates` sur l'index unique de `dedupeKey`.
    for (const row of rows) {
      if (row.dedupeKey && queue.some((entry) => entry.dedupeKey === row.dedupeKey)) continue;
      queue.push({
        id: queue.length + 1,
        status: 'pending',
        sentAt: null,
        ...row,
        async update(values) {
          Object.assign(this, values);
        }
      });
    }
    return rows;
  },
  async findAll({ limit = 100 } = {}) {
    return queue
      .filter((row) => row.status === 'pending')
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
  if (failNextSend) {
    failNextSend = false;
    throw new Error('SMTP down');
  }
  return true;
};

const { enqueueTransactionalEmail } = require('../utils/emailQueue');
const { processDueReminders } = require('../utils/reminders');

test.after(() => {
  models.User = originals.user;
  models.ScheduledReminder = originals.scheduledReminder;
  models.sequelize.transaction = originals.transaction;
  email.sendTemplateEmail = originals.sendTemplateEmail;
});

test('un envoi en échec reste en file, est repris, puis n’est plus jamais renvoyé', async () => {
  const now = new Date(Date.now() + 1000);
  await enqueueTransactionalEmail({
    templateCode: 'order_confirmation',
    userId: 7,
    variables: { orderId: 42 },
    dedupeKey: 'order-confirmation:42'
  });
  // Un rejeu (webhook réessayé) ne crée pas une seconde ligne.
  await enqueueTransactionalEmail({
    templateCode: 'order_confirmation',
    userId: 7,
    variables: { orderId: 42 },
    dedupeKey: 'order-confirmation:42'
  });
  assert.equal(queue.length, 1, 'la clé de déduplication doit éviter un doublon');
  assert.equal(queue[0].status, 'pending');

  // 1er passage : le SMTP échoue. La ligne reste en attente, prête à être reprise.
  const first = await processDueReminders({ now });
  assert.equal(first.failed, 1);
  assert.equal(first.sent, 0);
  assert.equal(sends, 1);
  assert.equal(queue[0].status, 'pending');
  assert.equal(queue[0].sentAt, null);

  // 2e passage : l'envoi réussit une seule fois.
  // Le backoff repousse la reprise : on se place à l'échéance annoncée.
  const retryAt = new Date(queue[0].scheduledAt);
  const second = await processDueReminders({ now: retryAt });
  assert.equal(second.failed, 0);
  assert.equal(second.sent, 1);
  assert.equal(sends, 2);
  assert.equal(queue[0].status, 'sent');
  assert.ok(queue[0].sentAt);

  // 3e passage : plus rien à traiter, aucun renvoi de l'e-mail déjà parti.
  const third = await processDueReminders({ now: retryAt });
  assert.equal(third.processed, 0);
  assert.equal(third.sent, 0);
  assert.equal(third.failed, 0);
  assert.equal(sends, 2);
});
