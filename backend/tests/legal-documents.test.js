const test = require('node:test');
const assert = require('node:assert/strict');
const {
  LEGAL_DOCUMENTS,
  LEGAL_CODES,
  findLegalDocument,
  resolveLegalDocument,
  legalDocumentDefaults
} = require('../utils/legalDocuments');

test('les quatre pages légales ont un modèle complet dans les trois langues', () => {
  assert.deepEqual(LEGAL_CODES, ['legal-notice', 'terms-of-sale', 'privacy-policy', 'cookie-policy']);
  for (const document of LEGAL_DOCUMENTS) {
    for (const language of ['ar', 'en', 'fr']) {
      const text = document.translations[language];
      assert.ok(text && text.title.trim().length > 0, `${document.code}.${language}.title`);
      assert.ok(text && text.body.trim().length > 100, `${document.code}.${language}.body`);
      assert.ok(text.title.length <= 255, `${document.code}.${language}.title length`);
      assert.ok(text.body.length <= 30000, `${document.code}.${language}.body length`);
    }
    assert.match(document.path, /^\/[a-z-]+$/);
  }
  assert.equal(new Set(LEGAL_DOCUMENTS.map((document) => document.path)).size, LEGAL_DOCUMENTS.length);
});

test('la CGV mentionne le droit de rétractation de 14 jours', () => {
  const terms = findLegalDocument('terms-of-sale');
  assert.match(terms.translations.fr.body, /14 jours/);
  assert.match(terms.translations.en.body, /14 days/);
  assert.match(terms.translations.ar.body, /14/);
});

test('un texte enregistré par l’administration remplace le modèle', () => {
  const resolved = resolveLegalDocument('privacy-policy', {
    language: 'en',
    stored: { en: { title: 'Custom privacy', body: 'Our custom policy text.' } }
  });
  assert.equal(resolved.title, 'Custom privacy');
  assert.equal(resolved.body, 'Our custom policy text.');
  assert.equal(resolved.path, '/confidentialite');
});

test('sans traduction enregistrée, le modèle de la langue demandée est renvoyé', () => {
  const fallback = resolveLegalDocument('cookie-policy', { language: 'fr', stored: { ar: { title: 'x', body: 'y' } } });
  assert.equal(fallback.title, 'x');
  const emptyStored = resolveLegalDocument('cookie-policy', { language: 'fr', stored: { fr: { title: '', body: '' } } });
  assert.equal(emptyStored.title, 'Politique de cookies');
  assert.notEqual(resolveLegalDocument('legal-notice', { language: 'fr' }).title, resolveLegalDocument('legal-notice', { language: 'ar' }).title);
});

test('un code inconnu ne renvoie rien et les modèles d’administration couvrent les trois langues', () => {
  assert.equal(findLegalDocument('inconnu'), null);
  assert.equal(resolveLegalDocument('inconnu', { language: 'fr' }), null);
  for (const entry of legalDocumentDefaults()) {
    assert.match(entry.code, /^[a-z-]+$/);
    assert.deepEqual(Object.keys(entry.translations).sort(), ['ar', 'en', 'fr']);
  }
});
