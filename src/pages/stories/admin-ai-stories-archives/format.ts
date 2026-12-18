import type { SiteLanguage } from '@/lib/localization';
import {
  addressFieldLabels,
  addressFieldOrder,
  consentTypeTranslations,
  copy,
  motifTranslations,
  paymentMethodTranslations,
  productFieldLabels,
  statusTranslations
} from './translations';

export function formatDate(value: string | null | undefined, language: SiteLanguage) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString(language === 'ar' ? 'ar' : language === 'fr' ? 'fr-FR' : 'en-GB');
}

export function formatDateTime(value: string | null | undefined, language: SiteLanguage) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(language === 'ar' ? 'ar' : language === 'fr' ? 'fr-FR' : 'en-GB');
}

export function formatAmount(value: string | number | null | undefined, currency: string | null | undefined, language: SiteLanguage) {
  if (value === null || value === undefined || value === '') return '—';
  const amount = Number(value);
  if (!Number.isFinite(amount)) return '—';
  try {
    return new Intl.NumberFormat(language === 'ar' ? 'ar' : language === 'fr' ? 'fr-FR' : 'en-GB', {
      style: 'currency',
      currency: (currency || 'EUR').toUpperCase()
    }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency || 'EUR'}`;
  }
}

export function statusLabel(value: unknown, language: SiteLanguage) {
  const raw = String(value ?? '').trim();
  if (!raw) return '—';
  return statusTranslations[language][raw.toLowerCase()] || raw;
}

export function paymentMethodLabel(value: unknown, language: SiteLanguage) {
  const raw = String(value ?? '').trim();
  if (!raw) return '—';
  return paymentMethodTranslations[language][raw.toLowerCase()] || raw;
}

export function consentTypeLabel(value: unknown, language: SiteLanguage) {
  const raw = String(value ?? '').trim();
  if (!raw) return '—';
  return consentTypeTranslations[language][raw] || consentTypeTranslations[language][raw.toLowerCase()] || raw;
}

export function motifLabel(value: unknown, language: SiteLanguage) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  return motifTranslations[language][raw] || statusTranslations[language][raw.toLowerCase()] || raw.replace(/_/g, ' ');
}

export function resiliationLabel(statut: unknown, resilie: unknown, language: SiteLanguage) {
  const status = statusLabel(statut, language);
  const state = resilie ? copy[language].resiliated : copy[language].notResiliated;
  return status === state ? status : `${status} · ${state}`;
}

export function formatAddressLines(address: Record<string, unknown> | null | undefined, language: SiteLanguage) {
  if (!address) return [];
  const entries = Object.entries(address).filter(([, value]) => value !== null && value !== undefined && value !== '');
  if (!entries.length) return [];
  const ordered = [
    ...addressFieldOrder.flatMap((key) => entries.filter(([entryKey]) => entryKey === key)),
    ...entries.filter(([entryKey]) => !addressFieldOrder.includes(entryKey))
  ];
  return ordered.map(([key, value]) => {
    const label = addressFieldLabels[language][key] || key;
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    return `${label} : ${text}`;
  });
}

export function formatProductLines(plan: unknown, language: SiteLanguage) {
  if (!plan) return [];
  const items = Array.isArray(plan) ? plan : [plan];
  const lines: string[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') {
      lines.push(String(item));
      continue;
    }
    const record = item as Record<string, unknown>;
    const title = record.titre ?? record.title ?? record.nom ?? record.name;
    if (title) lines.push(String(title));
    for (const [key, value] of Object.entries(record)) {
      if (['titre', 'title', 'nom', 'name', 'slug', 'traductions', 'translations'].includes(key)) continue;
      if (value === null || value === undefined || value === '') continue;
      const label = productFieldLabels[language][key] || key;
      if (Array.isArray(value)) {
        if (value.length) {
          lines.push(`${label} : ${value.map((entry) => (typeof entry === 'object' ? JSON.stringify(entry) : String(entry))).join(', ')}`);
        }
      } else if (typeof value === 'boolean') {
        lines.push(`${label} : ${value ? copy[language].yes : copy[language].no}`);
      } else if (typeof value === 'object') {
        lines.push(`${label} : ${JSON.stringify(value)}`);
      } else {
        lines.push(`${label} : ${String(value)}`);
      }
    }
  }
  return lines;
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
