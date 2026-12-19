'use strict';

/**
 * Pure refund calculator for AI stories (no database, no network).
 *
 * Every amount is handled in integer minor units (cents). The admin sees the
 * proposed amount and the detail of the deduction; the backend recomputes it
 * from the target order/installment and the stored reason, never from a figure
 * sent by the browser.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const LANGUAGES = ['ar', 'en', 'fr'];

const LABELS = {
  paid_total: { ar: 'المبلغ الإجمالي المدفوع', en: 'Total paid', fr: 'Prix total payé' },
  usage_deduction: { ar: 'المبلغ المخصوم', en: 'Amount deducted', fr: 'Montant déduit' },
  refund_cap: { ar: 'سقف الرصيد القابل للاسترداد', en: 'Refundable balance cap', fr: 'Plafond du solde remboursable' },
  proposed_total: { ar: 'المبلغ المقترح للاسترداد', en: 'Proposed refund', fr: 'Montant proposé' }
};

function roundMinor(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number) : 0;
}

function toMinor(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.round(number * 100);
}

function fromMinor(minor) {
  return (roundMinor(minor) / 100).toFixed(2);
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function cleanNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function pickLanguage(language) {
  return LANGUAGES.includes(language) ? language : 'fr';
}

function localizedLabel(label, language) {
  const locale = pickLanguage(language);
  return label?.[locale] || label?.fr || label?.en || label?.ar || '';
}

function resolveBasis(prorationBasis, targetType) {
  if (['days', 'downloads', 'none'].includes(prorationBasis)) return prorationBasis;
  return targetType === 'subscription_payment' ? 'days' : 'downloads';
}

/**
 * Computes the proposed refund and a structured breakdown.
 *
 * @param {object} input
 * @param {'order'|'subscription_payment'} input.targetType
 * @param {number} input.paidMinor            total paid for the order / installment
 * @param {number} input.alreadyRefundedMinor cumulative amount already refunded
 * @param {string} input.category             reason category
 * @param {string} [input.prorationBasis]     auto | days | downloads | none
 * @param {number|null} [input.legalWindowDays]
 * @param {number} [input.daysElapsed]
 * @param {number|null} [input.periodDays]    covered period for a subscription installment
 * @param {number} [input.downloadsUsed]
 * @param {number|null} [input.downloadLimit]
 * @param {number} [input.storiesRead]
 * @param {boolean} [input.immediateAccessConsent]
 */
