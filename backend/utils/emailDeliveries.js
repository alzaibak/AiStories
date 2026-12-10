const MAX_RECIPIENT_LENGTH = 255;
const MAX_CODE_LENGTH = 120;
const MAX_ERROR_LENGTH = 500;

/**
 * Writes one row of the delivery journal. It is intentionally best-effort: a
 * journal failure must never turn a sent e-mail into an API error, and the
 * caller only ever sees the SMTP outcome.
 */
async function recordEmailDelivery({
  userId = null,
  recipient,
  templateCode = null,
  purpose = null,
  status = 'sent',
  providerMessageId = null,
  errorCode = null
} = {}) {
  try {
    const { EmailDelivery } = require('../models');
    if (!EmailDelivery) return null;
    return await EmailDelivery.create({
      userId: Number.isSafeInteger(Number(userId)) ? Number(userId) : null,
      recipient: String(recipient || '').slice(0, MAX_RECIPIENT_LENGTH),
      templateCode: templateCode ? String(templateCode).slice(0, MAX_CODE_LENGTH) : null,
      purpose: purpose ? String(purpose).slice(0, MAX_CODE_LENGTH) : null,
      status: status === 'failed' ? 'failed' : 'sent',
      providerMessageId: providerMessageId ? String(providerMessageId).slice(0, MAX_RECIPIENT_LENGTH) : null,
      errorCode: errorCode ? String(errorCode).slice(0, MAX_ERROR_LENGTH) : null
    });
  } catch (error) {
    // Never log the recipient or a provider payload here.
    console.warn(`Journal d’e-mail indisponible (${purpose || templateCode || 'envoi'}).`);
    return null;
  }
}

module.exports = { recordEmailDelivery };
