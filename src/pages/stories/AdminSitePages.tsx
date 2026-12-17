import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ShieldCheck, QrCode, Mail, Settings, Loader2, Trash2, RefreshCw } from 'lucide-react';
import { useStoryAuth } from '@/contexts/StoryAuthContext';
import { api } from '@/lib/api';
import { isSiteLanguage, translateText, type SiteLanguage } from '@/lib/localization';
import { setCachedSiteSettings } from '@/lib/siteSettings';

function useAdminLanguage() {
  const { locale = 'ar' } = useParams();
  const language: SiteLanguage = isSiteLanguage(locale) ? locale : 'ar';
  useEffect(() => {
    document.documentElement.lang = language;
    document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr';
  }, [language]);
  const t = useCallback((text: string) => translateText(text, language), [language]);
  return { language, t };
}

function formatDuration(totalSeconds: number) {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const minutes = String(Math.floor(safe / 60)).padStart(2, '0');
  const seconds = String(safe % 60).padStart(2, '0');
  return `${minutes}:${seconds}`;
}

function AdminShell({ title, children }: { title: string; children: React.ReactNode }) {
  const { language } = useAdminLanguage();
  const { user } = useStoryAuth();
  const t = useCallback((text: string) => translateText(text, language), [language]);
  if (!user || !['ADMIN', 'SUPER_ADMIN', 'EDITOR', 'REVIEWER'].includes(user.role)) {
    return <p role="alert" className="rounded-xl bg-amber-50 p-5 text-amber-900">{t('غير مصرح لك بهذه الصفحة.')}</p>;
  }
  return <section className="mx-auto max-w-5xl space-y-5">
    <h1 className="text-3xl font-black">{t(title)}</h1>
    {children}
  </section>;
}

type TwoFactorStatus = {
  enabled: boolean;
  verified: boolean;
  verifiedUntil: string | null;
  remainingSeconds: number | null;
};

