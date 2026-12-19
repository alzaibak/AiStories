import { useEffect, useState, type FormEvent } from 'react';
import {
  ArrowUpRight,
  Award,
  BookOpen,
  CalendarDays,
  CircleHelp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleDollarSign,
  ClipboardList,
  FileText,
  Gift,
  Heart,
  Home,
  Image,
  KeyRound,
  Library,
  Mail,
  MessageSquare,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  RotateCcw,
  ScrollText,
  Search,
  ShieldCheck,
  ShoppingBag,
  Tag,
  Users,
  Video
} from 'lucide-react';
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useStoryAuth } from '@/contexts/StoryAuthContext';
import { api } from '@/lib/api';
import { isSiteLanguage, translateText, type SiteLanguage } from '@/lib/localization';
import { FormErrorSummary, type FormFieldError } from '@/lib/adminFormErrors';
import { useSiteSettings } from '@/lib/siteSettings';

type AdminLanguage = SiteLanguage;

const navigation: Array<{
  title: string;
  links: Array<{
    label: string;
    to: string;
    icon: typeof Home;
  }>;
}> = [
  {
    title: 'لوحة الإدارة',
    links: [
      { label: 'نظرة عامة', to: '', icon: Home },
      { label: 'التحقق بخطوتين', to: 'system/2fa', icon: KeyRound }
    ]
  },
  {
    title: 'المحتوى',
    links: [
      { label: 'المجموعات', to: 'content/collections', icon: Library },
      { label: 'القصص', to: 'content/stories', icon: BookOpen },
      { label: 'الاختبارات', to: 'content/quizzes', icon: CircleHelp },
      { label: 'الفيديوهات', to: 'content/videos', icon: Video },
      { label: 'مكتبة الوسائط', to: 'content/media', icon: Image },
      { label: 'اقتراحات القصص', to: 'content/requests', icon: MessageSquare },
      { label: 'قائمة المراجعة', to: 'content/review-queue', icon: ShieldCheck }
    ]
  },
  {
    title: 'التجارة',
    links: [
      { label: 'الكتب والكتب الإلكترونية', to: 'shop/books', icon: ShoppingBag },
      { label: 'صناديق الغموض', to: 'shop/mystery-boxes', icon: Gift },
      { label: 'المرتجعات والاستردادات', to: 'shop/returns', icon: RotateCcw },
      { label: 'الطلبات', to: 'orders', icon: ClipboardList },
      { label: 'المستندات', to: 'documents', icon: FileText }
    ]
  },
  {
    title: 'المجتمع',
    links: [
      { label: 'المسابقات والفعاليات', to: 'community/events', icon: CalendarDays },
      { label: 'الفرق', to: 'community/teams', icon: Users },
      { label: 'الشارات والشهادات', to: 'community/badges', icon: Award },
      { label: 'مراجعة التقييمات', to: 'community/reviews', icon: MessageSquare }
    ]
  },
  {
    title: 'المال',
    links: [
      { label: 'الاشتراكات', to: 'subscriptions', icon: CircleDollarSign },
      { label: 'استردادات AI stories', to: 'refunds', icon: RotateCcw },
      { label: 'التبرعات والحملات', to: 'money/donations', icon: Heart },
      { label: 'رموز الخصم والهدايا', to: 'money/promo-codes', icon: Tag }
    ]
  },
  {
    title: 'النظام',
    links: [
      { label: 'المستخدمون والأدوار', to: 'system/users', icon: Users },
      { label: 'رسائل الاتصال', to: 'system/contact-messages', icon: MessageSquare },
      { label: 'التذكيرات والقوالب', to: 'system/emails', icon: Mail },
      { label: 'سجل الأمان', to: 'system/security', icon: ShieldCheck },
      { label: 'سياسة التصوير والمراجعة', to: 'system/policy', icon: ScrollText }
    ]
  }
];

