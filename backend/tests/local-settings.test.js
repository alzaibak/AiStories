const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  DEFAULT_SITE_SETTINGS,
  settingsFilePath,
  readSiteSettings,
  writeSiteSettings,
  getLegalDocumentOverride,
  saveLegalDocumentOverride,
  siteSettingsPayloadSchema
} = require('../utils/localSettings');
const { resolveLegalDocument } = require('../utils/legalDocuments');

function withTempSettings(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'site-settings-'));
  const previous = process.env.SITE_SETTINGS_FILE;
  process.env.SITE_SETTINGS_FILE = path.join(dir, 'nested', 'site-settings.json');
  return Promise.resolve()
    .then(() => fn(process.env.SITE_SETTINGS_FILE))
    .finally(() => {
      if (previous === undefined) delete process.env.SITE_SETTINGS_FILE;
      else process.env.SITE_SETTINGS_FILE = previous;
      fs.rmSync(dir, { recursive: true, force: true });
    });
}

test('sans fichier local, les réglages par défaut sont renvoyés', () => {
  assert.equal(settingsFilePath(), path.resolve(process.env.SITE_SETTINGS_FILE || path.join(__dirname, '..', 'data', 'site-settings.json')));
  const defaults = readSiteSettings();
  assert.deepEqual(defaults.siteName, DEFAULT_SITE_SETTINGS.siteName);
  assert.equal(defaults.contactEmail, '');
  assert.deepEqual(defaults.legalDocuments, {});
});

test('le nom de boutique et les mentions légales sont écrits dans le fichier local, pas en base', async () => {
  await withTempSettings(async (file) => {
    const saved = writeSiteSettings({
      siteName: { ar: 'متجر تجريبي', en: 'Demo Shop', fr: 'Boutique Démo' },
      contactEmail: 'contact@example.test',
      legal: { publisherName: 'Société Test', siret: '123 456 789 00012' }
    }, 42);
    assert.equal(fs.existsSync(file), true);
    assert.equal(saved.siteName.fr, 'Boutique Démo');
    assert.equal(saved.legal.publisherName, 'Société Test');
    assert.equal(saved.updatedBy, 42);
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(raw.siteName.en, 'Demo Shop');
    assert.equal(raw.legal.siret, '123 456 789 00012');
    assert.equal(readSiteSettings().siteName.ar, 'متجر تجريبي');
    // Les champs non fournis gardent leur valeur précédente.
    const next = writeSiteSettings({ contactEmail: 'autre@example.test' }, 7);
    assert.equal(next.siteName.fr, 'Boutique Démo');
    assert.equal(next.legal.publisherName, 'Société Test');
    assert.equal(next.updatedBy, 7);
  });
});

test('un texte légal enregistré dans le fichier local remplace le modèle par défaut', async () => {
  await withTempSettings(async () => {
    const translations = {
      ar: { title: 'إشعار مخصص', body: 'نص قانوني مخصص طويل بما يكفي للاختبار.' },
      en: { title: 'Custom notice', body: 'Custom legal text long enough for the test.' },
      fr: { title: 'Mentions personnalisées', body: 'Texte légal personnalisé assez long pour le test.' }
    };
    saveLegalDocumentOverride('legal-notice', translations, 3);
    const override = getLegalDocumentOverride('legal-notice');
    assert.equal(override.fr.title, 'Mentions personnalisées');
    const resolved = resolveLegalDocument('legal-notice', { language: 'fr', stored: override });
    assert.equal(resolved.title, 'Mentions personnalisées');
    assert.equal(resolved.body, translations.fr.body);
    assert.equal(getLegalDocumentOverride('unknown-code'), null);
  });
});

test('le schéma des réglages refuse les champs inconnus, un e-mail invalide et un nom vide', () => {
  const valid = {
    siteName: { ar: 'اسم', en: 'Name', fr: 'Nom' },
    contactEmail: 'contact@example.test',
    legal: { ...DEFAULT_SITE_SETTINGS.legal }
  };
  assert.equal(siteSettingsPayloadSchema.safeParse(valid).success, true);
  assert.equal(siteSettingsPayloadSchema.safeParse({ ...valid, extra: true }).success, false);
  assert.equal(siteSettingsPayloadSchema.safeParse({ ...valid, contactEmail: 'invalid' }).success, false);
  assert.equal(siteSettingsPayloadSchema.safeParse({ ...valid, siteName: { ...valid.siteName, fr: '' } }).success, false);
  assert.equal(siteSettingsPayloadSchema.safeParse({ ...valid, legal: { ...valid.legal, role: 'ADMIN' } }).success, false);
});
