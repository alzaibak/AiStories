import type { SiteLanguage } from './localization';

export const UPLOAD_PROGRESS_LABELS: Record<SiteLanguage, string> = {
  ar: 'جارٍ ضغط الصورة ورفعها…',
  en: 'Compressing and uploading the image…',
  fr: 'Compression et téléversement de l’image…'
};

/** Ramène une progression 0–1 à un pourcentage entier borné 0–100. */
export function progressPercent(value: number) {
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.min(1, Math.max(0, value)) * 100);
}
