// Extrait de StoryPlatform.tsx : chargé uniquement par les pages qui peuvent ouvrir le paywall.
import { useEffect, useRef } from 'react';
import { Check, X } from 'lucide-react';
import { useStoryAuth } from '@/contexts/StoryAuthContext';
import { translateText as t } from '@/lib/localization';
import { useSubscriptionCheckout } from '@/hooks/useSubscriptionCheckout';
import { useSiteLanguage } from '@/hooks/useLanguage';
import { Link, useLocalizedNavigate, formatPrice, LoadingState, ErrorState, useRemote, SubscriptionPlan } from './StoryPlatform';

/**
 * Plans offered in-place, over the page the reader was on. The paywall never
 * sends a reader to a separate "you need a subscription" screen first.
 */
export function SubscriptionPlansDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const language = useSiteLanguage();
  const { user } = useStoryAuth();
  const navigate = useLocalizedNavigate();
  const { data: plans, loading, error } = useRemote<SubscriptionPlan[]>(open ? `/plans?lang=${language}` : '');
  const { checkoutPlanId: checkoutId, checkoutError, startCheckout } = useSubscriptionCheckout({
    language,
    isReader: user?.role === 'READER',
    onRequireLogin: () => navigate(`/login?next=${encodeURIComponent(window.location.pathname)}`)
  });
  const closeButton = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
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
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-brand-ink/70 p-0 backdrop-blur-sm sm:items-center sm:p-6"
      onMouseDown={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="subscription-plans-title"
        onMouseDown={(event) => event.stopPropagation()}
        className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-t-3xl border border-line bg-surface p-6 shadow-lift sm:rounded-3xl sm:p-8"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="ds-eyebrow">{t('الاشتراكات', language)}</p>
            <h2 id="subscription-plans-title" className="mt-2 font-display text-2xl font-semibold text-ink">{t('اختر باقة القراءة', language)}</h2>
            <p className="mt-2 text-sm leading-7 text-ink-muted">{t('هذا الجزء متاح للمشتركين. اختر باقة لتتابع القراءة فورًا.', language)}</p>
          </div>
          <button
            ref={closeButton}
            type="button"
            onClick={onClose}
            aria-label={t('إغلاق', language)}
            className="grid h-11 w-11 shrink-0 place-items-center rounded-full border border-line text-ink-muted transition hover:text-ink"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        {loading && <div className="py-8"><LoadingState /></div>}
        {error && <div className="mt-5"><ErrorState message={error} /></div>}
        {!loading && !error && !plans?.length && (
          <p className="mt-6 rounded-2xl bg-surface-soft p-4 text-sm leading-7 text-ink-muted">{t('لا توجد باقات متاحة حاليًا.', language)}</p>
        )}
        {!!plans?.length && (
          <div className="mt-6 grid gap-3">
            {plans.map((plan) => (
              <article key={plan.id} className="rounded-2xl border border-line p-4 sm:p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="font-semibold text-brand-ink">{plan.name}</h3>
                    <p className="mt-1 text-xs text-ink-muted">{t(plan.isFamily ? 'باقة عائلية' : 'باقة فردية', language)}</p>
                  </div>
                  <span className="shrink-0 rounded-xl bg-brand-soft px-3 py-2 text-sm font-semibold text-brand-ink">{formatPrice(plan.price, plan.currency, language)} / {t(plan.interval === 'month' ? 'شهر' : 'سنة', language)}</span>
                </div>
                {!!plan.features?.length && (
                  <ul className="mt-3 space-y-1.5 text-sm leading-6 text-ink-muted">
                    {plan.features.map((feature, index) => (
                      <li key={`${index}-${feature}`} className="flex gap-2"><Check size={15} className="mt-0.5 shrink-0 text-brand-ink" aria-hidden="true" />{feature}</li>
                    ))}
                  </ul>
                )}
                <button
                  type="button"
                  onClick={() => void startCheckout(plan.id)}
                  disabled={checkoutId !== null}
                  className="mt-4 w-full rounded-full bg-brand px-5 py-3 font-semibold text-brand-on transition hover:bg-brand-strong disabled:opacity-50"
                >
                  {t(checkoutId === plan.id ? 'جارٍ تحويلك للدفع…' : 'الاشتراك الآمن', language)}
                </button>
              </article>
            ))}
          </div>
        )}
        {checkoutError && <div className="mt-4"><ErrorState message={checkoutError} /></div>}

        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4 text-sm">
          <Link to="/pricing" className="font-semibold text-brand-ink underline underline-offset-4">{t('الأسعار والباقات', language)}</Link>
          <button type="button" onClick={onClose} className="min-h-11 text-ink-muted hover:text-ink">{t('ليس الآن', language)}</button>
        </div>
      </div>
    </div>
  );
}
