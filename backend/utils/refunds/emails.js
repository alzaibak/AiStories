'use strict';

const { sendTemplateEmail } = require('../email');

const LANGUAGES = ['ar', 'en', 'fr'];

function bankDelayDays() {
  const raw = Number(process.env.REFUND_BANK_DELAY_DAYS);
  if (!Number.isFinite(raw)) return 7;
  return Math.min(60, Math.max(1, Math.round(raw)));
}

function pickLanguage(language, fallback = 'fr') {
  if (LANGUAGES.includes(language)) return language;
  if (LANGUAGES.includes(fallback)) return fallback;
  return 'fr';
}

function accountUrl(language, orderId = null) {
  const base = String(process.env.CLIENT_APP_URL || 'http://localhost:8080').replace(/\/+$/, '');
  const locale = pickLanguage(language);
  return orderId ? `${base}/${locale}/account?order=${encodeURIComponent(orderId)}` : `${base}/${locale}/account`;
}

function localizedReasonLabel(reason, language) {
  const locale = pickLanguage(language);
  const translations = reason?.reasonSnapshot?.translations || reason?.translations || {};
  return translations[locale] || translations.fr || translations.en || translations.ar || reason?.reasonCode || reason?.code || '';
}

/**
 * Sends the customer e-mail once a refund is confirmed by the payment provider
 * (or for a zero-amount decision, in which case the amount is stated as 0).
 * Never throws into the refund flow: the refund is already recorded.
 */
async function notifyRefundProcessed({
  request,
  target,
  reason,
  user,
  language,
  breakdownText,
  zeroAmount = false
}) {
  if (!user?.email) return false;
  const locale = pickLanguage(language, user.language);
  const isOrder = request.targetType === 'order';
  const orderReference = isOrder
    ? (target?.order?.orderNumber || `#${request.orderId}`)
    : (target?.payment?.stripeInvoiceId || `#${request.subscriptionPaymentId}`);
  const targetLabel = isOrder
    ? { ar: 'الطلب', en: 'order', fr: 'la commande' }[locale]
    : { ar: 'دفعة الاشتراك', en: 'subscription payment', fr: 'l’échéance d’abonnement' }[locale];
  const finalMinor = Number.isFinite(Number(request.finalMinor)) ? Number(request.finalMinor) : 0;
  const variables = {
    firstName: user.firstName || '',
    orderReference,
    targetLabel,
    reasonLabel: localizedReasonLabel(reason || request, locale),
    refundAmount: (finalMinor / 100).toFixed(2),
    currency: String(request.currency || 'EUR').toUpperCase(),
    refundBreakdown: breakdownText || '',
    bankDelayDays: String(bankDelayDays()),
    zeroAmount: zeroAmount ? '1' : '0',
    actionUrl: accountUrl(locale, isOrder ? request.orderId : null)
  };
  return sendTemplateEmail({
    templateCode: 'refund_request_processed',
    to: user.email,
    language: locale,
    variables,
    purpose: 'refund_request_processed',
    userId: user.id || null
  });
}

module.exports = {
  bankDelayDays,
  notifyRefundProcessed,
  accountUrl
};
