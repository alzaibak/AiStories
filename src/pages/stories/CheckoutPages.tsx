// Page extraite de StoryPlatform.tsx : chargée à la demande depuis App.tsx.
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Check, CreditCard, RefreshCw } from 'lucide-react';
import { useStoryAuth } from '@/contexts/StoryAuthContext';
import { api } from '@/lib/api';
import { translateText as t } from '@/lib/localization';
import { useSiteLanguage } from '@/hooks/useLanguage';
import { SiteLayout, Link, Navigate, useRemote, Container, LoadingState, ErrorState, type PlanTranslations } from './StoryPlatform';

/**
 * PayPal sends the donor back here: the browser never marks the donation
 * paid, it polls the API which captures and verifies server-side.
 */
function PaypalDonationReturn({ donationId }: { donationId: string }) {
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempts, setAttempts] = useState(0);

  useEffect(() => {
    let active = true;
    let poll = 0;
    let timer: number | undefined;
    const check = async () => {
      poll += 1;
      try {
        const result = await api.get<{ status: string }>(`/payments/donations/${encodeURIComponent(donationId)}/status`);
        if (!active) return;
        setStatus(result.status);
        if (['paid', 'refunded', 'failed', 'amount_mismatch', 'canceled'].includes(result.status)) return;
        if (poll >= 10) {
          setAttempts(poll);
          return;
        }
        timer = window.setTimeout(check, 2000);
      } catch (caught) {
        if (!active) return;
        if (poll >= 10) {
          setAttempts(poll);
          setError(caught instanceof Error ? caught.message : 'تعذر التحقق من الدفع.');
          return;
        }
        timer = window.setTimeout(check, 2000);
      }
    };
    void check();
    return () => {
      active = false;
      if (timer) window.clearTimeout(timer);
    };
  }, [donationId]);

  const paid = status === 'paid';
  const failed = ['failed', 'amount_mismatch', 'canceled', 'refunded'].includes(status || '');
  return <SiteLayout><main><Container className="max-w-3xl py-14 sm:py-20">
    <span className={`grid h-14 w-14 place-items-center rounded-2xl ${paid ? 'bg-brand-soft text-brand-ink' : failed ? 'bg-danger-soft text-danger' : 'bg-gold-soft text-gold-ink'}`}>{paid ? <Check size={25} /> : <CreditCard size={24} />}</span>
    <h1 className="mt-6 text-3xl font-semibold leading-relaxed text-brand-ink">{paid ? 'تم تأكيد التبرع' : failed ? 'لم يكتمل التبرع' : 'جارٍ تأكيد تبرع PayPal'}</h1>
    <p className="mt-4 leading-8 text-ink-muted">{paid
      ? 'شكرًا لدعمك؛ تم تسجيل تبرعك.'
      : failed
        ? 'لم يُسجّل PayPal هذا التبرع. لم يُخصم منك شيء.'
        : attempts >= 10
          ? 'قد يستغرق تحديث الحالة لحظات بعد عودتك من PayPal. يمكنك تحديث الصفحة.'
          : 'نتحقق من حالة الدفع مباشرة لدى PayPal…'}</p>
    {error && <div className="mt-5"><ErrorState message={error} /></div>}
    <button onClick={() => window.location.reload()} className="mt-7 inline-flex items-center gap-2 rounded-full bg-brand px-6 py-3 font-semibold text-brand-on"><RefreshCw size={16} /> تحديث حالة الدفع</button>
    <Link to="/donations" className="mr-3 mt-7 inline-flex font-semibold text-brand-ink">العودة إلى التبرعات</Link>
  </Container></main></SiteLayout>;
}

/**
 * PayPal sends the buyer back here: the browser never marks a book order paid;
 * it polls the API, which captures and verifies the amount server-side.
 */
