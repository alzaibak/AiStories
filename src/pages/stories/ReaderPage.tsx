// Page extraite de StoryPlatform.tsx : chargée à la demande depuis App.tsx.
import { useEffect, useRef, useState, FormEvent } from 'react';
import { useParams } from 'react-router-dom';
import { ArrowLeft, ArrowUpLeft, BookOpen, Check, ChevronLeft, ChevronRight, CircleHelp, Clock3, LockKeyhole, Moon, Sun, X, Award, Flame } from 'lucide-react';
import { useStoryAuth } from '@/contexts/StoryAuthContext';
import { ApiError, api } from '@/lib/api';
import { translateText as t } from '@/lib/localization';
import { readStoredSiteTheme, useSiteTheme } from '@/contexts/SiteThemeContext';
import { buttonClasses } from '@/components/ui/Button';
import { StoryCard } from '@/components/ui/StoryCard';
import { useSiteLanguage } from '@/hooks/useLanguage';
import { SiteLayout, formatReadingTime, readingOrderCopy, retentionCopy, Link, Navigate, useLocalizedNavigate, StoryPart, ReadingProgressEntry, CompletionPayload, StorySummary, Quiz, QuizAttempt, QuizResult, Container, LoadingState, ErrorState, ReaderPreferences, ReaderBlock, readReaderPreferences, READER_MODE_HINT_KEY, readReaderModeHintSeen, readStoredReadingTheme } from './StoryPlatform';
import { SubscriptionPlansDialog } from './SubscriptionPlansDialog';

