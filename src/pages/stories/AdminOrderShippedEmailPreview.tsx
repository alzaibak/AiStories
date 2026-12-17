import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { SITE_LANGUAGES, translateText as t, type SiteLanguage } from '@/lib/localization';

type Language = SiteLanguage;
const languages: Language[] = SITE_LANGUAGES;
const cardClass = 'rounded-2xl border border-slate-200 bg-white p-5';

type OrderShippedPreview = {
  template: { id: number; code: string; isActive: boolean; updatedAt: string };
  language: Language;
  contentLanguage: Language;
  availableLanguages: Language[];
  subject: string;
  testSubject: string;
  html: string;
  text: string;
  fakeOrder: {
    orderId: string;
    orderNumber: string;
    customerName: string;
    customerEmail: string;
    total: string;
    currency: string;
    trackingNumber: string;
    items: string;
    shippingAddress: string;
    paymentLine: string;
    actionUrl: string;
    invoiceNumber: string;
    attachmentFilename: string;
  };
  variables: Array<{ name: string; value: string; used: boolean }>;
  missingVariables: string[];
  attachment: { filename: string; contentType: string };
};

export function OrderShippedEmailPreview({
  language,
  adminEmail,
  refreshKey,
  editingSavedTemplate
}: {
  language: Language;
  adminEmail: string;
  refreshKey: number;
  editingSavedTemplate: boolean;
}) {
  const [previewLanguage, setPreviewLanguage] = useState<Language>(language);
  const [preview, setPreview] = useState<OrderShippedPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'html' | 'text'>('html');
  const [refresh, setRefresh] = useState(0);
  const [testBusy, setTestBusy] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const [testNotice, setTestNotice] = useState<string | null>(null);

  useEffect(() => { setPreviewLanguage(language); }, [language]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    setPreview(null);
    api.get<OrderShippedPreview>(`/admin/system/email-templates/order-shipped/preview?language=${previewLanguage}`)
      .then((result) => { if (active) setPreview(result); })
      .catch((caught) => {
        if (active) {
          setPreview(null);
          setError(caught instanceof Error ? caught.message : t('تعذر تحميل معاينة قالب البريد.', language));
        }
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [language, previewLanguage, refresh, refreshKey]);

  async function sendTest() {
    if (!preview) return;
    setTestBusy(true);
    setTestError(null);
    setTestNotice(null);
    try {
      const result = await api.post<{ email: string; fakeOrderId?: string; attachmentCount?: number }>(
        `/admin/system/email-templates/${preview.template.id}/test`,
        { language: previewLanguage }
      );
      setTestNotice(`${t('تم إرسال رسالة اختبار بطلب وهمي', language)}: ${result.email} (${result.fakeOrderId || preview.fakeOrder.orderId})`);
    } catch (caught) {
      setTestError(caught instanceof Error ? caught.message : t('تعذر إرسال الاختبار.', language));
    } finally {
      setTestBusy(false);
    }
  }

  const orderedVariables = preview
    ? [...preview.variables].sort((a, b) => Number(b.used) - Number(a.used) || a.name.localeCompare(b.name))
    : [];
  const unavailableLanguage = Boolean(preview && preview.contentLanguage !== previewLanguage);
  const missingVariables = Boolean(preview && preview.missingVariables.length > 0);
  const testDisabled = testBusy || loading || missingVariables || editingSavedTemplate;

  return <section className={`${cardClass} space-y-4 border-emerald-200`} aria-labelledby="order-shipped-preview-title">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <p className="text-xs font-bold text-emerald-700">{t('معاينة قبل الإرسال', language)}</p>
        <h2 id="order-shipped-preview-title" className="mt-1 text-xl font-black">{t('معاينة قالب البريد order_shipped', language)}</h2>
        <p className="mt-1 max-w-3xl text-sm text-slate-500">{t('يُرسل الاختبار إلى بريدك فقط، ولا ينشئ طلبًا حقيقيًا.', language)}</p>
      </div>
      <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t('لغة المعاينة', language)}>
        {languages.map((value) => <button key={value} type="button" aria-pressed={previewLanguage === value} disabled={loading || Boolean(preview && !preview.availableLanguages.includes(value) && value !== previewLanguage)} onClick={() => { setPreviewLanguage(value); setTestNotice(null); setTestError(null); }} className={`rounded-full px-3 py-1.5 text-xs font-bold ${previewLanguage === value ? 'bg-emerald-900 text-white' : 'border border-slate-200 text-slate-700 disabled:opacity-40'}`}>{value.toUpperCase()}</button>)}
        <button type="button" disabled={loading} onClick={() => setRefresh((value) => value + 1)} className="rounded-full border border-slate-200 px-3 py-1.5 text-xs font-bold text-slate-700 disabled:opacity-40">{t('تحديث المعاينة', language)}</button>
      </div>
    </div>
    {loading && <div className="h-64 animate-pulse rounded-xl bg-slate-100" aria-label={t('جارٍ التحميل…', language)} />}
    {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-red-50 p-4 text-sm text-red-800"><span>{error}</span><button type="button" onClick={() => setRefresh((value) => value + 1)} className="rounded-full border border-red-200 px-3 py-1.5 text-xs font-bold">{t('إعادة المحاولة', language)}</button></div>}
    {preview && <>
      {editingSavedTemplate && <p role="status" className="rounded-xl bg-amber-50 p-3 text-sm font-semibold text-amber-900">{t('أنت تعدّل هذا القالب: احفظ التغييرات قبل تحديث المعاينة أو إرسال الاختبار.', language)}</p>}
      {!preview.template.isActive && <p className="rounded-xl bg-amber-50 p-3 text-sm font-semibold text-amber-900">{t('القالب غير نشط: لن يُرسل تلقائيًا للعملاء.', language)}</p>}
      {unavailableLanguage && <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">{t('اللغة المطلوبة غير متوفرة؛ يُعرض النص بالعربية.', language)}</p>}
      {missingVariables
        ? <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm font-semibold text-red-800">{t('متغيرات ناقصة', language)}: <span dir="ltr">{preview.missingVariables.map((name) => `{{${name}}}`).join(', ')}</span></p>
        : <p className="rounded-xl bg-emerald-50 p-3 text-xs font-semibold text-emerald-900">{t('كل المتغيرات المستخدمة في القالب لها قيمة.', language)}</p>}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <div className="space-y-3">
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <p className="text-xs font-bold text-slate-500">{t('موضوع الرسالة', language)}</p>
            <p className="mt-1 font-bold" dir="auto">{preview.subject}</p>
            <p className="mt-1 text-xs text-slate-500">{t('موضوع الاختبار', language)}: <span dir="auto">{preview.testSubject}</span></p>
          </div>
          <div className="flex gap-2" role="group" aria-label={t('معاينة', language)}>
            <button type="button" aria-pressed={viewMode === 'html'} onClick={() => setViewMode('html')} className={`rounded-full px-4 py-2 text-sm font-bold ${viewMode === 'html' ? 'bg-emerald-900 text-white' : 'border border-slate-200 text-slate-700'}`}>{t('نسخة HTML', language)}</button>
            <button type="button" aria-pressed={viewMode === 'text'} onClick={() => setViewMode('text')} className={`rounded-full px-4 py-2 text-sm font-bold ${viewMode === 'text' ? 'bg-emerald-900 text-white' : 'border border-slate-200 text-slate-700'}`}>{t('نسخة نصية', language)}</button>
          </div>
          {viewMode === 'html'
            ? <iframe title={`${t('معاينة قالب البريد order_shipped', language)} — ${previewLanguage.toUpperCase()}`} srcDoc={preview.html} sandbox="" className="h-[640px] w-full rounded-xl border border-slate-200 bg-white" />
            : <pre className="h-[640px] overflow-auto whitespace-pre-wrap rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm leading-6" dir="auto">{preview.text}</pre>}
        </div>
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 p-4">
            <h3 className="font-bold">{t('بيانات الطلب التجريبي', language)}</h3>
            <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-sm">
              <dt className="text-slate-500">{t('الطلب التجريبي', language)}</dt><dd className="font-semibold" dir="ltr">{preview.fakeOrder.orderId} · {preview.fakeOrder.orderNumber}</dd>
              <dt className="text-slate-500">{t('العميل', language)}</dt><dd><span className="font-semibold">{preview.fakeOrder.customerName}</span><span className="block text-xs text-slate-500" dir="ltr">{preview.fakeOrder.customerEmail}</span></dd>
              <dt className="text-slate-500">{t('رقم التتبع', language)}</dt><dd className="font-semibold" dir="ltr">{preview.fakeOrder.trackingNumber}</dd>
              <dt className="text-slate-500">{t('الإجمالي', language)}</dt><dd className="font-semibold" dir="ltr">{preview.fakeOrder.total}</dd>
              <dt className="text-slate-500">{t('الفاتورة التجريبية', language)}</dt><dd className="break-all font-semibold" dir="ltr">{preview.fakeOrder.invoiceNumber} · {preview.attachment.filename}</dd>
            </dl>
          </div>
          <div className="rounded-xl border border-slate-200 p-4">
            <h3 className="font-bold">{t('متغيرات القالب', language)}</h3>
            <p className="mt-1 text-xs text-slate-500">{t('مستخدم في القالب', language)} / {t('غير مستخدم', language)}</p>
            <div className="mt-3 max-h-80 overflow-auto">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-white"><tr className="border-b text-slate-500"><th className="p-2 text-start">{t('المتغيرات المدعومة', language)}</th><th className="p-2 text-start">{t('القيمة', language)}</th><th className="p-2 text-start">{t('الحالة', language)}</th></tr></thead>
                <tbody>{orderedVariables.map((variable) => <tr key={variable.name} className="border-b align-top last:border-0">
                  <td className="whitespace-nowrap p-2 font-mono text-slate-700" dir="ltr">{`{{${variable.name}}}`}</td>
                  <td className="whitespace-pre-wrap break-words p-2" dir="auto">{variable.value}</td>
                  <td className="p-2"><span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-bold ${variable.used ? 'bg-emerald-50 text-emerald-900' : 'bg-slate-100 text-slate-600'}`}>{t(variable.used ? 'مستخدم في القالب' : 'غير مستخدم', language)}</span></td>
                </tr>)}</tbody>
              </table>
            </div>
          </div>
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
            <p className="text-sm font-bold text-emerald-900">{t('إرسال اختبار بطلب وهمي', language)}</p>
            <p className="mt-1 text-xs leading-6 text-emerald-900">{t('سيُرسل الاختبار إلى', language)} <span dir="ltr" className="font-semibold">{adminEmail}</span></p>
            <p className="mt-1 text-xs leading-6 text-emerald-900">{t('مرفق تجريبي', language)}: <span dir="ltr">{preview.attachment.filename}</span></p>
            <button type="button" disabled={testDisabled} onClick={() => void sendTest()} className="mt-3 rounded-full bg-emerald-900 px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50">{testBusy ? t('جارٍ الإرسال…', language) : t('إرسال اختبار بطلب وهمي', language)}</button>
            {missingVariables && <p className="mt-2 text-xs font-semibold text-red-800">{t('أصلح المتغيرات الناقصة قبل إرسال الاختبار.', language)}</p>}
            {testError && <p role="alert" className="mt-2 rounded-lg bg-red-50 p-2 text-xs font-semibold text-red-800">{testError}</p>}
            {testNotice && <p role="status" className="mt-2 rounded-lg bg-white p-2 text-xs font-semibold text-emerald-900">{testNotice}</p>}
          </div>
        </div>
      </div>
    </>}
  </section>;
}
