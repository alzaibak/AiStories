/*
 * Réglages du site (nom de la boutique, coordonnées légales) et pages
 * légales stockés dans des fichiers JSON locaux, hors base de données.
 *
 * Fichiers par défaut (ignorés par Git, modifiables à la main) :
 * - `backend/data/shop-settings.json` : nom, e-mail, informations légales ;
 * - `backend/data/legal-pages.json` : textes des pages légales.
 *
 * Les anciens fichiers `backend/data/site-settings.json` restent lus en repli.
 * `SHOP_SETTINGS_FILE`, `LEGAL_PAGES_FILE` et `SITE_SETTINGS_FILE` permettent
 * de choisir d'autres chemins (tests, sauvegardes).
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

const LEGAL_LANGUAGES = ['ar', 'en', 'fr'];
const LEGAL_PAGE_CODE_ALIASES = {
  'mentions-legales': 'legal-notice',
  'legal-notice': 'legal-notice',
  cgv: 'terms-of-sale',
  'terms-of-sale': 'terms-of-sale',
  confidentialite: 'privacy-policy',
  'privacy-policy': 'privacy-policy',
  cookies: 'cookie-policy',
  'cookie-policy': 'cookie-policy'
};

function settingsFilePath() {
  if (process.env.SITE_SETTINGS_FILE && process.env.SITE_SETTINGS_FILE.trim()) {
    return path.resolve(process.env.SITE_SETTINGS_FILE.trim());
  }
  return path.join(__dirname, '..', 'data', 'site-settings.json');
}

function shopSettingsFilePath() {
  if (process.env.SHOP_SETTINGS_FILE && process.env.SHOP_SETTINGS_FILE.trim()) {
    return path.resolve(process.env.SHOP_SETTINGS_FILE.trim());
  }
  return path.join(__dirname, '..', 'data', 'shop-settings.json');
}

function legalPagesFilePath() {
  if (process.env.LEGAL_PAGES_FILE && process.env.LEGAL_PAGES_FILE.trim()) {
    return path.resolve(process.env.LEGAL_PAGES_FILE.trim());
  }
  return path.join(__dirname, '..', 'data', 'legal-pages.json');
}

function readJsonFile(file) {
  try {
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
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

function pickText(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback;
}

function overlayShopSettings(base, raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const rawName = raw.siteName ?? raw.shopName ?? raw.name;
  const fallbackName = base.siteName;
  const siteName = typeof rawName === 'string'
    ? {
        ar: rawName.trim() || fallbackName.ar,
        en: rawName.trim() || fallbackName.en,
        fr: rawName.trim() || fallbackName.fr
      }
    : {
        ar: pickText(rawName?.ar, fallbackName.ar),
        en: pickText(rawName?.en, fallbackName.en),
        fr: pickText(rawName?.fr, fallbackName.fr)
      };
  const contactEmail = pickText(
    raw.contactEmail ?? raw.email ?? raw.contact?.email ?? raw.legal?.email,
    base.contactEmail
  );
  const rawLegal = raw.legal && typeof raw.legal === 'object' && !Array.isArray(raw.legal) ? raw.legal : {};
  const legal = {};
  for (const key of Object.keys(base.legal)) {
    legal[key] = pickText(rawLegal[key] ?? raw[key], base.legal[key]);
  }
  return {
    ...base,
    siteName,
    contactEmail,
    legal,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : base.updatedAt,
    updatedBy: Number.isSafeInteger(raw.updatedBy) ? raw.updatedBy : base.updatedBy
  };
}

function readSiteSettings() {
  try {
    const legacy = readJsonFile(settingsFilePath());
    let settings = normalizeSettings(legacy || {});
    // Un fichier SITE_SETTINGS_FILE explicite garde son comportement historique.
    if (!(process.env.SITE_SETTINGS_FILE && process.env.SITE_SETTINGS_FILE.trim())) {
      const shop = readJsonFile(shopSettingsFilePath());
      if (shop) settings = overlayShopSettings(settings, shop);
    }
    return settings;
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

function canonicalLegalCode(code) {
  const key = String(code || '').trim().toLowerCase();
  return LEGAL_PAGE_CODE_ALIASES[key] || null;
}

function localizedText(value, language) {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
  if (typeof value[language] === 'string') return value[language];
  if (typeof value.fr === 'string') return value.fr;
  return Object.values(value).find((entry) => typeof entry === 'string') || '';
}

/*
 * Convertit une entrée de `legal-pages.json` en traductions internes.
 * Formats acceptés :
 * - { title, contentHtml } (même texte pour les trois langues) ;
 * - { title, body } ;
 * - { ar: { title, body }, en: {...}, fr: {...} } ;
 * - { translations: { ar: ..., en: ..., fr: ... } }.
 */
function normalizeLegalPageEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const source = entry.translations && typeof entry.translations === 'object' && !Array.isArray(entry.translations)
    ? entry.translations
    : entry;
  const hasLanguageBlocks = LEGAL_LANGUAGES.some((language) =>
    source[language] && typeof source[language] === 'object' && !Array.isArray(source[language])
  );
  const translations = {};
  if (hasLanguageBlocks) {
    for (const language of LEGAL_LANGUAGES) {
      const value = source[language];
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      const title = typeof value.title === 'string' ? value.title.trim() : '';
      const hasHtml = typeof value.contentHtml === 'string' || value.html === true;
      const body = typeof value.body === 'string'
        ? value.body
        : (typeof value.contentHtml === 'string' ? value.contentHtml : '');
      if (title && body.trim()) {
        translations[language] = { title, body, ...(hasHtml ? { html: true } : {}) };
      }
    }
  } else {
    const hasHtml = entry.contentHtml !== undefined || source.contentHtml !== undefined;
    const titleSource = entry.title ?? source.title;
    const bodySource = entry.contentHtml ?? source.contentHtml ?? entry.body ?? source.body;
    for (const language of LEGAL_LANGUAGES) {
      const title = localizedText(titleSource, language).trim();
      const body = localizedText(bodySource, language);
      if (title && body.trim()) {
        translations[language] = { title, body, ...(hasHtml ? { html: true } : {}) };
      }
    }
  }
  return Object.keys(translations).length ? translations : null;
}

function readLegalPagesFile() {
  const explicit = process.env.LEGAL_PAGES_FILE && process.env.LEGAL_PAGES_FILE.trim();
  if (!explicit && process.env.SITE_SETTINGS_FILE && process.env.SITE_SETTINGS_FILE.trim()) return null;
  const file = explicit ? path.resolve(explicit) : legalPagesFilePath();
  const raw = readJsonFile(file);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const pages = {};
  for (const [key, entry] of Object.entries(raw)) {
    const code = canonicalLegalCode(key);
    if (!code) continue;
    const translations = normalizeLegalPageEntry(entry);
    if (translations) pages[code] = translations;
  }
  return Object.keys(pages).length ? pages : null;
}

function getLegalDocumentOverride(code) {
  const canonical = canonicalLegalCode(code) || String(code || '').trim().toLowerCase();
  const pages = readLegalPagesFile();
  if (pages && pages[canonical]) return pages[canonical];
  const settings = readSiteSettings();
  const value = settings.legalDocuments?.[canonical] || settings.legalDocuments?.[String(code || '').trim().toLowerCase()];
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
  shopSettingsFilePath,
  legalPagesFilePath,
  readSiteSettings,
  writeSiteSettings,
  getLegalDocumentOverride,
  saveLegalDocumentOverride,
  siteSettingsPayloadSchema
};