function calculateRefundProposal(input = {}) {
  const targetType = input.targetType === 'subscription_payment' ? 'subscription_payment' : 'order';
  const paidMinor = Math.max(0, roundMinor(input.paidMinor));
  const alreadyRefundedMinor = clamp(roundMinor(input.alreadyRefundedMinor), 0, paidMinor);
  const remainingMinor = Math.max(0, paidMinor - alreadyRefundedMinor);
  const category = String(input.category || 'service_failure');
  const legalWindowDays = Number.isFinite(Number(input.legalWindowDays)) && input.legalWindowDays !== null && input.legalWindowDays !== undefined
    ? Math.max(0, Math.round(Number(input.legalWindowDays)))
    : null;
  const daysElapsed = Math.max(0, Math.floor(cleanNumber(input.daysElapsed, 0)));
  const periodDays = input.periodDays === null || input.periodDays === undefined
    ? null
    : Math.max(1, Math.round(cleanNumber(input.periodDays, 0)));
  const downloadsUsed = Math.max(0, Math.round(cleanNumber(input.downloadsUsed, 0)));
  const downloadLimit = input.downloadLimit === null || input.downloadLimit === undefined
    ? null
    : Math.max(0, Math.round(cleanNumber(input.downloadLimit, 0)));
  const storiesRead = Math.max(0, Math.round(cleanNumber(input.storiesRead, 0)));
  const immediateAccessConsent = Boolean(input.immediateAccessConsent);
  const withinLegalWindow = legalWindowDays === null ? true : daysElapsed <= legalWindowDays;

  const hasDownloadUsage = downloadsUsed > 0;
  const hasUsage = hasDownloadUsage
    || storiesRead > 0
    || (targetType === 'subscription_payment' && daysElapsed > 0);

  const rawBasis = String(input.prorationBasis || 'auto');
  const basis = resolveBasis(rawBasis, targetType);
  // Pour un achat ponctuel, le prorata n'est dû que si le client a demandé
  // l'accès immédiat (consentement enregistré) et a déjà consommé le service.
  const consentMissing = targetType === 'order' && !immediateAccessConsent;

  let deductionMinor = 0;
  let usageRatio = 0;
  let deductionDetail = { code: 'no_deduction', basis };
  let noUsage = false;

  if (basis === 'none') {
    deductionDetail = { code: 'none', basis };
  } else if (category === 'withdrawal' && !hasUsage) {
    noUsage = true;
    deductionDetail = { code: 'no_usage', basis };
  } else if (category === 'withdrawal' && consentMissing) {
    deductionDetail = { code: 'no_immediate_consent', basis, hasUsage };
  } else if (basis === 'days') {
    const effectivePeriod = periodDays && periodDays > 0
      ? periodDays
      : (legalWindowDays && legalWindowDays > 0 ? legalWindowDays : 30);
    usageRatio = clamp(daysElapsed / effectivePeriod, 0, 1);
    deductionMinor = Math.round(paidMinor * usageRatio);
    deductionDetail = {
      code: 'days',
      basis: 'days',
      daysElapsed,
      periodDays: effectivePeriod,
      ratio: usageRatio,
      ratioPercent: Math.round(usageRatio * 10000) / 100,
      paidMinor
    };
  } else if (basis === 'downloads') {
    const effectiveLimit = downloadLimit && downloadLimit > 0 ? downloadLimit : (downloadsUsed > 0 ? downloadsUsed : 0);
    if (downloadsUsed > 0 && effectiveLimit > 0) {
      usageRatio = clamp(downloadsUsed / effectiveLimit, 0, 1);
      deductionMinor = Math.round(paidMinor * usageRatio);
      deductionDetail = {
        code: 'downloads',
        basis: 'downloads',
        downloadsUsed,
        downloadLimit: effectiveLimit,
        limitKnown: Boolean(downloadLimit && downloadLimit > 0),
        ratio: usageRatio,
        ratioPercent: Math.round(usageRatio * 10000) / 100,
        paidMinor
      };
    } else {
      deductionDetail = { code: 'no_usage', basis: 'downloads', downloadsUsed, downloadLimit };
    }
  }

  deductionMinor = clamp(deductionMinor, 0, paidMinor);
  const uncappedProposedMinor = paidMinor - deductionMinor;
  const proposedMinor = Math.min(uncappedProposedMinor, remainingMinor);
  const cappedByRemaining = proposedMinor < uncappedProposedMinor;

  const lines = [
    {
      code: 'paid_total',
      label: LABELS.paid_total,
      amountMinor: paidMinor,
      detail: { paidMinor }
    },
    {
      code: 'usage_deduction',
      label: LABELS.usage_deduction,
      amountMinor: deductionMinor > 0 ? -deductionMinor : 0,
      detail: deductionDetail
    }
  ];
  if (cappedByRemaining) {
    lines.push({
      code: 'refund_cap',
      label: LABELS.refund_cap,
      amountMinor: proposedMinor - uncappedProposedMinor,
      detail: {
        alreadyRefundedMinor,
        remainingMinor,
        uncappedProposedMinor
      }
    });
  }
  lines.push({
    code: 'proposed_total',
    label: LABELS.proposed_total,
    amountMinor: proposedMinor,
    detail: {}
  });

  const usage = {
    daysElapsed,
    periodDays,
    downloadsUsed,
    downloadLimit,
    storiesRead,
    storiesGenerated: null,
    creditsUsed: null,
    storiesGeneratedTracked: false,
    creditsTracked: false,
    immediateAccessConsent,
    hasUsage
  };

  return {
    targetType,
    category,
    prorationBasis: rawBasis,
    resolvedBasis: basis,
    basis,
    legalWindowDays,
    withinLegalWindow,
    immediateAccessConsent,
    noUsage,
    paidMinor,
    paidAmount: fromMinor(paidMinor),
    alreadyRefundedMinor,
    alreadyRefundedAmount: fromMinor(alreadyRefundedMinor),
    remainingMinor,
    remainingAmount: fromMinor(remainingMinor),
    deductionMinor,
    deductionAmount: fromMinor(deductionMinor),
    usageRatio,
    usagePercent: Math.round(usageRatio * 10000) / 100,
    uncappedProposedMinor,
    proposedMinor,
    proposedAmount: fromMinor(proposedMinor),
    cappedByRemaining,
    deductionDetail,
    usage,
    lines
  };
}

