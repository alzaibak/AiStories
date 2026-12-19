'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFPage } = require('pdf-lib');
const { renderInvoicePdf } = require('../utils/orderInvoice');

const PAGE_WIDTH = 595.28;
const MARGIN = 48;

function invoiceSnapshot() {
  return {
    order: {
      id: 2042,
      orderNumber: 'CMD-2026-2042-UN-NUMERO-DE-COMMANDE-PARTICULIEREMENT-LONG',
      paidAt: '2026-12-08T09:58:00Z',
      paymentProvider: 'stripe',
      shippingAddress: {
        name: 'Abdel Rahman Ibn Youssef Al-Mansouri',
        line1: 'Appartement 12, bâtiment Les Jardins de la Paix, 148 avenue de la République',
        line2: 'Résidence Al-Andalus, escalier C',
        postalCode: '69003',
        city: 'Lyon',
        country: 'France'
      }
    },
    buyer: {
      name: 'Abdel Rahman Ibn Youssef Al-Mansouri',
      email: 'abdel-rahman.ibn-youssef.al-mansouri@exemple-tres-long.test',
      address: [
        'Appartement 12, bâtiment Les Jardins de la Paix, 148 avenue de la République',
        'Résidence Al-Andalus, escalier C',
        '69003 Lyon',
        'France'
      ]
    },
    seller: {
      name: 'Association Islamic Stories — Éditions et Diffusion',
      address: '8 rue de l’Atelier, ZA des Jardins, 69002 Lyon, France',
      email: 'support@islamic-stories.test'
    },
    items: [
      {
        title: 'حكاية القمر — Tome 2 (édition bilingue)',
        quantity: 1,
        unitPrice: '18.00',
        lineTotal: '18.00'
      },
      {
        title: 'The Lantern — حكاية الفانوس — Edition collector',
        quantity: 1,
        unitPrice: '18.00',
        lineTotal: '18.00'
      },
      {
        title: 'Une histoire très longue qui dépasse largement la largeur de la colonne de désignation et devrait être coupée proprement',
        quantity: 1,
        unitPrice: '18.00',
        lineTotal: '18.00'
      }
    ],
    totals: {
      subtotal: '54.00',
      discount: '0.00',
      shipping: '0.00',
      total: '54.00',
      currency: 'EUR'
    }
  };
}

async function captureDrawCalls() {
  const calls = [];
  const lines = [];
  const originalDrawText = PDFPage.prototype.drawText;
  const originalDrawLine = PDFPage.prototype.drawLine;
  PDFPage.prototype.drawText = function capture(text, options = {}) {
    const value = String(text ?? '');
    calls.push({
      text: value,
      x: Number(options.x),
      y: Number(options.y),
      size: Number(options.size),
      width: options.font ? options.font.widthOfTextAtSize(value, options.size) : null
    });
    return originalDrawText.call(this, text, options);
  };
  PDFPage.prototype.drawLine = function captureLine(options = {}) {
    lines.push({
      startX: Number(options.start?.x),
      startY: Number(options.start?.y),
      endX: Number(options.end?.x),
      endY: Number(options.end?.y)
    });
    return originalDrawLine.call(this, options);
  };
  try {
    const pdf = await renderInvoicePdf({
      id: 42,
      number: 'IS-2026-000042',
      issuedAt: new Date('2026-12-08T10:00:00Z'),
      currency: 'EUR',
      total: '54.00',
      snapshot: invoiceSnapshot()
    });
    return { pdf, calls, lines };
  } finally {
    PDFPage.prototype.drawText = originalDrawText;
    PDFPage.prototype.drawLine = originalDrawLine;
  }
}

