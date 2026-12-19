'use strict';

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const fontkit = require('@pdf-lib/fontkit');

const FONT_PATH = path.join(__dirname, '..', 'assets', 'fonts', 'DejaVuSans.ttf');
const PAGE = { width: 595.28, height: 841.89, margin: 48 };
const COLORS = {
  ink: rgb(0.07, 0.14, 0.12),
  body: rgb(0.25, 0.33, 0.30),
  muted: rgb(0.44, 0.53, 0.50),
  brand: rgb(0.078, 0.639, 0.435),
  line: rgb(0.89, 0.93, 0.91),
  soft: rgb(0.97, 0.99, 0.98)
};

function numberPrefix() {
  const configured = String(process.env.INVOICE_NUMBER_PREFIX || 'IS').toUpperCase().replace(/[^A-Z0-9-]/g, '');
  return configured.slice(0, 8) || 'IS';
}

function amount(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed.toFixed(2) : '0.00';
}

function dateText(value) {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: 'long', year: 'numeric' }).format(date);
}

/** Numéro lisible et unique : le rang vient de l'identifiant auto-increment. */
function invoiceNumberFor(invoice) {
  const issued = new Date(invoice?.issuedAt || invoice?.createdAt || Date.now());
  const year = Number.isNaN(issued.getTime()) ? new Date().getUTCFullYear() : issued.getUTCFullYear();
  const sequence = String(Number(invoice?.id) || 0).padStart(6, '0');
  return `${numberPrefix()}-${year}-${sequence}`;
}

function addressLines(order) {
  const address = order?.shippingAddress;
  if (!address || typeof address !== 'object') return ['Aucune expédition postale (produits numériques).'];
  return [
    address.name,
    address.line1,
    address.line2,
    [address.postalCode, address.city].filter(Boolean).join(' '),
    address.country
  ].filter(Boolean);
}

function buyerName(order, user) {
  const fromAccount = [user?.firstName, user?.lastName].filter(Boolean).join(' ').trim();
  return fromAccount || order?.shippingAddress?.name || user?.email || order?.customerEmail || 'Client';
}

function buildInvoiceSnapshot(order, items, user) {
  const currency = order.currency || 'EUR';
  const lines = (items || []).map((item) => ({
    title: item.titleSnapshot || `Article ${item.id}`,
    quantity: Number(item.quantity) || 1,
    unitPrice: amount(item.unitPrice),
    lineTotal: amount(Number(item.unitPrice) * (Number(item.quantity) || 1)),
    format: item.formatSnapshot || null,
    language: item.language || null
  }));
  return {
    order: {
      id: order.id,
      orderNumber: order.orderNumber || String(order.id),
      paidAt: order.paidAt ? new Date(order.paidAt).toISOString() : null,
      paymentProvider: order.paymentProvider || 'stripe',
      shippingAddress: order.shippingAddress || null
    },
    buyer: {
      name: buyerName(order, user),
      email: user?.email || order.customerEmail || '',
      address: addressLines(order)
    },
    seller: {
      name: process.env.EMAIL_LEGAL_NAME || 'Islamic Stories',
      address: process.env.EMAIL_POSTAL_ADDRESS || '',
      email: process.env.SUPPORT_EMAIL || process.env.EMAIL_REPLY_TO || ''
    },
    items: lines,
    totals: {
      subtotal: amount(order.subtotal),
      discount: amount(order.discountAmount),
      shipping: amount(order.shippingAmount),
      total: amount(order.total),
      currency
    }
  };
}

async function ensureNumber(invoice, transaction) {
  if (invoice.number && !String(invoice.number).startsWith('TMP-')) return invoice;
  await invoice.update({ number: invoiceNumberFor(invoice) }, { transaction });
  return invoice;
}

/**
 * Retourne la facture de la commande, en la créant une seule fois. La contrainte
 * unique sur `orderId` rend deux appels concurrents inoffensifs ; le numéro est
 * attribué à partir de l'identifiant et ne change plus ensuite.
 */
