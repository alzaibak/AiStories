import { useEffect, useState } from 'react';
import type { SiteLanguage } from '@/lib/localization';
import { useSiteLanguage } from '@/hooks/useLanguage';

export const COOKIE_CONSENT_STORAGE_KEY = 'stories_cookie_consent_v1';
export const COOKIE_CONSENT_EVENT = 'cookie-consent-changed';
export const COOKIE_CONSENT_OPEN_EVENT = 'cookie-consent-open';

export type CookieConsentChoice = {
  necessary: true;
  analytics: boolean;
  marketing: boolean;
  savedAt: string;
};

const COPY: Record<SiteLanguage, {
  title: string;
  text: string;
  accept: string;
  refuse: string;
  customize: string;
  necessary: string;
  necessaryHint: string;
  analytics: string;
  marketing: string;
  save: string;
  policy: string;
}> = {
  ar: {
    title: 'ملفات تعريف الارتباط',
    text: 'نستخدم ملفات ضرورية لتشغيل الموقع (الجلسة، السلة، اللغة). لا نستخدم أي ملفات إحصائية أو تسويقية قبل موافقتك.',
    accept: 'قبول الكل',
    refuse: 'رفض',
    customize: 'تخصيص',
    necessary: 'ضرورية دائمًا',
    necessaryHint: 'الجلسة، الحماية، السلة، اللغة والمظهر.',
    analytics: 'إحصاءات الزيارات',
    marketing: 'التسويق',
    save: 'حفظ الاختيار',
    policy: 'سياسة ملفات تعريف الارتباط'
  },
  en: {
    title: 'Cookies',
    text: 'We use essential cookies to run the site (session, cart, language). No analytics or marketing scripts are loaded before your consent.',
    accept: 'Accept all',
    refuse: 'Refuse',
    customize: 'Customise',
    necessary: 'Always necessary',
    necessaryHint: 'Session, security, cart, language and theme.',
    analytics: 'Visit statistics',
    marketing: 'Marketing',
    save: 'Save choice',
    policy: 'Cookie policy'
  },
  fr: {
    title: 'Cookies',
    text: 'Nous utilisons des cookies essentiels au fonctionnement du site (session, panier, langue). Aucun script de statistiques ou de marketing n’est chargé avant votre consentement.',
    accept: 'Tout accepter',
    refuse: 'Refuser',
    customize: 'Personnaliser',
    necessary: 'Toujours nécessaires',
    necessaryHint: 'Session, sécurité, panier, langue et thème.',
    analytics: 'Statistiques de visite',
    marketing: 'Marketing',
    save: 'Enregistrer mes choix',
    policy: 'Politique de cookies'
  }
};

export function readCookieConsent(): CookieConsentChoice | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(COOKIE_CONSENT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CookieConsentChoice>;
    return {
      necessary: true,
      analytics: parsed.analytics === true,
      marketing: parsed.marketing === true,
      savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : new Date().toISOString()
    };
  } catch {
    return null;
  }
}

/** À utiliser avant de charger un script non essentiel (statistiques, marketing). */
export function hasNonEssentialConsent(category: 'analytics' | 'marketing'): boolean {
  const choice = readCookieConsent();
  return Boolean(choice && choice[category] === true);
}

/** Rouvre le bandeau pour modifier un choix déjà enregistré. */
export function openCookieConsentSettings(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(COOKIE_CONSENT_OPEN_EVENT));
}

function saveCookieConsent(analytics: boolean, marketing: boolean): CookieConsentChoice {
  const choice: CookieConsentChoice = {
    necessary: true,
    analytics,
    marketing,
    savedAt: new Date().toISOString()
  };
  try {
    window.localStorage.setItem(COOKIE_CONSENT_STORAGE_KEY, JSON.stringify(choice));
  } catch {
    /* Le stockage peut être indisponible (navigation privée) : le bandeau réapparaîtra. */
  }
  window.dispatchEvent(new CustomEvent(COOKIE_CONSENT_EVENT, { detail: choice }));
  return choice;
}

export function CookieConsentBanner() {
  const language = useSiteLanguage();
  const copy = COPY[language];
  const [choice, setChoice] = useState<CookieConsentChoice | null>(() => readCookieConsent());
  const [customizing, setCustomizing] = useState(false);
  const [draft, setDraft] = useState({ analytics: false, marketing: false });

  useEffect(() => {
    const handleOpen = () => {
      const saved = readCookieConsent();
      setDraft({ analytics: saved?.analytics === true, marketing: saved?.marketing === true });
      setCustomizing(true);
      setChoice(null);
    };
    window.addEventListener(COOKIE_CONSENT_OPEN_EVENT, handleOpen);
    return () => window.removeEventListener(COOKIE_CONSENT_OPEN_EVENT, handleOpen);
  }, []);

  if (choice) return null;

  const choose = (analytics: boolean, marketing: boolean) => {
    setChoice(saveCookieConsent(analytics, marketing));
    setCustomizing(false);
  };

  return (
    <div
      className="fixed inset-x-0 bottom-0 z-[70] p-3 sm:p-4"
      dir={language === 'ar' ? 'rtl' : 'ltr'}
      role="region"
      aria-label={copy.title}
    >
      <div className="mx-auto max-w-4xl rounded-2xl border border-line bg-surface p-4 shadow-lift sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="max-w-2xl">
            <h2 className="text-base font-semibold text-brand-ink">{copy.title}</h2>
            <p className="mt-1 text-sm leading-6 text-ink-muted">{copy.text}</p>
            <a href={`/${language}/cookies`} className="mt-1 inline-block text-xs font-semibold text-brand-ink underline">
              {copy.policy}
            </a>
          </div>
          <div className="flex flex-wrap gap-2 sm:shrink-0">
            <button
              type="button"
              onClick={() => choose(true, true)}
              className="rounded-full bg-brand px-4 py-2 text-sm font-semibold text-brand-on"
            >
              {copy.accept}
            </button>
            <button
              type="button"
              onClick={() => choose(false, false)}
              className="rounded-full border border-line px-4 py-2 text-sm font-semibold text-ink"
            >
              {copy.refuse}
            </button>
            <button
              type="button"
              onClick={() => setCustomizing((value) => !value)}
              aria-expanded={customizing}
              className="rounded-full border border-line px-4 py-2 text-sm font-semibold text-ink"
            >
              {copy.customize}
            </button>
          </div>
        </div>
        {customizing && (
          <div className="mt-4 space-y-2 border-t border-line pt-4 text-sm">
            <label className="flex items-start gap-2 text-ink">
              <input type="checkbox" checked disabled className="mt-1" />
              <span><span className="font-semibold">{copy.necessary}</span><span className="block text-xs text-ink-muted">{copy.necessaryHint}</span></span>
            </label>
            <label className="flex items-start gap-2 text-ink">
              <input
                type="checkbox"
                checked={draft.analytics}
                onChange={(event) => setDraft({ ...draft, analytics: event.target.checked })}
                className="mt-1"
              />
              <span>{copy.analytics}</span>
            </label>
            <label className="flex items-start gap-2 text-ink">
              <input
                type="checkbox"
                checked={draft.marketing}
                onChange={(event) => setDraft({ ...draft, marketing: event.target.checked })}
                className="mt-1"
              />
              <span>{copy.marketing}</span>
            </label>
            <button
              type="button"
              onClick={() => choose(draft.analytics, draft.marketing)}
              className="rounded-full bg-brand px-4 py-2 text-sm font-semibold text-brand-on"
            >
              {copy.save}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
