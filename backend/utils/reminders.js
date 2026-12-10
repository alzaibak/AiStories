const { Op } = require('sequelize');
const { ScheduledReminder, User, sequelize } = require('../models');
const { sendTemplateEmail } = require('./email');
const { logError } = require('./errorLogging');
const { unsubscribeUrl } = require('./unsubscribe');
const { orderConfirmationAttachment } = require('./orderInvoice');

/** Backoff exponentiel : 2 min, 4 min, 8 min… plafonné à 1 h. */
const BASE_DELAY_MS = 2 * 60 * 1000;
const MAX_DELAY_MS = 60 * 60 * 1000;
const MAX_ATTEMPTS = Number(process.env.EMAIL_QUEUE_MAX_ATTEMPTS) > 0
  ? Math.floor(Number(process.env.EMAIL_QUEUE_MAX_ATTEMPTS))
  : 5;

function delayForAttempt(attempts) {
  const exponent = Math.max(0, Number(attempts) - 1);
  return Math.min(BASE_DELAY_MS * 2 ** exponent, MAX_DELAY_MS);
}

async function processDueReminders({ limit = 100, now = new Date() } = {}) {
  const pending = await ScheduledReminder.findAll({
    where: { status: 'pending', scheduledAt: { [Op.lte]: now } },
    attributes: ['id'],
    order: [['scheduledAt', 'ASC']],
    limit
  });
  let sent = 0;
  let processed = 0;
  let failed = 0;

  for (const { id } of pending) {
    const transaction = await sequelize.transaction();
    let reminder = null;
    try {
      reminder = await ScheduledReminder.findByPk(id, {
        transaction,
        lock: transaction.LOCK.UPDATE
      });
      if (!reminder || reminder.status !== 'pending' || reminder.scheduledAt > now) {
        await transaction.commit();
        continue;
      }

      processed += 1;
      const user = await User.findByPk(reminder.userId, { transaction });
      const preferenceField = reminder.preferenceCategory === 'marketing' ? 'marketing' : 'reminders';
      if (!user || (
        reminder.preferenceCategory !== 'transactional' &&
        user.emailPreferences?.[preferenceField] === false
      )) {
        await reminder.update({ status: 'cancelled' }, { transaction });
        await transaction.commit();
        continue;
      }

      // La facture est créée avant l'envoi et conserve son numéro : un échec
      // SMTP ne réattribue jamais un nouveau numéro à la même commande.
      let attachments = [];
      let invoiceNumber = null;
      if (reminder.code === 'order_confirmation' && reminder.metadata?.attachInvoice === true) {
        try {
          const generated = await orderConfirmationAttachment(reminder.metadata.orderId);
          attachments = [generated.attachment];
          invoiceNumber = generated.invoice.number;
        } catch (error) {
          // Une commande absente (ligne de test ou donnée purgée) ne doit pas
          // bloquer la confirmation ; une vraie panne, elle, reste réessayée.
          const ignorable = ['ORDER_NOT_FOUND', 'SequelizeForeignKeyConstraintError', 'ER_NO_REFERENCED_ROW_2'];
          const kinds = [error?.code, error?.name].filter(Boolean);
          if (!kinds.some((kind) => ignorable.includes(kind))) throw error;
          logError(`Facture indisponible pour la commande ${reminder.metadata.orderId} : confirmation envoyée sans pièce jointe.`);
        }
      }

      const delivered = await sendTemplateEmail({
        templateCode: reminder.code,
        to: user.email,
        language: user.language,
        userId: user.id,
        preferenceCategory: reminder.preferenceCategory,
        unsubscribeUrl: reminder.preferenceCategory === 'transactional'
          ? null
          : unsubscribeUrl(user.id, { category: reminder.preferenceCategory === 'marketing' ? 'marketing' : 'reminders' }),
        variables: {
          ...(reminder.metadata && typeof reminder.metadata === 'object' ? reminder.metadata : {}),
          firstName: user.firstName,
          lastName: user.lastName,
          email: user.email,
          ...(invoiceNumber ? { invoiceNumber } : {})
        },
        purpose: `reminder:${reminder.code}`,
        attachments
      });
      if (!delivered) {
        // Missing or inactive template: make it visible instead of cancelling
        // the row silently, so the admin can fix the template and resend.
        const attempts = Number(reminder.attempts || 0) + 1;
        await reminder.update({ status: 'failed', attempts }, { transaction });
        failed += 1;
        logError(`E-mail non envoyé : modèle « ${reminder.code} » absent ou inactif (file ${id}).`);
      } else {
        await reminder.update({ status: 'sent', sentAt: now }, { transaction });
        sent += 1;
      }
      await transaction.commit();
    } catch (error) {
      if (!transaction.finished) await transaction.rollback();
      // La ligne reste `pending` avec un backoff : l'envoi est repris plus tard,
      // et on continue avec les autres lignes pour qu'un message en échec ne
      // bloque pas toute la file. Au-delà du plafond, elle passe `failed` et
      // n'est plus jamais retentée.
      failed += 1;
      if (reminder) {
        const attempts = Number(reminder.attempts || 0) + 1;
        if (attempts >= MAX_ATTEMPTS) {
          await reminder.update({ attempts, status: 'failed' });
          logError(`E-mail abandonné après ${attempts} tentatives (${reminder.code}, file ${id}) :`, error);
        } else {
          const retryAt = new Date(now.getTime() + delayForAttempt(attempts));
          await reminder.update({ attempts, scheduledAt: retryAt });
          logError(`Échec de l’envoi de l’e-mail en file (${id}), nouvelle tentative à ${retryAt.toISOString()} :`, error);
        }
      } else {
        logError(`Échec de l’envoi de l’e-mail en file (${id}) :`, error);
      }
    }
  }

  return { processed, sent, failed };
}

module.exports = { processDueReminders, MAX_ATTEMPTS, delayForAttempt, BASE_DELAY_MS, MAX_DELAY_MS };