async function getOrCreateOrderInvoice(orderId, { transaction } = {}) {
  const id = Number(orderId);
  if (!Number.isSafeInteger(id) || id < 1) {
    const error = new Error('A valid order id is required to issue an invoice.');
    error.code = 'ORDER_ID_INVALID';
    throw error;
  }
  const { OrderInvoice, StoreOrder, StoreOrderItem, sequelize } = require('../models');

  const existing = await OrderInvoice.findOne({ where: { orderId: id }, transaction });
  if (existing) return ensureNumber(existing, transaction);

  const order = await StoreOrder.findByPk(id, { transaction });
  if (!order) {
    const error = new Error(`Order ${id} was not found.`);
    error.code = 'ORDER_NOT_FOUND';
    throw error;
  }
  const items = await StoreOrderItem.findAll({
    where: { orderId: id },
    order: [['id', 'ASC']],
    transaction
  });
  // `sequelize.models.User` reste le vrai modèle même quand un test remplace
  // l'export `models.User` par une doublure de file d'e-mails.
  const user = order.userId
    ? await sequelize.models.User.findByPk(order.userId, { transaction })
    : null;

  let invoice;
  try {
    invoice = await OrderInvoice.create({
      orderId: id,
      number: `TMP-${randomUUID()}`,
      issuedAt: new Date(),
      currency: order.currency || 'EUR',
      total: order.total,
      snapshot: buildInvoiceSnapshot(order, items, user)
    }, { transaction });
  } catch (error) {
    // Deux envois simultanés de la même commande : la contrainte unique sur
    // `orderId` désigne le gagnant, l'autre relit sa facture.
    if (error?.name !== 'SequelizeUniqueConstraintError') throw error;
    invoice = await OrderInvoice.findOne({ where: { orderId: id }, transaction });
    if (!invoice) throw error;
  }
  return ensureNumber(invoice, transaction);
}

function clip(text, font, size, maxWidth) {
  let value = String(text ?? '').replace(/[\r\n\t]+/g, ' ').trim();
  if (!value) return '';
  if (font.widthOfTextAtSize(value, size) <= maxWidth) return value;
  const ellipsis = '…';
  while (value.length > 1 && font.widthOfTextAtSize(`${value}${ellipsis}`, size) > maxWidth) {
    value = value.slice(0, -1);
  }
  return `${value.trimEnd()}${ellipsis}`;
}

/** Découpe un texte en lignes sans dépasser la colonne, puis tronque la dernière. */
const RTL_CHAR = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;
const LTR_CHAR = /[A-Za-z\u00c0-\u024f\u1e00-\u1eff]/;

/**
 * Découpe une ligne en segments RTL/LTR. pdf-lib inverse toute la chaîne dès
 * qu'elle commence par de l'arabe ; dessiner chaque segment séparément garde
 * l'ordre des langues et le façonnage des lettres arabes.
 */
function textRuns(value) {
  const chars = [...String(value ?? '').replace(/[\u200e\u200f\u061c]/g, '')];
  const items = chars.map((char) => ({
    char,
    type: RTL_CHAR.test(char) ? 'rtl' : (LTR_CHAR.test(char) ? 'ltr' : 'neutral')
  }));
  for (let index = 0; index < items.length;) {
    if (items[index].type !== 'neutral') {
      index += 1;
      continue;
    }
    let end = index;
    while (end < items.length && items[end].type === 'neutral') end += 1;
    const previous = items[index - 1]?.type;
    const next = items[end]?.type;
    const type = previous === 'rtl' && next === 'rtl' ? 'rtl' : 'ltr';
    for (let cursor = index; cursor < end; cursor += 1) items[cursor].type = type;
    index = end;
  }
  const runs = [];
  for (const item of items) {
    const last = runs[runs.length - 1];
    if (last && last.type === item.type) last.text += item.char;
    else runs.push({ type: item.type, text: item.char });
  }
  return runs;
}

function measureText(font, value, size) {
  return textRuns(value).reduce((total, run) => total + font.widthOfTextAtSize(run.text, size), 0);
}

