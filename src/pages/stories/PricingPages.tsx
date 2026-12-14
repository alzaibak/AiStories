// Page extraite de StoryPlatform.tsx : chargée à la demande depuis App.tsx.
import { useState, FormEvent } from 'react';
import { Check } from 'lucide-react';
import { useStoryAuth } from '@/contexts/StoryAuthContext';
import { api } from '@/lib/api';
import { translateText as t, translateTemplate } from '@/lib/localization';
import { useSubscriptionCheckout } from '@/hooks/useSubscriptionCheckout';
import { useSiteLanguage } from '@/hooks/useLanguage';
import { useOfflineStatus } from '@/hooks/useOfflineStatus';
import { subscriptionEndLabel } from '@/lib/subscription';
import { isNativeApp } from '@/lib/offline/runtime';
import { SiteLayout, Link, useLocalizedNavigate, useRemote, Container, formatPrice, LoadingState, ErrorState, EmptyState, SubscriptionPlan } from './StoryPlatform';

export function PricingPage() {
  const language = useSiteLanguage();
  const navigate = useLocalizedNavigate();
  const { user, subscription } = useStoryAuth();
  const online = useOfflineStatus();
  const native = isNativeApp();
  const { data: plans, loading, error } = useRemote<SubscriptionPlan[]>('/plans');
  const [promoCode, setPromoCode] = useState('');
  const { checkoutPlanId: checkoutId, checkoutError, startCheckout } = useSubscriptionCheckout({
    language,
    isReader: user?.role === 'READER',
    promoCode,
    onRequireLogin: () => navigate('/login')
  });

  return <SiteLayout><main><Container className="py-12 sm:py-16">
    <p className="text-sm font-semibold tracking-widest text-brand-ink">الاشتراكات</p>
    <h1 className="mt-3 text-3xl font-semibold text-brand-ink sm:text-4xl">اختر باقة القراءة المناسبة</h1>
    <p className="mt-3 max-w-3xl leading-8 text-ink-muted">قارن الأسعار وما تتضمنه كل باقة قبل الاشتراك. تُدار الأسعار والمزايا من لوحة الإدارة.</p>
    {subscription && <div className="mt-6 rounded-2xl border border-line bg-brand-soft p-5">
      <p className="font-semibold text-brand-ink">{subscription.expiresAt
        ? translateTemplate('اشتراكك نشط حتى {date}. لا حاجة للدفع مرة أخرى.', { date: subscriptionEndLabel(subscription, language) }, language)
        : t('اشتراكك نشط. لا حاجة للدفع مرة أخرى.', language)}</p>
      <p className="mt-1 text-sm leading-7 text-ink-muted">{t('اشتراكك مرتبط بحسابك، فلا حاجة للدفع مرة أخرى هنا.', language)}</p>
      <Link to="/account" className="mt-3 inline-block font-semibold text-brand-ink underline">{t('إدارة الاشتراك', language)}</Link>
    </div>}
    {!online && <p role="status" className="mt-5 rounded-xl bg-gold-soft px-4 py-3 text-sm font-semibold text-brand-ink">{t('أنت غير متصل بالإنترنت.', language)}</p>}
    {loading && <LoadingState />}
    {error && <div className="mt-6"><ErrorState message={error} /></div>}
    {!loading && !error && !plans?.length && <div className="mt-8"><EmptyState>لا توجد باقات منشورة حاليًا.</EmptyState></div>}
    {!!plans?.length && <label className="mt-6 block max-w-xl text-sm font-semibold text-ink">{t('رمز الخصم (اختياري)', language)}<input value={promoCode} onChange={(event) => setPromoCode(event.target.value.toUpperCase())} maxLength={64} dir="ltr" className="mt-2 w-full rounded-xl border border-line bg-surface px-3 py-2.5" /></label>}
    {!!plans?.length && <div className="mt-9 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
      {plans.map((plan) => <article key={plan.id} className="flex flex-col rounded-3xl border border-line bg-surface p-6 shadow-lift">
        <div className="flex items-start justify-between gap-4">
          <div><h2 className="text-xl font-semibold text-brand-ink">{plan.name}</h2><p className="mt-1 text-sm text-ink-muted">{t(plan.isFamily ? 'باقة عائلية' : 'باقة فردية', language)}</p></div>
          <span className="shrink-0 rounded-xl bg-brand-soft px-3 py-2 text-sm font-semibold text-brand-ink">{formatPrice(plan.price, plan.currency, language)} / {t(plan.interval === 'month' ? 'شهر' : 'سنة', language)}</span>
        </div>
        <h3 className="mt-6 font-semibold text-brand-ink">{t('ما الذي تتضمنه', language)}</h3>
        <ul className="mt-3 flex-1 space-y-2 text-sm leading-7 text-ink-muted">
          {plan.features.map((feature, index) => <li key={`${index}-${feature}`} className="flex gap-2"><Check size={16} className="mt-1 shrink-0 text-brand-ink" />{feature}</li>)}
        </ul>
        {subscription
          ? <Link to="/account" className="mt-7 block w-full rounded-full border border-line bg-surface px-5 py-3 text-center font-semibold text-brand-ink">{t('إدارة الاشتراك', language)}</Link>
          : user?.role === 'READER'
            ? native
              ? <p className="mt-7 rounded-xl bg-surface-soft px-4 py-3 text-center text-sm font-semibold leading-6 text-ink-muted">{t('الاشتراك غير متاح داخل التطبيق.', language)}</p>
              : <button onClick={() => startCheckout(plan.id)} disabled={checkoutId !== null || !online} title={!online ? t('يتطلب الاشتراك اتصالاً بالإنترنت.', language) : undefined} className="mt-7 w-full rounded-full bg-brand px-5 py-3 font-semibold text-brand-on disabled:opacity-50">{t(!online ? 'يتطلب الاشتراك اتصالاً بالإنترنت.' : checkoutId === plan.id ? 'جارٍ تحويلك للدفع…' : 'الاشتراك الآمن', language)}</button>
            : <Link to="/register" className="mt-7 block w-full rounded-full bg-brand px-5 py-3 text-center font-semibold text-brand-on">{t('إنشاء حساب للاشتراك', language)}</Link>}
      </article>)}
    </div>}
    {checkoutError && <div className="mt-6"><ErrorState message={checkoutError} /></div>}
    <p className="mt-10 text-center text-sm text-ink-muted">{t('يمكن شراء الكتب الإلكترونية بشكل منفصل دون اشتراك.', language)} <Link to="/books" className="font-semibold text-brand-ink underline">{t('تصفّح الكتب', language)}</Link></p>
  </Container></main></SiteLayout>;
}


