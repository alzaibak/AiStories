import type { SiteLanguage } from '@/lib/localization';

export type LegalCode = 'legal-notice' | 'terms-of-sale' | 'privacy-policy' | 'cookie-policy';

export type LegalDocumentRoute = {
  code: LegalCode;
  /** Chemin public localisé (le préfixe de langue est ajouté par <Link>). */
  path: string;
  label: Record<SiteLanguage, string>;
};

export const LEGAL_DOCUMENTS: LegalDocumentRoute[] = [
  {
    code: 'legal-notice',
    path: '/mentions-legales',
    label: { ar: 'الإشعارات القانونية', en: 'Legal notice', fr: 'Mentions légales' }
  },
  {
    code: 'terms-of-sale',
    path: '/cgv',
    label: {
      ar: 'الشروط العامة للبيع (CGV)',
      en: 'Terms of sale (CGV)',
      fr: 'Conditions générales de vente (CGV)'
    }
  },
  {
    code: 'privacy-policy',
    path: '/confidentialite',
    label: { ar: 'سياسة الخصوصية', en: 'Privacy policy', fr: 'Politique de confidentialité' }
  },
  {
    code: 'cookie-policy',
    path: '/cookies',
    label: { ar: 'سياسة ملفات تعريف الارتباط', en: 'Cookie policy', fr: 'Politique de cookies' }
  }
];

export function legalDocumentByCode(code: LegalCode): LegalDocumentRoute | undefined {
  return LEGAL_DOCUMENTS.find((document) => document.code === code);
}
