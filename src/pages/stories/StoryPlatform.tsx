import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link as RouterLink, Navigate as RouterNavigate, useLocation, useNavigate, type LinkProps, type NavigateProps, type To, type NavigateOptions } from 'react-router-dom';
import { ArrowLeft, BookOpen, Check, ChevronDown, Globe, Heart, LogOut, Menu, Moon, RefreshCw, Search, ShieldCheck, Sun, Gift, ShoppingBag, UserRound, X } from 'lucide-react';
import { useStoryAuth } from '@/contexts/StoryAuthContext';
import { api, type ReaderSubscription } from '@/lib/api';
import { translateText as t, translateTree, type SiteLanguage } from '@/lib/localization';
import { localizeAuthError } from '@/lib/authErrors';
import { useSiteTheme } from '@/contexts/SiteThemeContext';
import { BrandMark } from '@/components/ui/BrandMark';
import { NotificationBell } from '@/components/NotificationBell';
import { OfflineBanner } from '@/components/OfflineBanner';
import { CookieConsentBanner, openCookieConsentSettings } from '@/components/CookieConsentBanner';
import { NewsletterSignup } from '@/components/NewsletterSignup';
import { useSiteSettings } from '@/lib/siteSettings';
import { LEGAL_DOCUMENTS } from '@/lib/legalDocuments';
import { buttonClasses } from '@/components/ui/Button';
import { CoverArt } from '@/components/ui/CoverArt';
import { MysteryBoxBar, MysteryBoxCard, formatMoney as formatBoxPrice } from '@/components/mystery-box/MysteryBoxCard';

import type { DonationCheckoutRequest } from '@/components/donations/DonationCheckoutDialog';
import { useMysteryBox } from '@/hooks/useMysteryBox';
import { useSiteLanguage } from '@/hooks/useLanguage';
import { warmOfflineCache } from '@/lib/offline/warmup';

const planLanguages: Array<{ code: SiteLanguage; label: string }> = [
  { code: 'ar', label: 'العربية' },
  { code: 'en', label: 'English' },
  { code: 'fr', label: 'Français' }
];

export function formatReadingTime(minutes: number, language: SiteLanguage) {
  if (language === 'fr') return `${minutes} min de lecture`;
  if (language === 'en') return `${minutes} min read`;
  return `نحو ${minutes} دقائق للقراءة`;
}

export type StoryPartStatus = 'completed' | 'current' | 'available' | 'locked_sequence' | 'locked_subscription' | 'login_required' | 'coming_soon';

function formatLongDate(value: string | null | undefined, language: SiteLanguage) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(language === 'ar' ? 'ar' : language, { year: 'numeric', month: 'long', day: 'numeric' }).format(date);
  } catch {
    return '';
  }
}

/** Wording of the reading journey, shared by the story page, the reader and the account. */
export function readingOrderCopy(language: SiteLanguage) {
  const fill = (key: string, value: number) => t(key, language).replace('{n}', String(value));
  return {
    nextPart: t('الجزء التالي', language),
    continueTo: (n: number) => fill('تابع إلى الجزء {n}', n),
    finishStory: t('أنهيتُ الحكاية', language),
    finishFirst: (n: number) => fill('أكمل الجزء {n} أولًا', n),
    startFirst: t('ابدأ من الجزء الأول', language),
    createAccount: t('أنشئ حسابًا مجانيًا لمتابعة القراءة', language),
    autoSaved: t('تُحفظ قراءتك تلقائيًا', language),
    comingSoon: t('الحلقة القادمة قريبًا', language),
    releasesOn: (value: string | null | undefined) => {
      const date = formatLongDate(value, language);
      return date ? `${t('يصدر في', language)} ${date}` : t('الحلقة القادمة قريبًا', language);
    },
    notify: t('أخبرني عند صدوره', language),
    notifyOn: t('سنراسلك بالبريد عند صدوره', language),
    bravo: t('أحسنت! أنهيت هذه الحكاية', language),
    discover: t('اكتشف حكايات أخرى', language),
    allStories: t('كل الحكايات', language),
    newPart: t('جزء جديد متاح', language),
    quiz: t('اختبر فهمك', language),
    tryAgain: t('تعذر الحفظ. أعد المحاولة.', language),
    previousPart: t('الجزء السابق', language)
  };
}

export function retentionCopy(language: SiteLanguage) {
  return {
    points: t('نقطة', language),
    streakLabel: t('تتابع الأيام', language),
    level: t('المستوى', language),
    days: (count: number) => language === 'fr' ? `${count} jour${count > 1 ? 's' : ''}` : language === 'en' ? `${count} day${count === 1 ? '' : 's'}` : `${count} أيام`,
    finished: t('أكملت هذه الحكاية', language),
    proof: (done: number, total: number) => language === 'fr'
      ? `${done} partie${done > 1 ? 's' : ''} sur ${total} terminée${done > 1 ? 's' : ''}.`
      : language === 'en'
        ? `${done} of ${total} parts completed.`
        : `أكملت ${done} من ${total} أجزاء.`,
    back: t('العودة إلى الحكاية', language)
  };
}

function localizedPlanName(plan: NonNullable<ReaderSubscription['plan']>, language: SiteLanguage) {
  return plan.translations?.[language]?.name || (language === 'ar' ? plan.name : t('اشتراك', language));
}

function prefixLanguage(to: To, language: SiteLanguage): To {
  if (typeof to !== 'string' || !to.startsWith('/') || to.startsWith('//')) return to;
  if (/^\/(fr|en|ar)(\/|$)/.test(to)) return to;
  return `/${language}${to === '/' ? '' : to}`;
}

export function Link(props: LinkProps) {
  const language = useSiteLanguage();
  return <RouterLink {...props} to={prefixLanguage(props.to, language)} />;
}

export function Navigate(props: NavigateProps) {
  const language = useSiteLanguage();
  return <RouterNavigate {...props} to={prefixLanguage(props.to, language)} />;
}

export function useLocalizedNavigate() {
  const navigate = useNavigate();
  const language = useSiteLanguage();
  return (to: To, options?: NavigateOptions) => navigate(prefixLanguage(to, language), options);
}

export type StoryPart = {
  id: number;
  partNumber: number;
  title: string;
  estimatedReadingMinutes: number;
  endingHook?: string;
  isFree?: boolean;
  accessible?: boolean;
  status?: StoryPartStatus;
  expectedAt?: string | null;
  teaser?: string | null;
  illustrationImage?: string | null;
  illustrationAlt?: string | null;
};

export type ReadingProgressEntry = {
  id: number;
  storyId: number;
  completedParts: number[];
  nextPart?: { id: number; partNumber: number } | null;
  finished?: boolean;
  newPartAvailable?: boolean;
  publishedParts?: number;
  upcomingPart?: { partNumber: number; expectedAt: string | null; teaser: string | null } | null;
  story?: { id: number; title: string; slug: string; cover?: string | null };
};

type ProfileLevel = { level: number; name?: string | null; points?: number };

/** Payload of `GET /me/profile-summary` (only the fields the reader pages read). */
export type ProfileSummary = {
  user: { points: number };
  level: ProfileLevel;
  streak: { current: number; best?: number };
};

/** Payload of `PUT /reading-progress/:storyId` when the story is finished. */
export type CompletionPayload = {
  completedParts: number;
  totalParts: number;
  pointsGained: number;
  totalPoints: number;
  level: ProfileLevel;
  streak: { current: number; best?: number };
  newBadges?: Array<{ id: number; name?: string | null; points?: number; iconKey?: string | null }>;
  nextBadges?: Array<{ id: number; name?: string | null; iconKey?: string | null; points?: number; currentValue: number; targetValue: number; ratio: number }>;
};

export type StorySummary = {
  id: number;
  collectionId: number;
  title: string;
  slug: string;
  summary: string;
  cover: string | null;
  type: string;
  sourceBadge: string;
  sourceReferences?: Array<{ reference: string }>;
  isFree: boolean;
  isStoryOfTheWeek?: boolean;
  ageGroup?: string;
  hook?: string;
  heroImage?: string | null;
  imageCredit?: string | null;
  socialImage?: string | null;
  coverVariants?: Array<{ width: number; url: string }> | null;
  collection?: { id: number; title: string; slug: string; isFree?: boolean };
  parts?: StoryPart[];
  progress?: {
    completedParts: number[];
    completedCount: number;
    totalParts: number;
    currentPartNumber: number | null;
    finished: boolean;
    newPartAvailable?: boolean;
  };
  upcomingPart?: { id: number; partNumber: number; title: string; expectedAt: string | null; teaser: string | null } | null;
  videos?: Array<{
    id: number;
    title?: string;
    description?: string;
    videoUrl?: string;
    mediaAssetId?: number;
    episodeNumber: number;
    durationSeconds?: number;
    subtitles?: string | null;
  }>;
  reviewerName?: string | null;
};

export type CollectionSummary = {
  id: number;
  title: string;
  slug: string;
  description?: string | null;
  cover?: string | null;
  isFree: boolean;
  stories?: StorySummary[];
};

export type BookFormat = 'print' | 'ebook';

export type BookSummary = {
  id: number;
  title: string;
  slug: string;
  description?: string | null;
  cover?: string | null;
  format: 'print' | 'ebook';
  /** What the admin sells: printed + e-book, or e-book only. */
  availabilityMode?: 'both' | 'digital_only' | 'print_only';
  formats?: BookFormat[];
  prices?: { print: number | null; digital: number | null };
  digitalPrice?: number | string | null;
  price: number | string;
  currency: string;
  stockQuantity?: number | null;
  /** Printed delivery: countries the book ships to and the fee per country. */
  shippingCountries?: string[] | null;
  shippingFees?: Record<string, number | string> | null;
  shippingFreeOver?: number | string | null;
  /** PDF versions the admin uploaded; only these can be bought. */
  languages?: string[];
};

/** Purchase formats actually offered for a book (falls back to the legacy format). */
export function bookFormats(book: Pick<BookSummary, 'formats' | 'format'> | null | undefined): BookFormat[] {
  if (!book) return [];
  if (book.formats?.length) return book.formats;
  return [book.format === 'ebook' ? 'ebook' : 'print'];
}

function bookFormatLabel(book: Pick<BookSummary, 'formats' | 'format'>, language: SiteLanguage) {
  const formats = bookFormats(book);
  if (formats.includes('print') && formats.includes('ebook')) return t('ورقي وإلكتروني', language);
  return formats.includes('ebook') ? t('كتاب إلكتروني', language) : t('نسخة مطبوعة', language);
}

/** Native names of the ebook versions, readable in every site language. */
const BOOK_LANGUAGE_LABELS: Record<string, string> = { ar: 'العربية', en: 'English', fr: 'Français' };

export function bookLanguageLabel(code: string | null | undefined) {
  if (!code) return '';
  return BOOK_LANGUAGE_LABELS[code] || code.toUpperCase();
}

export type PlanTranslation = { name: string; features: string[] };
export type PlanTranslations = Partial<Record<SiteLanguage, PlanTranslation>>;
type PlanDraft = {
  slug: string;
  price: string;
  interval: 'month' | 'year';
  translations: Record<SiteLanguage, { name: string; features: string }>;
};

function emptyPlanDraft(): PlanDraft {
  return {
    slug: '',
    price: '',
    interval: 'month',
    translations: {
      ar: { name: '', features: '' },
      en: { name: '', features: '' },
      fr: { name: '', features: '' }
    }
  };
}

