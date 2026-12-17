const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  readSiteSettings,
  getLegalDocumentOverride
} = require('../utils/localSettings');
const { resolveLegalDocument } = require('../utils/legalDocuments');

function withLocalFiles(files, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-pages-'));
  const shopFile = path.join(dir, 'shop-settings.json');
  const legalFile = path.join(dir, 'legal-pages.json');
  for (const [file, content] of [[shopFile, files.shop], [legalFile, files.legal]]) {
    if (content !== undefined) fs.writeFileSync(file, JSON.stringify(content, null, 2), 'utf8');
  }
  const previous = {
    SHOP_SETTINGS_FILE: process.env.SHOP_SETTINGS_FILE,
    LEGAL_PAGES_FILE: process.env.LEGAL_PAGES_FILE,
    SITE_SETTINGS_FILE: process.env.SITE_SETTINGS_FILE
  };
  process.env.SHOP_SETTINGS_FILE = shopFile;
  process.env.LEGAL_PAGES_FILE = legalFile;
  delete process.env.SITE_SETTINGS_FILE;
  return Promise.resolve()
    .then(() => fn({ shopFile, legalFile }))
    .finally(() => {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      fs.rmSync(dir, { recursive: true, force: true });
    });
}

test('shop-settings.json fournit le nom, l’e-mail et les informations légales sans base', async () => {
  await withLocalFiles({
    shop: {
      siteName: { ar: 'متجر محلي', en: 'Local Shop', fr: 'Boutique locale' },
      contactEmail: 'contact@example.test',
      legal: {
        publisherName: 'Société Locale',
        address: '1 rue du Fichier',
        phone: '+33 1 00 00 00 00'
      }
    }
  }, async () => {
    const settings = readSiteSettings();
    assert.equal(settings.siteName.fr, 'Boutique locale');
    assert.equal(settings.contactEmail, 'contact@example.test');
    assert.equal(settings.legal.publisherName, 'Société Locale');
    assert.equal(settings.legal.address, '1 rue du Fichier');
    assert.equal(settings.legal.phone, '+33 1 00 00 00 00');
  });
});

test('shop-settings.json accepte aussi un nom simple et des champs à plat', async () => {
  await withLocalFiles({
    shop: {
      shopName: 'Boutique Simple',
      email: 'simple@example.test',
      address: '2 rue du Test',
      phone: '+33 2 00 00 00 00'
    }
  }, async () => {
    const settings = readSiteSettings();
    assert.equal(settings.siteName.ar, 'Boutique Simple');
    assert.equal(settings.siteName.en, 'Boutique Simple');
    assert.equal(settings.siteName.fr, 'Boutique Simple');
    assert.equal(settings.contactEmail, 'simple@example.test');
    assert.equal(settings.legal.address, '2 rue du Test');
    assert.equal(settings.legal.phone, '+33 2 00 00 00 00');
  });
});

test('legal-pages.json au format titres/contentHtml remplace les modèles locaux', async () => {
  const updatedAt = '2026-12-17T13:04:50.305Z';
  await withLocalFiles({
    shop: {
      contactEmail: 'contact@example.test',
      legal: { publisherName: 'Société Test' }
    },
    legal: {
      'mentions-legales': {
        title: 'Mentions légales',
        contentHtml: '<h2>Éditeur du site</h2>\n<p>Le site est édité par <strong>[NOM DE LA SOCIÉTÉ]</strong>.</p>',
        updatedAt
      },
      cgv: {
        title: 'Conditions générales de vente',
        contentHtml: '<h2>1. Objet</h2><p>Écrire à [EMAIL].</p>',
        updatedAt
      }
    }
  }, async () => {
    const notice = getLegalDocumentOverride('legal-notice');
    assert.equal(notice.fr.title, 'Mentions légales');
    assert.equal(notice.fr.html, true);
    const resolved = resolveLegalDocument('legal-notice', {
      language: 'fr',
      stored: notice,
      settings: readSiteSettings()
    });
    assert.equal(resolved.title, 'Mentions légales');
    assert.equal(resolved.html, true);
    assert.match(resolved.body, /<h2>Éditeur du site<\/h2>/);
    assert.match(resolved.body, /Société Test/);
    assert.equal(resolved.body.includes('[NOM DE LA SOCIÉTÉ]'), false);

    const terms = resolveLegalDocument('terms-of-sale', {
      language: 'en',
      stored: getLegalDocumentOverride('terms-of-sale'),
      settings: readSiteSettings()
    });
    assert.equal(terms.title, 'Conditions générales de vente');
    assert.equal(terms.html, true);
    assert.match(terms.body, /contact@example\.test/);
    assert.equal(getLegalDocumentOverride('cookie-policy'), null);
  });
});

test('sans legal-pages.json, les modèles par défaut restent renvoyés sans HTML', async () => {
  await withLocalFiles({
    shop: { contactEmail: 'contact@example.test' }
  }, async () => {
    assert.equal(getLegalDocumentOverride('legal-notice'), null);
    const resolved = resolveLegalDocument('legal-notice', {
      language: 'fr',
      stored: getLegalDocumentOverride('legal-notice'),
      settings: readSiteSettings()
    });
    assert.equal(resolved.title, 'Mentions légales');
    assert.equal(resolved.html, false);
    assert.equal(resolved.body.includes('[NOM DE LA SOCIÉTÉ]'), true);
    assert.equal(resolved.body.includes('contact@example.test'), true);
  });
});