export function AdminTwoFactorPage() {
  const { language, t } = useAdminLanguage();
  const [status, setStatus] = useState<TwoFactorStatus | null>(null);
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string; qrCodeDataUrl: string } | null>(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [showDisable, setShowDisable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [clock, setClock] = useState(Date.now());

  const loadStatus = useCallback(async () => {
    try {
      const result = await Promise.resolve(api.get<TwoFactorStatus>('/admin/2fa/status'));
      if (result && typeof result === 'object') setStatus(result);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('تعذر تحميل حالة التحقق.'));
    }
  }, [t]);

  useEffect(() => { void loadStatus(); }, [loadStatus]);
  useEffect(() => {
    if (!status?.enabled || !status.verified) return;
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [status?.enabled, status?.verified]);

  const remaining = status?.enabled && status.verified && status.verifiedUntil
    ? Math.max(0, Math.ceil((new Date(status.verifiedUntil).getTime() - clock) / 1000))
    : 0;

  async function startSetup() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await Promise.resolve(api.post<{ secret: string; otpauthUrl: string; qrCodeDataUrl: string }>('/admin/2fa/setup', {}));
      setSetup(result);
      setCode('');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('تعذر بدء إعداد رمز التحقق.'));
    } finally {
      setBusy(false);
    }
  }

  async function confirmEnable(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await Promise.resolve(api.post<TwoFactorStatus>('/admin/2fa/enable', { code }));
      setStatus(result);
      setSetup(null);
      setCode('');
      setClock(Date.now());
      window.dispatchEvent(new CustomEvent('admin-2fa-status', { detail: result }));
      setNotice(t('تم تفعيل رمز التحقق. أصبح الدخول محميًا لمدة ساعة.'));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('تعذر تفعيل رمز التحقق.'));
    } finally {
      setBusy(false);
    }
  }

  async function disable(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await Promise.resolve(api.post('/admin/2fa/disable', { password, code }));
      const disabledStatus: TwoFactorStatus = { enabled: false, verified: true, verifiedUntil: null, remainingSeconds: null };
      setStatus(disabledStatus);
      setPassword('');
      setCode('');
      setShowDisable(false);
      window.dispatchEvent(new CustomEvent('admin-2fa-status', { detail: disabledStatus }));
      setNotice(t('تم تعطيل رمز التحقق.'));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('تعذر تعطيل رمز التحقق.'));
    } finally {
      setBusy(false);
    }
  }

  const fieldClass = 'mt-1.5 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm';

  return <AdminShell title="التحقق بخطوتين">
    {error && <p role="alert" className="rounded-xl bg-red-50 p-4 text-sm text-red-800">{error}</p>}
    {notice && <p role="status" className="rounded-xl bg-emerald-50 p-4 text-sm text-emerald-900">{notice}</p>}

    {!status && <p className="flex items-center gap-2 text-sm text-slate-500"><Loader2 size={15} className="animate-spin" /> {t('جارٍ التحميل…')}</p>}

    {status?.enabled && (
      <div className="rounded-2xl border border-emerald-200 bg-white p-5">
        <h2 className="flex items-center gap-2 text-lg font-bold text-emerald-900">
          <ShieldCheck size={20} aria-hidden="true" /> {t('رمز التحقق مفعّل')}
        </h2>
        {status.verified && remaining > 0 ? (
          <p className="mt-2 text-sm text-slate-700" aria-live="polite">
            {t('التحقق نشط. المدة المتبقية:')} <span dir="ltr" className="font-mono font-bold text-emerald-900">{formatDuration(remaining)}</span>
          </p>
        ) : (
          <p className="mt-2 text-sm font-semibold text-amber-800">{t('التحقق مطلوب. أدخل رمز التطبيق للمتابعة.')}</p>
        )}
        <p className="mt-2 text-xs text-slate-500">{t('يُطلب رمز جديد كل ساعة.')}</p>
        {!showDisable ? (
          <button type="button" onClick={() => setShowDisable(true)} className="mt-4 rounded-xl border border-slate-300 px-4 py-2 text-sm font-bold">
            {t('تعطيل رمز التحقق')}
          </button>
        ) : (
          <form onSubmit={disable} className="mt-4 space-y-3 border-t border-slate-100 pt-4">
            <label className="block text-sm font-semibold">{t('كلمة المرور الحالية')}
              <input type="password" required autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} className={fieldClass} />
            </label>
            <label className="block text-sm font-semibold">{t('رمز التطبيق (6 أرقام)')}
              <input required inputMode="numeric" pattern="[0-9]{6}" maxLength={6} dir="ltr" value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))} className={fieldClass} />
            </label>
            <div className="flex gap-2">
              <button disabled={busy} className="rounded-xl bg-red-700 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50">{t('تعطيل')}</button>
              <button type="button" onClick={() => setShowDisable(false)} className="rounded-xl border border-slate-300 px-4 py-2.5 text-sm font-bold">{t('إلغاء')}</button>
            </div>
          </form>
        )}
      </div>
    )}

    {status && !status.enabled && (
      <div className="rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="flex items-center gap-2 text-lg font-bold"><QrCode size={20} aria-hidden="true" /> {t('إعداد رمز التحقق')}</h2>
        <p className="mt-2 text-sm leading-6 text-slate-600">{t('استخدم تطبيق مصادقة (Google Authenticator أو غيرُه) لمسح رمز QR ثم أدخل الرمز المكوّن من 6 أرقام.')}</p>
        {!setup ? (
          <button type="button" disabled={busy} onClick={() => void startSetup()} className="mt-4 rounded-full bg-emerald-900 px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50">
            {busy ? t('جارٍ التحضير…') : t('تفعيل رمز التحقق')}
          </button>
        ) : (
          <form onSubmit={confirmEnable} className="mt-4 space-y-4">
            <div className="flex flex-col items-center gap-3 rounded-xl bg-slate-50 p-4 sm:flex-row sm:items-start">
              <img src={setup.qrCodeDataUrl} alt={t('رمز QR لإعداد تطبيق المصادقة')} width={220} height={220} className="h-[220px] w-[220px] rounded-lg bg-white p-1" />
              <div className="min-w-0 space-y-2 text-sm">
                <p className="font-semibold">{t('أو أدخل المفتاح يدويًا:')}</p>
                <code dir="ltr" className="block break-all rounded bg-white p-2 text-xs">{setup.secret}</code>
                <a href={setup.otpauthUrl} className="inline-block break-all text-xs font-semibold text-emerald-800 underline">{t('فتح الرابط في التطبيق')}</a>
              </div>
            </div>
            <label className="block text-sm font-semibold">{t('رمز التطبيق (6 أرقام)')}
              <input required inputMode="numeric" pattern="[0-9]{6}" maxLength={6} dir="ltr" value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))} className={`${fieldClass} text-center tracking-[0.4em]`} />
            </label>
            <div className="flex flex-wrap gap-2">
              <button disabled={busy || code.length !== 6} className="rounded-full bg-emerald-900 px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50">{t('تأكيد وتفعيل')}</button>
              <button type="button" onClick={() => { setSetup(null); setCode(''); }} className="rounded-full border border-slate-300 px-5 py-2.5 text-sm font-bold">{t('إلغاء')}</button>
            </div>
          </form>
        )}
      </div>
    )}
    <p className="text-xs text-slate-500">{language === 'fr' ? 'Le code reste valable une heure, puis il est redemandé.' : language === 'en' ? 'The code stays valid for one hour, then it is requested again.' : 'يبقى الرمز صالحًا لمدة ساعة ثم يُطلب مرة أخرى.'}</p>
  </AdminShell>;
}