type QuizOption = { id: number; text: string };
type QuizQuestion = { id: number; type: 'single_choice' | 'multiple_choice' | 'true_false'; points: number; text: string; options: QuizOption[] };
export type Quiz = { id: number; title: string; description?: string; passingScore: number; maxAttempts?: number | null };
export type QuizAttempt = { attemptId: number; startedAt: string; timeLimitSeconds?: number | null; questions: QuizQuestion[] };
export type QuizResult = {
  score: number;
  passed: boolean;
  canRetry: boolean;
  feedback: Array<{
    questionId: number;
    correct: boolean;
    selectedAnswer?: string[];
    correctAnswer?: string[];
    explanation?: string;
    source?: string;
  }>;
};

export function useRemote<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    setData(null);
    setLoading(Boolean(path));
    setError(null);
    if (!path) return () => { active = false; };
    api.get<T>(path).then((response) => {
      if (active) setData(response);
    }).catch((caught: unknown) => {
      if (active) setError(caught instanceof Error ? caught.message : 'تعذر تحميل المحتوى.');
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [path]);

  return { data, error, loading };
}

export function Container({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`mx-auto w-full max-w-7xl px-5 sm:px-8 ${className}`}>{children}</div>;
}

function Header() {
  const { user, logout } = useStoryAuth();
  const { theme, setTheme } = useSiteTheme();
  const [menuOpen, setMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [cartCount, setCartCount] = useState(0);
  const [openMenu, setOpenMenu] = useState<'theme' | 'language' | 'profile' | null>(null);
  const language = useSiteLanguage();
  const siteSettings = useSiteSettings();
  const brandName = siteSettings.siteName?.[language] || t('حكايات إسلامية', language);
  const location = useLocation();
  const navigate = useLocalizedNavigate();
  const headerRef = useRef<HTMLElement>(null);

  useEffect(() => {
    document.documentElement.lang = language;
    document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr';
  }, [language]);

  useEffect(() => {
    setMenuOpen(false);
    setOpenMenu(null);
  }, [location.pathname]);

  useEffect(() => {
    if (!user) {
      const loadGuest = () => setCartCount(readGuestCart().reduce((sum, line) => sum + line.quantity, 0));
      loadGuest();
      window.addEventListener('cart:changed', loadGuest);
      return () => window.removeEventListener('cart:changed', loadGuest);
    }
    if (user.role !== 'READER') { setCartCount(0); return; }
    let active = true;
    const load = () => api.get<{ itemCount: number }>('/cart')
      .then((value) => { if (active) setCartCount(value.itemCount || 0); })
      .catch(() => { if (active) setCartCount(0); });
    void load();
    window.addEventListener('cart:changed', load);
    return () => { active = false; window.removeEventListener('cart:changed', load); };
  }, [user, location.pathname]);

  useEffect(() => {
    const locked = menuOpen || searchOpen;
    document.body.style.overflow = locked ? 'hidden' : '';
    return () => { document.body.style.overflow = ''; };
  }, [menuOpen, searchOpen]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setMenuOpen(false);
      setSearchOpen(false);
      setOpenMenu(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Focus mode (reading page): the bar steps aside when reading down and is
  // back as soon as the reader scrolls up.
  useEffect(() => {
    let lastY = window.scrollY;
    const onScroll = () => {
      const header = headerRef.current;
      if (!header) return;
      if (document.body.dataset.readerFocus !== 'true') {
        header.removeAttribute('data-hidden');
        lastY = window.scrollY;
        return;
      }
      const y = window.scrollY;
      const delta = y - lastY;
      if (Math.abs(delta) < 2) return;
      lastY = y;
      if (y < 80) header.removeAttribute('data-hidden');
      else if (delta > 0) header.setAttribute('data-hidden', 'true');
      else header.removeAttribute('data-hidden');
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const languagePath = (nextLanguage: SiteLanguage) =>
    `/${nextLanguage}${location.pathname.replace(/^\/(fr|en|ar)(?=\/|$)/, '')}`;
  const submitSearch = (event: FormEvent) => {
    event.preventDefault();
    const query = searchQuery.trim();
    setSearchOpen(false);
    setMenuOpen(false);
    setSearchQuery('');
    navigate(`/stories${query ? `?q=${encodeURIComponent(query)}` : ''}`);
  };

  const { box: navMysteryBox } = useMysteryBox(language);
  const path = location.pathname.replace(/^\/(fr|en|ar)(?=\/|$)/, '') || '/';
  const navItems: Array<{ href: string; label: string; live?: boolean }> = [
    { href: '/stories', label: 'القصص' },
    { href: '/books', label: 'الكتب' },
    { href: '/pricing', label: 'الاشتراكات' },
    { href: '/events', label: 'الفعاليات' },
    { href: '/donations', label: 'ادعمنا' },
    { href: '/policy', label: 'منهجنا' },
    ...(navMysteryBox ? [{ href: '/mystery-box', label: 'الصندوق الغامض', live: true }] : [])
  ];
  const isActive = (href: string) =>
    href === '/stories'
      ? path.startsWith('/stories') || path.startsWith('/collections')
      : path === href || path.startsWith(`${href}/`);

  const appearances: Array<{ value: 'light' | 'reading' | 'dark'; label: string; short: string; Icon: typeof Sun }> = [
    { value: 'light', label: 'فاتح', short: 'فاتح', Icon: Sun },
    { value: 'reading', label: 'وضع القراءة', short: 'قراءة', Icon: BookOpen },
    { value: 'dark', label: 'داكن', short: 'داكن', Icon: Moon }
  ];

  const iconButton = 'header-icon grid h-10 min-w-10 place-items-center rounded-full';

  return (
    <header ref={headerRef} className="site-header sticky top-0 z-40">
      <Container className="flex h-[var(--header-height)] items-center gap-2">
        <Link to="/" className="me-2 flex shrink-0 items-center gap-2.5" aria-label={`${brandName} — ${t('الصفحة الرئيسية', language)}`}>
          <BrandMark size={40} />
          <span className="brand-name font-display text-[1.0625rem] font-semibold tracking-tight">{brandName}</span>
        </Link>

        <nav className="ms-2 hidden items-center gap-0.5 xl:flex" aria-label={t('القائمة', language)}>
          {navItems.map((item) => (
            <Link
              key={item.href}
              to={item.href}
              aria-current={isActive(item.href) ? 'page' : undefined}
              className="site-nav-link"
            >
              {t(item.label, language)}
              {item.live && <span className="ms-1.5 inline-block h-1.5 w-1.5 rounded-full align-middle" style={{ backgroundColor: 'rgb(var(--ds-gold-rgb))' }} aria-hidden="true" />}
            </Link>
          ))}
        </nav>

        <div className="ms-auto flex items-center gap-1">
          {user?.role === 'READER' && <NotificationBell language={language} />}
          <Link to="/cart" className={`${iconButton} relative`} aria-label={t('سلة المشتريات', language)}>
            <ShoppingBag size={19} strokeWidth={1.9} />
            {cartCount > 0 && <span className="absolute -end-0.5 -top-0.5 grid h-5 min-w-5 place-items-center rounded-full bg-brand px-1 text-[10px] font-semibold text-brand-on">{cartCount > 99 ? '99+' : cartCount}</span>}
          </Link>
          <button type="button" className={iconButton} onClick={() => setSearchOpen(true)} aria-label={t('بحث', language)}>
            <Search size={19} strokeWidth={1.9} />
          </button>

          <div className="hidden lg:block">
            <div
              role="radiogroup"
              aria-label={t('المظهر', language)}
              className="theme-switch"
            >
              {appearances.map(({ value, label, short, Icon }) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={theme === value}
                  title={t(label, language)}
                  onClick={() => setTheme(value)}
                >
                  <Icon size={14} aria-hidden="true" />
                  <span>{t(short, language)}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="relative hidden md:block">
            <button
              type="button"
              className={`${iconButton} flex w-auto items-center gap-1.5 px-2.5`}
              aria-label={t('اللغة', language)}
              aria-expanded={openMenu === 'language'}
              aria-haspopup="menu"
              onClick={() => setOpenMenu(openMenu === 'language' ? null : 'language')}
            >
              <Globe size={18} strokeWidth={1.9} aria-hidden="true" />
              <span className="text-xs font-semibold uppercase">{language}</span>
            </button>
            {openMenu === 'language' && (
              <>
                <button type="button" tabIndex={-1} aria-hidden="true" className="fixed inset-0 z-30 cursor-default" onClick={() => setOpenMenu(null)} />
                <div role="menu" aria-label={t('اللغة', language)} className="ds-pop absolute end-0 top-full z-40 mt-2 w-44 rounded-2xl border border-line bg-surface p-1.5 shadow-lift">
                  {planLanguages.map((item) => (
                    <RouterLink
                      key={item.code}
                      to={`${languagePath(item.code)}${location.search}${location.hash}`}
                      lang={item.code}
                      role="menuitemradio"
                      aria-checked={language === item.code}
                      className={`flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-semibold transition ${
                        language === item.code ? 'bg-brand-soft text-brand-ink' : 'text-ink-muted hover:bg-surface-soft hover:text-ink'
                      }`}
                    >
                      {item.label}
                      {language === item.code && <Check size={14} className="ms-auto" aria-hidden="true" />}
                    </RouterLink>
                  ))}
                </div>
              </>
            )}
          </div>

          <div className="hidden items-center gap-2 md:flex">
            {user ? (
              <div className="relative">
                <button
                  type="button"
                  className="header-account flex h-10 items-center gap-2 rounded-full border ps-1 pe-3 text-sm font-semibold transition"
                  aria-expanded={openMenu === 'profile'}
                  aria-haspopup="menu"
                  onClick={() => setOpenMenu(openMenu === 'profile' ? null : 'profile')}
                >
                  <span className="grid h-8 w-8 place-items-center rounded-full bg-brand-soft text-xs font-semibold uppercase text-brand-ink">
                    {user.email?.charAt(0) || <UserRound size={15} />}
                  </span>
                  <span className="max-w-24 truncate">{t('حسابي', language)}</span>
                  <ChevronDown size={13} aria-hidden="true" />
                </button>
                {openMenu === 'profile' && (
                  <>
                    <button type="button" tabIndex={-1} aria-hidden="true" className="fixed inset-0 z-30 cursor-default" onClick={() => setOpenMenu(null)} />
                    <div role="menu" className="ds-pop absolute end-0 top-full z-40 mt-2 w-56 rounded-2xl border border-line bg-surface p-1.5 shadow-lift">
                      <p className="truncate px-3 pb-1.5 pt-2 text-xs text-ink-faint">{user.email}</p>
                      <Link role="menuitem" to="/account" className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-semibold text-ink hover:bg-surface-soft">
                        <UserRound size={16} aria-hidden="true" /> {t('حسابي والاشتراك', language)}
                      </Link>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => { logout(); setOpenMenu(null); }}
                        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-semibold text-ink-muted hover:bg-surface-soft hover:text-ink"
                      >
                        <LogOut size={16} aria-hidden="true" /> {t('خروج', language)}
                      </button>
                    </div>
                  </>
                )}
              </div>
            ) : (
              <>
                <Link to="/login" className="rounded-full px-3 py-2 text-sm font-semibold text-ink-muted transition hover:text-ink">
                  {t('دخول', language)}
                </Link>
                <Link to="/stories" className={buttonClasses({ variant: 'secondary', size: 'sm', className: 'px-4' })}>
                  {t('ابدأ القراءة', language)}
                </Link>
              </>
            )}
          </div>

          <button
            type="button"
            className={`${iconButton} xl:hidden`}
            aria-label={t(menuOpen ? 'إغلاق القائمة' : 'فتح القائمة', language)}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((open) => !open)}
          >
            {menuOpen ? <X size={21} /> : <Menu size={21} />}
          </button>
        </div>
      </Container>

      {menuOpen && (
        <div className="fixed inset-x-0 bottom-0 top-[var(--header-height)] z-30 overflow-y-auto border-t border-line bg-paper xl:hidden">
          <div className="ds-container flex flex-col gap-6 py-6">
            <nav className="grid gap-1" aria-label={t('القائمة', language)}>
              {navItems.map((item) => (
                <Link
                  key={item.href}
                  to={item.href}
                  onClick={() => setMenuOpen(false)}
                  className={`flex items-center justify-between rounded-2xl px-4 py-3.5 text-base font-semibold ${
                    isActive(item.href) ? 'bg-brand-soft text-brand-ink' : 'text-ink hover:bg-surface-soft'
                  }`}
                >
                  <span className="inline-flex items-center gap-2">
                    {t(item.label, language)}
                    {item.live && <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: 'rgb(var(--ds-gold-rgb))' }} aria-hidden="true" />}
                  </span>
                  <ArrowLeft size={16} className="text-ink-faint ltr:rotate-180" aria-hidden="true" />
                </Link>
              ))}
            </nav>

            <div className="rounded-3xl border border-line bg-surface p-4">
              <p className="text-xs font-semibold text-ink-faint">{t('المظهر', language)}</p>
              <div className="theme-switch theme-switch--stacked mt-2.5 flex w-full" role="radiogroup" aria-label={t('المظهر', language)}>
                {appearances.map(({ value, label, Icon }) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={theme === value}
                    onClick={() => setTheme(value)}
                  >
                    <Icon size={17} aria-hidden="true" />
                    <span>{t(label, language)}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="rounded-3xl border border-line bg-surface p-4">
              <p className="text-xs font-semibold text-ink-faint">{t('اللغة', language)}</p>
              <div className="mt-2.5 grid grid-cols-3 gap-2">
                {planLanguages.map((item) => (
                  <RouterLink
                    key={item.code}
                    to={`${languagePath(item.code)}${location.search}${location.hash}`}
                    lang={item.code}
                    aria-current={language === item.code ? 'page' : undefined}
                    className={`grid min-h-12 place-items-center rounded-2xl border text-sm font-semibold ${
                      language === item.code ? 'border-brand bg-brand-soft text-brand-ink' : 'border-line text-ink-muted'
                    }`}
                  >
                    {item.label}
                  </RouterLink>
                ))}
              </div>
            </div>

            <div className="grid gap-2">
              {user ? (
                <>
                  <Link to="/account" onClick={() => setMenuOpen(false)} className={buttonClasses({ size: 'md', block: true })}>
                    {t('حسابي والاشتراك', language)}
                  </Link>
                  <button type="button" onClick={() => { logout(); setMenuOpen(false); }} className={buttonClasses({ variant: 'secondary', size: 'md', block: true })}>
                    {t('خروج', language)}
                  </button>
                </>
              ) : (
                <>
                  <Link to="/stories" onClick={() => setMenuOpen(false)} className={buttonClasses({ size: 'md', block: true })}>
                    {t('ابدأ القراءة', language)}
                  </Link>
                  <Link to="/login" onClick={() => setMenuOpen(false)} className={buttonClasses({ variant: 'secondary', size: 'md', block: true })}>
                    {t('تسجيل الدخول', language)}
                  </Link>
                  <Link to="/register" onClick={() => setMenuOpen(false)} className="pt-1 text-center text-sm font-semibold text-ink-muted underline decoration-line-strong underline-offset-4 hover:text-ink">
                    {t('إنشاء حساب مجاني', language)}
                  </Link>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {searchOpen && (
        <div className="fixed inset-0 z-50 flex items-start justify-center bg-ink/45 px-4 pt-24 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={t('بحث في الحكايات', language)}>
          <button type="button" tabIndex={-1} aria-hidden="true" className="absolute inset-0 cursor-default" onClick={() => setSearchOpen(false)} />
          <form onSubmit={submitSearch} className="ds-pop relative z-10 w-full max-w-xl rounded-3xl border border-line bg-surface p-3 shadow-lift">
            <div className="flex items-center gap-2">
              <Search size={20} className="ms-2 shrink-0 text-ink-faint" aria-hidden="true" />
              <input
                autoFocus
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder={t('ابحث في الحكايات…', language)}
                aria-label={t('بحث في الحكايات', language)}
                className="h-12 w-full bg-transparent text-base text-ink outline-none placeholder:text-ink-faint"
              />
              <button type="button" onClick={() => setSearchOpen(false)} className={iconButton} aria-label={t('إغلاق', language)}>
                <X size={19} />
              </button>
            </div>
            <div className="flex items-center justify-between gap-3 border-t border-line px-2 pt-2.5">
              <p className="text-xs text-ink-faint">{t('ابحث عن قصة أو موضوع', language)}</p>
              <button type="submit" className={buttonClasses({ size: 'sm' })}>{t('بحث', language)}</button>
            </div>
          </form>
        </div>
      )}
    </header>
  );
}

function Footer() {
  const language = useSiteLanguage();
  const siteSettings = useSiteSettings();
  const brandName = siteSettings.siteName?.[language] || t('حكايات إسلامية', language);
  const { theme, setTheme } = useSiteTheme();
  const year = new Date().getFullYear();
  const { box: footerMysteryBox } = useMysteryBox(language);
  const linkClass = 'text-sm text-ink-muted transition hover:text-brand-ink';
  const columnTitle = 'text-xs font-semibold tracking-wide text-ink-faint';

  return (
    <footer className="mt-[var(--space-section)] border-t border-line bg-surface-soft/50">
      <Container className="grid gap-10 py-14 sm:grid-cols-2 lg:grid-cols-[1.6fr_1fr_1fr_1fr]">
        <div className="max-w-sm">
          <Link to="/" className="flex w-fit items-center gap-2.5" aria-label={brandName}>
            <BrandMark size={38} />
            <span className="text-base font-semibold text-ink">{brandName}</span>
          </Link>
          <p className="mt-4 text-sm leading-7 text-ink-muted">{t('قصص موثوقة، تُروى بمحبة للأجيال القادمة.', language)}</p>
          <div className="mt-5 max-w-sm">
            <NewsletterSignup language={language} compact />
          </div>
          <div className="mt-5 flex flex-wrap gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1.5 text-[0.6875rem] font-semibold text-ink-muted">
              <ShieldCheck size={13} className="text-brand-ink" aria-hidden="true" /> {t('مراجعة وتوثيق', language)}
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1.5 text-[0.6875rem] font-semibold text-ink-muted">
              <Heart size={13} className="text-brand-ink" aria-hidden="true" /> {t('محتوى عائلي', language)}
            </span>
          </div>
        </div>

        <nav className="space-y-3" aria-label={t('روابط سريعة', language)}>
          <p className={columnTitle}>{t('روابط سريعة', language)}</p>
          <div className="grid gap-2.5">
            <Link to="/stories" className={linkClass}>{t('القصص', language)}</Link>
            <Link to="/books" className={linkClass}>{t('الكتب', language)}</Link>
            <Link to="/events" className={linkClass}>{t('الفعاليات', language)}</Link>
            <Link to="/story-request" className={linkClass}>{t('اقتراح قصة', language)}</Link>
            <Link to="/contact" className={linkClass}>{t('اتصل بنا', language)}</Link>
            {footerMysteryBox && <Link to="/mystery-box" className={linkClass}>{t('الصندوق الغامض', language)}</Link>}
          </div>
        </nav>

        <nav className="space-y-3" aria-label={t('الثقة والمصادر', language)}>
          <p className={columnTitle}>{t('الثقة والمصادر', language)}</p>
          <div className="grid gap-2.5">
            <Link to="/policy" className={linkClass}>{t('منهجنا', language)}</Link>
            <Link to="/policy/sources" className={linkClass}>{t('المصادر والتوثيق', language)}</Link>
            <Link to="/policy/depiction" className={linkClass}>{t('سياسة التصوير', language)}</Link>
            <Link to="/donations" className={linkClass}>{t('ادعمنا', language)}</Link>
          </div>
        </nav>

        <nav className="space-y-3" aria-label={t('الحساب', language)}>
          <p className={columnTitle}>{t('الحساب', language)}</p>
          <div className="grid gap-2.5">
            <Link to="/pricing" className={linkClass}>{t('الاشتراكات', language)}</Link>
            <Link to="/account" className={linkClass}>{t('حسابي', language)}</Link>
            <Link to="/login" className={linkClass}>{t('تسجيل الدخول', language)}</Link>
            <Link to="/register" className={linkClass}>{t('إنشاء حساب مجاني', language)}</Link>
          </div>
        </nav>
      </Container>

      <div className="border-t border-line">
        <Container className="flex flex-col gap-4 py-5 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-ink-faint">© {year} {t('حكايات إسلامية', language)} · {t('جميع الحقوق محفوظة', language)}</p>
          <div className="flex flex-wrap items-center gap-3">
            <nav aria-label={t('المعلومات القانونية', language)} className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {LEGAL_DOCUMENTS.map((document) => (
                <Link key={document.code} to={document.path} className="text-xs text-ink-muted transition hover:text-brand-ink">
                  {document.label[language]}
                </Link>
              ))}
              <button
                type="button"
                onClick={openCookieConsentSettings}
                className="text-xs text-ink-muted transition hover:text-brand-ink"
              >
                {t('إعدادات ملفات تعريف الارتباط', language)}
              </button>
            </nav>
            <nav aria-label={t('اللغة', language)} className="flex items-center gap-1 rounded-full border border-line bg-surface p-1">
              {planLanguages.map((item) => (
                <RouterLink
                  key={item.code}
                  to={`/${item.code}`}
                  lang={item.code}
                  className={`rounded-full px-2.5 py-1 text-[0.6875rem] font-semibold uppercase transition ${
                    language === item.code ? 'bg-brand-soft text-brand-ink' : 'text-ink-faint hover:text-ink'
                  }`}
                >
                  {item.code}
                </RouterLink>
              ))}
            </nav>
            <div className="theme-switch" role="radiogroup" aria-label={t('المظهر', language)}>
              {([['light', Sun, 'فاتح', 'فاتح'], ['reading', BookOpen, 'وضع القراءة', 'قراءة'], ['dark', Moon, 'داكن', 'داكن']] as const).map(([value, Icon, label, short]) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  onClick={() => setTheme(value)}
                  aria-checked={theme === value}
                  aria-label={t(label, language)}
                  title={t(label, language)}
                >
                  <Icon size={13} aria-hidden="true" />
                  <span>{t(short, language)}</span>
                </button>
              ))}
            </div>
          </div>
        </Container>
      </div>
    </footer>
  );
}

export function SiteShell({ children }: { children: ReactNode }) {
  const language = useSiteLanguage();
  const location = useLocation();
  const { box: layoutMysteryBox } = useMysteryBox(language);
  const path = location.pathname.replace(/^\/(fr|en|ar)(?=\/|$)/, '') || '/';
  // Reader, checkout and admin surfaces stay quiet.
  const quietSurface = /\/(read\/|checkout|admin|login|register)/.test(path) || path.startsWith('/mystery-box');
  // One catalogue preload per day and per language, inside the native app only.
  useEffect(() => { void warmOfflineCache(language); }, [language]);
  return (
    <div className="site-root">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:start-4 focus:top-4 focus:z-50 focus:rounded-full focus:bg-brand focus:px-5 focus:py-3 focus:text-sm focus:font-semibold focus:text-brand-on"
      >
        {t('تخطي إلى المحتوى', language)}
      </a>
      {layoutMysteryBox && !quietSurface && <MysteryBoxBar box={layoutMysteryBox} language={language} />}
      <Header />
      {/* Offline reading: a quiet strip, never a blocking screen. */}
      <OfflineBanner />
      {layoutMysteryBox && path === '/cart' && <CartMysteryBoxSuggestion box={layoutMysteryBox} language={language} />}
      <div id="main-content">{children}</div>
      <Footer />
      <CookieConsentBanner />
    </div>
  );
}

/*
 * Translation-only wrapper kept inside the pages: translateTree walks the
 * concrete page elements, so it cannot live above <Outlet />. The chrome is
 * mounted once by SiteShell, around the routed outlet.
 */
export function SiteLayout({ children }: { children: ReactNode }) {
  const language = useSiteLanguage();
  // Also set here so a page rendered on its own (tests, isolated previews) keeps
  // the right writing direction, not only when SiteShell is around it.
  useEffect(() => {
    document.documentElement.lang = language;
    document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr';
  }, [language]);
  return <>{translateTree(children, language)}</>;
}

function CartMysteryBoxSuggestion({ box, language }: { box: NonNullable<ReturnType<typeof useMysteryBox>['box']>; language: SiteLanguage }) {
  return (
    <div className="border-b border-line bg-surface-soft">
      <div className="ds-container flex flex-wrap items-center gap-x-2 gap-y-1 py-2.5 text-xs">
        <Gift size={14} className="shrink-0 text-brand-ink" aria-hidden="true" />
        <span className="font-semibold text-ink">{t('الصندوق الغامض متاح الآن', language)}</span>
        <span className="text-ink-muted">{box.label} · {formatBoxPrice(box.price.amount, box.price.currency, language)}</span>
        <Link to={`/mystery-box/${box.slug}`} className="ms-auto font-semibold text-brand-ink underline underline-offset-4">
          {t('اكتشفه', language)}
        </Link>
      </div>
    </div>
  );
}

export function SectionHeading({ eyebrow, title, action }: { eyebrow?: string; title: string; action?: ReactNode }) {
  return (
    <div className="mb-7 flex items-end justify-between gap-4">
      <div>
        {eyebrow && <p className="mb-2 text-xs font-semibold tracking-widest text-brand-ink">{eyebrow}</p>}
        <h2 className="text-2xl font-semibold text-brand-ink sm:text-3xl">{title}</h2>
      </div>
      {action}
    </div>
  );
}

export function BookCard({ book }: { book: BookSummary }) {
  const language = useSiteLanguage();
  return (
    <Link to={`/books/${book.slug}`} className="group overflow-hidden rounded-3xl border border-line bg-surface transition hover:-translate-y-1 hover:shadow-lift">
      <div className="relative aspect-[1.2] overflow-hidden bg-surface-soft">
        {book.cover ? <img src={book.cover} alt="" className="h-full w-full object-cover transition duration-500 group-hover:scale-105" loading="lazy" /> : (
          <div className="grid h-full place-items-center bg-gradient-to-br from-gold-soft via-surface-soft to-brand">
            <BookOpen size={46} strokeWidth={1.2} className="text-brand-ink/70" />
          </div>
        )}
        <span className="absolute right-4 top-4 rounded-full bg-surface/90 px-3 py-1 text-xs font-semibold text-brand-ink">{bookFormatLabel(book, language)}</span>
      </div>
      <div className="p-5">
        <h3 className="font-semibold text-brand-ink">{book.title}</h3>
        {book.description && <p className="mt-2 line-clamp-2 text-sm leading-6 text-ink-muted">{book.description}</p>}
        <p className="mt-4 font-semibold text-brand-ink">{formatPrice(book.price, book.currency, language)}</p>
      </div>
    </Link>
  );
}

export function formatPrice(price: number | string, currency: string, language: SiteLanguage = 'ar') {
  return new Intl.NumberFormat(language, { style: 'currency', currency }).format(Number(price));
}

export function HeroPanelSkeleton() {
  return (
    /*
     * Same box as HeroBrandPanel (aspect-[4/4.5]) so resolving the mystery box
     * does not change the hero height: the grid centres its two columns, and a
     * 24px difference moved the whole headline by ~80px.
     */
    <div className="relative" aria-hidden="true">
      <div className="pointer-events-none absolute -inset-5 rounded-[3rem] border border-gold" />
      <div className="relative aspect-[4/4.5] w-full overflow-hidden rounded-[2.5rem] border border-line bg-gradient-to-br from-brand-ink via-brand to-gold shadow-lift">
        <div className="absolute inset-0 opacity-40" style={{ backgroundImage: 'radial-gradient(circle at 18% 12%, rgb(var(--ds-gold-rgb) / .45) 0, transparent 34%), radial-gradient(circle at 88% 82%, rgb(var(--ds-ink-rgb) / .3) 0, transparent 42%)' }} />
        <div className="pointer-events-none absolute -right-24 -top-20 h-72 w-72 rounded-full border border-gold" />
        <div className="pointer-events-none absolute -right-8 -top-8 h-48 w-48 rounded-full border border-gold" />
        <div className="pointer-events-none absolute inset-7 rounded-[2rem] border border-gold" />
        <div className="relative flex h-full animate-pulse flex-col justify-between p-7 sm:p-9">
          <div className="flex items-center justify-between gap-3">
            <div className="h-[58px] w-[58px] rounded-2xl border border-white/10 bg-surface/10" />
            <div className="h-3 w-32 rounded-full bg-surface/10" />
          </div>
          <div>
            <div className="mb-5 h-px w-16 bg-gold-soft" />
            <div className="h-9 w-4/5 rounded-xl bg-surface/10" />
            <div className="mt-4 h-4 w-full rounded bg-surface/10" />
            <div className="mt-2 h-4 w-2/3 rounded bg-surface/10" />
            <div className="mt-6 flex gap-2">
              <div className="h-7 w-20 rounded-full bg-surface/10" />
              <div className="h-7 w-20 rounded-full bg-surface/10" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function HeroBrandPanel({ language }: { language: SiteLanguage }) {
  return (
    <div className="relative">
      {/* Decorative frame: absolutely positioned so it never contributes to layout. */}
      <div className="pointer-events-none absolute -inset-5 rounded-[3rem] border border-gold" aria-hidden="true" />
      <div className="relative aspect-[4/4.5] overflow-hidden rounded-[2.5rem] border border-line bg-gradient-to-br from-brand-ink via-brand to-gold shadow-lift">
        <div className="absolute inset-0 opacity-40" style={{ backgroundImage: 'radial-gradient(circle at 18% 12%, rgb(var(--ds-gold-rgb) / .45) 0, transparent 34%), radial-gradient(circle at 88% 82%, rgb(var(--ds-ink-rgb) / .3) 0, transparent 42%)' }} />
        <div className="pointer-events-none absolute -right-24 -top-20 h-72 w-72 rounded-full border border-gold" />
        <div className="pointer-events-none absolute -right-8 -top-8 h-48 w-48 rounded-full border border-gold" />
        <div className="pointer-events-none absolute inset-7 rounded-[2rem] border border-gold" />
        <div className="relative flex h-full flex-col justify-between p-7 sm:p-9">
          <div className="flex items-center justify-between gap-3">
            <span className="rounded-2xl border border-brand-on/20 bg-brand-on/10 p-2 backdrop-blur"><BrandMark size={42} /></span>
            <span className="text-[11px] font-semibold uppercase tracking-[0.22em] text-gold-ink/70">{t('مكتبة الحكايات', language)}</span>
          </div>
          <div>
            <div className="mb-5 h-px w-16 bg-gold-soft" />
            <h2 className="max-w-xs text-3xl font-semibold leading-[1.45] text-brand-on">{t('حكاية في كل مساء', language)}</h2>
            <p className="mt-4 max-w-sm leading-8 text-brand-on/75">{t('قصص موثّقة، بلغة هادئة، لكل أفراد الأسرة.', language)}</p>
            <div className="mt-6 flex flex-wrap gap-2 text-xs font-semibold text-gold-ink/85">
              <span className="rounded-full border border-brand-on/15 bg-brand-on/10 px-3 py-1.5">{t('مراجعة علمية', language)}</span>
              <span className="rounded-full border border-brand-on/15 bg-brand-on/10 px-3 py-1.5">{t('قراءة قصيرة', language)}</span>
              <span className="rounded-full border border-brand-on/15 bg-brand-on/10 px-3 py-1.5">{t('محتوى عائلي', language)}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function LoadingState() {
  const language = useSiteLanguage();
  return <div className="grid min-h-48 place-items-center text-sm text-ink-muted" role="status">{t('جارٍ تحميل المحتوى…', language)}</div>;
}

/*
 * Loaders for the card grids. They reproduce the real card geometry (same
 * aspect ratio, same paddings) so the space is already taken when the data
 * arrives: the footer and the sections below no longer jump by several
 * hundred pixels when a list replaces its loading state.
 */
function StoryCardSkeleton() {
  return (
    <div className="ds-card flex h-full flex-col overflow-hidden" aria-hidden="true">
      <div className="aspect-[3/4] w-full animate-pulse bg-surface-soft" />
      <div className="flex flex-1 flex-col p-4 sm:p-5">
        <div className="h-3 w-24 rounded-full bg-surface-soft" />
        <div className="mt-3 h-4 w-4/5 rounded-full bg-surface-soft" />
        <div className="mt-2 h-3 w-full rounded-full bg-surface-soft" />
        <div className="mt-auto flex items-end justify-between gap-3 pt-6">
          <div className="h-3 w-20 rounded-full bg-surface-soft" />
          <div className="h-9 w-9 rounded-full bg-surface-soft" />
        </div>
      </div>
    </div>
  );
}

function BookCardSkeleton() {
  return (
    <div className="overflow-hidden rounded-3xl border border-line bg-surface" aria-hidden="true">
      <div className="aspect-[1.2] w-full animate-pulse bg-surface-soft" />
      <div className="p-5">
        <div className="h-4 w-3/4 rounded-full bg-surface-soft" />
        <div className="mt-3 h-3 w-full rounded-full bg-surface-soft" />
        <div className="mt-2 h-3 w-2/3 rounded-full bg-surface-soft" />
        <div className="mt-5 h-4 w-20 rounded-full bg-surface-soft" />
      </div>
    </div>
  );
}

export function StoryGridSkeleton({ count = 3, className = '' }: { count?: number; className?: string }) {
  return (
    <div className={`grid gap-5 ${className}`} role="status" aria-busy="true">
      {Array.from({ length: count }, (_, index) => <StoryCardSkeleton key={index} />)}
    </div>
  );
}

export function BookGridSkeleton({ count = 3 }: { count?: number }) {
  return (
    <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3" role="status" aria-busy="true">
      {Array.from({ length: count }, (_, index) => <BookCardSkeleton key={index} />)}
    </div>
  );
}

/*
 * Story detail: same two-column hero and card stack as StoryPage, tall enough
 * that the footer stays below the fold while the chunk or the API loads.
 */
export function StoryDetailSkeleton() {
  const language = useSiteLanguage();
  return (
    <div role="status" aria-busy="true">
      <span className="sr-only">{t('جارٍ تحميل المحتوى…', language)}</span>
      <div aria-hidden="true">
      <div className="mt-6 grid items-start gap-10 sm:mt-10 lg:grid-cols-[minmax(0,0.78fr)_minmax(0,1.22fr)] lg:gap-14">
        <div className="aspect-[3/4] w-full animate-pulse rounded-[2rem] bg-surface-soft" />
        <div>
          <div className="h-3 w-24 rounded-full bg-surface-soft" />
          <div className="mt-4 space-y-3">
            <div className="h-11 w-full rounded-2xl bg-surface-soft sm:h-14" />
            <div className="h-11 w-4/5 rounded-2xl bg-surface-soft sm:h-14" />
          </div>
          <div className="mt-5 space-y-2">
            <div className="h-4 w-full rounded-full bg-surface-soft" />
            <div className="h-4 w-2/3 rounded-full bg-surface-soft" />
          </div>
          <div className="mt-5 h-4 w-56 max-w-full rounded-full bg-surface-soft" />
          <div className="mt-8 flex flex-wrap gap-3">
            <div className="h-12 w-44 rounded-full bg-surface-soft" />
            <div className="h-12 w-32 rounded-full bg-surface-soft" />
          </div>
        </div>
      </div>
      <div className="mt-12 grid gap-4 sm:grid-cols-2">
        {Array.from({ length: 4 }, (_, index) => <div key={index} className="h-24 rounded-2xl bg-surface-soft" />)}
      </div>
      </div>
    </div>
  );
}

/*
 * Compact pages (auth, cart, pricing, policies…): one card, tall enough to
 * keep the footer below the fold until the real page replaces it.
 */
export function PanelSkeleton() {
  const language = useSiteLanguage();
  return (
    <div role="status" aria-busy="true" className="mx-auto min-h-[90vh] w-full max-w-2xl">
      <span className="sr-only">{t('جارٍ تحميل المحتوى…', language)}</span>
      <div aria-hidden="true">
      <div className="h-3 w-28 rounded-full bg-surface-soft" />
      <div className="mt-4 h-10 w-2/3 max-w-full rounded-2xl bg-surface-soft" />
      <div className="mt-4 h-4 w-full rounded-full bg-surface-soft" />
      <div className="mt-8 rounded-3xl border border-line bg-surface p-6">
        <div className="h-5 w-40 rounded-full bg-surface-soft" />
        <div className="mt-5 space-y-3">
          {Array.from({ length: 4 }, (_, index) => <div key={index} className="h-11 w-full rounded-xl bg-surface-soft" />)}
        </div>
        <div className="mt-6 h-12 w-44 rounded-full bg-surface-soft" />
      </div>
      </div>
    </div>
  );
}

export function ErrorState({ message }: { message: string }) {
  const language = useSiteLanguage();
  return <div className="rounded-2xl border border-danger bg-danger-soft p-5 text-sm leading-7 text-danger" role="alert">{t(message, language)}</div>;
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <div className="rounded-3xl border border-line bg-surface/70 px-6 py-12 text-center text-ink-muted">{children}</div>;
}

export type ReaderPreferences = {
  size: 's' | 'm' | 'l' | 'xl';
  spacing: 'compact' | 'normal' | 'airy';
  width: 'narrow' | 'wide';
  images: boolean;
  focus: boolean;
};

export const defaultReaderPreferences: ReaderPreferences = { size: 'm', spacing: 'normal', width: 'narrow', images: true, focus: false };

export type ReaderBlock =
  | { id?: number; type: 'text'; text: string }
  | { id?: number; type: 'quote'; text: string; reference?: string }
  | {
    id?: number;
    type: 'image';
    image: { url: string; thumbUrl?: string; width?: number; height?: number };
    alt?: string;
    caption?: string;
    credit?: string;
    layout?: 'full' | 'wide';
    decorative?: boolean;
  };

export function readReaderPreferences(): ReaderPreferences {
  try {
    const raw = window.localStorage.getItem('reader-preferences');
    if (!raw) return defaultReaderPreferences;
    const parsed = JSON.parse(raw) as Partial<ReaderPreferences>;
    return {
      size: ['s', 'm', 'l', 'xl'].includes(String(parsed.size)) ? parsed.size as ReaderPreferences['size'] : 'm',
      spacing: ['compact', 'normal', 'airy'].includes(String(parsed.spacing)) ? parsed.spacing as ReaderPreferences['spacing'] : 'normal',
      width: parsed.width === 'wide' ? 'wide' : 'narrow',
      images: parsed.images !== false,
      focus: parsed.focus === true
    };
  } catch {
    return defaultReaderPreferences;
  }
}

/** Shown once per browser, never again on the stories the reader opens next. */
export const READER_MODE_HINT_KEY = 'reader-mode-hint-seen';

export function readReaderModeHintSeen() {
  try {
    return window.localStorage.getItem(READER_MODE_HINT_KEY) === '1';
  } catch {
    return true;
  }
}

export function readStoredReadingTheme(): 'light' | 'reading' | 'dark' | null {
  try {
    const stored = window.localStorage.getItem('reader-theme');
    if (stored === 'dark' || stored === 'reading' || stored === 'sepia') return stored === 'sepia' ? 'reading' : stored;
  } catch {
    /* ignore */
  }
  return null;
}

export type DonationCampaignSummary = {
  id: number;
  slug: string;
  title: string;
  description: string;
  goalAmount: number | string;
  raisedAmount: number | string;
  currency: string;
  startsAt?: string | null;
  endsAt?: string | null;
  paypalEnabled?: boolean;
};

/**
 * Response of a donation checkout: an embedded card session (paid on this
 * site), or a PayPal approval URL that still opens on PayPal.
 */
export type DonationCheckoutResponse = {
  donationId: number;
  amount?: string | number;
  clientSecret?: string;
  sessionId?: string;
  checkoutUrl?: string;
  recurring?: boolean;
};

/**
 * Opens the on-site card form for an embedded session, or follows the PayPal
 * approval URL. Returns false when the server sent neither.
 */
export function startDonationPayment(
  response: DonationCheckoutResponse,
  details: { amount: number; currency: string; campaignTitle?: string | null },
  openEmbedded: (request: DonationCheckoutRequest) => void
) {
  if (response.clientSecret && response.sessionId) {
    openEmbedded({
      donationId: response.donationId,
      sessionId: response.sessionId,
      clientSecret: response.clientSecret,
      amount: Number(response.amount ?? details.amount),
      currency: details.currency.toUpperCase(),
      campaignTitle: details.campaignTitle ?? null,
      recurring: response.recurring === true
    });
    return true;
  }
  if (response.checkoutUrl) {
    window.location.assign(response.checkoutUrl);
    return true;
  }
  return false;
}

export type DonationCampaignDetail = {
  id: number;
  slug: string;
  status: string;
  title: string;
  description: string;
  summary?: string;
  coverImage?: string | null;
  bannerImage?: string | null;
  currency: string;
  goalAmount: string | number;
  raisedAmount: string | number;
  targetUnits?: number | null;
  sponsoredUnits?: number | null;
  unitName?: string;
  costPerUnit?: string | number | null;
  totalCost?: string | number | null;
  donorCount?: number | null;
  amountPercent?: number | null;
  canDonate?: boolean;
  allowCustomAmount?: boolean;
  allowRecurring?: boolean;
  allowAnonymous?: boolean;
  paypalEnabled?: boolean;
  minAmount?: string | number | null;
  maxAmount?: string | number | null;
  startsAt?: string | null;
  endsAt?: string | null;
  linked?: {
    story?: { slug: string; title: string } | null;
    book?: { slug: string; title: string } | null;
    collection?: { slug: string; title: string } | null;
  } | null;
  tiers?: Array<{ id: number; amount: string | number; units?: number | null; label: string; isActive?: boolean }>;
  items?: Array<{ id: number; book?: { slug: string; title: string; cover?: string | null } | null; label: string; quantityTarget: number; unitCost?: string | number | null; quantitySponsored: number; quantityDistributed: number }>;
  places?: Array<{ id: number; name: string; type?: string; city?: string | null; country?: string | null; plannedQuantity: number; status: string; distributionDate?: string | null; notes?: string | null; reportText?: string | null; images?: string[]; consentConfirmed?: boolean }>;
  updates?: Array<{ id: number; title: string; body: string; images?: string[]; publishedAt: string }>;
  supporters?: Array<{ name: string; units?: number | null; date?: string | null }>;
};

export type PublicEvent = { id: number; slug: string; title: string; rules: string; startsAt: string; endsAt: string; quizId: number | null; winnerDisplayName?: string | null; winnerAnnouncement?: string };
export type LeaderboardEntry = { rank: number; displayName: string; score: number };
export type CartItem = {
  id: number;
  kind?: 'book' | 'mystery_box';
  bookId: number | null;
  mysteryBoxId?: number | null;
  slug: string;
  title: string;
  cover: string | null;
  format: 'ebook' | 'print' | 'mystery_box';
  quantity: number;
  unitPrice: number;
  currency: string;
  stockQuantity: number | null;
  language: string | null;
  languages: string[];
  alreadyOwned: boolean;
  ownedLanguages: string[];
  available: boolean;
  requiresShipping?: boolean;
  requiresDigitalConsent?: boolean;
  lineTotalMinor: number;
};

export type CartPayload = {
  items: CartItem[];
  itemCount: number;
  hasPhysical: boolean;
  hasBooks?: boolean;
  hasPrint?: boolean;
  hasMysteryBox?: boolean;
  shippingAtCheckout?: boolean;
  shippingLegacy?: boolean;
  shippingCountries?: string[];
  shippingFees?: Record<string, number>;
  shippingCountry?: string | null;
  shippingCountryAllowed?: boolean;
  paypalEnabled?: boolean;
  currency: string;
  subtotalMinor: number;
  shippingMinor: number;
  totalMinor: number;
  subtotal: string;
  shipping: string;
  total: string;
};

type GuestCartLine = { bookId: number; quantity: number; format?: BookFormat; language?: string };
export const GUEST_CART_KEY = 'islamic-stories-guest-cart';
const PREFERRED_SHIPPING_COUNTRY_KEY = 'islamic-stories-shipping-country';

/** Country picked on a book page, reused as the cart's delivery country. */
export function readPreferredShippingCountry() {
  try {
    return (window.localStorage.getItem(PREFERRED_SHIPPING_COUNTRY_KEY) || '').trim().toUpperCase();
  } catch {
    return '';
  }
}

export function storePreferredShippingCountry(country: string) {
  try {
    if (country) window.localStorage.setItem(PREFERRED_SHIPPING_COUNTRY_KEY, country);
    else window.localStorage.removeItem(PREFERRED_SHIPPING_COUNTRY_KEY);
  } catch {
    /* storage may be unavailable; the cart still asks for the country */
  }
}

export function readGuestCart(): GuestCartLine[] {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(GUEST_CART_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter((line) => Number.isSafeInteger(line?.bookId) && line.bookId > 0).map((line) => ({
      bookId: Number(line.bookId),
      quantity: Math.max(1, Math.min(20, Number(line.quantity) || 1)),
      ...(line.format === 'print' || line.format === 'ebook' ? { format: line.format as BookFormat } : {}),
      ...(typeof line.language === 'string' ? { language: line.language } : {})
    })) : [];
  } catch {
    return [];
  }
}

export function writeGuestCart(lines: GuestCartLine[]) {
  window.localStorage.setItem(GUEST_CART_KEY, JSON.stringify(lines.slice(0, 50)));
  window.dispatchEvent(new Event('cart:changed'));
}

/** Selects one cart line: a book can be there as a printed copy and per PDF language. */
export function cartLinePath(item: CartItem) {
  if (item.format === 'mystery_box') return `/cart/items/mystery-box/${item.mysteryBoxId}`;
  const params = new URLSearchParams({ format: item.format });
  if (item.format === 'ebook' && item.language) params.set('language', item.language);
  return `/cart/items/${item.bookId}?${params.toString()}`;
}

export const emptyCart: CartPayload = {
  items: [], itemCount: 0, hasPhysical: false, hasBooks: false, hasPrint: false, hasMysteryBox: false,
  shippingLegacy: false, shippingCountries: [], shippingFees: {}, shippingCountryAllowed: true, paypalEnabled: false, currency: 'EUR',
  subtotalMinor: 0, shippingMinor: 0, totalMinor: 0,
  subtotal: '0.00', shipping: '0.00', total: '0.00'
};

export function countryLabel(code: string, language: SiteLanguage) {
  try {
    return new Intl.DisplayNames([language], { type: 'region' }).of(code) || code;
  } catch {
    return code;
  }
}

export type ReaderAuthMode = 'login' | 'register';

export type SubscriptionPlan = {
  id: number;
  name: string;
  slug: string;
  price: number | string;
  currency: string;
  interval: 'month' | 'year';
  features: string[];
  translations?: PlanTranslations;
  isFamily: boolean;
  isActive: boolean;
};

export function AdminLoginPage() {
  const navigate = useLocalizedNavigate();
  const language = useSiteLanguage();
  const { user, isLoading, adminLogin, verifyAdminCode, verifyAdminTwoFactor } = useStoryAuth();
  const [stage, setStage] = useState<'credentials' | 'code' | 'twoFactor'>('credentials');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (isLoading) return <main className="p-12 text-center">{t('جارٍ التحقق من الجلسة…', language)}</main>;
  if (user) return <Navigate to={['ADMIN', 'SUPER_ADMIN', 'EDITOR', 'REVIEWER'].includes(user.role) ? '/admin' : '/admin/login'} replace />;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (stage === 'credentials') {
        setMessage(await adminLogin(email, password));
        setStage('code');
      } else if (stage === 'code') {
        const result = await verifyAdminCode(email, code);
        if (result?.requiresTwoFactor) {
          setCode('');
          setStage('twoFactor');
        } else {
          navigate('/admin', { replace: true });
        }
      } else {
        await verifyAdminTwoFactor(code);
        navigate('/admin', { replace: true });
      }
    } catch (caught) {
      setError(localizeAuthError(caught, language));
    } finally {
      setBusy(false);
    }
  }

  return <main className="grid min-h-screen place-items-center bg-surface-soft px-5 py-12">
    <div className="w-full max-w-lg rounded-[2rem] border border-line bg-surface p-8 shadow-lift">
      <a href={import.meta.env.VITE_CLIENT_URL || '/'} className="text-sm font-semibold text-brand-ink">{t('Voir le site public', language)}</a>
      <span className="mt-8 grid h-12 w-12 place-items-center rounded-2xl bg-brand-soft text-brand-ink"><ShieldCheck size={23} /></span>
      <h1 className="mt-5 text-2xl font-semibold text-brand-ink">{t('Connexion administrateur', language)}</h1>
      <p className="mt-2 leading-7 text-ink-muted">{stage === 'twoFactor' ? t('أدخل رمز التطبيق المكوّن من 6 أرقام.', language) : t('La connexion nécessite votre mot de passe puis le code envoyé à votre adresse administrateur.', language)}</p>
      {message && <p className="mt-5 rounded-xl bg-brand-soft p-3 text-sm text-brand-ink" role="status">{message}</p>}
      {error && <div className="mt-5"><ErrorState message={error} /></div>}
      <form onSubmit={submit} className="mt-7 space-y-4">
        <label className="block space-y-2 text-sm font-semibold text-ink">{t('Adresse e-mail', language)}<input type="email" required readOnly={stage !== 'credentials'} value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="username" dir="ltr" className="w-full rounded-xl border border-line px-4 py-3 text-left outline-none focus:border-line read-only:bg-surface-soft" /></label>
        {stage === 'credentials' && <label className="block space-y-2 text-sm font-semibold text-ink">{t('Mot de passe', language)}<input type="password" required value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" className="w-full rounded-xl border border-line px-4 py-3 outline-none focus:border-line" /></label>}
        {stage === 'code' && <label className="block space-y-2 text-sm font-semibold text-ink">{t('Code de vérification', language)}<input required inputMode="numeric" pattern="[0-9]{8}" maxLength={8} value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))} dir="ltr" className="w-full rounded-xl border border-line px-4 py-3 text-center tracking-[0.5em] outline-none focus:border-line" /></label>}
        {stage === 'twoFactor' && <label className="block space-y-2 text-sm font-semibold text-ink">{t('رمز التطبيق (2FA)', language)}<input required inputMode="numeric" pattern="[0-9]{6}" maxLength={6} value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))} dir="ltr" className="w-full rounded-xl border border-line px-4 py-3 text-center tracking-[0.5em] outline-none focus:border-line" /></label>}
        <button disabled={busy} className="w-full rounded-full bg-brand px-5 py-3 font-semibold text-brand-on disabled:opacity-50">{busy ? t('Vérification…', language) : stage === 'credentials' ? t('Envoyer le code de connexion', language) : stage === 'twoFactor' ? t('تحقق', language) : t('Ouvrir le tableau de bord', language)}</button>
      </form>
    </div>
  </main>;
}

type AdminSubscription = ReaderSubscription & {
  stripeSubscriptionId: string | null;
  user: { id: number; firstName: string; lastName: string; email: string };
};

type ShippedEmailState = {
  status: 'pending' | 'sent' | 'failed';
  attempts: number;
  scheduledAt: string | null;
  sentAt: string | null;
  updatedAt: string | null;
};

type AdminStoreOrder = {
  id: number;
  currency: string;
  total: number | string;
  createdAt: string;
  fulfillmentStatus: 'unfulfilled' | 'processing' | 'shipped' | 'delivered';
  shippedAt?: string | null;
  trackingNumber: string | null;
  shippingAddress: {
    name: string;
    line1: string;
    line2?: string;
    city: string;
    postalCode: string;
    country: string;
    phone: string;
  } | null;
  customer: { firstName: string; lastName: string; email: string } | null;
  downloads?: Array<{
    orderItemId: number;
    canDownload: boolean;
    downloadCount: number;
    downloadLimit: number | null;
    revokedAt: string | null;
  }>;
  items: Array<{ id: number; quantity: number; title: string; format: 'print' | 'ebook' | null }>;
};

const fulfillmentLabels: Record<AdminStoreOrder['fulfillmentStatus'], string> = {
  unfulfilled: 'بانتظار التجهيز',
  processing: 'قيد التجهيز',
  shipped: 'تم الشحن',
  delivered: 'تم التسليم'
};
const fulfillmentOrder: AdminStoreOrder['fulfillmentStatus'][] = ['unfulfilled', 'processing', 'shipped', 'delivered'];

const shippedEmailLabels: Record<SiteLanguage, {
  title: string;
  pending: string;
  sent: string;
  failed: string;
  none: string;
  resend: string;
  resending: string;
  sentAt: string;
  attempts: string;
  queuedNotice: string;
  resendError: string;
}> = {
  ar: {
    title: 'بريد الشحن',
    pending: 'في الانتظار',
    sent: 'تم الإرسال',
    failed: 'فشل',
    none: 'لم يُرسل',
    resend: 'إعادة إرسال البريد',
    resending: 'جارٍ الإرسال…',
    sentAt: 'أُرسل في',
    attempts: 'المحاولات',
    queuedNotice: 'تمت جدولة إعادة إرسال بريد الشحن للطلب رقم {id}.',
    resendError: 'تعذر إعادة إرسال بريد الشحن.'
  },
  en: {
    title: 'Shipping email',
    pending: 'Pending',
    sent: 'Sent',
    failed: 'Failed',
    none: 'Not queued',
    resend: 'Resend email',
    resending: 'Resending…',
    sentAt: 'Sent on',
    attempts: 'Attempts',
    queuedNotice: 'Shipping email resend queued for order #{id}.',
    resendError: 'Could not resend the shipping email.'
  },
  fr: {
    title: 'E-mail d’expédition',
    pending: 'En attente',
    sent: 'Envoyé',
    failed: 'Échec',
    none: 'Non envoyé',
    resend: 'Renvoyer l’e-mail',
    resending: 'Renvoi…',
    sentAt: 'Envoyé le',
    attempts: 'Tentatives',
    queuedNotice: 'Renvoi de l’e-mail d’expédition mis en file pour la commande #{id}.',
    resendError: 'Impossible de renvoyer l’e-mail d’expédition.'
  }
};

export function AdminStoreOrdersPage() {
  const language = useSiteLanguage();
  const { user, isLoading } = useStoryAuth();
  const [reloadKey, setReloadKey] = useState(0);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<number, { fulfillmentStatus: AdminStoreOrder['fulfillmentStatus']; trackingNumber: string }>>({});
  const [grantDrafts, setGrantDrafts] = useState<Record<number, { orderItemId: number | null; reason: string }>>({});
  const [grantBusyId, setGrantBusyId] = useState<number | null>(null);
  const [shippedEmails, setShippedEmails] = useState<Record<number, ShippedEmailState | null>>({});
  const [resendingEmailId, setResendingEmailId] = useState<number | null>(null);
  const { data: orders, loading, error: loadError } = useRemote<{ items: AdminStoreOrder[] }>(`/admin/store-orders?refresh=${reloadKey}`);
  const orderIds = (orders?.items || []).map((order) => order.id).join(',');
  const canManageOrders = Boolean(user && ['ADMIN', 'SUPER_ADMIN'].includes(user.role));

  useEffect(() => {
    if (!canManageOrders) return;
    if (!orderIds) {
      setShippedEmails({});
      return;
    }
    let active = true;
    api.get<{ statuses: Record<string, ShippedEmailState | null> }>(
      `/admin/store-orders/shipped-email-statuses?orderIds=${encodeURIComponent(orderIds)}`
    ).then((response) => {
      if (active) setShippedEmails((response?.statuses || {}) as Record<number, ShippedEmailState | null>);
    }).catch(() => {
      if (active) setShippedEmails({});
    });
    return () => { active = false; };
  }, [canManageOrders, orderIds, reloadKey]);

  if (isLoading) return translateTree(<main className="p-8"><LoadingState /></main>, language);
  if (!user) return <Navigate to={`/${language}/admin/login`} replace />;
  if (!['ADMIN', 'SUPER_ADMIN'].includes(user.role)) return <Navigate to={`/${language}/admin`} replace />;

  async function saveOrder(order: AdminStoreOrder) {
    const draft = drafts[order.id] || {
      fulfillmentStatus: order.fulfillmentStatus,
      trackingNumber: order.trackingNumber || ''
    };
    setBusyId(order.id);
    setError(null);
    setNotice(null);
    try {
      await api.patch(`/admin/store-orders/${order.id}/fulfillment`, {
        fulfillmentStatus: draft.fulfillmentStatus === 'unfulfilled' ? undefined : draft.fulfillmentStatus,
        trackingNumber: draft.trackingNumber.trim() || null
      });
      setNotice(`تم تحديث تجهيز الطلب رقم ${order.id}.`);
      setReloadKey((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'تعذر تحديث الطلب.');
    } finally {
      setBusyId(null);
    }
  }

  async function resendShippedEmail(order: AdminStoreOrder) {
    setResendingEmailId(order.id);
    setError(null);
    setNotice(null);
    try {
      const response = await api.post<{ orderId: number; queued: boolean; shippedEmail: ShippedEmailState | null }>(
        `/admin/store-orders/${order.id}/resend-shipped-email`,
        {}
      );
      const nextState = response?.shippedEmail || null;
      setShippedEmails((value) => ({ ...value, [order.id]: nextState }));
      setNotice(shippedEmailLabels[language].queuedNotice.replace('{id}', String(order.id)));
      setReloadKey((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : shippedEmailLabels[language].resendError);
    } finally {
      setResendingEmailId(null);
    }
  }

  // A paid e-book line should have its entitlement already; this is the manual
  // repair when the webhook created the order but not the right to download.
  async function grantEntitlement(order: AdminStoreOrder, orderItemId: number, reason: string) {
    setGrantBusyId(order.id);
    setError(null);
    setNotice(null);
    try {
      await api.post(`/admin/store-orders/${order.id}/entitlements/grant`, {
        orderItemId,
        reason: reason.trim()
      });
      setNotice(`تم منح حق التحميل للطلب رقم ${order.id}.`);
      setGrantDrafts((value) => ({ ...value, [order.id]: { orderItemId: null, reason: '' } }));
      setReloadKey((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'تعذر منح حق التحميل.');
    } finally {
      setGrantBusyId(null);
    }
  }

  return translateTree(<main><Container className="max-w-7xl space-y-6">
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div><h1 className="text-2xl font-semibold text-brand-ink">الطلبات</h1><p className="mt-2 text-ink-muted">طلبات الكتب الورقية والإلكترونية، الشحن وحقوق التنزيل.</p></div>
      <button onClick={() => setReloadKey((value) => value + 1)} className="rounded-xl border border-line px-4 py-2 text-sm font-semibold text-brand-ink">تحديث</button>
    </div>
    {error && <div className="mt-6"><ErrorState message={error} /></div>}{loadError && <div className="mt-6"><ErrorState message={loadError} /></div>}{notice && <p className="mt-5 rounded-xl bg-brand-soft p-4 text-sm text-brand-ink" role="status">{notice}</p>}
    <section className="mt-8 space-y-4">
      {loading && <LoadingState />}
      {!loading && !loadError && !orders?.items.length && <EmptyState>لا توجد طلبات ورقية مدفوعة تحتاج إلى تجهيز.</EmptyState>}
      {orders?.items.map((order) => {
        const draft = drafts[order.id] || {
          fulfillmentStatus: order.fulfillmentStatus,
          trackingNumber: order.trackingNumber || ''
        };
        const ebookItems = order.items.filter((item) => item.format === 'ebook');
        const activeItemIds = new Set((order.downloads || [])
          .filter((entry) => entry.canDownload)
          .map((entry) => entry.orderItemId));
        const grantableItems = ebookItems.filter((item) => !activeItemIds.has(item.id));
        const grantDraft = grantDrafts[order.id] || { orderItemId: null, reason: '' };
        const grantItemId = grantDraft.orderItemId || grantableItems[0]?.id || null;
        const shippedEmail = shippedEmails[order.id] || null;
        const canResendShippedEmail = Boolean(order.shippedAt) || ['shipped', 'delivered'].includes(order.fulfillmentStatus);
        const showShippedEmail = canResendShippedEmail || Boolean(shippedEmail);
        const shippingCopy = shippedEmailLabels[language];
        const shippingStatusLabel = shippedEmail?.status === 'sent' ? shippingCopy.sent
          : shippedEmail?.status === 'pending' ? shippingCopy.pending
            : shippedEmail?.status === 'failed' ? shippingCopy.failed
              : shippingCopy.none;
        const shippingStatusTone = shippedEmail?.status === 'sent' ? 'bg-brand-soft text-brand-ink'
          : shippedEmail?.status === 'pending' ? 'bg-gold-soft text-gold-ink'
            : shippedEmail?.status === 'failed' ? 'bg-red-50 text-red-700'
              : 'border border-line bg-surface text-ink-muted';
        return <article key={order.id} className="rounded-2xl border border-line bg-surface p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div><h2 className="font-semibold text-brand-ink">طلب رقم {order.id} · {formatPrice(order.total, order.currency, language)}</h2><p className="mt-1 text-sm text-ink-muted">{order.customer?.firstName} {order.customer?.lastName} · {order.customer?.email}</p><p className="mt-1 text-xs text-ink-muted">{new Date(order.createdAt).toLocaleDateString(language)}</p></div>
            <div className="flex flex-wrap items-center gap-2">
              <RouterLink to={`/${language}/admin/documents?entityType=order&entityId=${order.id}`} className="rounded-full border border-line px-3 py-1 text-xs font-semibold text-brand-ink">{t('المستندات', language)}</RouterLink>
              <span className="rounded-full bg-gold-soft px-3 py-1 text-xs font-semibold text-gold-ink">{fulfillmentLabels[order.fulfillmentStatus]}</span>
            </div>
          </div>
          <ul className="mt-4 list-inside list-disc text-sm text-ink">{order.items.map((item, index) => <li key={`${order.id}-${index}`}>{item.title} × {item.quantity}</li>)}</ul>
          {order.shippingAddress && <div className="mt-4 rounded-xl bg-surface-soft p-4 text-sm leading-7 text-ink"><p className="font-semibold text-brand-ink">{order.shippingAddress.name} · {order.shippingAddress.phone}</p><p>{order.shippingAddress.line1}{order.shippingAddress.line2 ? `، ${order.shippingAddress.line2}` : ''}</p><p>{order.shippingAddress.postalCode} {order.shippingAddress.city}، {order.shippingAddress.country}</p></div>}
          <div className="mt-4 flex flex-wrap items-end gap-3">
            <label className="text-sm font-semibold text-ink">حالة التجهيز<select value={draft.fulfillmentStatus} onChange={(event) => setDrafts((value) => ({ ...value, [order.id]: { ...draft, fulfillmentStatus: event.target.value as AdminStoreOrder['fulfillmentStatus'] } }))} className="mt-1 block rounded-xl border border-line px-3 py-2">{fulfillmentOrder.map((status) => <option key={status} value={status} disabled={fulfillmentOrder.indexOf(status) < fulfillmentOrder.indexOf(order.fulfillmentStatus)}>{fulfillmentLabels[status]}</option>)}</select></label>
            <label className="min-w-52 flex-1 text-sm font-semibold text-ink">رقم التتبع<input dir="ltr" value={draft.trackingNumber} onChange={(event) => setDrafts((value) => ({ ...value, [order.id]: { ...draft, trackingNumber: event.target.value } }))} className="mt-1 block w-full rounded-xl border border-line px-3 py-2 text-left" /></label>
                          <button onClick={() => saveOrder(order)} disabled={busyId === order.id || (draft.fulfillmentStatus === order.fulfillmentStatus && draft.trackingNumber === (order.trackingNumber || ''))} className="rounded-full bg-brand px-5 py-2.5 text-sm font-semibold text-brand-on disabled:opacity-50">{busyId === order.id ? 'جارٍ الحفظ…' : 'حفظ التحديث'}</button>
          </div>
          {showShippedEmail && <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface-soft p-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-brand-ink">{shippingCopy.title}</span>
              <span className={`rounded-full px-3 py-1 text-xs font-semibold ${shippingStatusTone}`}>{shippingStatusLabel}</span>
              {shippedEmail?.status === 'sent' && shippedEmail.sentAt && <span className="text-xs text-ink-muted">{shippingCopy.sentAt} {new Date(shippedEmail.sentAt).toLocaleString(language)}</span>}
              {shippedEmail && shippedEmail.status !== 'sent' && shippedEmail.attempts > 0 && <span className="text-xs text-ink-muted">{shippingCopy.attempts}: {shippedEmail.attempts}</span>}
            </div>
            {canResendShippedEmail && <button type="button" onClick={() => void resendShippedEmail(order)} disabled={resendingEmailId === order.id} className="rounded-full border border-line bg-surface px-4 py-2 text-sm font-semibold text-brand-ink disabled:opacity-50">{resendingEmailId === order.id ? shippingCopy.resending : shippingCopy.resend}</button>}
          </div>}
          {!!grantableItems.length && <div className="mt-4 rounded-xl bg-surface-soft p-4">
            <p className="text-sm font-semibold text-brand-ink">منح حق تحميل يدوي</p>
            <p className="mt-1 text-xs text-ink-muted">للدفع الناجح الذي لم يُنشئ حق تحميل. السبب مطلوب ويُسجّل في التدقيق.</p>
            <div className="mt-3 flex flex-wrap items-end gap-3">
              <label className="text-sm font-semibold text-ink">سطر الكتاب<select value={grantItemId ?? ''} onChange={(event) => setGrantDrafts((value) => ({ ...value, [order.id]: { ...grantDraft, orderItemId: Number(event.target.value) } }))} className="mt-1 block rounded-xl border border-line px-3 py-2">{grantableItems.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
              <label className="min-w-56 flex-1 text-sm font-semibold text-ink">السبب<input value={grantDraft.reason} maxLength={500} onChange={(event) => setGrantDrafts((value) => ({ ...value, [order.id]: { ...grantDraft, reason: event.target.value } }))} className="mt-1 block w-full rounded-xl border border-line px-3 py-2" /></label>
              <button onClick={() => grantItemId && void grantEntitlement(order, grantItemId, grantDraft.reason)} disabled={grantBusyId === order.id || !grantItemId || grantDraft.reason.trim().length < 3} className="rounded-full border border-line px-5 py-2.5 text-sm font-semibold text-brand-ink disabled:opacity-50">{grantBusyId === order.id ? 'جارٍ المنح…' : 'منح الحق'}</button>
            </div>
          </div>}
          {!!ebookItems.length && !grantableItems.length && <p className="mt-4 rounded-xl bg-surface-soft p-4 text-sm text-brand-ink">حق التحميل ممنوح مسبقًا لكل أسطر هذا الطلب؛ لا حاجة إلى منح يدوي.</p>}
        </article>;
      })}
    </section>
  </Container></main>, language);
}

export function AdminSubscriptionsPage() {
  const language = useSiteLanguage();
  const { user, isLoading } = useStoryAuth();
  const [reloadKey, setReloadKey] = useState(0);
  const [statusDrafts, setStatusDrafts] = useState<Record<number, ReaderSubscription['status']>>({});
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [planDraft, setPlanDraft] = useState<PlanDraft>(emptyPlanDraft);
  const [editingPlanId, setEditingPlanId] = useState<number | null>(null);
  const [planBusy, setPlanBusy] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const { data: subscriptions, loading, error: loadError } = useRemote<AdminSubscription[]>(`/admin/subscriptions?refresh=${reloadKey}`);
  const { data: plans, loading: plansLoading, error: plansLoadError } = useRemote<SubscriptionPlan[]>(`/admin/plans?refresh=${reloadKey}`);

  if (isLoading) return translateTree(<main className="p-8"><LoadingState /></main>, language);
  if (!user) return <Navigate to={`/${language}/admin/login`} replace />;
  if (!['ADMIN', 'SUPER_ADMIN'].includes(user.role)) return <Navigate to={`/${language}/admin`} replace />;

  async function updateManualStatus(id: number) {
    setBusyId(id);
    setError(null);
    setNotice(null);
    try {
      await api.patch(`/admin/subscriptions/${id}`, { status: statusDrafts[id] });
      setNotice('تم تحديث حالة الاشتراك.');
      setReloadKey((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'تعذر تحديث الاشتراك.');
    } finally {
      setBusyId(null);
    }
  }

  async function updateStripeRenewal(id: number, action: 'cancel' | 'resume') {
    setBusyId(id);
    setError(null);
    setNotice(null);
    try {
      await api.post(`/admin/subscriptions/${id}/${action}`, {});
      setNotice(action === 'cancel' ? 'تم إيقاف التجديد لنهاية الفترة المدفوعة.' : 'تم استئناف التجديد.');
      setReloadKey((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'تعذر تحديث الاشتراك.');
    } finally {
      setBusyId(null);
    }
  }

  async function savePlan(event: FormEvent) {
    event.preventDefault();
    setPlanBusy(true);
    setPlanError(null);
    try {
      const payload = {
        name: planDraft.translations.ar.name,
        slug: planDraft.slug,
        price: Number(planDraft.price),
        currency: 'EUR',
        interval: planDraft.interval,
        features: planDraft.translations.ar.features.split('\n').map((feature) => feature.trim()).filter(Boolean),
        translations: Object.fromEntries(planLanguages.map(({ code }) => [code, {
          name: planDraft.translations[code].name,
          features: planDraft.translations[code].features.split('\n').map((feature) => feature.trim()).filter(Boolean)
        }])),
        isFamily: true
      };
      if (editingPlanId) await api.patch(`/admin/plans/${editingPlanId}`, payload);
      else await api.post('/admin/plans', { ...payload, isActive: true });
      setEditingPlanId(null);
      setPlanDraft(emptyPlanDraft());
      setReloadKey((value) => value + 1);
    } catch (caught) {
      setPlanError(caught instanceof Error ? caught.message : 'تعذر إنشاء الباقة.');
    } finally {
      setPlanBusy(false);
    }
  }

  async function togglePlan(plan: SubscriptionPlan) {
    try {
      await api.patch(`/admin/plans/${plan.id}`, { isActive: !plan.isActive });
      setNotice(plan.isActive ? 'تم إيقاف الباقة؛ لن تظهر للمشتركين الجدد.' : 'تم تفعيل الباقة وظهورها للمشتركين الجدد.');
      setReloadKey((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'تعذر تعديل الباقة.');
    }
  }

  function editPlan(plan: SubscriptionPlan) {
    const translationDraft = Object.fromEntries(planLanguages.map(({ code }) => [code, {
      name: plan.translations?.[code]?.name || (code === 'ar' ? plan.name : ''),
      features: plan.translations?.[code]?.features?.join('\n') ||
        (code === 'ar' ? plan.features.join('\n') : '')
    }])) as PlanDraft['translations'];
    setEditingPlanId(plan.id);
    setPlanDraft({
      slug: plan.slug,
      price: String(plan.price),
      interval: plan.interval,
      translations: translationDraft
    });
    setPlanError(null);
  }

  return translateTree(<main><Container className="max-w-7xl space-y-6">
    <div className="flex flex-wrap items-end justify-between gap-4"><div><h1 className="text-2xl font-semibold text-brand-ink">الاشتراكات والباقات</h1><p className="mt-2 text-ink-muted">حالة الوصول تُحدّث من أحداث Stripe، والتعديلات اليدوية متاحة للسجلات غير المرتبطة بمزوّد الدفع.</p></div><button onClick={() => setReloadKey((value) => value + 1)} className="inline-flex items-center gap-2 rounded-xl border border-line px-4 py-2 text-sm font-semibold text-brand-ink"><RefreshCw size={15} /> تحديث</button></div>
    {error && <div className="mt-6"><ErrorState message={error} /></div>}{loadError && <div className="mt-6"><ErrorState message={loadError} /></div>}{notice && <p className="mt-5 rounded-xl bg-brand-soft p-4 text-sm text-brand-ink" role="status">{notice}</p>}
    <section className="mt-9">
      <SectionHeading title="حالة كل مشترك" />
      {loading && <LoadingState />}
      {!loading && !loadError && !subscriptions?.length && <EmptyState>لا توجد اشتراكات بعد.</EmptyState>}
      <div className="space-y-3">{subscriptions?.map((subscription) => {
        const status = statusDrafts[subscription.id] || subscription.status;
        return <article key={subscription.id} className="rounded-2xl border border-line bg-surface p-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div><h2 className="font-semibold text-brand-ink">{subscription.user.firstName} {subscription.user.lastName}</h2><p className="mt-1 text-sm text-ink-muted">{subscription.user.email}</p><p className="mt-2 text-sm text-ink-muted">{subscription.plan ? localizedPlanName(subscription.plan, language) : t('باقة', language)} · {subscription.accessActive ? t('الوصول مفعّل', language) : t('الوصول غير مفعّل', language)}</p></div>
            <div className="flex flex-wrap items-center gap-2"><span className={`rounded-full px-3 py-1 text-xs font-semibold ${subscription.accessActive ? 'bg-brand-soft text-brand-ink' : 'bg-gold-soft text-gold-ink'}`}>{status}</span>{subscription.stripeSubscriptionId ? <span className="text-xs text-ink-muted">Stripe</span> : <select value={status} onChange={(event) => setStatusDrafts((value) => ({ ...value, [subscription.id]: event.target.value as ReaderSubscription['status'] }))} className="rounded-xl border border-line px-3 py-2 text-sm"><option value="incomplete">غير مكتمل</option><option value="active">نشط</option><option value="past_due">متأخر السداد</option><option value="canceled">ملغي</option><option value="unpaid">غير مدفوع</option><option value="paused">متوقف</option><option value="expired">منتهي</option></select>}</div>
          </div>
          {subscription.stripeSubscriptionId ? <div className="mt-4">{subscription.cancelAtPeriodEnd ? <button onClick={() => updateStripeRenewal(subscription.id, 'resume')} disabled={busyId === subscription.id} className="text-sm font-semibold text-brand-ink underline disabled:opacity-50">استئناف التجديد</button> : <button onClick={() => updateStripeRenewal(subscription.id, 'cancel')} disabled={busyId === subscription.id} className="text-sm font-semibold text-danger underline disabled:opacity-50">إيقاف التجديد</button>}</div> : <button onClick={() => updateManualStatus(subscription.id)} disabled={busyId === subscription.id || status === subscription.status} className="mt-4 rounded-full bg-brand px-4 py-2 text-sm font-semibold text-brand-on disabled:opacity-50">{busyId === subscription.id ? 'جارٍ الحفظ…' : 'حفظ الحالة'}</button>}
        </article>;
      })}</div>
    </section>
    <section className="mt-12 grid gap-8 lg:grid-cols-[0.8fr_1.2fr]">
      <div className="rounded-3xl border border-line bg-surface p-6">
        <SectionHeading title={editingPlanId ? 'تعديل الباقة' : 'إنشاء باقة'} />
        {planError && <ErrorState message={planError} />}
        <form onSubmit={savePlan} className="space-y-4">
          <p className="text-sm leading-6 text-ink-muted">أدخل اسم الباقة ومزاياها يدويًا بكل لغة. لا تُنشأ ترجمات تلقائية.</p>
          {planLanguages.map(({ code, label }) => <fieldset key={code} className="space-y-3 rounded-2xl border border-line p-4">
            <legend className="px-2 text-sm font-semibold">{label}</legend>
            <label className="block text-sm font-semibold text-ink">اسم الباقة<input required value={planDraft.translations[code].name} onChange={(event) => setPlanDraft((current) => ({ ...current, translations: { ...current.translations, [code]: { ...current.translations[code], name: event.target.value } } }))} dir={code === 'ar' ? 'rtl' : 'ltr'} className="mt-2 w-full rounded-xl border border-line px-3 py-2.5" /></label>
            <label className="block text-sm font-semibold text-ink">المزايا (ميزة واحدة في كل سطر)<textarea required rows={3} value={planDraft.translations[code].features} onChange={(event) => setPlanDraft((current) => ({ ...current, translations: { ...current.translations, [code]: { ...current.translations[code], features: event.target.value } } }))} dir={code === 'ar' ? 'rtl' : 'ltr'} className="mt-2 w-full rounded-xl border border-line px-3 py-2.5" /></label>
          </fieldset>)}
          <label className="block text-sm font-semibold text-ink">الرابط المختصر (slug)<input required pattern="[a-z0-9]+(?:-[a-z0-9]+)*" value={planDraft.slug} onChange={(event) => setPlanDraft({ ...planDraft, slug: event.target.value })} dir="ltr" className="mt-2 w-full rounded-xl border border-line px-3 py-2.5 text-left" /></label>
          <div className="grid grid-cols-2 gap-3"><label className="text-sm font-semibold text-ink">السعر باليورو<input required type="number" min="0.01" step="0.01" value={planDraft.price} onChange={(event) => setPlanDraft({ ...planDraft, price: event.target.value })} className="mt-2 w-full rounded-xl border border-line px-3 py-2.5" /></label><label className="text-sm font-semibold text-ink">الفترة<select value={planDraft.interval} onChange={(event) => setPlanDraft({ ...planDraft, interval: event.target.value as 'month' | 'year' })} className="mt-2 w-full rounded-xl border border-line px-3 py-2.5"><option value="month">شهرية</option><option value="year">سنوية</option></select></label></div>
          <div className="flex gap-3">
            <button disabled={planBusy} className="flex-1 rounded-full bg-brand px-5 py-3 font-semibold text-brand-on disabled:opacity-50">{planBusy ? 'جارٍ الحفظ…' : editingPlanId ? 'حفظ الباقة' : 'إنشاء الباقة'}</button>
            {editingPlanId && <button type="button" onClick={() => { setEditingPlanId(null); setPlanDraft(emptyPlanDraft()); }} className="rounded-full border border-line px-5 py-3 font-semibold">{t('إلغاء', language)}</button>}
          </div>
        </form>
      </div>
      <div><SectionHeading title="الباقات المنشورة" /><div className="space-y-3">{plansLoading && <LoadingState />}{plansLoadError && <ErrorState message={plansLoadError} />}{plans?.map((plan) => <article key={plan.id} className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-line bg-surface p-5"><div><h3 className="font-semibold text-brand-ink">{localizedPlanName(plan, language)}</h3><p className="mt-1 text-sm text-ink-muted">{formatPrice(plan.price, plan.currency, language)} / {t(plan.interval === 'month' ? 'شهر' : 'سنة', language)}</p></div><div className="flex items-center gap-3"><button onClick={() => editPlan(plan)} className="text-sm font-semibold text-brand-ink underline">{t('تعديل', language)}</button><button onClick={() => togglePlan(plan)} className="text-sm font-semibold text-danger underline">{t(plan.isActive ? 'إيقاف الباقة' : 'تفعيل الباقة', language)}</button></div></article>)}</div></div>
    </section>
  </Container></main>, language);
}