function formatPercent(value) {
  return new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(Number(value) || 0);
}

function formatMoney(minor, currency) {
  return `${fromMinor(minor)} ${String(currency || 'EUR').toUpperCase()}`;
}

function detailText(line, language, currency, result) {
  const locale = pickLanguage(language);
  const detail = line.detail || {};
  if (line.code === 'usage_deduction') {
    if (detail.code === 'days') {
      const percent = `${formatPercent(detail.ratioPercent)} %`;
      const paid = formatMoney(result.paidMinor, currency);
      if (locale === 'en') return `Used share: ${detail.daysElapsed} day(s) elapsed out of ${detail.periodDays} = ${percent} of ${paid}.`;
      if (locale === 'ar') return `الحصة المستهلكة: ${detail.daysElapsed} يوم/أيام من أصل ${detail.periodDays} = ${percent} من ${paid}.`;
      return `Part consommée : ${detail.daysElapsed} jour(s) écoulé(s) sur ${detail.periodDays} = ${percent} de ${paid}.`;
    }
    if (detail.code === 'downloads') {
      const percent = `${formatPercent(detail.ratioPercent)} %`;
      const paid = formatMoney(result.paidMinor, currency);
      if (locale === 'en') return `Used share: ${detail.downloadsUsed} download(s) out of ${detail.downloadLimit} = ${percent} of ${paid}.`;
      if (locale === 'ar') return `الحصة المستهلكة: ${detail.downloadsUsed} تنزيل/تنزيلات من أصل ${detail.downloadLimit} = ${percent} من ${paid}.`;
      return `Part consommée : ${detail.downloadsUsed} téléchargement(s) sur ${detail.downloadLimit} = ${percent} de ${paid}.`;
    }
    if (detail.code === 'no_usage') {
      if (locale === 'en') return 'No usage recorded: no deduction.';
      if (locale === 'ar') return 'لم يُسجَّل أي استعمال: لا يوجد خصم.';
      return 'Aucun usage constaté : aucune déduction.';
    }
    if (detail.code === 'no_immediate_consent') {
      if (locale === 'en') return 'Immediate access was not requested: no deduction.';
      if (locale === 'ar') return 'لم يُطلب الوصول الفوري: لا يوجد خصم.';
      return 'Accès immédiat non demandé : aucune déduction.';
    }
    if (detail.code === 'none') {
      if (locale === 'en') return 'No deduction for this reason.';
      if (locale === 'ar') return 'لا يوجد خصم لهذا السبب.';
      return 'Aucune déduction pour ce motif.';
    }
  }
  if (line.code === 'refund_cap') {
    const remaining = formatMoney(result.remainingMinor, currency);
    const already = formatMoney(detail.alreadyRefundedMinor, currency);
    if (locale === 'en') return `Capped to the refundable balance: ${remaining} (already refunded: ${already}).`;
    if (locale === 'ar') return `تم تحديده بسقف الرصيد القابل للاسترداد: ${remaining} (المسترد سابقًا: ${already}).`;
    return `Plafonné au solde remboursable : ${remaining} (déjà remboursé : ${already}).`;
  }
  return '';
}

/**
 * Localized explanation of a proposal for the admin screen and the customer
 * e-mail ("montant déduit" line with the detail of the calculation).
 */
function explainProposal(result, language, currency, formatter = formatMoney) {
  const locale = pickLanguage(language);
  const lines = (result.lines || []).map((line) => {
    const detail = line.code === 'usage_deduction' || line.code === 'refund_cap'
      ? detailText(line, locale, currency, result)
      : '';
    const amount = line.code === 'usage_deduction' && line.amountMinor < 0
      ? `-${formatter(Math.abs(line.amountMinor), currency)}`
      : formatter(line.amountMinor, currency);
    return {
      code: line.code,
      label: localizedLabel(line.label, locale),
      amountMinor: line.amountMinor,
      amount,
      detail,
      detailCode: line.detail?.code || null
    };
  });
  const text = lines
    .map((line) => `${line.label} : ${line.amount}${line.detail ? ` — ${line.detail}` : ''}`)
    .join('\n');
  return { lines, text };
}

module.exports = {
  DAY_MS,
  LABELS,
  calculateRefundProposal,
  explainProposal,
  localizedLabel,
  fromMinor,
  toMinor,
  roundMinor
};