type SiteSettingsForm = {
  siteName: Record<SiteLanguage, string>;
  contactEmail: string;
  legal: Record<string, string>;
};

const LEGAL_FIELDS: Array<{ key: string; label: string }> = [
  { key: 'publisherName', label: 'اسم الناشر أو الشركة' },
  { key: 'legalForm', label: 'الشكل القانوني' },
  { key: 'capital', label: 'رأس المال' },
  { key: 'address', label: 'العنوان الكامل' },
  { key: 'siret', label: 'رقم السجل التجاري' },
  { key: 'phone', label: 'الهاتف' },
  { key: 'publicationManager', label: 'المسؤول عن النشر' },
  { key: 'hostName', label: 'اسم المستضيف' },
  { key: 'hostAddress', label: 'عنوان المستضيف' },
  { key: 'hostPhone', label: 'هاتف المستضيف' },
  { key: 'mediator', label: 'الوسيط / حل النزاعات' }
];

export function AdminSiteSettingsPage() {
  const { t } = useAdminLanguage();
  const { user } = useStoryAuth();
  const [form, setForm] = useState<SiteSettingsForm>({
    siteName: { ar: 'حكايات إسلامية', en: 'Islamic Stories', fr: 'Histoires Islamiques' },
    contactEmail: '',
    legal: Object.fromEntries(LEGAL_FIELDS.map(({ key }) => [key, '']))
  });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    Promise.resolve(api.get<SiteSettingsForm & { legalDocuments?: Record<string, unknown> }>('/admin/system/site-settings'))
      .then((result) => {
        if (!active || !result || typeof result !== 'object') return;
        setForm({
          siteName: { ...form.siteName, ...(result.siteName || {}) },
          contactEmail: result.contactEmail || '',
          legal: { ...Object.fromEntries(LEGAL_FIELDS.map(({ key }) => [key, ''])), ...(result.legal || {}) }
        });
      })
      .catch((caught) => { if (active) setError(caught instanceof Error ? caught.message : t('تعذر تحميل الإعدادات.')); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const saved = await Promise.resolve(api.put<SiteSettingsForm>('/admin/system/site-settings', {
        siteName: form.siteName,
        contactEmail: form.contactEmail,
        legal: form.legal
      }));
      if (saved && typeof saved === 'object') {
        setCachedSiteSettings({ siteName: saved.siteName, contactEmail: saved.contactEmail, legal: saved.legal });
      }
      setNotice(t('تم حفظ إعدادات الموقع في الملف المحلي.'));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('تعذر حفظ الإعدادات.'));
    } finally {
      setBusy(false);
    }
  }

  if (!user || !['ADMIN', 'SUPER_ADMIN'].includes(user.role)) {
    return <p role="alert" className="rounded-xl bg-amber-50 p-5 text-amber-900">{t('غير مصرح لك بهذه الصفحة.')}</p>;
  }
  const fieldClass = 'mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm';

  return <AdminShell title="إعدادات الموقع">
    {error && <p role="alert" className="rounded-xl bg-red-50 p-4 text-sm text-red-800">{error}</p>}
    {notice && <p role="status" className="rounded-xl bg-emerald-50 p-4 text-sm text-emerald-900">{notice}</p>}
    {loading ? <p className="text-sm text-slate-500">{t('جارٍ التحميل…')}</p> : (
      <form onSubmit={save} className="space-y-5 rounded-2xl border border-slate-200 bg-white p-5">
        <div className="space-y-3">
          <h2 className="flex items-center gap-2 text-lg font-bold"><Settings size={18} aria-hidden="true" /> {t('اسم الموقع / المتجر')}</h2>
          <p className="text-xs text-slate-500">{t('يُخزَّن محليًا في ملف JSON على الخادم، وليس في قاعدة البيانات.')}</p>
          <div className="grid gap-3 sm:grid-cols-3">
            {(['ar', 'en', 'fr'] as const).map((code) => (
              <label key={code} className="block text-sm font-semibold">{code.toUpperCase()}
                <input required maxLength={120} dir={code === 'ar' ? 'rtl' : 'ltr'} value={form.siteName[code]} onChange={(event) => setForm({ ...form, siteName: { ...form.siteName, [code]: event.target.value } })} className={fieldClass} />
              </label>
            ))}
          </div>
          <label className="block max-w-md text-sm font-semibold">{t('البريد الإلكتروني للتواصل')}
            <input type="email" maxLength={255} dir="ltr" value={form.contactEmail} onChange={(event) => setForm({ ...form, contactEmail: event.target.value })} className={fieldClass} />
          </label>
        </div>
        <div className="space-y-3 border-t border-slate-100 pt-4">
          <h2 className="text-lg font-bold">{t('المعلومات القانونية')}</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            {LEGAL_FIELDS.map(({ key, label }) => (
              <label key={key} className="block text-sm font-semibold">{t(label)}
                <input maxLength={300} value={form.legal[key] || ''} onChange={(event) => setForm({ ...form, legal: { ...form.legal, [key]: event.target.value } })} className={fieldClass} />
              </label>
            ))}
          </div>
          <Link to="/admin/system/policy" className="inline-block text-sm font-bold text-emerald-800 underline">{t('تعديل نصوص الصفحات القانونية')}</Link>
        </div>
        <button disabled={busy} className="rounded-full bg-emerald-900 px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50">{busy ? t('جارٍ الحفظ…') : t('حفظ الإعدادات')}</button>
      </form>
    )}
  </AdminShell>;
}

