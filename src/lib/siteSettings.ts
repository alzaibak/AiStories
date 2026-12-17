import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import type { SiteLanguage } from '@/lib/localization';

export type SiteSettings = {
  siteName: Record<SiteLanguage, string>;
  contactEmail: string;
  legal: Record<string, string>;
  updatedAt?: string | null;
};

export const DEFAULT_SITE_SETTINGS: SiteSettings = {
  siteName: {
    ar: 'حكايات إسلامية',
    en: 'Islamic Stories',
    fr: 'Histoires Islamiques'
  },
  contactEmail: '',
  legal: {},
  updatedAt: null
};

const STORAGE_KEY = 'storiesSiteSettingsV1';
let cache: SiteSettings | null = null;

function readLocal(): SiteSettings | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SiteSettings>;
    if (!parsed || typeof parsed !== 'object' || !parsed.siteName) return null;
    return {
      siteName: {
        ar: typeof parsed.siteName.ar === 'string' && parsed.siteName.ar.trim() ? parsed.siteName.ar : DEFAULT_SITE_SETTINGS.siteName.ar,
        en: typeof parsed.siteName.en === 'string' && parsed.siteName.en.trim() ? parsed.siteName.en : DEFAULT_SITE_SETTINGS.siteName.en,
        fr: typeof parsed.siteName.fr === 'string' && parsed.siteName.fr.trim() ? parsed.siteName.fr : DEFAULT_SITE_SETTINGS.siteName.fr
      },
      contactEmail: typeof parsed.contactEmail === 'string' ? parsed.contactEmail : '',
      legal: parsed.legal && typeof parsed.legal === 'object' ? parsed.legal : {},
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null
    };
  } catch {
    return null;
  }
}

export function getCachedSiteSettings(): SiteSettings {
  if (!cache) cache = readLocal() || DEFAULT_SITE_SETTINGS;
  return cache;
}

export function setCachedSiteSettings(next: Partial<SiteSettings> | null | undefined) {
  if (!next || typeof next !== 'object' || !next.siteName) return;
  const merged: SiteSettings = {
    siteName: {
      ar: next.siteName.ar || DEFAULT_SITE_SETTINGS.siteName.ar,
      en: next.siteName.en || DEFAULT_SITE_SETTINGS.siteName.en,
      fr: next.siteName.fr || DEFAULT_SITE_SETTINGS.siteName.fr
    },
    contactEmail: next.contactEmail || '',
    legal: next.legal || {},
    updatedAt: next.updatedAt || null
  };
  cache = merged;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
  } catch {
    /* stockage local indisponible : le cache mémoire suffit */
  }
  window.dispatchEvent(new Event('site-settings-updated'));
}

export async function loadSiteSettings(): Promise<SiteSettings> {
  try {
    const data = await Promise.resolve(api.get<SiteSettings>('/site-settings'));
    if (data && typeof data === 'object' && data.siteName) {
      setCachedSiteSettings(data);
    }
  } catch {
    /* hors ligne : on garde le dernier nom connu ou le défaut */
  }
  return getCachedSiteSettings();
}

export function useSiteSettings(): SiteSettings {
  const [settings, setSettings] = useState<SiteSettings>(() => getCachedSiteSettings());
  useEffect(() => {
    let active = true;
    void loadSiteSettings().then((next) => {
      if (active) setSettings(next);
    });
    const refresh = () => setSettings(getCachedSiteSettings());
    window.addEventListener('site-settings-updated', refresh);
    return () => {
      active = false;
      window.removeEventListener('site-settings-updated', refresh);
    };
  }, []);
  return settings;
}