const knownRoutes: Array<{ path: string; label: string }> = [
  { path: '/admin', label: 'نظرة عامة' },
  { path: '/admin/content', label: 'المحتوى' },
  { path: '/admin/content/collections', label: 'المجموعات' },
  { path: '/admin/content/stories', label: 'القصص' },
  { path: '/admin/content/quizzes', label: 'الاختبارات' },
  { path: '/admin/content/videos', label: 'الفيديوهات' },
  { path: '/admin/content/media', label: 'مكتبة الوسائط' },
  { path: '/admin/content/review-queue', label: 'قائمة المراجعة' },
  { path: '/admin/content/requests', label: 'اقتراحات القصص' },
  { path: '/admin/community/badges', label: 'الشارات والشهادات' },
  { path: '/admin/community/reviews', label: 'مراجعة التقييمات' },
  { path: '/admin/community/events', label: 'المسابقات والفعاليات' },
  { path: '/admin/community/teams', label: 'الفرق' },
  { path: '/admin/shop/books', label: 'الكتب والكتب الإلكترونية' },
  { path: '/admin/shop/mystery-boxes', label: 'صناديق الغموض' },
  { path: '/admin/shop/returns/settings', label: 'سياسة الإرجاع' },
  { path: '/admin/shop/returns', label: 'المرتجعات والاستردادات' },
  { path: '/admin/orders', label: 'الطلبات' },
  { path: '/admin/documents', label: 'المستندات' },
  { path: '/admin/money/donations', label: 'التبرعات والحملات' },
  { path: '/admin/money/promo-codes', label: 'رموز الخصم والهدايا' },
  { path: '/admin/subscriptions', label: 'الاشتراكات' },
  { path: '/admin/refunds', label: 'استردادات AI stories' },
  { path: '/admin/system/users', label: 'المستخدمون والأدوار' },
  { path: '/admin/system/change-password', label: 'تغيير كلمة المرور' },
  { path: '/admin/system/emails', label: 'التذكيرات والقوالب' },
  { path: '/admin/system/security', label: 'سجل الأمان' },
  { path: '/admin/system/policy', label: 'سياسة التصوير والمراجعة' },
  { path: '/admin/system/2fa', label: 'التحقق بخطوتين' },
  { path: '/admin/system/contact-messages', label: 'رسائل الاتصال' }
];

function localizedText(text: string, language: AdminLanguage) {
  return translateText(text, language);
}

