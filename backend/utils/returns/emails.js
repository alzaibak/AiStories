const { sendTemplateEmail, deliverEmail, composeTemplateMessage } = require('../email');
const { User, ReturnItem } = require('../../models');
const policy = require('./policy');
const { toMinor } = require('./refundCalculator');
const { formatMoney, formatDate, returnActionUrl, tokenFor } = require('./format');
const { createNotification } = require('../notifications');

const RETURN_NOTIFICATION_TITLES = {
  return_requested: { fr: 'Demande de retour reçue', en: 'Return request received', ar: 'تم استلام طلب الإرجاع' },
  return_approved: { fr: 'Retour approuvé', en: 'Return approved', ar: 'تمت الموافقة على الإرجاع' },
  return_rejected: { fr: 'Retour refusé', en: 'Return declined', ar: 'تم رفض الإرجاع' },
  return_ship_reminder: { fr: 'Rappel : expédiez votre retour', en: 'Reminder: ship your return', ar: 'تذكير: أرسل إرجاعك' },
  return_received: { fr: 'Retour reçu', en: 'Return received', ar: 'تم استلام الإرجاع' },
  return_inspection_accepted: { fr: 'Retour accepté après inspection', en: 'Return accepted after inspection', ar: 'تم قبول الإرجاع بعد الفحص' },
  return_inspection_partial: { fr: 'Remboursement partiel proposé', en: 'Partial refund offered', ar: 'تم اقتراح استرداد جزئي' },
  return_inspection_rejected: { fr: 'Retour non accepté après inspection', en: 'Return not accepted after inspection', ar: 'لم يتم قبول الإرجاع بعد الفحص' },
  return_refunded: { fr: 'Remboursement envoyé', en: 'Refund sent', ar: 'تم إرسال الاسترداد' },
  return_expired: { fr: 'Délai de retour dépassé', en: 'Return window expired', ar: 'انتهت مهلة الإرجاع' }
};

function breakdownText(items, request, language) {
  const lines = items.map((item) => {
    const explanation = item.calculationBreakdown?.explanation;
    if (explanation?.text) return `${item.titleSnapshot} ×${item.quantity}\n${explanation.text}`;
    return `${item.titleSnapshot} ×${item.quantity} : ${formatMoney(toMinor(item.refundAmount), request.currency, language)}`;
  });
  if (!lines.length) {
    lines.push(formatMoney(toMinor(request.refundAmount), request.currency, language));
  }
  return lines.join('\n\n');
}

/**
 * Sends one lifecycle email of a return request. Text lives in the email_templates
 * table; the admin can override a message through the return policy settings.
 */
async function notifyReturn({ code, request, settings = null, language = 'ar', extra = {} }) {
  const activeSettings = settings || await policy.getReturnPolicy();
  const locale = tokenFor(language);
  const user = request.user || await User.findByPk(request.userId);
  if (!user?.email) return false;
  const items = request.items?.length
    ? request.items
    : await ReturnItem.findAll({ where: { returnRequestId: request.id } });

  const refundMinor = items.reduce((sum, item) => sum + toMinor(item.refundAmount), 0);
  const variables = {
    firstName: user.firstName || '',
    rmaNumber: request.rmaNumber,
    orderId: request.orderId || request.mysteryBoxPurchaseId || '',
    bookTitles: items.map((item) => `${item.titleSnapshot} ×${item.quantity}`).join(', '),
    refundAmount: extra.refundAmount || formatMoney(refundMinor, request.currency, locale),
    shipBackDeadline: formatDate(request.shipBackDeadline, locale) || '—',
    returnAddress: policy.formatReturnAddress(activeSettings.returnAddress, '—'),
    returnInstructions: policy.returnInstructions(activeSettings, locale, request.isSellerFault),
    reason: extra.reason || request.rejectionReason || request.reasonDetails || '',
    inspectionNotes: extra.inspectionNotes || request.inspectionNotes || '',
    refundDeadlineDays: String(activeSettings.refundDeadlineDays || 14),
    bankDelay: String(extra.bankDelay || activeSettings.refundDeadlineDays || 14),
    daysLeft: extra.daysLeft || '',
    refundBreakdown: extra.refundBreakdown || breakdownText(items, request, locale),
    actionUrl: extra.actionUrl || returnActionUrl(request.id, locale)
  };

  const override = activeSettings.emailTemplates?.[code]?.[locale];
  if (override?.subject?.trim() && override?.body?.trim()) {
    const message = composeTemplateMessage({
      templateCode: code,
      template: { translations: { [locale]: override } },
      language: locale,
      variables
    });
    if (message) {
      await deliverEmail({
        to: user.email,
        subject: message.subject,
        html: message.html,
        text: message.text,
        purpose: `return:${code}`,
        userId: user.id,
        templateCode: code
      });
      await createNotification({
        userId: user.id,
        type: code,
        title: RETURN_NOTIFICATION_TITLES[code]?.[locale] || code,
        body: request.rmaNumber || null,
        link: returnActionUrl(request.id, locale).replace(/^https?:\/\/[^/]+/, ''),
        groupKey: `return:${request.id}`,
        user
      });
      return true;
    }
  }

  const sent = await sendTemplateEmail({
    templateCode: code,
    to: user.email,
    language: locale,
    variables,
    purpose: `return:${code}`,
    userId: user.id
  });
  if (!sent) console.warn(`Modèle d’e-mail de retour introuvable ou inactif : ${code}.`);
  if (sent) {
    await createNotification({
      userId: user.id,
      type: code,
      title: RETURN_NOTIFICATION_TITLES[code]?.[locale] || code,
      body: request.rmaNumber || null,
      link: returnActionUrl(request.id, locale).replace(/^https?:\/\/[^/]+/, ''),
      groupKey: `return:${request.id}`,
      user
    });
  }
  return sent;
}

module.exports = { notifyReturn, breakdownText };