function PaypalOrderReturn({ orderId }: { orderId: string }) {
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempts, setAttempts] = useState(0);

  useEffect(() => {
    let active = true;
    let poll = 0;
    let timer: number | undefined;
    const check = async () => {
      poll += 1;
      try {
        const result = await api.get<{ order: { status: string } }>(`/orders/${encodeURIComponent(orderId)}/status`);
        if (!active) return;
        const next = result.order?.status || 'pending_payment';
        setStatus(next);
        if (['paid', 'fulfilled', 'failed', 'expired', 'canceled', 'cancelled', 'refunded', 'partially_refunded', 'amount_mismatch'].includes(next)) return;
        if (poll >= 10) {
          setAttempts(poll);
          return;
        }
        timer = window.setTimeout(check, 2000);
      } catch (caught) {
        if (!active) return;
        if (poll >= 10) {
          setAttempts(poll);
          setError(caught instanceof Error ? caught.message : 'تعذر التحقق من الدفع.');
          return;
        }
        timer = window.setTimeout(check, 2000);
      }
    };
    void check();
    return () => {
      active = false;
      if (timer) window.clearTimeout(timer);
    };
  }, [orderId]);

  const paid = ['paid', 'fulfilled'].includes(status || '');
  const failed = ['failed', 'expired', 'canceled', 'cancelled', 'refunded', 'partially_refunded', 'amount_mismatch'].includes(status || '');
  return <SiteLayout><main><Container className="max-w-3xl py-14 sm:py-20">
    <span className={`grid h-14 w-14 place-items-center rounded-2xl ${paid ? 'bg-brand-soft text-brand-ink' : failed ? 'bg-danger-soft text-danger' : 'bg-gold-soft text-gold-ink'}`}>{paid ? <Check size={25} /> : <CreditCard size={24} />}</span>
    <h1 className="mt-6 text-3xl font-semibold leading-relaxed text-brand-ink">{paid ? 'تم تأكيد طلب الكتب' : failed ? 'لم يكتمل طلب الكتب' : 'جارٍ تأكيد دفع PayPal'}</h1>
    <p className="mt-4 leading-8 text-ink-muted">{paid
      ? 'استلمنا دفعتك؛ أُضيفت الكتب إلى حسابك وأُرسل تأكيد الطلب على بريدك.'
      : failed
        ? 'لم يُسجّل PayPal هذا الطلب. لم يُخصم منك شيء أو ستُعاد الحالة إلى الخادم.'
        : attempts >= 10
          ? 'قد يستغرق تحديث الحالة لحظات بعد عودتك من PayPal. يمكنك تحديث الصفحة.'
          : 'نتحقق من حالة الطلب مباشرة لدى PayPal…'}</p>
    {error && <div className="mt-5"><ErrorState message={error} /></div>}
    <button onClick={() => window.location.reload()} className="mt-7 inline-flex items-center gap-2 rounded-full bg-brand px-6 py-3 font-semibold text-brand-on"><RefreshCw size={16} /> تحديث حالة الدفع</button>
    <Link to="/account" className="mr-3 mt-7 inline-flex font-semibold text-brand-ink">طلباتي</Link>
  </Container></main></SiteLayout>;
}

type CheckoutResult = {
  kind: 'book' | 'subscription' | 'donation';
  status: string;
  recurring?: boolean;
  accessActive?: boolean;
  plan?: { name: string; translations?: PlanTranslations };
};

export function OrderThankYouPage() {
  return <CheckoutResultPage />;
}

export function CheckoutResultPage() {
  const [searchParams] = useSearchParams();
  const language = useSiteLanguage();
  const sessionId = searchParams.get('session_id');
  const paypalReturn = searchParams.get('paypal');
  const paypalDonationId = searchParams.get('donation_id');
  const paypalOrderId = searchParams.get('order_id');
  const { user, isLoading } = useStoryAuth();
  const { data: result, error, loading } = useRemote<CheckoutResult>(
    sessionId ? `/payments/session/${encodeURIComponent(sessionId)}` : ''
  );
  if (isLoading) return <SiteLayout><Container className="py-16"><LoadingState /></Container></SiteLayout>;
  if (!user) return <Navigate to="/login" replace />;
  if (paypalReturn && paypalOrderId) return <PaypalOrderReturn orderId={paypalOrderId} />;
  if (paypalReturn && paypalDonationId) return <PaypalDonationReturn donationId={paypalDonationId} />;
  const paid = result?.status === 'paid' || result?.status === 'active' || result?.accessActive;

  return <SiteLayout><main><Container className="max-w-3xl py-14 sm:py-20">
    <span className={`grid h-14 w-14 place-items-center rounded-2xl ${paid ? 'bg-brand-soft text-brand-ink' : 'bg-gold-soft text-gold-ink'}`}>{paid ? <Check size={25} /> : <CreditCard size={24} />}</span>
    <h1 className="mt-6 text-3xl font-semibold leading-relaxed text-brand-ink">{paid ? 'تم تأكيد الدفع' : 'جارٍ تأكيد عملية الدفع'}</h1>
    {loading && <p className="mt-4 text-ink-muted">نتحقق من حالة الطلب الآمنة…</p>}
    {error && <div className="mt-5"><ErrorState message={error} /></div>}
    {result && <p className="mt-4 leading-8 text-ink-muted">{paid
      ? result.kind === 'book'
        ? 'استلمنا دفعتك، وسيصلك تأكيد الطلب على بريدك الإلكتروني.'
        : result.kind === 'donation'
          ? t(result.recurring ? 'شكرًا لدعمك؛ تم تسجيل تبرعك الشهري.' : 'شكرًا لدعمك؛ تم تسجيل تبرعك.', language)
        : <>{t('اشتراكك في', language)} {result.plan?.translations?.[language]?.name || (language === 'ar' ? result.plan?.name : t('اشتراك', language)) || t('باقة', language)} {t('فعّال الآن.', language)}</>
      : 'قد يستغرق تحديث الحالة لحظات بعد عودتك من بوابة الدفع.'}</p>}
    {!sessionId && <p className="mt-4 text-ink-muted">لم يتم العثور على رقم جلسة الدفع.</p>}
    <button onClick={() => window.location.reload()} className="mt-7 inline-flex items-center gap-2 rounded-full bg-brand px-6 py-3 font-semibold text-brand-on"><RefreshCw size={16} /> تحديث حالة الدفع</button>
    <Link to={result?.kind === 'book' ? '/books' : result?.kind === 'donation' ? '/donations' : '/account'} className="mr-3 mt-7 inline-flex font-semibold text-brand-ink">متابعة</Link>
  </Container></main></SiteLayout>;
}