test('les titres mixtes arabe/latin et les libellés longs restent lisibles dans le PDF', async () => {
  const { calls, lines } = await captureDrawCalls();
  const textCalls = calls.filter((call) => call.width !== null);
  assert.ok(textCalls.length > 10);

  // Un titre mixte est dessiné en segments RTL/LTR séparés, dans l'ordre visuel.
  for (const call of textCalls) {
    const hasArabic = /[\u0600-\u06ff]/.test(call.text);
    const hasLatin = /[A-Za-z]/.test(call.text);
    assert.ok(!(hasArabic && hasLatin), `texte mixte non segmenté : ${call.text}`);
  }

  const arabicStart = textCalls.findIndex((call) => call.text === 'حكاية القمر');
  assert.ok(arabicStart >= 0, 'le titre arabe est dessiné séparément');
  assert.equal(textCalls[arabicStart + 1].text, ' — Tome 2 (édition bilingue)');
  assert.ok(textCalls[arabicStart + 1].x > textCalls[arabicStart].x);

  const lanternArabic = textCalls.findIndex((call) => call.text === 'حكاية الفانوس');
  assert.ok(lanternArabic >= 0, 'le segment arabe du titre latin est dessiné séparément');
  assert.equal(textCalls[lanternArabic - 1].text, 'The Lantern — ');
  assert.equal(textCalls[lanternArabic + 1].text, ' — Edition collector');
  assert.ok(textCalls[lanternArabic - 1].x < textCalls[lanternArabic].x);
  assert.ok(textCalls[lanternArabic].x < textCalls[lanternArabic + 1].x);

  // Aucun texte ne dépasse les marges de la page.
  for (const call of textCalls) {
    assert.ok(call.x >= MARGIN - 0.5, `texte hors marge gauche : ${call.text}`);
    assert.ok(
      call.x + call.width <= PAGE_WIDTH - MARGIN + 1,
      `texte hors marge droite : ${call.text} (${call.x + call.width})`
    );
  }

  // Les libellés longs sont répartis sur plusieurs lignes, sans perte de texte.
  const sellerHeaderLines = textCalls.filter((call) => call.size === 20 && call.y > 700);
  assert.ok(sellerHeaderLines.length >= 1);
  assert.equal(
    sellerHeaderLines.map((line) => line.text).join(' '),
    'Association Islamic Stories — Éditions et Diffusion'
  );
  assert.ok(sellerHeaderLines.every((line) => !line.text.endsWith('…')));
  for (const line of sellerHeaderLines) assert.ok(line.width <= 376);

  const orderLabel = 'Commande CMD-2026-2042-UN-NUMERO-DE-COMMANDE-PARTICULIEREMENT-LONG';
  const referenceLines = textCalls.filter((call) => call.size === 10 && orderLabel.includes(call.text));
  assert.ok(referenceLines.length >= 1);
  assert.equal(
    referenceLines.map((line) => line.text).join('').replace(/\s/g, ''),
    orderLabel.replace(/\s/g, ''),
    'la référence de commande est complète, même sur plusieurs lignes'
  );
  assert.ok(referenceLines.every((line) => !line.text.endsWith('…')));
  for (const line of referenceLines) assert.ok(line.width <= 452);

  const longTitleLines = textCalls.filter((call) =>
    call.text.includes('Une histoire très longue') || call.text.includes('colonne de désignation')
  );
  assert.ok(longTitleLines.length >= 2, 'le titre long passe sur plusieurs lignes');
  for (const line of longTitleLines) assert.ok(line.width <= 291);

  const emailLines = textCalls.filter((call) =>
    call.text.includes('abdel-rahman') || call.text === 'es-long.test'
  );
  assert.ok(emailLines.length >= 2, 'l’e-mail long est réparti sur plusieurs lignes');
  for (const line of emailLines) assert.ok(line.width <= 239);

  // Le filet des totaux reste au-dessus du texte TOTAL (coordonnées PDF orientées vers le haut).
  const totalCall = textCalls.find((call) => call.text === 'TOTAL' && call.size === 12);
  assert.ok(totalCall, 'la ligne TOTAL est dessinée');
  const totalsRule = lines.find((line) =>
    Math.abs(line.startX - 340) < 0.5 &&
    Math.abs(line.startY - line.endY) < 0.01 &&
    Math.abs(line.endX - (PAGE_WIDTH - MARGIN)) < 0.5
  );
  assert.ok(totalsRule, 'le filet des totaux est dessiné');
  assert.ok(
    totalsRule.startY - totalCall.y > 10,
    'le filet des totaux ne traverse pas le texte TOTAL'
  );
});