export function ReaderPage() {
  const { slug = '', partNumber = '' } = useParams();
  const number = Number(partNumber);
  const language = useSiteLanguage();
  const { user } = useStoryAuth();
  const navigate = useLocalizedNavigate();
  const { theme: siteTheme, setTheme: setSiteTheme } = useSiteTheme();
  const [readingTheme, setReadingTheme] = useState<'light' | 'reading' | 'dark'>(() => readStoredReadingTheme() || siteTheme);
  const readerThemeTouched = useRef(false);
  const [readingModeHint, setReadingModeHint] = useState(false);
  const [preferences, setPreferences] = useState<ReaderPreferences>(readReaderPreferences);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [scrollProgress, setScrollProgress] = useState(0);
  const [story, setStory] = useState<StorySummary | null>(null);
  const [part, setPart] = useState<(StoryPart & { content: string; endingHook: string; blocks?: ReaderBlock[] }) | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [quiz, setQuiz] = useState<Quiz | null>(null);
  const [attempt, setAttempt] = useState<QuizAttempt | null>(null);
  const [answers, setAnswers] = useState<Record<number, string | string[]>>({});
  const [result, setResult] = useState<QuizResult | null>(null);
  const [quizLocked, setQuizLocked] = useState(false);
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [completedPartsCount, setCompletedPartsCount] = useState(0);
  const [completion, setCompletion] = useState<CompletionPayload | null>(null);

  const [completedPartIds, setCompletedPartIds] = useState<number[]>([]);
  const [lightbox, setLightbox] = useState<{ url: string; alt: string; caption?: string } | null>(null);
  const [accessIssue, setAccessIssue] = useState<{ code: string } | null>(null);
  const [plansOpen, setPlansOpen] = useState(false);
  const [savingFailed, setSavingFailed] = useState(false);
  const [showEndScreen, setShowEndScreen] = useState(false);
  const [recommendations, setRecommendations] = useState<StorySummary[]>([]);
  const [remindersOn, setRemindersOn] = useState(false);
  const endSentinel = useRef<HTMLDivElement | null>(null);
  const autoCompleted = useRef(false);

  // The reading mode is offered once, at the first story the reader opens: a
  // small arrow points at the theme buttons instead of asking again every time.
  useEffect(() => {
    if (readReaderModeHintSeen()) return;
    try {
      window.localStorage.setItem(READER_MODE_HINT_KEY, '1');
    } catch {
      /* ignore */
    }
    // Very first story and no choice saved yet: switch to reading mode once so
    // the reader discovers it, then never again.
    if (!readStoredReadingTheme() && !readStoredSiteTheme()) {
      setReadingTheme('reading');
      setSiteTheme('reading');
    }
    const timer = window.setTimeout(() => setReadingModeHint(true), 900);
    return () => window.clearTimeout(timer);
  }, [setSiteTheme]);

  // Persist an explicit choice without overriding the site theme on first mount.
  useEffect(() => {
    if (!readerThemeTouched.current) {
      readerThemeTouched.current = true;
      return;
    }
    try {
      window.localStorage.setItem('reader-theme', readingTheme);
    } catch {
      /* ignore */
    }
    setSiteTheme(readingTheme);
  }, [readingTheme, setSiteTheme]);

  useEffect(() => {
    try {
      window.localStorage.setItem('reader-preferences', JSON.stringify(preferences));
    } catch {
      /* ignore */
    }
  }, [preferences]);

  // Focus mode: the site header steps aside while reading down.
  useEffect(() => {
    document.body.dataset.readerFocus = preferences.focus ? 'true' : 'false';
    if (!preferences.focus) {
      document.querySelector('.site-header')?.removeAttribute('data-hidden');
    }
    return () => {
      delete document.body.dataset.readerFocus;
      document.querySelector('.site-header')?.removeAttribute('data-hidden');
    };
  }, [preferences.focus]);

  // Which parts are already finished, so the end card only appears once.
  useEffect(() => {
    if (!user) {
      setCompletedPartIds([]);
      setCompletedPartsCount(0);
      return;
    }
    let active = true;
    api.get<ReadingProgressEntry[]>('/reading-progress').then((progress) => {
      if (!active) return;
      const entry = progress.find((item) => item.storyId === Number(story?.id));
      setCompletedPartIds((entry?.completedParts || []).map(Number));
      setCompletedPartsCount((entry?.completedParts || []).length);
    }).catch(() => { /* progress is optional */ });
    return () => { active = false; };
  }, [user, story?.id]);

  useEffect(() => {
    if (!lightbox) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setLightbox(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightbox]);

  useEffect(() => {
    if (!attempt?.timeLimitSeconds) {
      setRemainingSeconds(null);
      return;
    }
    const deadline = new Date(attempt.startedAt).getTime() + attempt.timeLimitSeconds * 1000;
    const updateRemaining = () => setRemainingSeconds(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    updateRemaining();
    const timer = window.setInterval(updateRemaining, 1000);
    return () => window.clearInterval(timer);
  }, [attempt]);

  useEffect(() => {
    const onScroll = () => {
      const height = document.documentElement.scrollHeight - window.innerHeight;
      setScrollProgress(height > 0 ? Math.min(100, Math.max(0, (window.scrollY / height) * 100)) : 0);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    setAccessIssue(null);
    setQuiz(null);
    setQuizLocked(false);
    setSavingFailed(false);
    setShowEndScreen(false);
    autoCompleted.current = false;
    api.get<StorySummary>(`/stories/${encodeURIComponent(slug)}`).then(async (storyResponse) => {
      if (!active) return;
      setStory(storyResponse);
      try {
        const partResponse = await api.get<StoryPart & { content: string; endingHook: string; blocks?: ReaderBlock[] }>(`/stories/${encodeURIComponent(slug)}/parts/${number}`);
        if (!active) return;
        setPart(partResponse);
        try {
          window.localStorage.setItem(`reader-last-part:${storyResponse.id}`, String(partResponse.partNumber));
        } catch {
          /* ignore */
        }
        api.get<Quiz>(`/stories/${encodeURIComponent(slug)}/parts/${number}/quiz`).then((quizResponse) => {
          if (active) setQuiz(quizResponse);
        }).catch((caught: unknown) => {
          if (active && caught instanceof ApiError && caught.code === 'CONTENT_LOCKED') setQuizLocked(true);
        });
      } catch (caught) {
        if (!active) return;
        // A locked part is not an error: the reader gets a calm explanation.
        if (caught instanceof ApiError && caught.code && ['SEQUENCE_LOCKED', 'LOGIN_REQUIRED', 'SUBSCRIPTION_REQUIRED', 'COMING_SOON', 'CONTENT_LOCKED'].includes(caught.code)) {
          setAccessIssue({ code: caught.code });
          setPart(null);
        } else {
          setError(caught instanceof Error ? caught.message : 'تعذر تحميل الجزء.');
        }
      }
    }).catch((caught: unknown) => {
      if (active) setError(caught instanceof Error ? caught.message : 'تعذر تحميل الحكاية.');
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [slug, number, language]);

  // A locked part opens the plans right away, over the reading screen.
  useEffect(() => {
    if (accessIssue && (accessIssue.code === 'SUBSCRIPTION_REQUIRED' || accessIssue.code === 'CONTENT_LOCKED')) {
      setPlansOpen(true);
    }
  }, [accessIssue]);

  // Restore the scroll position of this part, then keep it up to date.
  useEffect(() => {
    if (!story || !part) return;
    const key = `reader-scroll:${story.slug}:${part.partNumber}`;
    let restoreFrame = 0;
    try {
      const saved = Number(window.localStorage.getItem(key));
      if (Number.isSafeInteger(saved) && saved > 0) {
        restoreFrame = window.requestAnimationFrame(() => window.scrollTo({ top: saved, behavior: 'auto' }));
      }
    } catch {
      /* ignore */
    }
    const onScroll = () => {
      try {
        window.localStorage.setItem(key, String(window.scrollY));
      } catch {
        /* ignore */
      }
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (restoreFrame) window.cancelAnimationFrame(restoreFrame);
    };
  }, [story, part]);

  /**
   * Completes the current part on the server. The call is idempotent and is
   * retried once, so a short network glitch never loses the reading position.
   */
  async function completeCurrentPart() {
    if (!user || !story || !part) return null;
    const send = () => api.post<{
      alreadyCompleted: boolean;
      progress: { completedParts: number[]; completedCount: number; totalParts: number };
      nextPart: { id: number; partNumber: number; title: string; estimatedReadingMinutes: number } | null;
      completion: CompletionPayload | null;
      storyFinished: boolean;
      upcomingPart: { partNumber: number; expectedAt: string | null; teaser: string | null } | null;
    }>(`/stories/${encodeURIComponent(slug)}/parts/${part.partNumber}/complete`, {});
    setBusy(true);
    setSavingFailed(false);
    try {
      let response;
      try {
        response = await send();
      } catch {
        response = await send();
      }
      setCompletedPartIds(response.progress.completedParts.map(Number));
      setCompletedPartsCount(response.progress.completedCount);
      if (response.completion) setCompletion(response.completion);
      setStory((current) => current ? {
        ...current,
        upcomingPart: response.upcomingPart
          ? { id: current.upcomingPart?.id || 0, partNumber: response.upcomingPart.partNumber, title: current.upcomingPart?.title || '', ...response.upcomingPart }
          : current.upcomingPart
      } : current);
      return response;
    } catch {
      setSavingFailed(true);
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function continueToNextPart() {
    const response = await completeCurrentPart();
    if (!response) return;
    if (response.nextPart) {
      navigate(`/stories/${story?.slug}/read/${response.nextPart.partNumber}`);
      window.scrollTo({ top: 0, behavior: 'auto' });
      return;
    }
    setShowEndScreen(true);
  }

  async function finishStory() {
    const response = await completeCurrentPart();
    if (response) setShowEndScreen(true);
  }

  async function enableReminders() {
    setBusy(true);
    try {
      await api.patch<{ emailPreferences: { marketing: boolean; reminders: boolean } }>('/account/email-preferences', {
        marketing: user?.emailPreferences?.marketing ?? false,
        reminders: true
      });
      setRemindersOn(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'تعذر تحديث التذكيرات.');
    } finally {
      setBusy(false);
    }
  }

  // Reaching the end of the text and staying there for about two seconds
  // completes the part, exactly like the end-of-part button.
  useEffect(() => {
    if (!user || !part || autoCompleted.current || completedPartIds.includes(part.id)) return;
    const node = endSentinel.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    let timer = 0;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        if (timer) return;
        timer = window.setTimeout(() => {
          timer = 0;
          if (autoCompleted.current) return;
          autoCompleted.current = true;
          void completeCurrentPart();
        }, 2000);
      } else if (timer) {
        window.clearTimeout(timer);
        timer = 0;
      }
    }, { threshold: 0.6 });
    observer.observe(node);
    return () => {
      if (timer) window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [user, part, completedPartIds]);

  useEffect(() => {
    if (user?.emailPreferences?.reminders) setRemindersOn(true);
  }, [user?.emailPreferences?.reminders]);

  // Unread stories for the end-of-story screen.
  useEffect(() => {
    if (!showEndScreen || !story || !user) return;
    let active = true;
    Promise.all([
      api.get<StorySummary[]>('/stories?limit=100'),
      api.get<ReadingProgressEntry[]>('/reading-progress')
    ]).then(([all, progress]) => {
      if (!active) return;
      const readIds = new Set((progress || [])
        .filter((entry) => entry.completedParts?.length)
        .map((entry) => entry.storyId));
      setRecommendations((all || [])
        .filter((candidate) => candidate.id !== story.id && !readIds.has(candidate.id))
        .slice(0, 6));
    }).catch(() => { /* optional */ });
    return () => { active = false; };
  }, [showEndScreen, story?.id, user?.id]);

  async function startQuiz() {
    if (!user) return;
    setBusy(true);
    setError(null);
    try {
      const quizInfo = quiz || await api.get<Quiz>(`/stories/${encodeURIComponent(slug)}/parts/${number}/quiz`);
      const started = await api.post<QuizAttempt>(`/quizzes/${quizInfo.id}/start`, {});
      setQuiz(quizInfo);
      setAttempt(started);
      setAnswers({});
      setResult(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'تعذر بدء الاختبار.');
    } finally {
      setBusy(false);
    }
  }

  async function submitQuiz(event: FormEvent) {
    event.preventDefault();
    if (!quiz || !attempt) return;
    setBusy(true);
    setError(null);
    try {
      const response = await api.post<QuizResult>(`/quizzes/${quiz.id}/attempts`, {
        attemptId: attempt.attemptId,
        answers
      });
      setResult(response);
      setAttempt(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'تعذر إرسال إجاباتك.');
    } finally {
      setBusy(false);
    }
  }

  const order = readingOrderCopy(language);

  if (loading) return <SiteLayout><Container className="py-16"><LoadingState /></Container></SiteLayout>;

  // A locked part is explained calmly, with the way forward, never as an error.
  if (accessIssue) {
    const currentNumber = story?.progress?.currentPartNumber ?? 1;
    const returnTo = `/stories/${slug}/read/${number || 1}`;
    const isLogin = accessIssue.code === 'LOGIN_REQUIRED';
    const isComing = accessIssue.code === 'COMING_SOON';
    const isPlan = accessIssue.code === 'SUBSCRIPTION_REQUIRED' || accessIssue.code === 'CONTENT_LOCKED';
    return (
      <SiteLayout>
        <main>
          <Container className="max-w-xl py-16 text-center sm:py-24">
            <span className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-brand-soft text-brand-ink" aria-hidden="true">
              {isComing ? <Clock3 size={24} /> : <LockKeyhole size={24} />}
            </span>
            <h1 className="font-display mt-6 text-2xl leading-relaxed text-ink">
              {isComing
                ? t('الحلقة القادمة قريبًا', language)
                : isPlan
                  ? t('هذا الجزء متاح للمشتركين.', language)
                  : isLogin
                    ? t('أنشئ حسابًا مجانيًا لمتابعة القراءة', language)
                    : t('أكمل الجزء {n} أولًا', language).replace('{n}', String(Math.max(1, currentNumber)))}
            </h1>
            <p className="mt-3 text-sm leading-7 text-ink-muted">
              {isComing
                ? (story?.upcomingPart?.expectedAt ? order.releasesOn(story.upcomingPart.expectedAt) : t('نعمل عليها الآن.', language))
                : isPlan
                  ? t('اشترك لتتابع هذه الحكاية.', language)
                  : isLogin
                    ? t('تُحفظ قراءتك تلقائيًا بمجرد إنشاء حساب.', language)
                    : t('القراءة بالترتيب تحافظ على تسلسل الحكاية.', language)}
            </p>
            <div className="mt-7 flex flex-wrap justify-center gap-3">
              {isLogin ? (
                <>
                  <Link to={`/login?next=${encodeURIComponent(returnTo)}`} className={buttonClasses({ size: 'md' })}>{t('سجّل الدخول', language)}</Link>
                  <Link to={`/register?next=${encodeURIComponent(returnTo)}`} className={buttonClasses({ variant: 'secondary', size: 'md' })}>{t('إنشاء حساب مجاني', language)}</Link>
                </>
              ) : isPlan ? (
                <button type="button" onClick={() => setPlansOpen(true)} className={buttonClasses({ size: 'md' })}>{t('عرض الاشتراكات', language)}</button>
              ) : isComing ? null : (
                <>
                  <Link to={`/stories/${slug}/read/${currentNumber}`} className={buttonClasses({ size: 'md' })}>
                    {t('تابع إلى الجزء {n}', language).replace('{n}', String(currentNumber))}
                    <ChevronLeft size={17} className="ltr:rotate-180" aria-hidden="true" />
                  </Link>
                  <Link to={`/stories/${slug}/read/1`} className="inline-flex min-h-11 items-center text-sm font-semibold text-ink-muted underline underline-offset-4 hover:text-ink">
                    {t('ابدأ من الجزء الأول', language)}
                  </Link>
                </>
              )}
            </div>
            <div className="mt-8">
              <Link to={`/stories/${slug}`} className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-brand-ink">
                <ArrowLeft size={16} aria-hidden="true" /> {t('العودة إلى الحكاية', language)}
              </Link>
            </div>
          </Container>
          <SubscriptionPlansDialog open={plansOpen} onClose={() => setPlansOpen(false)} />
        </main>
      </SiteLayout>
    );
  }

  if (error && !part) return <SiteLayout><Container className="py-12"><ErrorState message={error} /><Link to={`/stories/${slug}`} className="mt-5 inline-flex items-center gap-2 font-semibold text-brand-ink"><ArrowLeft size={16} /> {t('العودة إلى الحكاية', language)}</Link></Container></SiteLayout>;
  if (!story || !part) return <Navigate to="/stories" replace />;
  const upcomingPart = story.upcomingPart || null;

  const publishedParts = (story.parts || []).filter((candidate) => candidate.status !== 'coming_soon');
  const previous = publishedParts.find((candidate) => candidate.partNumber === number - 1);
  const nextPartEntry = publishedParts.find((candidate) => candidate.partNumber === number + 1);
  const totalParts = publishedParts.length || part.partNumber;
  const partPosition = language === 'fr'
    ? `Partie ${part.partNumber} sur ${totalParts}`
    : language === 'en'
      ? `Part ${part.partNumber} of ${totalParts}`
      : `الجزء ${part.partNumber} من ${totalParts}`;
  const isLastPart = !nextPartEntry;
  const retention = retentionCopy(language);
  const blocks: ReaderBlock[] = part.blocks?.length
    ? part.blocks
    : part.content?.trim()
      ? [{ type: 'text', text: part.content }]
      : [];
  const finishedPart = Boolean(part.id && completedPartIds.includes(part.id)) ||
    (totalParts > 0 && completedPartsCount >= totalParts);

  const sizeOptions: Array<{ value: ReaderPreferences['size']; label: string }> = [
    { value: 's', label: t('صغير', language) },
    { value: 'm', label: t('متوسط', language) },
    { value: 'l', label: t('كبير', language) },
    { value: 'xl', label: t('كبير جدًا', language) }
  ];
  const spacingOptions: Array<{ value: ReaderPreferences['spacing']; label: string }> = [
    { value: 'compact', label: t('مضغوط', language) },
    { value: 'normal', label: t('عادي', language) },
    { value: 'airy', label: t('متباعد', language) }
  ];
  const themeOptions: Array<{ value: 'light' | 'reading' | 'dark'; label: string; Icon: typeof Sun }> = [
    { value: 'light', label: t('فاتح', language), Icon: Sun },
    { value: 'reading', label: t('وضع القراءة', language), Icon: BookOpen },
    { value: 'dark', label: t('داكن', language), Icon: Moon }
  ];
  const widthOptions: Array<{ value: ReaderPreferences['width']; label: string }> = [
    { value: 'narrow', label: t('ضيق', language) },
    { value: 'wide', label: t('واسع', language) }
  ];

  return (
    <SiteLayout>
      <main
        data-reading-theme={readingTheme}
        className="reader-shell"
        data-reader-size={preferences.size}
        data-reader-spacing={preferences.spacing}
        data-reader-width={preferences.width}
        data-reader-images={preferences.images ? 'on' : 'off'}
      >
        <div className="reader-bar">
          <Container className="reader-bar__inner">
            <Link to={`/stories/${story.slug}`} className="inline-flex min-h-11 min-w-0 items-center gap-1.5 pe-1 text-sm font-semibold text-ink-muted hover:text-ink" aria-label={t('العودة إلى الحكاية', language)}>
              <ChevronRight size={17} className="ltr:hidden" aria-hidden="true" />
              <ArrowLeft size={16} className="rtl:hidden" aria-hidden="true" />
              <span className="reader-bar__title">{story.title}</span>
            </Link>
            <span className="reader-bar__spacer" />
            <button
              type="button"
              aria-expanded={settingsOpen}
              aria-label={t('إعدادات القراءة', language)}
              onClick={() => { setSettingsOpen((open) => !open); setReadingModeHint(false); }}
              className={`inline-flex h-11 min-w-11 items-center justify-center rounded-full px-2.5 text-sm font-semibold transition ${settingsOpen ? 'bg-brand-soft text-brand-ink' : 'text-ink-muted hover:bg-surface-soft hover:text-ink'}`}
            >
              <span aria-hidden="true" className="font-sans text-base leading-none">Aa</span>
            </button>
            <button
              type="button"
              aria-pressed={readingTheme !== 'light'}
              aria-label={t(readingTheme === 'light' ? 'التبديل إلى الوضع الداكن' : 'التبديل إلى الوضع الفاتح', language)}
              onClick={() => { setReadingModeHint(false); setReadingTheme(readingTheme === 'light' ? 'dark' : 'light'); }}
              className="grid h-11 w-11 place-items-center rounded-full text-ink-muted transition hover:bg-surface-soft hover:text-ink"
            >
              {readingTheme === 'light' ? <Moon size={17} aria-hidden="true" /> : <Sun size={17} aria-hidden="true" />}
            </button>
          </Container>
          <div className="reader-progress" aria-hidden="true"><span style={{ width: `${scrollProgress}%` }} /></div>
        </div>

        {readingModeHint && (
          <Container className="max-w-5xl">
            <div className="mt-3 flex justify-end">
              <div role="status" className="relative w-full max-w-sm rounded-2xl border border-line bg-surface p-4">
                <span aria-hidden="true" className="absolute -top-1.5 end-6 h-3 w-3 rotate-45 border-s border-t border-line bg-surface" />
                <p className="flex items-center gap-2 text-sm font-semibold text-brand-ink">
                  <ArrowUpLeft size={16} aria-hidden="true" />
                  {t('جرّب وضع القراءة', language)}
                </p>
                <p className="mt-1.5 text-xs leading-6 text-ink-muted">
                  {t('خلفية داكنة دافئة مريحة للعين ونص أوسع للقراءة الطويلة. غيّره متى شئت من الزر أعلى الصفحة.', language)}
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => { setReadingTheme('reading'); setReadingModeHint(false); }}
                    className="rounded-full bg-brand px-4 py-2 text-xs font-semibold text-brand-on"
                  >
                    {t('تفعيل وضع القراءة', language)}
                  </button>
                  <button
                    type="button"
                    onClick={() => setReadingModeHint(false)}
                    className="rounded-full px-3 py-2 text-xs font-semibold text-ink-muted hover:bg-surface-soft"
                  >
                    {t('لاحقًا', language)}
                  </button>
                </div>
              </div>
            </div>
          </Container>
        )}

          {settingsOpen && (
            <Container className="border-t border-line bg-surface py-4">
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <div>
                  <p className="text-xs font-semibold text-ink-faint">{t('حجم الخط', language)}</p>
                  <div className="mt-2 flex flex-wrap gap-1" role="group" aria-label={t('حجم الخط', language)}>
                    {sizeOptions.map(({ value, label }) => (
                      <button key={value} type="button" aria-pressed={preferences.size === value} onClick={() => setPreferences((current) => ({ ...current, size: value }))} className={`min-h-9 rounded-lg px-2.5 text-xs font-semibold ${preferences.size === value ? 'bg-brand-soft text-brand-ink' : 'text-ink-muted hover:bg-surface-soft'}`}>{label}</button>
                    ))}
                  </div>
                </div>
                <div>
                  <p className="text-xs font-semibold text-ink-faint">{t('تباعد الأسطر', language)}</p>
                  <div className="mt-2 flex flex-wrap gap-1" role="group" aria-label={t('تباعد الأسطر', language)}>
                    {spacingOptions.map(({ value, label }) => (
                      <button key={value} type="button" aria-pressed={preferences.spacing === value} onClick={() => setPreferences((current) => ({ ...current, spacing: value }))} className={`min-h-9 rounded-lg px-2.5 text-xs font-semibold ${preferences.spacing === value ? 'bg-brand-soft text-brand-ink' : 'text-ink-muted hover:bg-surface-soft'}`}>{label}</button>
                    ))}
                  </div>
                </div>
                <div>
                  <p className="text-xs font-semibold text-ink-faint">{t('عرض النص', language)}</p>
                  <div className="mt-2 flex flex-wrap gap-1" role="group" aria-label={t('عرض النص', language)}>
                    {widthOptions.map(({ value, label }) => (
                      <button key={value} type="button" aria-pressed={preferences.width === value} onClick={() => setPreferences((current) => ({ ...current, width: value }))} className={`min-h-9 rounded-lg px-2.5 text-xs font-semibold ${preferences.width === value ? 'bg-brand-soft text-brand-ink' : 'text-ink-muted hover:bg-surface-soft'}`}>{label}</button>
                    ))}
                  </div>
                </div>
                <div>
                  <p className="text-xs font-semibold text-ink-faint">{t('المظهر', language)}</p>
                  <div className="mt-2 flex flex-wrap gap-1" role="group" aria-label={t('المظهر', language)}>
                    {themeOptions.map(({ value, label, Icon }) => (
                      <button key={value} type="button" aria-pressed={readingTheme === value} onClick={() => setReadingTheme(value)} className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold ${readingTheme === value ? 'bg-brand-soft text-brand-ink' : 'text-ink-muted hover:bg-surface-soft'}`}>
                        <Icon size={13} aria-hidden="true" /> {label}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <p className="text-xs font-semibold text-ink-faint">{t('إظهار الصور', language)}</p>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={preferences.images}
                    onClick={() => setPreferences((current) => ({ ...current, images: !current.images }))}
                    className={`mt-2 inline-flex min-h-9 items-center gap-2 rounded-lg px-2.5 text-xs font-semibold ${preferences.images ? 'bg-brand-soft text-brand-ink' : 'text-ink-muted hover:bg-surface-soft'}`}
                  >
                    <span aria-hidden="true" className={`relative inline-block h-4 w-7 rounded-full ${preferences.images ? 'bg-brand' : 'bg-line-strong'}`}>
                      <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-all ${preferences.images ? 'start-3.5' : 'start-0.5'}`} />
                    </span>
                    {preferences.images ? t('مفعّل', language) : t('معطّل', language)}
                  </button>
                </div>
                <div>
                  <p className="text-xs font-semibold text-ink-faint">{t('وضع التركيز', language)}</p>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={preferences.focus}
                    onClick={() => setPreferences((current) => ({ ...current, focus: !current.focus }))}
                    className={`mt-2 inline-flex min-h-9 items-center gap-2 rounded-lg px-2.5 text-xs font-semibold ${preferences.focus ? 'bg-brand-soft text-brand-ink' : 'text-ink-muted hover:bg-surface-soft'}`}
                  >
                    <span aria-hidden="true" className={`relative inline-block h-4 w-7 rounded-full ${preferences.focus ? 'bg-brand' : 'bg-line-strong'}`}>
                      <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-all ${preferences.focus ? 'start-3.5' : 'start-0.5'}`} />
                    </span>
                    {preferences.focus ? t('مفعّل', language) : t('معطّل', language)}
                  </button>
                </div>
              </div>
            </Container>
          )}

        <Container className="max-w-5xl pb-28 pt-8 sm:pb-16 sm:pt-10">
          <header className="mx-auto max-w-[46rem] text-center">
            <p className="reader-topbar-title">{partPosition}</p>
            <h1 dir="auto" className="ds-title mt-2 text-2xl leading-relaxed text-ink sm:text-[2rem]">{part.title}</h1>
            <p className="mt-2 inline-flex items-center gap-2 text-xs text-ink-muted">
              <Clock3 size={13} aria-hidden="true" /> {formatReadingTime(part.estimatedReadingMinutes, language)}
            </p>
          </header>

          <div className="star-divider my-7" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
              <path d="M12 2.6 14.6 7.4 20 8.2 16.1 12 17 17.4 12 14.8 7 17.4 7.9 12 4 8.2 9.4 7.4Z" stroke="currentColor" strokeWidth="1.1" strokeLinejoin="round" />
            </svg>
          </div>

          {part.illustrationImage && preferences.images && (
            <figure className="reader-figure mb-9" data-layout="full">
              <div className="reader-figure__frame" data-loaded="true">
                <img
                  src={part.illustrationImage}
                  alt={part.illustrationAlt || ''}
                  width={1200}
                  height={675}
                  loading="lazy"
                  decoding="async"
                />
              </div>
            </figure>
          )}

          <div className="reader-flow">
            {blocks.map((block, index) => {
              if (block.type === 'text') {
                return (
                  <div key={block.id ?? `text-${index}`} dir="auto" className="reader-block-text">
                    {block.text.split(/\n{2,}/).filter(Boolean).map((paragraph, position) => <p key={position}>{paragraph}</p>)}
                  </div>
                );
              }
              if (block.type === 'quote') {
                return (
                  <blockquote key={block.id ?? `quote-${index}`} dir="auto" className="reader-quote">
                    <p>{block.text}</p>
                    {block.reference && <footer>{block.reference}</footer>}
                  </blockquote>
                );
              }
              if (!block.image?.url) return null;
              const caption = block.caption || '';
              return (
                <figure key={block.id ?? `image-${index}`} className="reader-figure" data-layout={block.layout === 'wide' ? 'wide' : 'full'}>
                  <button
                    type="button"
                    className="reader-figure__frame reader-figure__button"
                    data-loaded="false"
                    onClick={() => setLightbox({ url: block.image.url, alt: block.decorative ? '' : block.alt || '', caption })}
                  >
                    <img
                      src={block.image.thumbUrl || block.image.url}
                      srcSet={block.image.thumbUrl ? `${block.image.thumbUrl} 600w, ${block.image.url} 1200w` : undefined}
                      sizes="(min-width: 1024px) 46rem, 100vw"
                      alt={block.decorative ? '' : block.alt || ''}
                      width={block.image.width || 1200}
                      height={block.image.height || 800}
                      loading="lazy"
                      decoding="async"
                      onLoad={(event) => event.currentTarget.parentElement?.setAttribute('data-loaded', 'true')}
                      onError={(event) => event.currentTarget.parentElement?.setAttribute('data-loaded', 'true')}
                    />
                  </button>
                  {(caption || block.credit) && (
                    <figcaption>
                      {caption}
                      {block.credit && <span className="reader-figure__credit block">{t('الصورة', language)}: {block.credit}</span>}
                    </figcaption>
                  )}
                </figure>
              );
            })}
          </div>

          {part.endingHook && (
            <div className="reader-reflect mt-10">
              <p className="reader-reflect__label">{t('تأمّل', language)}</p>
              <p dir="auto">{part.endingHook}</p>
            </div>
          )}

          <div ref={endSentinel} className="mx-auto mt-10 max-w-[46rem] border-t border-line pt-6">
            {user ? (
              <div className="ds-card p-6 sm:p-7">
                {!isLastPart && nextPartEntry ? (
                  <>
                    <p className="ds-eyebrow">{order.nextPart}</p>
                    <p dir="auto" className="mt-2 text-lg font-semibold text-ink">
                      {t('الجزء', language)} {nextPartEntry.partNumber} — {nextPartEntry.title}
                      <span className="ms-2 text-sm font-normal text-ink-muted">· ≈ {formatReadingTime(nextPartEntry.estimatedReadingMinutes || 5, language)}</span>
                    </p>
                    <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-3">
                      <button type="button" onClick={() => void continueToNextPart()} disabled={busy} className={buttonClasses({ size: 'md' })}>
                        {busy ? t('جارٍ الحفظ…', language) : order.continueTo(nextPartEntry.partNumber)}
                        <ChevronLeft size={17} className="ltr:rotate-180" aria-hidden="true" />
                      </button>
                      {previous && (
                        <Link to={`/stories/${slug}/read/${previous.partNumber}`} className="inline-flex min-h-11 items-center text-sm font-semibold text-ink-muted underline decoration-line-strong underline-offset-4 hover:text-ink">
                          {order.previousPart}
                        </Link>
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    <p className="ds-eyebrow">{t('نهاية الحكاية', language)}</p>
                    <p className="mt-2 text-lg font-semibold text-ink">{order.finishStory}</p>
                    <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-3">
                      <button type="button" onClick={() => void finishStory()} disabled={busy} className={buttonClasses({ size: 'md' })}>
                        {busy ? t('جارٍ الحفظ…', language) : order.finishStory}
                      </button>
                      {previous && (
                        <Link to={`/stories/${slug}/read/${previous.partNumber}`} className="inline-flex min-h-11 items-center text-sm font-semibold text-ink-muted underline decoration-line-strong underline-offset-4 hover:text-ink">
                          {order.previousPart}
                        </Link>
                      )}
                    </div>
                  </>
                )}
                {finishedPart && (
                  <p className="mt-3 inline-flex items-center gap-1.5 text-xs font-semibold text-success"><Check size={13} aria-hidden="true" /> {t('اكتمل', language)}</p>
                )}
              </div>
            ) : (
              <div className="ds-card p-5 sm:p-6">
                <p className="text-sm font-semibold text-ink">{order.createAccount}</p>
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <Link to={`/login?next=${encodeURIComponent(`/stories/${slug}/read/${number + 1}`)}`} className={buttonClasses({ size: 'md' })}>{t('سجّل الدخول', language)}</Link>
                  <Link to={`/register?next=${encodeURIComponent(`/stories/${slug}/read/${number + 1}`)}`} className="inline-flex min-h-11 items-center text-sm font-semibold text-ink-muted underline decoration-line-strong underline-offset-4 hover:text-ink">{t('إنشاء حساب مجاني', language)}</Link>
                </div>
                <p className="mt-3 text-xs text-ink-muted">{order.autoSaved}</p>
              </div>
            )}
          </div>

          {savingFailed && (
            <div className="mx-auto mt-4 flex max-w-[46rem] flex-wrap items-center gap-3 rounded-xl bg-surface-soft p-4 text-sm" role="alert">
              <p className="text-ink-muted">{order.tryAgain}</p>
              <button type="button" onClick={() => void completeCurrentPart()} disabled={busy} className="min-h-11 rounded-full border border-line px-4 font-semibold text-brand-ink">
                {t('أعد المحاولة', language)}
              </button>
            </div>
          )}

          {notice && <p role="status" className="calm-toast mx-auto mt-4 flex max-w-[46rem] items-center gap-2 text-sm font-semibold text-success"><Check size={16} aria-hidden="true" /> {notice}</p>}
          {error && <div className="mx-auto mt-4 max-w-[46rem]"><ErrorState message={error} /></div>}

          {showEndScreen && (
            <section className="ds-card theme-card mx-auto mt-10 max-w-[46rem] p-6 sm:p-8">
              {upcomingPart ? (
                <>
                  <p className="ds-eyebrow">{t('نهاية الجزء', language)}</p>
                  <h2 className="ds-title mt-2 text-2xl text-ink">{order.comingSoon}</h2>
                  <p className="mt-1 text-sm text-ink-muted">{order.releasesOn(upcomingPart.expectedAt)}</p>
                  {upcomingPart.teaser && <p dir="auto" className="mt-3 text-sm leading-7 text-ink">{upcomingPart.teaser}</p>}
                  <div className="mt-5">
                    {remindersOn ? (
                      <p className="inline-flex items-center gap-2 text-sm font-semibold text-success"><Check size={15} aria-hidden="true" /> {order.notifyOn}</p>
                    ) : (
                      <button type="button" onClick={() => void enableReminders()} disabled={busy} className={buttonClasses({ size: 'sm' })}>
                        {order.notify}
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <p className="ds-eyebrow">{t('نهاية الحكاية', language)}</p>
                  <h2 className="ds-title mt-2 text-2xl text-ink">{order.bravo}</h2>
                  {completion && (
                    <div className="mt-3">
                      <p className="flex items-center gap-2 text-sm font-semibold text-brand-ink"><Award size={16} aria-hidden="true" /> {completion.pointsGained > 0 ? `+${completion.pointsGained}` : '0'} {retention.points}</p>
                      <p className="mt-1 text-xs text-ink-muted"><Flame size={12} className="inline" aria-hidden="true" /> {retention.days(completion.streak.current)} · {completion.level.name || completion.level.level}</p>
                    </div>
                  )}
                  <div className="mt-5 flex flex-wrap gap-2">
                    {quiz && <a href="#quiz" className={buttonClasses({ size: 'sm' })}><CircleHelp size={15} aria-hidden="true" /> {order.quiz}</a>}
                    <Link to={`/stories/${story.slug}`} className={buttonClasses({ variant: 'secondary', size: 'sm' })}>{retention.back}</Link>
                  </div>
                  {!!recommendations.length && (
                    <div className="mt-7 border-t border-line pt-5">
                      <h3 className="text-base font-semibold text-ink">{order.discover}</h3>
                      <div className="ds-scroll-x mt-3 flex gap-4 pb-2">
                        {recommendations.map((candidate) => (
                          <div key={candidate.id} className="w-[15rem] shrink-0 snap-start">
                            <StoryCard story={candidate} language={language} />
                          </div>
                        ))}
                      </div>
                      <div className="mt-3 text-end">
                        <Link to="/stories" className="text-sm font-semibold text-brand-ink hover:underline">{order.allStories}</Link>
                      </div>
                    </div>
                  )}
                </>
              )}
            </section>
          )}

          {quiz && (
            <section id="quiz" className="mx-auto mt-12 max-w-[46rem] scroll-mt-24 rounded-2xl border border-line bg-surface p-6 sm:p-8">
              <h2 className="text-xl font-semibold text-ink">{t('اختبر فهمك', language)}</h2>
              <p className="mt-1 text-sm leading-7 text-ink-muted">{t('أجب عن أسئلة قصيرة مستندة إلى مصادر القصة.', language)}</p>
              {!user && <div className="mt-5 rounded-xl bg-surface-soft p-4 text-sm leading-7 text-ink-muted">{t('الاختبار متاح للأعضاء المسجلين.', language)} <Link className="font-semibold underline" to="/login">{t('سجّل الدخول', language)}</Link></div>}
              {user && !attempt && !result && <button onClick={startQuiz} disabled={busy} className={buttonClasses({ size: 'sm', className: 'mt-5' })}>{busy ? t('جارٍ التحضير…', language) : t('ابدأ الاختبار', language)}</button>}
              {attempt && quiz && <form onSubmit={submitQuiz} className="mt-6 space-y-7">
                <h3 className="font-semibold text-ink">{quiz.title}</h3>
                {attempt.timeLimitSeconds && <p className={`text-sm ${remainingSeconds === 0 ? 'font-semibold text-danger' : 'text-gold-ink'}`}>{t('الوقت المتبقي', language)}: {remainingSeconds == null ? '--:--' : `${Math.floor(remainingSeconds / 60).toString().padStart(2, '0')}:${(remainingSeconds % 60).toString().padStart(2, '0')}`}{remainingSeconds === 0 && ` — ${t('انتهى الوقت', language)}`}</p>}
                {attempt.questions.map((question, index) => <fieldset key={question.id} className="space-y-3"><legend className="font-semibold leading-7 text-ink">{index + 1}. {question.text}</legend>{question.options.map((option) => {
                  const multiple = question.type === 'multiple_choice';
                  const current = answers[question.id];
                  const checked = multiple ? Array.isArray(current) && current.includes(String(option.id)) : current === String(option.id);
                  return <label key={option.id} className="flex cursor-pointer items-center gap-3 rounded-xl border border-line p-3 text-sm hover:bg-surface-soft"><input type={multiple ? 'checkbox' : 'radio'} name={`question-${question.id}`} checked={checked} onChange={() => setAnswers((currentAnswers) => {
                    if (!multiple) return { ...currentAnswers, [question.id]: String(option.id) };
                    const selected = Array.isArray(currentAnswers[question.id]) ? currentAnswers[question.id] as string[] : [];
                    return { ...currentAnswers, [question.id]: selected.includes(String(option.id)) ? selected.filter((id) => id !== String(option.id)) : [...selected, String(option.id)] };
                  })} />{option.text}</label>;
                })}</fieldset>)}
                <button type="submit" disabled={busy || remainingSeconds === 0 || attempt.questions.some((question) => !answers[question.id] || Array.isArray(answers[question.id]) && !(answers[question.id] as string[]).length)} className={buttonClasses({ size: 'sm' })}>{busy ? t('جارٍ الإرسال…', language) : t('إرسال الإجابات', language)}</button>
              </form>}
              {result && <div className="mt-6">
                <p className={`text-lg font-semibold ${result.passed ? 'text-success' : 'text-gold-ink'}`}>
                  {t('نتيجتك', language)}: {result.score}% {result.passed ? `— ${t('أحسنت!', language)}` : `— ${t('واصل التعلّم', language)}`}
                </p>
                <div className="mt-4 space-y-3">
                  {result.feedback.map((item, index) => <div key={item.questionId} className="rounded-xl bg-surface-soft p-4 text-sm leading-7">
                    <p className="font-semibold text-ink">{index + 1}. {item.correct ? t('إجابة صحيحة', language) : item.correctAnswer ? `${t('الإجابة الصحيحة', language)}: ${item.correctAnswer.join('، ')}` : t('إجابة غير صحيحة', language)}</p>
                    {item.explanation && <p className="mt-1 text-ink-muted">{item.explanation}</p>}
                    {item.source && <p className="mt-1 text-xs text-brand-ink">{t('المصدر', language)}: {item.source}</p>}
                  </div>)}
                </div>
                {result.canRetry && <button onClick={() => { setResult(null); setAttempt(null); void startQuiz(); }} disabled={busy} className={buttonClasses({ variant: 'secondary', size: 'sm', className: 'mt-4' })}>{t('إعادة المحاولة', language)}</button>}
              </div>}
            </section>
          )}

          {quizLocked && <div className="mx-auto mt-8 max-w-[46rem] rounded-2xl bg-surface-soft p-5 text-sm text-ink-muted">{t('هذا الاختبار متاح للمشتركين.', language)} <Link to="/membership" className="font-semibold text-brand-ink underline">{t('عرض الاشتراكات', language)}</Link></div>}
        </Container>

        {/* Sticky actions on small screens. */}
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-paper/95 px-4 py-2 backdrop-blur-sm sm:hidden">
          <div className="flex items-center gap-2">
            {previous && <Link to={`/stories/${slug}/read/${previous.partNumber}`} className="grid h-11 w-11 shrink-0 place-items-center rounded-full border border-line text-ink-muted" aria-label={t('الجزء السابق', language)}><ChevronRight size={18} aria-hidden="true" /></Link>}
            {user ? (
              <button type="button" onClick={() => void (isLastPart ? finishStory() : continueToNextPart())} disabled={busy} className={buttonClasses({ size: 'md', block: true })}>
                {busy ? t('جارٍ الحفظ…', language) : isLastPart ? order.finishStory : order.continueTo(nextPartEntry?.partNumber || number + 1)}
              </button>
            ) : (
              <Link to={`/register?next=${encodeURIComponent(`/stories/${slug}/read/${number + 1}`)}`} className={buttonClasses({ size: 'md', block: true })}>{order.createAccount}</Link>
            )}
          </div>
        </div>

        {lightbox && (
          <div
            className="reader-lightbox"
            role="dialog"
            aria-modal="true"
            aria-label={lightbox.alt || t('الصورة', language)}
            onClick={() => setLightbox(null)}
          >
            <button
              type="button"
              className="reader-lightbox__close"
              aria-label={t('إغلاق', language)}
              onClick={() => setLightbox(null)}
            >
              <X size={20} aria-hidden="true" />
            </button>
            <img src={lightbox.url} alt={lightbox.alt} onClick={(event) => event.stopPropagation()} />
            {lightbox.caption && <p className="mt-3 max-w-[46rem] text-center text-sm text-white/80">{lightbox.caption}</p>}
          </div>
        )}
      </main>
    </SiteLayout>
  );
}