export function StoryRequestPage() {
  const language = useSiteLanguage();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [source, setSource] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await api.post('/story-requests', { title, description, source, contactEmail });
      setTitle('');
      setDescription('');
      setSource('');
      setContactEmail('');
      setMessage('تم إرسال طلبك بنجاح. سنراجع الفكرة مع فريق المحتوى.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'تعذر إرسال الطلب.');
    } finally {
      setBusy(false);
    }
  }

  return <SiteLayout><main className="bg-surface-soft"><Container className="py-12">
    <div className="mx-auto max-w-3xl rounded-[2rem] border border-line bg-surface p-8 shadow-lift">
      <p className="text-sm font-semibold tracking-[0.2em] text-brand-ink">{t('اقتراح قصة', language)}</p>
      <h1 className="mt-3 text-3xl font-semibold text-brand-ink">{t('اقترح قصة أو موضوعًا جديدًا', language)}</h1>
      <p className="mt-3 leading-7 text-ink-muted">{t('أرسل عنوانًا موجزًا ووصفًا مختصرًا للمحتوى المطلوب. يمكننا تحويل الطلب لاحقًا إلى قصة جديدة أو جزء في السلسلة.', language)}</p>
      {message && <p className="mt-5 rounded-xl bg-brand-soft p-3 text-sm text-brand-ink">{message}</p>}
      {error && <div className="mt-5"><ErrorState message={error} /></div>}
      <form onSubmit={submit} className="mt-8 space-y-4">
        <label className="block space-y-2 text-sm font-semibold text-ink">{t('عنوان الفكرة', language)}<input required value={title} onChange={(event) => setTitle(event.target.value)} className="w-full rounded-xl border border-line px-4 py-3 outline-none focus:border-line" /></label>
        <label className="block space-y-2 text-sm font-semibold text-ink">{t('الوصف', language)}<textarea required rows={5} value={description} onChange={(event) => setDescription(event.target.value)} className="w-full rounded-xl border border-line px-4 py-3 outline-none focus:border-line" /></label>
        <label className="block space-y-2 text-sm font-semibold text-ink">{t('المصدر أو المرجع (اختياري)', language)}<input value={source} onChange={(event) => setSource(event.target.value)} className="w-full rounded-xl border border-line px-4 py-3 outline-none focus:border-line" /></label>
        <label className="block space-y-2 text-sm font-semibold text-ink">{t('بريد التواصل (اختياري)', language)}<input type="email" value={contactEmail} onChange={(event) => setContactEmail(event.target.value)} className="w-full rounded-xl border border-line px-4 py-3 outline-none focus:border-line" /></label>
        <button type="submit" disabled={busy} className="rounded-full bg-brand px-5 py-3 font-semibold text-brand-on disabled:opacity-60">{busy ? t('جارٍ الإرسال…', language) : t('إرسال الطلب', language)}</button>
      </form>
    </div>
  </Container></main></SiteLayout>;
}

