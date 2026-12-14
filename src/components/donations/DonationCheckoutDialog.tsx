import { useEffect, useMemo, useRef } from 'react';
import { loadStripe } from '@stripe/stripe-js';
import { EmbeddedCheckout, EmbeddedCheckoutProvider } from '@stripe/react-stripe-js';
import { LockKeyhole, X } from 'lucide-react';
import { translateText as t, type SiteLanguage } from '@/lib/localization';
import { isNativeApp } from '@/lib/offline/runtime';
import { NativeDonationNotice } from './NativeDonationNotice';

/**
 * What the server returns after creating an embedded Checkout session: the
 * card form is mounted here, so the reader never leaves the site to pay.
 */
export type DonationCheckoutRequest = {
  donationId: number;
  sessionId: string;
  clientSecret: string;
  amount: number;
  currency: string;
  campaignTitle?: string | null;
  recurring?: boolean;
};

const publishableKey = import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY?.trim();

/** Shown instead of the card form when the build has no Stripe public key. */
const MISSING_KEY_MESSAGE =
  'الدفع على الموقع غير مُهيأ: المفتاح العام Stripe (VITE_STRIPE_PUBLISHABLE_KEY) غير مضبوط في بناء الموقع. أضفه إلى ملف .env ثم أعد بناء الواجهة (npm run build).';

function formatAmount(amount: number, currency: string, language: SiteLanguage) {
  try {
    return new Intl.NumberFormat(language, { style: 'currency', currency }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
}

type Props = {
  checkout: DonationCheckoutRequest | null;
  language: SiteLanguage;
  donorName?: string | null;
  donorEmail?: string | null;
  onClose: () => void;
  onComplete: () => void;
};

export function DonationCheckoutDialog({
  checkout,
  language,
  donorName,
  donorEmail,
  onClose,
  onComplete
}: Props) {
  /*
   * Last-resort guard: the native pages never open this dialog. If a future
   * surface does, Stripe.js must not load on a `capacitor://` origin.
   */
  const native = isNativeApp();
  const closeButton = useRef<HTMLButtonElement | null>(null);
  // `loadStripe` ne doit pas partir au chargement de l'application : il insère le
  // script Stripe.js (~1 MB) dès son appel. Il n'est demandé qu'à l'ouverture.
  const stripePromise = useMemo(
    () => (publishableKey && checkout && !native ? loadStripe(publishableKey) : null),
    [checkout, native]
  );
  const amountLabel = useMemo(
    () => (checkout ? formatAmount(checkout.amount, checkout.currency, language) : ''),
    [checkout, language]
  );

  useEffect(() => {
    if (!checkout) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeButton.current?.focus();
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [checkout, onClose]);

  if (!checkout) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-brand-ink/70 p-0 backdrop-blur-sm sm:items-center sm:p-6"
      onMouseDown={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('إتمام تبرعك', language)}
        className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-surface p-5 shadow-xl sm:rounded-3xl sm:p-6"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold tracking-widest text-brand-ink">{t('دفع آمن على الموقع', language)}</p>
            <h2 className="mt-2 text-xl font-semibold leading-8 text-brand-ink">
              {checkout.campaignTitle || t('دعم الحكايات', language)}
            </h2>
          </div>
          <button
            ref={closeButton}
            type="button"
            onClick={onClose}
            aria-label={t('إغلاق', language)}
            className="rounded-full p-2 text-ink-muted transition hover:bg-surface-soft"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <dl className="mt-4 space-y-2 rounded-2xl bg-surface-soft p-4 text-sm">
          {donorName && (
            <div className="flex flex-wrap justify-between gap-2">
              <dt className="text-ink-muted">{t('الاسم', language)}</dt>
              <dd className="font-semibold text-brand-ink">{donorName}</dd>
            </div>
          )}
          {donorEmail && (
            <div className="flex flex-wrap justify-between gap-2">
              <dt className="text-ink-muted">{t('البريد الإلكتروني', language)}</dt>
              <dd dir="ltr" className="font-semibold text-brand-ink">{donorEmail}</dd>
            </div>
          )}
          <div className="flex flex-wrap justify-between gap-2">
            <dt className="text-ink-muted">
              {checkout.recurring ? t('تبرع شهري', language) : t('مبلغ التبرع', language)}
            </dt>
            <dd dir="ltr" className="font-semibold text-brand-ink">{amountLabel}</dd>
          </div>
          <div className="flex flex-wrap justify-between gap-2 border-t border-line pt-2">
            <dt className="font-semibold text-brand-ink">{t('الإجمالي', language)}</dt>
            <dd dir="ltr" className="font-semibold text-brand-ink">{amountLabel}</dd>
          </div>
        </dl>

        <div className="mt-4">
          {native ? (
            <NativeDonationNotice language={language} className="p-4 leading-7" />
          ) : stripePromise ? (
            <EmbeddedCheckoutProvider
              stripe={stripePromise}
              options={{ clientSecret: checkout.clientSecret, onComplete }}
            >
              <EmbeddedCheckout className="min-h-[320px]" />
            </EmbeddedCheckoutProvider>
          ) : (
            <p className="rounded-xl bg-gold-soft p-4 text-sm leading-7 text-gold-ink">
              {t(MISSING_KEY_MESSAGE, language)}
            </p>
          )}
        </div>

        {!native && <p className="mt-4 flex items-center justify-center gap-2 text-center text-xs leading-6 text-ink-muted">
          <LockKeyhole size={13} aria-hidden="true" />
          {t('مدفوعات آمنة عبر Stripe، Visa وMastercard.', language)}
        </p>}
      </div>
    </div>
  );
}
