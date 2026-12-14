import { ExternalLink } from 'lucide-react';
import { translateText as t, type SiteLanguage } from '@/lib/localization';

/**
 * The native shell cannot finish a Stripe Embedded Checkout: after a bank
 * check Stripe redirects to the website return URL, and iOS runs the bundle on
 * a `capacitor://` origin. The phone keeps reading and the donation stays on
 * the website, in a browser.
 */
export const NATIVE_DONATION_MESSAGE =
  'التبرع عبر البطاقة غير متاح داخل التطبيق. تبرع من الموقع في متصفحك.';

const FALLBACK_SITE_URL = 'https://www.dipahnt.fr';

/**
 * Public site base. `VITE_CLIENT_URL` is the same value the website build
 * uses; the fallback keeps the native button useful if a local build did not
 * set it. Only an absolute HTTP(S) URL is accepted.
 */
function publicSiteBase(): string {
  const configured = import.meta.env.VITE_CLIENT_URL?.trim();
  const base = configured && /^https?:\/\//i.test(configured) ? configured : FALLBACK_SITE_URL;
  return base.replace(/\/+$/, '');
}

export function donationPageUrl(language: SiteLanguage): string {
  return `${publicSiteBase()}/${language}/donations`;
}

type Props = {
  language: SiteLanguage;
  className?: string;
};

export function NativeDonationNotice({ language, className = '' }: Props) {
  return (
    <div
      role="status"
      className={`rounded-xl bg-gold-soft p-3 text-sm leading-6 text-gold-ink ${className}`.trim()}
    >
      <p>{t(NATIVE_DONATION_MESSAGE, language)}</p>
      <a
        href={donationPageUrl(language)}
        data-testid="native-donation-site"
        rel="noopener noreferrer"
        className="mt-3 inline-flex min-h-10 items-center justify-center gap-2 rounded-full bg-brand px-4 py-2 text-sm font-semibold text-brand-on transition hover:opacity-90"
      >
        <ExternalLink size={15} aria-hidden="true" />
        {t('افتح صفحة التبرع في المتصفح', language)}
      </a>
    </div>
  );
}
