const fs = require('node:fs');
const path = require('node:path');
const { PDFDocument, rgb } = require('pdf-lib');
const fontkit = require('@pdf-lib/fontkit');
const { requestedLanguage } = require('./contentLocalization');
const { composeTemplateMessage } = require('./email');
const { textRuns, wrap } = require('./orderInvoice');
const {
  orderActionUrl,
  shippingAddressText,
  formatOrderItems,
  orderPaymentLine
} = require('./orderShippedEmail');

const FONT_PATH = path.join(__dirname, '..', 'assets', 'fonts', 'DejaVuSans.ttf');
let fontBytesCache = null;

const FAKE_ORDER_ID = 'TEST-1042';
const FAKE_ORDER_NUMBER = 'CMD-TEST-1042';
const FAKE_INVOICE_NUMBER = 'FACT-TEST-1042';
const FAKE_TRACKING_NUMBER = 'TEST-TRACK-1042';
const FAKE_TOTAL = '49.80';
const FAKE_CURRENCY = 'EUR';

const COPY = {
  ar: {
    firstName: 'ياسمين',
    lastName: 'مثال',
    email: 'cliente.test@example.test',
    itemTitle: 'حدائق قرطبة',
    address: { line1: '12 شارع الزيتون', postalCode: '75011', city: 'باريس', country: 'فرنسا' },
    invoiceTitle: 'فاتورة تجريبية',
    invoiceNote: 'هذه فاتورة تجريبية للتحقق من قالب البريد. لا توجد عملية شراء حقيقية.',
    invoiceLabels: { order: 'الطلب', buyer: 'العميل', tracking: 'رقم التتبع', total: 'الإجمالي' }
  },
  en: {
    firstName: 'Yasmine',
    lastName: 'Example',
    email: 'test.customer@example.test',
    itemTitle: 'The Gardens of Cordoba',
    address: { line1: '12 Rue des Oliviers', postalCode: '75011', city: 'Paris', country: 'France' },
    invoiceTitle: 'Sample invoice',
    invoiceNote: 'This is a sample invoice to check the email template. No real purchase was made.',
    invoiceLabels: { order: 'Order', buyer: 'Customer', tracking: 'Tracking number', total: 'Total' }
  },
  fr: {
    firstName: 'Yasmine',
    lastName: 'Exemple',
    email: 'client.test@example.test',
    itemTitle: 'Les jardins de Cordoue',
    address: { line1: '12 rue des Oliviers', postalCode: '75011', city: 'Paris', country: 'France' },
    invoiceTitle: 'Facture d’essai',
    invoiceNote: 'Ceci est une facture d’essai pour vérifier le modèle d’e-mail. Aucun achat réel n’a été effectué.',
    invoiceLabels: { order: 'Commande', buyer: 'Cliente', tracking: 'Numéro de suivi', total: 'Total' }
  }
};

function fontBytes() {
  if (!fontBytesCache) fontBytesCache = fs.readFileSync(FONT_PATH);
  return fontBytesCache;
}

function templatePlaceholders(content) {
  const names = new Set();
  const text = `${content?.subject || ''}\n${content?.body || ''}`;
  for (const match of text.matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)) names.add(match[1]);
  return [...names];
}

function resolveTemplateLanguage(template, requested) {
  const language = requestedLanguage(requested);
  const hasContent = (code) => Boolean(
    template?.translations?.[code]?.subject?.trim() && template?.translations?.[code]?.body?.trim()
  );
  if (hasContent(language)) return { language, content: template.translations[language] };
  if (hasContent('ar')) return { language: 'ar', content: template.translations.ar };
  return { language, content: null };
}

/** Variables et données d'une commande fictive pour l'aperçu et l'envoi test. */
function buildOrderShippedTestEmail({ language = 'fr' } = {}) {
  const locale = requestedLanguage(language);
  const copy = COPY[locale];
  const fakeOrderSource = {
    id: FAKE_ORDER_ID,
    currency: FAKE_CURRENCY,
    paymentProvider: 'stripe',
    shippingAddress: {
      name: `${copy.firstName} ${copy.lastName}`,
      ...copy.address
    }
  };
  const items = formatOrderItems([{ titleSnapshot: copy.itemTitle, quantity: 2, unitPrice: '24.90' }], FAKE_CURRENCY);
  const shippingAddress = shippingAddressText(fakeOrderSource, locale);
  const paymentLine = orderPaymentLine(fakeOrderSource, locale);
  const actionUrl = orderActionUrl({ id: FAKE_ORDER_ID }, locale);
  const attachmentFilename = `facture-${FAKE_INVOICE_NUMBER}.pdf`;
  const fakeOrder = {
    orderId: FAKE_ORDER_ID,
    orderNumber: FAKE_ORDER_NUMBER,
    customerName: `${copy.firstName} ${copy.lastName}`,
    customerEmail: copy.email,
    total: `${FAKE_TOTAL} ${FAKE_CURRENCY}`,
    currency: FAKE_CURRENCY,
    trackingNumber: FAKE_TRACKING_NUMBER,
    items,
    shippingAddress,
    paymentLine,
    actionUrl,
    invoiceNumber: FAKE_INVOICE_NUMBER,
    attachmentFilename
  };
  const variables = {
    firstName: copy.firstName,
    lastName: copy.lastName,
    email: copy.email,
    orderId: FAKE_ORDER_ID,
    orderNumber: FAKE_ORDER_NUMBER,
    total: FAKE_TOTAL,
    currency: FAKE_CURRENCY,
    trackingNumber: FAKE_TRACKING_NUMBER,
    items,
    shippingAddress,
    paymentLine,
    actionUrl,
    invoiceNumber: FAKE_INVOICE_NUMBER,
    attachInvoice: true
  };
  return { language: locale, variables, fakeOrder };
}

