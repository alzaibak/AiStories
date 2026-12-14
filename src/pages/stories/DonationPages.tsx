// Page extraite de StoryPlatform.tsx : chargée à la demande depuis App.tsx.
import { Suspense, lazy, useState, FormEvent } from 'react';
import { useParams } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';
import { useStoryAuth } from '@/contexts/StoryAuthContext';
import { api } from '@/lib/api';
import { translateText as t } from '@/lib/localization';
import type { DonationCheckoutRequest } from '@/components/donations/DonationCheckoutDialog';
import { NATIVE_DONATION_MESSAGE, NativeDonationNotice } from '@/components/donations/NativeDonationNotice';
import { useSiteLanguage } from '@/hooks/useLanguage';
import { isNativeApp } from '@/lib/offline/runtime';
import { SiteLayout, Link, useLocalizedNavigate, useRemote, Container, formatPrice, LoadingState, ErrorState, EmptyState, DonationCampaignSummary, DonationCheckoutResponse, startDonationPayment, DonationCampaignDetail } from './StoryPlatform';

// Le dialogue tire Stripe.js (~1 MB) : il n'est chargé qu'à l'ouverture du paiement.
const DonationCheckoutDialog = lazy(() =>
  import('@/components/donations/DonationCheckoutDialog').then((module) => ({ default: module.DonationCheckoutDialog }))
);