type ContactMessage = {
  id: number;
  name: string;
  email: string;
  subject: string;
  message: string;
  language: string;
  status: 'new' | 'read' | 'replied' | 'archived';
  createdAt: string;
};

type Subscriber = {
  id: number;
  email: string;
  language: string;
  status: 'pending' | 'confirmed' | 'unsubscribed';
  createdAt: string;
};

export function AdminContactMessagesPage() {
  const { language, t } = useAdminLanguage();
  const { user } = useStoryAuth();
  const [tab, setTab] = useState<'messages' | 'newsletter'>('messages');
  const [statusFilter, setStatusFilter] = useState('');
  const [items, setItems] = useState<ContactMessage[]>([]);
  const [selected, setSelected] = useState<ContactMessage | null>(null);
  const [total, setTotal] = useState(0);
  const [newCount, setNewCount] = useState(0);
  const [subscribers, setSubscribers] = useState<Subscriber[]>([]);
  const [subscriberCounts, setSubscriberCounts] = useState({ confirmed: 0, pending: 0, unsubscribed: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  const loadMessages = useCallback(async () => {
    setLoading(true);
    try {
      const query = new URLSearchParams({ page: '1', limit: '50' });
      if (statusFilter) query.set('status', statusFilter);
      const result = await Promise.resolve(api.get<{ items: ContactMessage[]; total: number; newCount: number }>(`/admin/contact-messages?${query.toString()}`));
      if (result && typeof result === 'object') {
        setItems(result.items || []);
        setTotal(result.total || 0);
        setNewCount(result.newCount || 0);
      }
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('تعذر تحميل الرسائل.'));
    } finally {
      setLoading(false);
    }
  }, [statusFilter, t]);

  const loadSubscribers = useCallback(async () => {
    setLoading(true);
    try {
      const result = await Promise.resolve(api.get<{ items: Subscriber[]; counts: { confirmed: number; pending: number; unsubscribed: number } }>('/admin/newsletter/subscribers'));
      if (result && typeof result === 'object') {
        setSubscribers(result.items || []);
        setSubscriberCounts(result.counts || { confirmed: 0, pending: 0, unsubscribed: 0 });
      }
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('تعذر تحميل المشتركين.'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (tab === 'messages') void loadMessages();
    else void loadSubscribers();
  }, [tab, loadMessages, loadSubscribers]);

  async function updateStatus(message: ContactMessage, status: ContactMessage['status']) {
    setBusyId(message.id);
    setError(null);
    try {
      const updated = await Promise.resolve(api.patch<ContactMessage>(`/admin/contact-messages/${message.id}`, { status }));
      setItems((current) => current.map((item) => item.id === message.id ? (updated || { ...item, status }) : item));
      setSelected((current) => current && current.id === message.id ? { ...current, status } : current);
      if (status !== 'new') setNewCount((count) => Math.max(0, count - 1));
      setNotice(t('تم تحديث حالة الرسالة.'));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('تعذر تحديث الرسالة.'));
    } finally {
      setBusyId(null);
    }
  }

  async function removeMessage(message: ContactMessage) {
    if (!window.confirm(t('حذف هذه الرسالة نهائيًا؟'))) return;
    setBusyId(message.id);
    setError(null);
    try {
      await api.delete(`/admin/contact-messages/${message.id}`);
      setItems((current) => current.filter((item) => item.id !== message.id));
      setTotal((count) => Math.max(0, count - 1));
      if (selected?.id === message.id) setSelected(null);
      setNotice(t('تم حذف الرسالة.'));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('تعذر حذف الرسالة.'));
    } finally {
      setBusyId(null);
    }
  }

  if (!user || !['ADMIN', 'SUPER_ADMIN'].includes(user.role)) {
    return <p role="alert" className="rounded-xl bg-amber-50 p-5 text-amber-900">{t('غير مصرح لك بهذه الصفحة.')}</p>;
  }
  const statusLabels: Record<ContactMessage['status'], string> = {
    new: t('جديدة'), read: t('مقروءة'), replied: t('تم الرد'), archived: t('مؤرشفة')
  };

  return <AdminShell title="رسائل الاتصال">
    <div className="flex flex-wrap items-center gap-2 border-b border-slate-200">
      <button type="button" onClick={() => setTab('messages')} className={`inline-flex items-center gap-2 border-b-2 px-3 py-2 text-sm font-bold ${tab === 'messages' ? 'border-emerald-800 text-emerald-900' : 'border-transparent text-slate-500'}`}>
        <Mail size={16} aria-hidden="true" /> {t('الرسائل')} {newCount > 0 && <span className="rounded-full bg-red-600 px-2 py-0.5 text-xs text-white">{newCount}</span>}
      </button>
      <button type="button" onClick={() => setTab('newsletter')} className={`inline-flex items-center gap-2 border-b-2 px-3 py-2 text-sm font-bold ${tab === 'newsletter' ? 'border-emerald-800 text-emerald-900' : 'border-transparent text-slate-500'}`}>
        {t('النشرة البريدية')} <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-emerald-900">{subscriberCounts.confirmed}</span>
      </button>
    </div>
    {error && <p role="alert" className="rounded-xl bg-red-50 p-4 text-sm text-red-800">{error}</p>}
    {notice && <p role="status" className="rounded-xl bg-emerald-50 p-4 text-sm text-emerald-900">{notice}</p>}

    {tab === 'messages' && (
      <>
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-sm font-semibold">{t('الحالة')}
            <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} className="ms-2 rounded-lg border border-slate-300 px-2 py-1.5 text-sm">
              <option value="">{t('الكل')}</option>
              <option value="new">{t('جديدة')}</option>
              <option value="read">{t('مقروءة')}</option>
              <option value="replied">{t('تم الرد')}</option>
              <option value="archived">{t('مؤرشفة')}</option>
            </select>
          </label>
          <button type="button" onClick={() => void loadMessages()} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-semibold"><RefreshCw size={14} aria-hidden="true" /> {t('تحديث')}</button>
          <span className="text-xs text-slate-500">{total} · {t('الإجمالي')}</span>
        </div>
        {loading && <p className="text-sm text-slate-500">{t('جارٍ التحميل…')}</p>}
        {!loading && !items.length && <p className="rounded-xl bg-slate-50 p-5 text-sm text-slate-600">{t('لا توجد رسائل بعد.')}</p>}
        {!loading && items.length > 0 && (
          <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="bg-slate-50 text-start">
                <tr>
                  <th className="p-3 text-start">{t('المرسل')}</th>
                  <th className="p-3 text-start">{t('الموضوع')}</th>
                  <th className="p-3 text-start">{t('التاريخ')}</th>
                  <th className="p-3 text-start">{t('الحالة')}</th>
                  <th className="p-3 text-start">{t('الإجراءات')}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((message) => (
                  <tr key={message.id} className="border-t border-slate-100 align-top">
                    <td className="p-3"><p className="font-bold">{message.name}</p><p dir="ltr" className="text-xs text-slate-500">{message.email}</p></td>
                    <td className="p-3">
                      <button type="button" onClick={() => { setSelected(message); if (message.status === 'new') void updateStatus(message, 'read'); }} className="text-start font-semibold text-emerald-800 underline">{message.subject}</button>
                    </td>
                    <td className="whitespace-nowrap p-3 text-xs text-slate-500">{new Date(message.createdAt).toLocaleString(language)}</td>
                    <td className="p-3"><span className={`rounded-full px-2 py-1 text-xs font-bold ${message.status === 'new' ? 'bg-red-100 text-red-800' : 'bg-slate-100 text-slate-700'}`}>{statusLabels[message.status]}</span></td>
                    <td className="p-3">
                      <select aria-label={t('الحالة')} value={message.status} disabled={busyId === message.id} onChange={(event) => void updateStatus(message, event.target.value as ContactMessage['status'])} className="rounded-lg border border-slate-300 px-2 py-1 text-xs">
                        <option value="new">{t('جديدة')}</option>
                        <option value="read">{t('مقروءة')}</option>
                        <option value="replied">{t('تم الرد')}</option>
                        <option value="archived">{t('مؤرشفة')}</option>
                      </select>
                      <button type="button" disabled={busyId === message.id} onClick={() => void removeMessage(message)} className="ms-2 inline-flex items-center gap-1 text-xs font-bold text-red-700 underline disabled:opacity-40"><Trash2 size={13} aria-hidden="true" /> {t('حذف')}</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {selected && (
          <section className="rounded-2xl border border-slate-200 bg-white p-5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="text-lg font-bold">{selected.subject}</h2>
                <p className="mt-1 text-xs text-slate-500">{selected.name} · <span dir="ltr">{selected.email}</span> · {new Date(selected.createdAt).toLocaleString(language)}</p>
              </div>
              <button type="button" onClick={() => setSelected(null)} className="text-xs font-bold text-slate-500 underline">{t('إغلاق')}</button>
            </div>
            <p className="mt-4 whitespace-pre-wrap rounded-xl bg-slate-50 p-4 text-sm leading-7">{selected.message}</p>
            <a href={`mailto:${selected.email}?subject=${encodeURIComponent(`Re: ${selected.subject}`)}`} className="mt-4 inline-block rounded-full bg-emerald-900 px-4 py-2 text-sm font-bold text-white">{t('الرد بالبريد')}</a>
          </section>
        )}
      </>
    )}

    {tab === 'newsletter' && (
      <>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-xs font-bold text-slate-500">{t('مؤكد')}</p><p className="text-2xl font-black">{subscriberCounts.confirmed}</p></div>
          <div className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-xs font-bold text-slate-500">{t('بانتظار التأكيد')}</p><p className="text-2xl font-black">{subscriberCounts.pending}</p></div>
          <div className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-xs font-bold text-slate-500">{t('ملغى')}</p><p className="text-2xl font-black">{subscriberCounts.unsubscribed}</p></div>
        </div>
        {loading && <p className="text-sm text-slate-500">{t('جارٍ التحميل…')}</p>}
        {!loading && !subscribers.length && <p className="rounded-xl bg-slate-50 p-5 text-sm text-slate-600">{t('لا يوجد مشتركون بعد.')}</p>}
        {!loading && subscribers.length > 0 && (
          <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
            <table className="w-full min-w-[560px] text-sm">
              <thead className="bg-slate-50"><tr><th className="p-3 text-start">{t('البريد الإلكتروني')}</th><th className="p-3 text-start">{t('اللغة')}</th><th className="p-3 text-start">{t('الحالة')}</th><th className="p-3 text-start">{t('التاريخ')}</th></tr></thead>
              <tbody>
                {subscribers.map((subscriber) => (
                  <tr key={subscriber.id} className="border-t border-slate-100">
                    <td dir="ltr" className="p-3">{subscriber.email}</td>
                    <td className="p-3 uppercase">{subscriber.language}</td>
                    <td className="p-3">{subscriber.status}</td>
                    <td className="whitespace-nowrap p-3 text-xs text-slate-500">{new Date(subscriber.createdAt).toLocaleString(language)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </>
    )}
  </AdminShell>;
}
