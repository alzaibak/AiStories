'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  calculateRefundProposal,
  explainProposal,
  fromMinor,
  toMinor
} = require('../utils/refunds/calculator');

test('rétractation sans usage : remboursement total, aucune déduction', () => {
  const result = calculateRefundProposal({
    targetType: 'order',
    paidMinor: 4000,
    alreadyRefundedMinor: 0,
    category: 'withdrawal',
    prorationBasis: 'auto',
    legalWindowDays: 14,
    daysElapsed: 2,
    downloadsUsed: 0,
    downloadLimit: 1,
    storiesRead: 0,
    immediateAccessConsent: true
  });
  assert.equal(result.noUsage, true);
  assert.equal(result.deductionMinor, 0);
  assert.equal(result.proposedMinor, 4000);
  assert.equal(result.proposedAmount, '40.00');
  assert.equal(result.withinLegalWindow, true);
  const deduction = result.lines.find((line) => line.code === 'usage_deduction');
  assert.equal(deduction.amountMinor, 0);
  assert.equal(deduction.detail.code, 'no_usage');
  const explanation = explainProposal(result, 'fr', 'EUR');
  assert.match(explanation.text, /Montant déduit : 0\.00 EUR/);
  assert.match(explanation.text, /Aucun usage constaté/);
});

test('rétractation avec usage (abonnement) : prorata par jours écoulés', () => {
  const result = calculateRefundProposal({
    targetType: 'subscription_payment',
    paidMinor: 3000,
    alreadyRefundedMinor: 0,
    category: 'withdrawal',
    prorationBasis: 'auto',
    legalWindowDays: 14,
    daysElapsed: 10,
    periodDays: 30,
    downloadsUsed: 0,
    storiesRead: 0,
    immediateAccessConsent: true
  });
  assert.equal(result.basis, 'days');
  assert.equal(result.noUsage, false);
  assert.equal(result.deductionMinor, 1000);
  assert.equal(result.proposedMinor, 2000);
  assert.equal(result.usagePercent, 33.33);
  const explanation = explainProposal(result, 'fr', 'EUR');
  assert.match(explanation.text, /10 jour\(s\) écoulé\(s\) sur 30/);
  assert.match(explanation.text, /Montant déduit : -10\.00 EUR/);
  assert.match(explanation.text, /Montant proposé : 20\.00 EUR/);
  const english = explainProposal(result, 'en', 'EUR');
  assert.match(english.text, /Used share: 10 day\(s\) elapsed out of 30/);
});

test('rétractation avec usage (achat ponctuel) : prorata par téléchargements', () => {
  const result = calculateRefundProposal({
    targetType: 'order',
    paidMinor: 4000,
    alreadyRefundedMinor: 0,
    category: 'withdrawal',
    prorationBasis: 'auto',
    legalWindowDays: 14,
    daysElapsed: 3,
    downloadsUsed: 1,
    downloadLimit: 2,
    storiesRead: 0,
    immediateAccessConsent: true
  });
  assert.equal(result.basis, 'downloads');
  assert.equal(result.deductionMinor, 2000);
  assert.equal(result.proposedMinor, 2000);
  assert.equal(result.usage.hasUsage, true);

  const fullyDownloaded = calculateRefundProposal({
    targetType: 'order',
    paidMinor: 4000,
    alreadyRefundedMinor: 0,
    category: 'withdrawal',
    prorationBasis: 'downloads',
    daysElapsed: 1,
    downloadsUsed: 1,
    downloadLimit: 1,
    immediateAccessConsent: true
  });
  assert.equal(fullyDownloaded.proposedMinor, 0);
  assert.equal(fullyDownloaded.deductionMinor, 4000);
});