export function DonationsPage() {
  const language = useSiteLanguage();
  const navigate = useLocalizedNavigate();
  const { user } = useStoryAuth();
  const native = isNativeApp();
  const { data: campaigns, loading, error } = useRemote<DonationCampaignSummary[]>('/donation-campaigns?limit=50');
  const [amounts, setAmounts] = useState<Record<number, string>>({});
  const [recurring, setRecurring] = useState<Record<number, boolean>>({});
  const [busyId, setBusyId] = useState<number | null>(null);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [embeddedCheckout, setEmbeddedCheckout] = useState<DonationCheckoutRequest | null>(null);

  async function donate(campaign: DonationCampaignSummary) {
    // Website-only in the native shell; the notice already explains why.
    if (native) return;
    if (!user || user.role !== 'READER') {
      navigate('/login');
      return;
    }
    const amount = Number(amounts[campaign.id] || 5);
    if (!Number.isFinite(amount) || amount <= 0) {
      setCheckoutError(t('أدخل مبلغًا صحيحًا للتبرع.', language));
      return;
    }
    setBusyId(campaign.id);
    setCheckoutError(null);
    try {
      const response = await api.post<DonationCheckoutResponse>(`/donation-campaigns/${campaign.id}/checkout`, {
        amount,
        language,
        method: 'card',
        recurring: Boolean(recurring[campaign.id])
      });
      const started = startDonationPayment(
        response,
        { amount, currency: campaign.currency, campaignTitle: campaign.title },
        setEmbeddedCheckout
      );
      if (!started) throw new Error(t('تعذر بدء التبرع.', language));
      setBusyId(null);
    } catch (caught) {
      setCheckoutError(caught instanceof Error ? caught.message : t('تعذر بدء التبرع.', language));
      setBusyId(null);
    }
  }

  return <SiteLayout><main><Container className="py-12 sm:py-16">
    <p className="text-sm font-semibold tracking-widest text-brand-ink">{t('مساهمة مجتمعية', language)}</p>
    <h1 className="mt-3 text-3xl font-semibold text-brand-ink sm:text-4xl">{t('دعم نشر الحكايات الموثوقة', language)}</h1>
    <p className="mt-3 max-w-2xl leading-8 text-ink-muted">{t('ساهم في تطوير محتوى موثوق وآمن للعائلة. تتم معالجة التبرعات عبر Stripe.', language)}</p>
    {native && <NativeDonationNotice language={language} className="mt-5 px-4 py-3 font-semibold leading-7" />}
    {checkoutError && <div className="mt-5"><ErrorState message={checkoutError} /></div>}
    {error && <div className="mt-5"><ErrorState message={error} /></div>}
    {loading && <LoadingState />}
    {!loading && !error && !campaigns?.length && <EmptyState>{t('لا توجد حملات تبرع نشطة حاليًا.', language)}</EmptyState>}
    <div className="mt-8 grid gap-5 md:grid-cols-2">{campaigns?.map((campaign) => {
      const goal = Number(campaign.goalAmount);
      const raised = Number(campaign.raisedAmount);
      return <article key={campaign.id} className="rounded-3xl border border-line bg-surface p-6">
        <h2 className="text-xl font-semibold text-brand-ink">{campaign.title}</h2>
        <p className="mt-3 leading-7 text-ink-muted">{campaign.description}</p>
        <p className="mt-5 text-sm font-semibold text-brand-ink">{formatPrice(raised, campaign.currency, language)} / {formatPrice(goal, campaign.currency, language)}</p>
        <progress value={Math.min(raised, goal)} max={goal} aria-label={t('تقدم الحملة', language)} className="mt-2 w-full" />
        <div className="mt-5 flex gap-3">
          <label className="min-w-0 flex-1 text-sm font-semibold">{t('مبلغ التبرع', language)}<input type="number" min="0.5" step="0.01" disabled={native} value={amounts[campaign.id] || '5'} onChange={(event) => setAmounts((current) => ({ ...current, [campaign.id]: event.target.value }))} dir="ltr" className="mt-1 w-full rounded-xl border border-line px-3 py-2.5 text-left" /></label>
          <button onClick={() => void donate(campaign)} disabled={native || busyId === campaign.id} aria-label={native ? t(NATIVE_DONATION_MESSAGE, language) : undefined} className="self-end rounded-full bg-brand px-5 py-3 font-semibold text-brand-on disabled:opacity-50">{native ? t('غير متاح', language) : busyId === campaign.id ? t('جارٍ التحويل…', language) : t('تبرع الآن', language)}</button>
        </div>
        {!native && <p className="mt-4 rounded-xl bg-brand-soft p-3 text-sm leading-6 text-brand-ink">الدفع على هذا الموقع: بطاقة بنكية (Stripe) — Visa وMastercard، بدون مغادرة الصفحة.</p>}
        <label className="mt-4 flex items-center gap-2 text-sm font-semibold text-ink"><input type="checkbox" disabled={native} checked={Boolean(recurring[campaign.id])} onChange={(event) => setRecurring((current) => ({ ...current, [campaign.id]: event.target.checked }))} />{t('اجعل التبرع شهريًا متكررًا', language)}</label>
      </article>;
    })}</div>
    {embeddedCheckout ? (
      <Suspense fallback={null}>
        <DonationCheckoutDialog
          checkout={embeddedCheckout}
          language={language}
          donorName={user ? `${user.firstName || ''} ${user.lastName || ''}`.trim() || null : null}
          donorEmail={user?.email || null}
          onClose={() => setEmbeddedCheckout(null)}
          onComplete={() => {
            if (!embeddedCheckout) return;
            navigate(`/checkout/result?session_id=${encodeURIComponent(embeddedCheckout.sessionId)}&donation_id=${embeddedCheckout.donationId}`);
          }}
        />
      </Suspense>
    ) : null}
  </Container></main></SiteLayout>;
}

/** Payload of `GET /donation-campaigns/:slug`. */

