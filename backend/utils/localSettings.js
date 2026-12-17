/*
 * Réglages du site (nom de la boutique, coordonnées légales, textes légaux)
 * stockés dans un fichier JSON local, hors base de données.
 * Le fichier par défaut est `backend/data/site-settings.json` (ignoré par Git).
 * `SITE_SETTINGS_FILE` permet de choisir un autre chemin (tests, sauvegardes).
 */
const fs = require('node:fs');
const path = require('node:path');
const { z } = require('zod');

const DEFAULT_SITE_SETTINGS = Object.freeze({
  siteName: {
    ar: 'حكايات إسلامية',
    en: 'Islamic Stories',
    fr: 'Histoires Islamiques'
  },
  contactEmail: '',
  legal: {
    publisherName: '',
    legalForm: '',
    capital: '',
    address: '',
    siret: '',
    phone: '',
    publicationManager: '',
    hostName: '',
    hostAddress: '',
    hostPhone: '',
    mediator: ''
  },
  legalDocuments: {},
  updatedAt: null,
  updatedBy: null
});

function settingsFilePath() {
  if (process.env.SITE_SETTINGS_FILE && process.env.SITE_SETTINGS_FILE.trim()) {
    return path.resolve(process.env.SITE_SETTINGS_FILE.trim());
  }
  return path.join(__dirname, '..', 'data', 'site-settings.json');
}

function cloneDefaults() {
  return JSON.parse(JSON.stringify(DEFAULT_SITE_SETTINGS));
}

function normalizeSettings(raw) {
  const defaults = cloneDefaults();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaults;
  const siteName = raw.siteName && typeof raw.siteName === 'object' ? raw.siteName : {};
  const legal = raw.legal && typeof raw.legal === 'object' ? raw.legal : {};
  const legalDocuments = raw.legalDocuments && typeof raw.legalDocuments === 'object' && !Array.isArray(raw.legalDocuments)
    ? raw.legalDocuments
    : {};
  return {
    siteName: {
      ar: typeof siteName.ar === 'string' && siteName.ar.trim() ? siteName.ar.trim() : defaults.siteName.ar,
      en: typeof siteName.en === 'string' && siteName.en.trim() ? siteName.en.trim() : defaults.siteName.en,
      fr: typeof siteName.fr === 'string' && siteName.fr.trim() ? siteName.fr.trim() : defaults.siteName.fr
    },
    contactEmail: typeof raw.contactEmail === 'string' ? raw.contactEmail.trim() : '',
    legal: {
      publisherName: typeof legal.publisherName === 'string' ? legal.publisherName.trim() : '',
      legalForm: typeof legal.legalForm === 'string' ? legal.legalForm.trim() : '',
      capital: typeof legal.capital === 'string' ? legal.capital.trim() : '',
      address: typeof legal.address === 'string' ? legal.address.trim() : '',
      siret: typeof legal.siret === 'string' ? legal.siret.trim() : '',
      phone: typeof legal.phone === 'string' ? legal.phone.trim() : '',
      publicationManager: typeof legal.publicationManager === 'string' ? legal.publicationManager.trim() : '',
      hostName: typeof legal.hostName === 'string' ? legal.hostName.trim() : '',
      hostAddress: typeof legal.hostAddress === 'string' ? legal.hostAddress.trim() : '',
      hostPhone: typeof legal.hostPhone === 'string' ? legal.hostPhone.trim() : '',
      mediator: typeof legal.mediator === 'string' ? legal.mediator.trim() : ''
    },
    legalDocuments,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
    updatedBy: Number.isSafeInteger(raw.updatedBy) ? raw.updatedBy : null
  };
}

function readSiteSettings() {
  try {
    const file = settingsFilePath();
    if (!fs.existsSync(file)) return cloneDefaults();
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return normalizeSettings(parsed);
  } catch {
    return cloneDefaults();
  }
}

function writeSiteSettings(partial = {}, actorId = null) {
  const current = readSiteSettings();
  const next = normalizeSettings({
    ...current,
    ...partial,
    siteName: { ...current.siteName, ...(partial.siteName || {}) },
    legal: { ...current.legal, ...(partial.legal || {}) },
    legalDocuments: partial.legalDocuments === undefined ? current.legalDocuments : partial.legalDocuments,
    updatedAt: new Date().toISOString(),
    updatedBy: Number.isSafeInteger(actorId) ? actorId : current.updatedBy
  });
  const file = settingsFilePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tempFile = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tempFile, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  fs.renameSync(tempFile, file);
  return next;
}

function getLegalDocumentOverride(code) {
  const settings = readSiteSettings();
  const value = settings.legalDocuments?.[String(code || '').trim().toLowerCase()];
  return value && typeof value === 'object' ? value : null;
}

function saveLegalDocumentOverride(code, translations, actorId = null) {
  const key = String(code || '').trim().toLowerCase();
  const current = readSiteSettings();
  return writeSiteSettings({
    legalDocuments: { ...current.legalDocuments, [key]: translations }
  }, actorId);
}

const shortText = (max) => z.string().trim().max(max);
const siteSettingsPayloadSchema = z.object({
  siteName: z.object({
    ar: z.string().trim().min(1).max(120),
    en: z.string().trim().min(1).max(120),
    fr: z.string().trim().min(1).max(120)
  }).strict(),
  contactEmail: z.string().trim().email().max(255).or(z.literal('')),
  legal: z.object({
    publisherName: shortText(160),
    legalForm: shortText(80),
    capital: shortText(60),
    address: shortText(300),
    siret: shortText(60),
    phone: shortText(40),
    publicationManager: shortText(160),
    hostName: shortText(160),
    hostAddress: shortText(300),
    hostPhone: shortText(40),
    mediator: shortText(300)
  }).strict()
}).strict();

module.exports = {
  DEFAULT_SITE_SETTINGS,
  settingsFilePath,
  readSiteSettings,
  writeSiteSettings,
  getLegalDocumentOverride,
  saveLegalDocumentOverride,
  siteSettingsPayloadSchema
};