test('rétractation d’un achat ponctuel sans consentement d’accès immédiat : remboursement total malgré usage', () => {
  const result = calculateRefundProposal({
    targetType: 'order',
    paidMinor: 4000,
    alreadyRefundedMinor: 0,
    category: 'withdrawal',
    prorationBasis: 'auto',
    legalWindowDays: 14,
    daysElapsed: 3,
    downloadsUsed: 1,
    downloadLimit: 2,
    immediateAccessConsent: false
  });
  assert.equal(result.deductionMinor, 0);
  assert.equal(result.proposedMinor, 4000);
  const deduction = result.lines.find((line) => line.code === 'usage_deduction');
  assert.equal(deduction.detail.code, 'no_immediate_consent');
  const explanation = explainProposal(result, 'fr', 'EUR');
  assert.match(explanation.text, /Accès immédiat non demandé/);
});

test('autres motifs : prix total payé de l’échéance concernée', () => {
  for (const category of ['service_failure', 'unwanted_charge', 'commercial_gesture']) {
    const result = calculateRefundProposal({
      targetType: 'subscription_payment',
      paidMinor: 2990,
      alreadyRefundedMinor: 0,
      category,
      prorationBasis: 'none',
      legalWindowDays: null,
      daysElapsed: 12,
      periodDays: 30,
      downloadsUsed: 3
    });
    assert.equal(result.deductionMinor, 0, category);
    assert.equal(result.proposedMinor, 2990, category);
    assert.equal(result.proposedAmount, '29.90', category);
  }
});

test('rétractation hors fenêtre légale : signalée, sans modifier le calcul', () => {
  const result = calculateRefundProposal({
    targetType: 'order',
    paidMinor: 2000,
    alreadyRefundedMinor: 0,
    category: 'withdrawal',
    legalWindowDays: 14,
    daysElapsed: 15,
    downloadsUsed: 0
  });
  assert.equal(result.withinLegalWindow, false);
  assert.equal(result.proposedMinor, 2000);
});

test('cumul déjà remboursé : le montant proposé est plafonné au solde restant', () => {
  const result = calculateRefundProposal({
    targetType: 'order',
    paidMinor: 4000,
    alreadyRefundedMinor: 2500,
    category: 'withdrawal',
    prorationBasis: 'auto',
    legalWindowDays: 14,
    daysElapsed: 1,
    downloadsUsed: 0
  });
  assert.equal(result.remainingMinor, 1500);
  assert.equal(result.cappedByRemaining, true);
  assert.equal(result.proposedMinor, 1500);
  const capLine = result.lines.find((line) => line.code === 'refund_cap');
  assert.ok(capLine);
  assert.equal(capLine.amountMinor, -2500);
  const explanation = explainProposal(result, 'fr', 'EUR');
  assert.match(explanation.text, /Plafonné au solde remboursable/);
});

test('déjà entièrement remboursé : solde nul, jamais négatif', () => {
  const result = calculateRefundProposal({
    targetType: 'subscription_payment',
    paidMinor: 3000,
    alreadyRefundedMinor: 5000,
    category: 'withdrawal',
    legalWindowDays: 14,
    daysElapsed: 2,
    periodDays: 30
  });
  assert.equal(result.alreadyRefundedMinor, 3000);
  assert.equal(result.remainingMinor, 0);
  assert.equal(result.proposedMinor, 0);
  assert.ok(result.proposedMinor >= 0);
  assert.ok(result.deductionMinor >= 0);
});

test('montant nul : proposition à zéro sans déduction négative', () => {
  const result = calculateRefundProposal({
    targetType: 'order',
    paidMinor: 0,
    alreadyRefundedMinor: 0,
    category: 'commercial_gesture',
    prorationBasis: 'none'
  });
  assert.equal(result.paidMinor, 0);
  assert.equal(result.proposedMinor, 0);
  assert.equal(result.proposedAmount, '0.00');
  assert.equal(result.deductionMinor, 0);
});

test('conversion centimes : arrondi entier stable', () => {
  assert.equal(toMinor('29.90'), 2990);
  assert.equal(toMinor(19.99), 1999);
  assert.equal(fromMinor(2990), '29.90');
  assert.equal(fromMinor(-0), '0.00');
});
