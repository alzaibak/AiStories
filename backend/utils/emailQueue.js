const { ScheduledReminder } = require('../models');

const preferenceFields = {
  reminders: 'reminders',
  marketing: 'marketing'
};

function buildEmailQueueRows({ recipients, code, preferenceCategory, dedupeKeyPrefix, metadata, scheduledAt = new Date() }) {
  if (!['reminders', 'marketing', 'transactional'].includes(preferenceCategory)) {
    throw new Error(`Unsupported email preference category: ${preferenceCategory}`);
  }
  const preferenceField = preferenceFields[preferenceCategory];
  return recipients
    .filter((user) => user && (!preferenceField || user.emailPreferences?.[preferenceField] !== false))
    .map((user) => ({
      userId: user.id,
      code,
      preferenceCategory,
      dedupeKey: `${dedupeKeyPrefix}:${user.id}`,
      scheduledAt,
      metadata: typeof metadata === 'function' ? metadata(user) : metadata
    }));
}

/**
 * Met en file un e-mail transactionnel pour un destinataire unique.
 *
 * La ligne `scheduled_reminders` est écrite dans la transaction de l'appelant
 * quand il en fournit une : le webhook Stripe la commit avec l'état de la
 * commande, donc un redémarrage juste après l'acquittement ne perd pas l'envoi.
 * `dedupeKey` rend le rejeu idempotent (index unique).
 */
async function enqueueTransactionalEmail({
  templateCode,
  userId,
  variables = {},
  dedupeKey,
  scheduledAt = new Date(),
  transaction
} = {}) {
  const recipientId = Number(userId);
  if (!Number.isSafeInteger(recipientId) || recipientId < 1) {
    throw new Error('A queued e-mail needs a valid recipient user id.');
  }
  const [row] = buildEmailQueueRows({
    recipients: [{ id: recipientId }],
    code: templateCode,
    preferenceCategory: 'transactional',
    dedupeKeyPrefix: dedupeKey || `${templateCode}:${recipientId}`,
    metadata: variables,
    scheduledAt
  });
  await ScheduledReminder.bulkCreate([row], {
    ignoreDuplicates: true,
    validate: true,
    ...(transaction ? { transaction } : {})
  });
  return row;
}

async function enqueueTemplateEmails(options) {
  const rows = buildEmailQueueRows(options);
  for (let offset = 0; offset < rows.length; offset += 500) {
    await ScheduledReminder.bulkCreate(rows.slice(offset, offset + 500), {
      ignoreDuplicates: true,
      validate: true
    });
  }
  return rows.length;
}

module.exports = { buildEmailQueueRows, enqueueTransactionalEmail, enqueueTemplateEmails };