export function DonationCampaignPage() {
  const { slug = '' } = useParams();
  const language = useSiteLanguage();
  const navigate = useLocalizedNavigate();
  const { user } = useStoryAuth();
  const native = isNativeApp();
  const { data: campaign, loading, error } = useRemote<DonationCampaignDetail>(`/donation-campaigns/${encodeURIComponent(slug)}`);
  const [tierId, setTierId] = useState<number | null>(null);
  const [amount, setAmount] = useState('5');
  const [recurring, setRecurring] = useState(false);
  const [anonymous, setAnonymous] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [embeddedCheckout, setEmbeddedCheckout] = useState<DonationCheckoutRequest | null>(null);

  async function donate(event: FormEvent) {
    event.preventDefault();
    if (!campaign) return;
    // Website-only in the native shell; the notice already explains why.
    if (native) return;
    if (!user || user.role !== 'READER') { navigate('/login'); return; }
    setBusy(true);
    setCheckoutError(null);
    try {
      const response = await api.post<DonationCheckoutResponse>(`/donation-campaigns/${campaign.id}/checkout`, {
        ...(tierId ? { tierId } : { amount: Number(amount) }),
        language,
        method: 'card',
        recurring,
        isAnonymous: anonymous,
        ...(message.trim() ? { message: message.trim() } : {})
      });
      const started = startDonationPayment(
        response,
        { amount: Number(amount), currency: campaign.currency, campaignTitle: campaign.title },
        setEmbeddedCheckout
      );
      if (!started) throw new Error('تعذر بدء الدفع.');
      setBusy(false);
    } catch (caught) {
      setCheckoutError(caught instanceof Error ? caught.message : 'تعذر بدء التبرع.');
      setBusy(false);
    }
  }

  if (loading) return <SiteLayout><Container className="py-16"><LoadingState /></Container></SiteLayout>;
  if (error || !campaign) return <SiteLayout><Container className="py-16"><ErrorState message={error || 'الحملة غير موجودة.'} /></Container></SiteLayout>;
  const raised = Number(campaign.raisedAmount);
  const goal = Number(campaign.goalAmount);
  const percent = campaign.amountPercent ?? (goal > 0 ? Math.min(100, Math.round((raised / goal) * 1000) / 10) : 0);
  return <SiteLayout><main>
    <div className="relative min-h-[22rem] overflow-hidden bg-brand">
      {campaign.bannerImage || campaign.coverImage ? <img src={campaign.bannerImage || campaign.coverImage || ''} alt="" className="absolute inset-0 h-full w-full object-cover opacity-55" /> : null}
      <div className="absolute inset-0 bg-gradient-to-t from-brand via-brand/40 to-transparent" />
      <Container className="relative flex min-h-[22rem] flex-col justify-end py-10 text-brand-on">
        <p className="text-sm font-semibold tracking-widest text-gold-ink">حملة تبرع</p>
        <h1 className="mt-3 max-w-4xl text-3xl font-semibold leading-tight sm:text-5xl">{campaign.title}</h1>
        <p className="mt-3 max-w-3xl text-sm leading-8 text-brand-on/80 sm:text-base">{campaign.summary || campaign.description}</p>
      </Container>
    </div>
    <Container className="grid gap-8 py-10 lg:grid-cols-[1.35fr_0.8fr]">
      <div className="space-y-8">
        <section className="rounded-3xl border border-line bg-surface p-6 sm:p-8">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div><p className="text-3xl font-semibold text-brand-ink">{formatPrice(raised, campaign.currency, language)}</p><p className="mt-1 text-sm text-ink-muted">من هدف {formatPrice(goal, campaign.currency, language)} · {percent}%</p></div>
            {campaign.targetUnits ? <p className="text-lg font-semibold text-brand-ink">{campaign.sponsoredUnits || 0} / {campaign.targetUnits} {campaign.unitName || 'كتاب'}</p> : null}
          </div>
          <progress value={Math.min(raised, goal)} max={goal} aria-label="تقدم الحملة" className="mt-4 h-3 w-full overflow-hidden rounded-full" />
          {campaign.targetUnits ? <progress value={Math.min(campaign.sponsoredUnits || 0, campaign.targetUnits)} max={campaign.targetUnits} aria-label="الوحدات الممولة" className="mt-2 h-2 w-full" /> : null}
          <div className="mt-5 grid gap-3 sm:grid-cols-3">
            <div className="rounded-2xl bg-brand-soft p-4"><p className="text-xs font-semibold text-brand-ink">متبرعون</p><p className="mt-1 text-xl font-semibold text-brand-ink">{campaign.donorCount || 0}</p></div>
            <div className="rounded-2xl bg-gold-soft p-4"><p className="text-xs font-semibold text-gold-ink">تكلفة الوحدة</p><p className="mt-1 text-xl font-semibold text-gold-ink">{campaign.costPerUnit ? formatPrice(campaign.costPerUnit, campaign.currency, language) : '—'}</p></div>
            <div className="rounded-2xl bg-surface-soft p-4"><p className="text-xs font-semibold text-ink-muted">التكلفة الإجمالية</p><p className="mt-1 text-xl font-semibold text-ink">{campaign.totalCost ? formatPrice(campaign.totalCost, campaign.currency, language) : '—'}</p></div>
          </div>
          <p className="mt-5 whitespace-pre-wrap leading-8 text-ink-muted">{campaign.description}</p>
          <div className="mt-5 flex flex-wrap gap-3 text-sm">{campaign.linked?.story && <Link to={`/stories/${campaign.linked.story.slug}`} className="rounded-full bg-brand-soft px-4 py-2 font-semibold text-brand-ink">القصة: {campaign.linked.story.title}</Link>}{campaign.linked?.book && <Link to={`/books/${campaign.linked.book.slug}`} className="rounded-full bg-gold-soft px-4 py-2 font-semibold text-gold-ink">الكتاب: {campaign.linked.book.title}</Link>}</div>
        </section>

        {!!campaign.items?.length && <section className="rounded-3xl border border-line bg-surface p-6 sm:p-8"><h2 className="text-2xl font-semibold text-brand-ink">الموارد التي نوزعها</h2><div className="mt-4 space-y-3">{campaign.items.map((item) => <div key={item.id} className="flex flex-wrap justify-between gap-2 rounded-2xl bg-surface-soft p-4 text-sm"><span className="font-semibold">{item.label}</span><span>{item.quantitySponsored} / {item.quantityTarget} · وُزّع {item.quantityDistributed}</span></div>)}</div></section>}

        {!!campaign.places?.length && <section className="rounded-3xl border border-line bg-surface p-6 sm:p-8"><h2 className="text-2xl font-semibold text-brand-ink">مواقع التوزيع</h2><div className="mt-4 space-y-3">{campaign.places.map((place) => <article key={place.id} className="rounded-2xl border border-line p-4"><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold text-brand-ink">{place.name}</h3><span className="rounded-full bg-brand-soft px-3 py-1 text-xs font-semibold text-brand-ink">{place.status === 'distributed' ? 'وُزّع' : place.status === 'shipped' ? 'شُحن' : 'مخطط'}</span></div><p className="mt-1 text-sm text-ink-muted">{[place.city, place.country].filter(Boolean).join('، ')} · {place.plannedQuantity} نسخة</p>{place.reportText && <p className="mt-2 text-sm leading-7 text-ink-muted">{place.reportText}</p>}</article>)}</div></section>}

        {!!campaign.updates?.length && <section className="rounded-3xl border border-line bg-surface p-6 sm:p-8"><h2 className="text-2xl font-semibold text-brand-ink">مستجدات الحملة</h2><div className="mt-4 space-y-5">{campaign.updates.map((update) => <article key={update.id} className="border-s-2 border-line ps-4"><p className="text-xs text-ink-muted">{new Date(update.publishedAt).toLocaleDateString(language)}</p><h3 className="mt-1 font-semibold text-brand-ink">{update.title}</h3><p className="mt-1 whitespace-pre-wrap text-sm leading-7 text-ink-muted">{update.body}</p></article>)}</div></section>}

        {!!campaign.supporters?.length && <section className="rounded-3xl border border-line bg-surface p-6 sm:p-8"><h2 className="text-2xl font-semibold text-brand-ink">شكرًا لداعمينا</h2><div className="mt-4 flex flex-wrap gap-2">{campaign.supporters.map((supporter, index) => <span key={`${supporter.name}-${index}`} className="rounded-full bg-gold-soft px-4 py-2 text-sm font-semibold text-gold-ink">{supporter.name}{supporter.units ? ` · ${supporter.units}` : ''}</span>)}</div></section>}
      </div>

      <form onSubmit={donate} className="h-fit space-y-4 rounded-3xl border border-line bg-surface p-6 lg:sticky lg:top-24">
        <h2 className="text-xl font-semibold text-brand-ink">ساهم في الحملة</h2>
        {native && <NativeDonationNotice language={language} />}
        {checkoutError && <ErrorState message={checkoutError} />}
        {campaign.canDonate === false && <p className="rounded-xl bg-gold-soft p-3 text-sm leading-6 text-gold-ink">هذه الحملة لا تقبل تبرعات جديدة حاليًا.</p>}
        {!!campaign.tiers?.length && <div className="space-y-2">{campaign.tiers.map((tier) => <label key={tier.id} className={`flex cursor-pointer items-center justify-between gap-3 rounded-xl border p-3 text-sm ${tierId === tier.id ? 'border-line bg-brand-soft' : 'border-line'}`}><span><input type="radio" name="tier" disabled={native} checked={tierId === tier.id} onChange={() => { setTierId(tier.id); setAmount(String(tier.amount)); }} className="me-2" />{tier.label}</span><strong>{formatPrice(tier.amount, campaign.currency, language)}</strong></label>)}</div>}
        {campaign.allowCustomAmount !== false && <label className="block text-sm font-semibold text-ink">مبلغ مخصص ({campaign.currency})<input type="number" min={Number(campaign.minAmount || 1)} max={campaign.maxAmount ? Number(campaign.maxAmount) : undefined} step="0.01" disabled={native} value={amount} onChange={(event) => { setAmount(event.target.value); setTierId(null); }} className="mt-2 w-full rounded-xl border border-line px-3 py-2.5" /></label>}
        {!native && <p className="rounded-xl bg-brand-soft p-3 text-sm leading-6 text-brand-ink">الدفع يتم على هذا الموقع: بطاقة بنكية (Stripe) — Visa وMastercard. الدفع الآمن عبر Stripe، بدون مغادرة الصفحة.</p>}
        <label className="flex items-start gap-2 text-sm text-ink"><input type="checkbox" disabled={native} checked={recurring} onChange={(event) => setRecurring(event.target.checked)} className="mt-1" />تبرع شهري متكرر</label>
        <label className="flex items-start gap-2 text-sm text-ink"><input type="checkbox" disabled={native} checked={anonymous} onChange={(event) => setAnonymous(event.target.checked)} className="mt-1" />إخفاء اسمي من قائمة الداعمين</label>
        <label className="block text-sm font-semibold text-ink">رسالة اختيارية<textarea rows={3} maxLength={2000} disabled={native} value={message} onChange={(event) => setMessage(event.target.value)} className="mt-2 w-full rounded-xl border border-line px-3 py-2.5" /></label>
        <button disabled={native || busy || campaign.canDonate === false} aria-label={native ? t(NATIVE_DONATION_MESSAGE, language) : undefined} className="w-full rounded-full bg-brand px-5 py-3.5 font-semibold text-brand-on disabled:opacity-50">{native ? t('غير متاح', language) : busy ? 'جارٍ التحويل…' : 'تبرع عبر Stripe'}</button>
        {!native && <p className="text-center text-xs leading-6 text-ink-muted"><ShieldCheck size={13} className="inline" /> المبلغ يُحسب على الخادم؛ لا يمكن تعديله من المتصفح. الدفع الآمن عبر Stripe.</p>}
      </form>
      {embeddedCheckout ? (
        <Suspense fallback={null}>
          <DonationCheckoutDialog
            checkout={embeddedCheckout}
            language={language}
            donorName={user ? `${user.firstName || ''} ${user.lastName || ''}`.trim() || null : null}
            donorEmail={user?.email || null}
            onClose={() => setEmbeddedCheckout(null)}
            onComplete={() => {
              if (!embeddedCheckout) return;
              navigate(`/checkout/result?session_id=${encodeURIComponent(embeddedCheckout.sessionId)}&donation_id=${embeddedCheckout.donationId}`);
            }}
          />
        </Suspense>
      ) : null}
    </Container>
  </main></SiteLayout>;
}