/** Facture PDF d'essai jointe à l'envoi test, sans créer de facture réelle. */
async function buildSampleInvoiceAttachment({ language = 'fr', fakeOrder }) {
  const locale = requestedLanguage(language);
  const copy = COPY[locale];
  const document = await PDFDocument.create();
  document.registerFontkit(fontkit);
  const font = await document.embedFont(fontBytes(), { subset: true });
  const page = document.addPage([595.28, 841.89]);
  const { height } = page.getSize();
  const ink = rgb(0.07, 0.14, 0.12);
  const muted = rgb(0.35, 0.4, 0.38);
  let y = height - 64;
  const draw = (text, size = 12, color = ink) => {
    const lines = wrap(text, font, size, 500);
    for (const line of lines) {
      let x = 48;
      for (const run of textRuns(line)) {
        page.drawText(run.text, { x, y, size, font, color });
        x += font.widthOfTextAtSize(run.text, size);
      }
      y -= size + 6;
    }
    y -= 8;
  };
  draw(copy.invoiceTitle, 22);
  draw(copy.invoiceNote, 10, muted);
  y -= 12;
  draw(`${copy.invoiceLabels.order}: ${fakeOrder.orderId} (${fakeOrder.orderNumber})`);
  draw(`${copy.invoiceLabels.buyer}: ${fakeOrder.customerName}`);
  draw(`${copy.invoiceLabels.tracking}: ${fakeOrder.trackingNumber}`);
  draw(fakeOrder.items);
  draw(`${copy.invoiceLabels.total}: ${fakeOrder.total}`, 14);
  document.setTitle(`${copy.invoiceTitle} ${fakeOrder.orderId}`);
  document.setSubject(`${fakeOrder.orderNumber} - ${fakeOrder.total}`);
  document.setKeywords([fakeOrder.orderId, fakeOrder.invoiceNumber, fakeOrder.customerEmail]);
  return {
    filename: fakeOrder.attachmentFilename,
    contentType: 'application/pdf',
    content: Buffer.from(await document.save())
  };
}

function buildOrderShippedPreview({ template, language: requested }) {
  const resolved = resolveTemplateLanguage(template, requested);
  if (!resolved.content) return null;
  const fake = buildOrderShippedTestEmail({ language: resolved.language });
  const message = composeTemplateMessage({
    template,
    templateCode: 'order_shipped',
    language: resolved.language,
    variables: fake.variables
  });
  if (!message) return null;
  const placeholders = templatePlaceholders(resolved.content);
  const missingVariables = placeholders.filter((name) => !String(fake.variables[name] ?? '').trim());
  const variables = Object.entries(fake.variables)
    .filter(([name]) => name !== 'attachInvoice')
    .map(([name, value]) => ({
      name,
      value: String(value ?? ''),
      used: placeholders.includes(name)
    }));
  return {
    template: {
      id: template.id,
      code: template.code,
      isActive: template.isActive,
      updatedAt: template.updatedAt
    },
    language: requestedLanguage(requested),
    contentLanguage: resolved.language,
    availableLanguages: ['ar', 'en', 'fr'].filter((code) => Boolean(
      template.translations?.[code]?.subject?.trim() && template.translations?.[code]?.body?.trim()
    )),
    subject: message.subject,
    testSubject: `[TEST] ${message.subject}`,
    html: message.html,
    text: message.text,
    fakeOrder: fake.fakeOrder,
    variables,
    missingVariables,
    attachment: {
      filename: fake.fakeOrder.attachmentFilename,
      contentType: 'application/pdf'
    }
  };
}

async function buildOrderShippedTestSend({ template, language: requested }) {
  const resolved = resolveTemplateLanguage(template, requested);
  if (!resolved.content) return null;
  const fake = buildOrderShippedTestEmail({ language: resolved.language });
  const placeholders = templatePlaceholders(resolved.content);
  const missingVariables = placeholders.filter((name) => !String(fake.variables[name] ?? '').trim());
  if (missingVariables.length) {
    return {
      contentLanguage: resolved.language,
      missingVariables,
      message: null,
      fakeOrder: fake.fakeOrder,
      attachments: []
    };
  }
  const message = composeTemplateMessage({
    template,
    templateCode: 'order_shipped',
    language: resolved.language,
    variables: fake.variables
  });
  if (!message) return null;
  const attachment = await buildSampleInvoiceAttachment({ language: resolved.language, fakeOrder: fake.fakeOrder });
  return {
    contentLanguage: resolved.language,
    missingVariables: [],
    message,
    fakeOrder: fake.fakeOrder,
    attachments: [attachment]
  };
}

module.exports = {
  buildOrderShippedTestEmail,
  buildSampleInvoiceAttachment,
  buildOrderShippedPreview,
  buildOrderShippedTestSend,
  resolveTemplateLanguage,
  templatePlaceholders
};