export default function AdminLayout() {
  const { locale = 'ar' } = useParams();
  const language = isSiteLanguage(locale) ? locale : 'ar';
  const isRtl = language === 'ar';
  const { user, isLoading, logout } = useStoryAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [search, setSearch] = useState('');
  const basePath = `/${language}/admin`;
  const clientUrl = import.meta.env.VITE_CLIENT_URL || '/';

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileMenuOpen(false);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [mobileMenuOpen]);

  const [formErrors, setFormErrors] = useState<{ errors: FormFieldError[]; message: string; suggestion: string }>({
    errors: [], message: '', suggestion: ''
  });
  const hasDedicatedSummary = /\/content\/(stories|quizzes|collections|parts|books)/.test(location.pathname);
  const siteSettings = useSiteSettings();
  const siteName = siteSettings.siteName?.[language] || localizedText('حكايات إسلامية', language);

  // Code FA (TOTP) : état de vérification de la session admin (valable 1 h).
  type TwoFactorStatus = { enabled: boolean; verified: boolean; verifiedUntil: string | null; remainingSeconds: number | null };
  const [twoFactor, setTwoFactor] = useState<TwoFactorStatus | null>(null);
  const [twoFactorCode, setTwoFactorCode] = useState('');
  const [twoFactorError, setTwoFactorError] = useState<string | null>(null);
  const [twoFactorBusy, setTwoFactorBusy] = useState(false);
  const [clock, setClock] = useState(Date.now());
  const adminRoles = ['ADMIN', 'SUPER_ADMIN', 'EDITOR', 'REVIEWER'];

  useEffect(() => {
    if (!user || !adminRoles.includes(user.role)) return;
    let active = true;
    Promise.resolve(api.get<TwoFactorStatus>('/admin/2fa/status'))
      .then((result) => {
        if (active && result && typeof result === 'object' && typeof result.enabled === 'boolean') setTwoFactor(result);
      })
      .catch(() => { /* page de connexion ou réseau : le serveur redemande le code si besoin */ });
    const onRequired = () => setTwoFactor((current) => ({ enabled: true, verified: false, verifiedUntil: null, remainingSeconds: 0, ...(current || {}) }));
    const onStatus = (event: Event) => {
      const detail = (event as CustomEvent<TwoFactorStatus>).detail;
      if (detail && typeof detail.enabled === 'boolean') {
        setTwoFactor(detail);
        setClock(Date.now());
      }
    };
    window.addEventListener('admin-2fa-required', onRequired);
    window.addEventListener('admin-2fa-status', onStatus);
    return () => {
      active = false;
      window.removeEventListener('admin-2fa-required', onRequired);
      window.removeEventListener('admin-2fa-status', onStatus);
    };
  }, [user?.id, user?.role]);

  useEffect(() => {
    if (!twoFactor?.enabled || !twoFactor.verified) return;
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [twoFactor?.enabled, twoFactor?.verified]);

  const remainingSeconds = twoFactor?.enabled && twoFactor.verified && twoFactor.verifiedUntil
    ? Math.max(0, Math.ceil((new Date(twoFactor.verifiedUntil).getTime() - clock) / 1000))
    : null;
  const twoFactorRequired = Boolean(twoFactor?.enabled && (!twoFactor.verified || (remainingSeconds !== null && remainingSeconds <= 0)));

  async function submitTwoFactor(event: FormEvent) {
    event.preventDefault();
    setTwoFactorBusy(true);
    setTwoFactorError(null);
    try {
      const result = await api.post<TwoFactorStatus>('/admin/auth/2fa/verify', { code: twoFactorCode });
      setTwoFactor({ enabled: true, verified: true, verifiedUntil: result?.verifiedUntil || null, remainingSeconds: result?.remainingSeconds ?? 3600 });
      setTwoFactorCode('');
      setClock(Date.now());
    } catch (caught) {
      setTwoFactorError(caught instanceof Error ? caught.message : localizedText('رمز التحقق غير صحيح.', language));
    } finally {
      setTwoFactorBusy(false);
    }
  }

  useEffect(() => {
    const onFormErrors = (event: Event) => {
      const detail = (event as CustomEvent<{ errors: FormFieldError[]; message?: string; suggestion?: string }>).detail;
      if (!detail?.errors?.length) return;
      setFormErrors({ errors: detail.errors, message: detail.message || '', suggestion: detail.suggestion || '' });
    };
    window.addEventListener('admin-form-errors', onFormErrors);
    return () => window.removeEventListener('admin-form-errors', onFormErrors);
  }, []);

  if (isLoading) {
    return <main className="grid min-h-screen place-items-center text-slate-600">{localizedText('جارٍ التحميل…', language)}</main>;
  }
  if (!user) return <Navigate to={`/${language}/admin/login`} replace />;
  if (!['ADMIN', 'SUPER_ADMIN', 'EDITOR', 'REVIEWER'].includes(user.role)) {
    return <Navigate to={`/${language}/admin/login`} replace />;
  }

  const pathWithoutLocale = location.pathname.replace(/^\/(ar|en|fr)/, '') || '/admin';
  const isReviewer = user.role === 'REVIEWER';
  const isEditor = user.role === 'EDITOR';
  const isSuperAdmin = user.role === 'SUPER_ADMIN';
  if (user.mustChangePassword && pathWithoutLocale !== '/admin/system/change-password') {
    return <Navigate to={`${basePath}/system/change-password`} replace />;
  }
  if (!isSuperAdmin && pathWithoutLocale === '/admin/system/change-password') {
    return <Navigate to={basePath} replace />;
  }
  if (isReviewer && !['/admin', '/admin/content/review-queue', '/admin/system/2fa'].includes(pathWithoutLocale)) {
    return <Navigate to={`${basePath}/content/review-queue`} replace />;
  }
  if (user.role === 'SUPER_ADMIN' && pathWithoutLocale === '/admin/content/review-queue') {
    return <Navigate to={basePath} replace />;
  }
  if (isEditor && pathWithoutLocale !== '/admin/system/2fa' && ['/admin/orders', '/admin/documents', '/admin/subscriptions', '/admin/refunds', '/admin/system', '/admin/money', '/admin/community', '/admin/shop/mystery-boxes', '/admin/shop/returns'].some((path) => pathWithoutLocale.startsWith(path))) {
    return <Navigate to={basePath} replace />;
  }
  if (twoFactorRequired) {
    return <div dir={isRtl ? 'rtl' : 'ltr'} lang={language} className="grid min-h-screen place-items-center bg-slate-50 px-4 text-slate-900">
      <form onSubmit={submitTwoFactor} className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <span className="grid h-12 w-12 place-items-center rounded-2xl bg-emerald-50 text-emerald-900"><KeyRound size={22} aria-hidden="true" /></span>
        <h1 className="mt-5 text-2xl font-black">{localizedText('التحقق بخطوتين', language)}</h1>
        <p className="mt-2 text-sm leading-6 text-slate-600">{localizedText('أدخل رمز التطبيق المكوّن من 6 أرقام لفتح لوحة الإدارة.', language)}</p>
        {twoFactorError && <p role="alert" className="mt-4 rounded-xl bg-red-50 p-3 text-sm text-red-800">{twoFactorError}</p>}
        <label className="mt-4 block text-sm font-semibold">{localizedText('رمز التطبيق (6 أرقام)', language)}
          <input required autoFocus inputMode="numeric" pattern="[0-9]{6}" maxLength={6} dir="ltr" value={twoFactorCode} onChange={(event) => setTwoFactorCode(event.target.value.replace(/\D/g, ''))} className="mt-1.5 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-center tracking-[0.5em]" />
        </label>
        <button disabled={twoFactorBusy || twoFactorCode.length !== 6} className="mt-4 w-full rounded-xl bg-emerald-900 px-4 py-3 text-sm font-bold text-white disabled:opacity-50">
          {twoFactorBusy ? localizedText('جارٍ التحقق…', language) : localizedText('تحقق', language)}
        </button>
      </form>
    </div>;
  }
  const matchedRoute = [...knownRoutes]
    .sort((a, b) => b.path.length - a.path.length)
    .find(({ path }) => pathWithoutLocale === path || pathWithoutLocale.startsWith(`${path}/`)) || knownRoutes[0];
  const currentLabel = matchedRoute.label;
  const routeRemainder = pathWithoutLocale.slice(matchedRoute.path.length);
  const routeAction = routeRemainder.includes('/parts/')
    ? 'الأجزاء'
    : routeRemainder.endsWith('/purchases')
      ? 'الشحنات'
      : routeRemainder.endsWith('/edit')
      ? 'تعديل'
      : routeRemainder.endsWith('/new')
        ? 'إنشاء'
        : null;
  const visibleNavigation = navigation
    .map((group) => {
      if (isReviewer) {
        return group.title === 'لوحة الإدارة'
          ? { ...group, links: group.links.filter(({ to }) => to !== 'system/2fa') }
          : group.title === 'المحتوى'
            ? { ...group, links: group.links.filter(({ to }) => to === 'content/review-queue') }
            : null;
      }
      if (isEditor && (group.title === 'المال' || group.title === 'المجتمع' || group.title === 'النظام')) return null;
      if (isEditor && group.title === 'التجارة') {
        return { ...group, links: group.links.filter(({ to }) => to === 'shop/books') };
      }
      if (isEditor && group.title === 'المحتوى') {
        return { ...group, links: group.links.filter(({ to }) => to !== 'content/review-queue') };
      }
      if (!isSuperAdmin && group.title === 'النظام') {
        return { ...group, links: group.links.filter(({ to }) => to !== 'system/users' && to !== 'system/change-password') };
      }
      if (user.role === 'SUPER_ADMIN' && group.title === 'المحتوى') {
        return { ...group, links: group.links.filter(({ to }) => to !== 'content/review-queue') };
      }
      return group;
    })
    .filter((group): group is (typeof navigation)[number] => group !== null);

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = search.trim();
    navigate(`${basePath}/content/stories${query ? `?q=${encodeURIComponent(query)}` : ''}`);
    setMobileMenuOpen(false);
  }

  function changeLanguage(nextLanguage: AdminLanguage) {
    const suffix = location.pathname.replace(/^\/(ar|en|fr)/, '');
    navigate(`/${nextLanguage}${suffix}${location.search}${location.hash}`);
    setMobileMenuOpen(false);
  }

  const sidebar = <div className={`flex h-full flex-col bg-emerald-950 text-white ${sidebarCollapsed ? 'w-20' : 'w-72'} transition-[width] duration-200`}>
    <div className={`flex h-16 items-center gap-3 border-b border-white/10 px-5 ${sidebarCollapsed ? 'justify-center px-2' : ''}`}>
      <BookOpen size={24} className="shrink-0 text-emerald-300" />
      {!sidebarCollapsed && <span className="font-bold">{siteName}</span>}
    </div>
    <nav className="flex-1 space-y-6 overflow-y-auto px-3 py-5" aria-label={localizedText('التنقل الإداري', language)}>
      {visibleNavigation.map((group) => <section key={group.title}>
        {!sidebarCollapsed && <h2 className="mb-2 px-3 text-xs font-bold uppercase tracking-wider text-emerald-200/70">{localizedText(group.title, language)}</h2>}
        <div className="space-y-1">
          {group.links.map(({ label, to, icon: Icon }) => {
            const destination = `${basePath}${to ? `/${to}` : ''}`;
            return <NavLink
              key={to}
              end={!to}
              to={destination}
              onClick={() => setMobileMenuOpen(false)}
              title={sidebarCollapsed ? localizedText(label, language) : undefined}
              className={({ isActive }) => `flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold transition ${isActive ? 'bg-white/15 text-white' : 'text-white/75 hover:bg-white/10 hover:text-white'} ${sidebarCollapsed ? 'justify-center' : ''}`}
            >
              <Icon size={18} aria-hidden="true" />
              {!sidebarCollapsed && <span>{localizedText(label, language)}</span>}
            </NavLink>;
          })}
        </div>
      </section>)}
    </nav>
    <div className="border-t border-white/10 p-3">
      <a href={clientUrl} className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-white/80 hover:bg-white/10 ${sidebarCollapsed ? 'justify-center' : ''}`}>
        <ArrowUpRight size={18} aria-hidden="true" />
        {!sidebarCollapsed && <span>{localizedText('عرض الموقع', language)}</span>}
      </a>
    </div>
  </div>;

  return <div dir={isRtl ? 'rtl' : 'ltr'} lang={language} className="min-h-screen bg-slate-50 text-slate-900">
    {mobileMenuOpen && <button type="button" aria-label={localizedText('إغلاق القائمة', language)} onClick={() => setMobileMenuOpen(false)} className="fixed inset-0 z-20 bg-slate-950/50 lg:hidden" />}
    <div className="flex min-h-screen">
      <aside className={`fixed inset-y-0 z-50 ${isRtl ? 'right-0' : 'left-0'} transform transition-transform duration-200 ${mobileMenuOpen ? 'translate-x-0' : isRtl ? 'translate-x-full' : '-translate-x-full'} lg:static lg:z-auto lg:translate-x-0`}>
        {sidebar}
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
          <div className="flex min-h-16 flex-wrap items-center gap-3 px-4 py-2 sm:px-6">
            <button type="button" onClick={() => setMobileMenuOpen(true)} className="grid h-10 w-10 place-items-center rounded-lg border border-slate-200 lg:hidden" aria-label={localizedText('فتح القائمة', language)}>
              <Menu size={19} />
            </button>
            <button type="button" onClick={() => setSidebarCollapsed((value) => !value)} className="hidden h-10 w-10 place-items-center rounded-lg border border-slate-200 lg:grid" aria-label={localizedText(sidebarCollapsed ? 'توسيع القائمة' : 'طي القائمة', language)}>
              {sidebarCollapsed ? isRtl ? <PanelLeftOpen size={18} /> : <ChevronRight size={18} /> : isRtl ? <ChevronLeft size={18} /> : <PanelLeftClose size={18} />}
            </button>
            <nav aria-label={localizedText('مسار التنقل', language)} className="flex min-w-0 flex-1 items-center gap-2 text-sm text-slate-500">
              <Link to={basePath} className="shrink-0 hover:text-emerald-800">{localizedText('لوحة الإدارة', language)}</Link>
              {currentLabel !== 'نظرة عامة' && <>
                <span aria-hidden="true">/</span>
                {routeAction
                  ? <Link to={`/${language}${matchedRoute.path}`} className="truncate hover:text-emerald-800">{localizedText(currentLabel, language)}</Link>
                  : <span className="truncate font-semibold text-slate-900">{localizedText(currentLabel, language)}</span>}
              </>}
              {routeAction && <><span aria-hidden="true">/</span><span className="truncate font-semibold text-slate-900">{localizedText(routeAction, language)}</span></>}
            </nav>
            {!isReviewer && <form onSubmit={submitSearch} role="search" className="order-last flex w-full items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 sm:order-none sm:w-56">
              <Search size={16} className="shrink-0 text-slate-400" />
              <input value={search} onChange={(event) => setSearch(event.target.value)} aria-label={localizedText('البحث في القصص', language)} placeholder={localizedText('البحث في القصص', language)} className="min-w-0 flex-1 bg-transparent text-sm outline-none" />
            </form>}
            {twoFactor?.enabled && !twoFactorRequired && remainingSeconds !== null && (
              <span className="hidden items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-900 sm:inline-flex" aria-live="polite">
                <ShieldCheck size={14} aria-hidden="true" />
                {localizedText('التحقق نشط:', language)} <span dir="ltr" className="font-mono">{String(Math.floor(remainingSeconds / 60)).padStart(2, '0')}:{String(remainingSeconds % 60).padStart(2, '0')}</span>
              </span>
            )}
            <a href={clientUrl} className="hidden items-center gap-1 whitespace-nowrap rounded-lg px-2 py-2 text-sm font-semibold text-emerald-800 hover:bg-emerald-50 xl:inline-flex">
              <ArrowUpRight size={16} aria-hidden="true" /> {localizedText('عرض الموقع', language)}
            </a>
            <label className="sr-only" htmlFor="admin-language">{localizedText('اللغة', language)}</label>
            <select id="admin-language" value={language} onChange={(event) => changeLanguage(event.target.value as AdminLanguage)} className="rounded-lg border border-slate-200 bg-white px-2 py-2 text-sm">
              <option value="ar">AR</option>
              <option value="en">EN</option>
              <option value="fr">FR</option>
            </select>
            <details className="relative">
              <summary className="flex cursor-pointer list-none items-center gap-2 rounded-xl px-2 py-2 hover:bg-slate-100">
                <span className="grid h-8 w-8 place-items-center rounded-full bg-emerald-100 text-sm font-bold text-emerald-900">{user.firstName?.slice(0, 1) || 'A'}</span>
                <span className="hidden max-w-32 truncate text-sm font-semibold sm:block">{user.firstName} {user.lastName}</span>
                <ChevronDown size={15} />
              </summary>
              <div className={`absolute top-full z-50 mt-2 min-w-40 rounded-xl border border-slate-200 bg-white p-2 shadow-lg ${isRtl ? 'left-0' : 'right-0'}`}>
                <button type="button" onClick={() => { logout(); navigate(`/${language}/admin/login`); }} className="w-full rounded-lg px-3 py-2 text-start text-sm font-semibold text-red-700 hover:bg-red-50">{localizedText('خروج', language)}</button>
              </div>
            </details>
          </div>
        </header>
        <div className="min-w-0 flex-1 p-4 sm:p-6 lg:p-8">
          {!hasDedicatedSummary && formErrors.errors.length > 0 && <div className="mb-4">
            <FormErrorSummary
              errors={formErrors.errors}
              message={formErrors.message}
              suggestion={formErrors.suggestion}
              language={language}
            />
            <button type="button" onClick={() => setFormErrors({ errors: [], message: '', suggestion: '' })} className="mt-2 text-xs font-bold text-slate-500 underline">{localizedText('إخفاء', language)}</button>
          </div>}
          <Outlet />
        </div>
      </div>
    </div>
  </div>;
}