function wrap(text, font, size, maxWidth, maxLines = Infinity) {
  const source = String(text ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!source) return [];
  const lines = [];
  let current = '';
  for (const word of source.split(' ')) {
    let remaining = word;
    while (remaining) {
      const candidate = current ? `${current} ${remaining}` : remaining;
      if (measureText(font, candidate, size) <= maxWidth) {
        current = candidate;
        remaining = '';
        break;
      }
      if (current) {
        lines.push(current);
        current = '';
        continue;
      }
      // Un mot seul plus large que la colonne est coupé, jamais dessiné hors marge.
      let cut = remaining.length;
      while (cut > 1 && measureText(font, remaining.slice(0, cut), size) > maxWidth) cut -= 1;
      lines.push(remaining.slice(0, cut));
      remaining = remaining.slice(cut);
    }
  }
  if (current) lines.push(current);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = clip(kept[maxLines - 1], font, size, maxWidth);
    return kept;
  }
  return lines;
}

/**
 * Rend la facture en PDF A4. La police DejaVu est embarquée pour couvrir les
 * titres arabes ; si elle manque, Helvetica reste un repli lisible en latin.
 */
async function renderInvoicePdf(invoice) {
  const snapshot = typeof invoice.snapshot === 'string'
    ? JSON.parse(invoice.snapshot)
    : (invoice.snapshot || {});
  const number = invoice.number || invoiceNumberFor(invoice);
  const document = await PDFDocument.create();

  let font;
  let unicode = true;
  try {
    document.registerFontkit(fontkit);
    font = await document.embedFont(fs.readFileSync(FONT_PATH), { subset: true });
  } catch {
    unicode = false;
    font = await document.embedFont(StandardFonts.Helvetica);
  }
  const safe = (value) => {
    const text = String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ');
    return unicode ? text : text.replace(/[^\x20-\x7e\u00a0-\u00ff]/g, '?');
  };
  const draw = (page, value, options) => {
    const text = safe(value);
    if (!text) return;
    let x = options.x;
    for (const run of textRuns(text)) {
      page.drawText(run.text, {
        ...options,
        x,
        text: run.text,
        font,
        color: options.color || COLORS.body
      });
      x += font.widthOfTextAtSize(run.text, options.size);
    }
  };
  const right = (page, value, { x, y, size, color, maxWidth = PAGE.width }) => {
    const text = clip(safe(value), font, size, maxWidth);
    page.drawText(text, {
      x: x - font.widthOfTextAtSize(text, size),
      y,
      size,
      font,
      color: color || COLORS.body
    });
  };

  const totals = snapshot.totals || {};
  const buyer = snapshot.buyer || {};
  const seller = snapshot.seller || {};
  const order = snapshot.order || {};
  const currency = totals.currency || invoice.currency || 'EUR';
  const payment = order.paymentProvider === 'paypal' ? 'PayPal' : 'Carte bancaire';

  let page = document.addPage([PAGE.width, PAGE.height]);
  let y = PAGE.height - PAGE.margin - 6;

  // En-tête marque + titre.
  page.drawRectangle({ x: 0, y: PAGE.height - 10, width: PAGE.width, height: 10, color: COLORS.brand });
  const titleWidth = font.widthOfTextAtSize('FACTURE', 24);
  const sellerHeaderWidth = PAGE.width - PAGE.margin * 2 - titleWidth - 24;
  // Le nom légal peut être long : il passe sur plusieurs lignes au lieu d'être
  // tronqué, sans jamais empiéter sur le titre « FACTURE ».
  const sellerHeaderLines = wrap(seller.name || 'Islamic Stories', font, 20, sellerHeaderWidth);
  sellerHeaderLines.forEach((line, index) => draw(page, line, { x: PAGE.margin, y: y - index * 22, size: 20, color: COLORS.ink }));
  const taglineY = y - sellerHeaderLines.length * 22;
  draw(page, 'Histoires pour toute la famille', { x: PAGE.margin, y: taglineY, size: 10, color: COLORS.muted });
  draw(page, 'FACTURE', { x: PAGE.width - PAGE.margin - titleWidth, y: y - 2, size: 24, color: COLORS.ink });
  right(page, number, { x: PAGE.width - PAGE.margin, y: y - 26, size: 11, color: COLORS.brand, maxWidth: sellerHeaderWidth });

  y = taglineY - 22;
  page.drawLine({ start: { x: PAGE.margin, y }, end: { x: PAGE.width - PAGE.margin, y }, thickness: 1, color: COLORS.line });
  y -= 24;

  // Émetteur / client.
  draw(page, 'ÉMETTEUR', { x: PAGE.margin, y, size: 8, color: COLORS.muted });
  draw(page, 'FACTURÉ À', { x: PAGE.width / 2 + 10, y, size: 8, color: COLORS.muted });
  y -= 16;
  const leftX = PAGE.margin;
  const rightX = PAGE.width / 2 + 10;
  const columnWidth = PAGE.width / 2 - PAGE.margin - 12;
  const sellerNameLines = wrap(seller.name || 'Islamic Stories', font, 10, columnWidth);
  const buyerNameLines = wrap(buyer.name || 'Client', font, 10, columnWidth);
  sellerNameLines.forEach((line, index) => draw(page, line, { x: leftX, y: y - index * 13, size: 10, color: COLORS.ink }));
  buyerNameLines.forEach((line, index) => draw(page, line, { x: rightX, y: y - index * 13, size: 10, color: COLORS.ink }));
  y -= Math.max(sellerNameLines.length, buyerNameLines.length) * 13 + 1;
  const sellerLines = [seller.address, seller.email]
    .filter(Boolean)
    .flatMap((line) => wrap(line, font, 9, columnWidth));
  const buyerLines = [buyer.email, ...(Array.isArray(buyer.address) ? buyer.address : [])]
    .filter(Boolean)
    .flatMap((line) => wrap(line, font, 9, columnWidth));
  const blockHeight = Math.max(sellerLines.length, buyerLines.length) * 13;
  sellerLines.forEach((line, index) => draw(page, line, { x: leftX, y: y - index * 13, size: 9, color: COLORS.body }));
  buyerLines.forEach((line, index) => draw(page, line, { x: rightX, y: y - index * 13, size: 9, color: COLORS.body }));
  y -= blockHeight + 16;

  // Références de la commande.
  page.drawRectangle({
    x: PAGE.margin,
    y: y - 30,
    width: PAGE.width - PAGE.margin * 2,
    height: 40,
    color: COLORS.soft
  });
  const orderReference = `Commande ${order.orderNumber || order.id || ''}`;
  const referenceLines = wrap(orderReference, font, 10, PAGE.width - PAGE.margin * 2 - 24);
  const referenceTop = y + 10;
  const referenceFirstY = y - 8;
  const referenceLastY = referenceFirstY - (referenceLines.length - 1) * 13;
  const dateY = referenceLastY - 15;
  const referenceBottom = dateY - 7;
  page.drawRectangle({
    x: PAGE.margin,
    y: referenceBottom,
    width: PAGE.width - PAGE.margin * 2,
    height: referenceTop - referenceBottom,
    color: COLORS.soft
  });
  referenceLines.forEach((line, index) => draw(page, line, {
    x: PAGE.margin + 12,
    y: referenceFirstY - index * 13,
    size: 10,
    color: COLORS.ink
  }));
  draw(page, `Émise le ${dateText(invoice.issuedAt)}`, { x: PAGE.margin + 12, y: dateY, size: 9, color: COLORS.muted });
  const paymentLine = order.paidAt
    ? `${payment} · Payée le ${dateText(order.paidAt)}`
    : payment;
  right(page, paymentLine, { x: PAGE.width - PAGE.margin - 12, y: dateY, size: 9, color: COLORS.muted, maxWidth: 260 });
  y = referenceBottom - 26;

  const drawTableHead = () => {
    draw(page, 'DÉSIGNATION', { x: PAGE.margin, y, size: 8, color: COLORS.muted });
    right(page, 'QTÉ', { x: 372, y, size: 8, color: COLORS.muted });
    right(page, 'PRIX UNITAIRE', { x: 462, y, size: 8, color: COLORS.muted });
    right(page, 'TOTAL', { x: PAGE.width - PAGE.margin, y, size: 8, color: COLORS.muted });
    y -= 8;
    page.drawLine({ start: { x: PAGE.margin, y }, end: { x: PAGE.width - PAGE.margin, y }, thickness: 1, color: COLORS.line });
    y -= 16;
  };
  drawTableHead();

  for (const item of snapshot.items || []) {
    const titleLines = wrap(item.title, font, 9, 290, 2);
    const rowHeight = 24 + Math.max(0, titleLines.length - 1) * 11;
    // Laisse la place aux totaux et au pied de page avant de commencer la ligne.
    if (y - rowHeight < 170) {
      page = document.addPage([PAGE.width, PAGE.height]);
      y = PAGE.height - PAGE.margin;
      drawTableHead();
    }
    titleLines.forEach((line, index) => draw(page, line, { x: PAGE.margin, y: y - index * 11, size: 9, color: COLORS.ink }));
    right(page, String(item.quantity ?? 1), { x: 372, y, size: 9 });
    right(page, `${item.unitPrice} ${currency}`, { x: 462, y, size: 9 });
    right(page, `${item.lineTotal} ${currency}`, { x: PAGE.width - PAGE.margin, y, size: 9, color: COLORS.ink });
    y -= (titleLines.length - 1) * 11 + 8;
    page.drawLine({ start: { x: PAGE.margin, y }, end: { x: PAGE.width - PAGE.margin, y }, thickness: 0.5, color: COLORS.line });
    y -= 16;
  }

  // Totaux.
  y -= 6;
  const totalRow = (label, value, bold = false) => {
    const size = bold ? 12 : 9;
    right(page, label, { x: 430, y, size, color: bold ? COLORS.ink : COLORS.muted });
    right(page, value, { x: PAGE.width - PAGE.margin, y, size, color: bold ? COLORS.ink : COLORS.body });
    y -= bold ? 20 : 15;
  };
  totalRow('Sous-total', `${totals.subtotal || '0.00'} ${currency}`);
  if (Number(totals.discount) > 0) totalRow('Remise', `-${totals.discount} ${currency}`);
  if (Number(totals.shipping) > 0) totalRow('Livraison', `${totals.shipping} ${currency}`);
  // Le filet reste sous la dernière ligne ; on descend ensuite TOTAL pour qu'il ne traverse pas le texte.
  const totalLineY = y + 6;
  page.drawLine({ start: { x: 340, y: totalLineY }, end: { x: PAGE.width - PAGE.margin, y: totalLineY }, thickness: 0.5, color: COLORS.line });
  y -= 8;
  totalRow('TOTAL', `${totals.total || amount(invoice.total)} ${currency}`, true);

  // Pied de page.
  const footerY = 72;
  page.drawLine({ start: { x: PAGE.margin, y: footerY + 24 }, end: { x: PAGE.width - PAGE.margin, y: footerY + 24 }, thickness: 0.5, color: COLORS.line });
  draw(page, 'Merci pour votre confiance.', { x: PAGE.margin, y: footerY + 8, size: 9, color: COLORS.ink });
  const legal = [seller.name, seller.address, seller.email].filter(Boolean).join(' · ');
  draw(page, clip(legal, font, 8, PAGE.width - PAGE.margin * 2), { x: PAGE.margin, y: footerY - 6, size: 8, color: COLORS.muted });
  draw(page, clip(`Facture ${number} · Commande ${order.orderNumber || order.id || ''}`, font, 8, PAGE.width - PAGE.margin * 2), { x: PAGE.margin, y: footerY - 20, size: 8, color: COLORS.muted });

  document.setTitle(`Facture ${number}`);
  document.setAuthor(seller.name || 'Islamic Stories');
  document.setSubject(`Commande ${order.orderNumber || order.id || ''} — ${buyer.name || 'Client'} — ${totals.total || '0.00'} ${currency}`);
  document.setKeywords([
    number,
    String(order.orderNumber || order.id || ''),
    ...(snapshot.items || []).map((item) => item.title),
    `${totals.total || '0.00'} ${currency}`,
    buyer.email || ''
  ].filter(Boolean));
  document.setCreator('Islamic Stories');
  document.setProducer('Islamic Stories');
  if (invoice.issuedAt) document.setCreationDate(new Date(invoice.issuedAt));

  return Buffer.from(await document.save());
}

async function orderConfirmationAttachment(orderId, options = {}) {
  const invoice = await getOrCreateOrderInvoice(orderId, options);
  const pdf = await renderInvoicePdf(invoice);
  return {
    invoice,
    attachment: {
      filename: `facture-${invoice.number}.pdf`,
      content: pdf,
      contentType: 'application/pdf'
    }
  };
}

module.exports = {
  buildInvoiceSnapshot,
  getOrCreateOrderInvoice,
  invoiceNumberFor,
  orderConfirmationAttachment,
  renderInvoicePdf,
  textRuns,
  wrap
};
