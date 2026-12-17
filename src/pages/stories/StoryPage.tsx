// Page extraite de StoryPlatform.tsx : chargée à la demande depuis App.tsx.
import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Check, ChevronLeft, ChevronDown, CircleHelp, Clock3, LockKeyhole, ShieldCheck, Share2, Sparkles } from 'lucide-react';
import { useStoryAuth } from '@/contexts/StoryAuthContext';
import { api } from '@/lib/api';
import { translateText as t, SiteLanguage } from '@/lib/localization';
import { buttonClasses } from '@/components/ui/Button';
import { StoryCard } from '@/components/ui/StoryCard';
import { CoverArt } from '@/components/ui/CoverArt';
import { pluralMinutes, pluralParts } from '@/lib/plural';
import { useSiteLanguage } from '@/hooks/useLanguage';
import { SiteLayout, StoryPartStatus, readingOrderCopy, retentionCopy, Link, ReadingProgressEntry, ProfileSummary, StorySummary, useRemote, Container, StoryDetailSkeleton, ErrorState } from './StoryPlatform';
import { SubscriptionPlansDialog } from './SubscriptionPlansDialog';
import { FavoriteButton } from '@/components/FavoriteButton';

export function StoryDetailPage() {
  const { slug = '' } = useParams();
  const language = useSiteLanguage();
  const { user } = useStoryAuth();
  const { data: story, loading, error } = useRemote<StorySummary>(`/stories/${encodeURIComponent(slug)}`);
  const { data: readingProgress } = useRemote<ReadingProgressEntry[]>(user ? '/reading-progress' : '');
  const parts = story?.parts || [];
  const publishedParts = parts.filter((part) => part.status !== 'coming_soon');
  const upcoming = story?.upcomingPart || null;
  const completedCount = story?.progress?.completedCount
    ?? publishedParts.filter((part) => part.status === 'completed').length;
  const totalParts = story?.progress?.totalParts ?? publishedParts.length;
  const finished = Boolean(story?.progress?.finished);
  const newPartAvailable = Boolean(story?.progress?.newPartAvailable);
  const started = completedCount > 0;
  const totalMinutes = publishedParts.reduce((total, part) => total + (part.estimatedReadingMinutes || 0), 0);
  const progressPercent = totalParts ? Math.max(0, Math.min(100, Math.round((completedCount / totalParts) * 100))) : 0;
  const lastPart = publishedParts[publishedParts.length - 1];
  const currentPart = parts.find((part) => part.status === 'current');
  // The server keeps the finished progress but locks premium parts again once the
  // subscription lapses: never offer "read again" on content the reader lost.
  const planLocked = Boolean(user) && !currentPart && parts.some((part) => part.status === 'locked_subscription');
  const order = readingOrderCopy(language);
  const { data: profile } = useRemote<ProfileSummary>(user && started ? '/me/profile-summary' : '');
  const { data: libraryStories } = useRemote<StorySummary[]>('/stories?limit=100');
  const readIds = new Set((readingProgress || []).filter((entry) => entry.completedParts?.length).map((entry) => entry.storyId));

  const nextStory = (libraryStories || []).find((candidate) => candidate.id !== story?.id && !readIds.has(candidate.id))
    || (libraryStories || []).find((candidate) => candidate.id !== story?.id);

  const sameCollectionStories = (libraryStories || []).filter((candidate) => candidate.id !== story?.id &&
    !readIds.has(candidate.id) && candidate.collection?.id === story?.collection?.id);
  const sameTypeStories = (libraryStories || []).filter((candidate) => candidate.id !== story?.id &&
    !readIds.has(candidate.id) && candidate.type === story?.type);
  const unreadRecommendationPool = [...sameCollectionStories, ...sameTypeStories, ...(libraryStories || []).filter((candidate) =>
    candidate.id !== story?.id && !readIds.has(candidate.id))]
    .filter((candidate, index, all) => all.findIndex((entry) => entry.id === candidate.id) === index);
  const recommendationPool = unreadRecommendationPool.length
    ? unreadRecommendationPool
    : (libraryStories || []).filter((candidate) => candidate.id !== story?.id);
  const recommendations = recommendationPool.slice(0, 6);

  const retention = retentionCopy(language);
  const playableVideos = (story?.videos || []).filter((video) => Boolean(video.videoUrl || video.mediaAssetId));
  const [shareNotice, setShareNotice] = useState('');
  const [plansOpen, setPlansOpen] = useState(false);

  useEffect(() => {
    if (!story) return;
    const brand = t('حكايات إسلامية', language);
    document.title = `${story.title} · ${brand}`;
    const setMeta = (selector: string, attribute: string, key: string, value: string) => {
      if (!value) return;
      let node = document.head.querySelector<HTMLMetaElement>(selector);
      if (!node) {
        node = document.createElement('meta');
        node.setAttribute(attribute, key);
        document.head.appendChild(node);
      }
      node.setAttribute('content', value);
    };
    setMeta('meta[name="description"]', 'name', 'description', story.summary);
    setMeta('meta[property="og:title"]', 'property', 'og:title', story.title);
    setMeta('meta[property="og:description"]', 'property', 'og:description', story.summary);
    setMeta('meta[property="og:type"]', 'property', 'og:type', 'article');
    setMeta('meta[property="og:image"]', 'property', 'og:image', story.socialImage || story.cover || '');
    setMeta('meta[name="twitter:card"]', 'name', 'twitter:card', 'summary_large_image');
    setMeta('meta[name="twitter:image"]', 'name', 'twitter:image', story.socialImage || story.cover || '');
  }, [story, language]);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setShareNotice(t('تم نسخ الرابط', language));
    } catch {
      setShareNotice(t('تعذر المشاركة تلقائيًا. انسخ الرابط من شريط العنوان.', language));
    }
  }

  const sourceLabel = story?.sourceBadge === 'quran_verse'
    ? t('من القرآن الكريم', language)
    : story?.sourceBadge === 'authentic_hadith'
      ? t('من السنة النبوية', language)
      : t('قصة موثقة', language);
  // The main button always points to the first part the reader may open and has
  // not finished yet; a finished story offers the quiz or the next episode.
  const primaryHref = planLocked
    ? '/membership'
    : finished
    ? `/stories/${story?.slug}/read/${lastPart?.partNumber || 1}#quiz`
    : currentPart
      ? `/stories/${story?.slug}/read/${currentPart.partNumber}`
      : user && user.role === 'READER' && !currentPart
        ? '/membership'
        : `/stories/${story?.slug}/read/1`;
  const primaryLabel = planLocked
    ? t('افتح الحكاية بالاشتراك', language)
    : finished
    ? t('أعد القراءة', language)
    : currentPart
      ? started
        ? `${t('تابع القراءة', language)} — ${t('الجزء', language)} ${currentPart.partNumber}`
        : t('ابدأ القراءة', language)
      : t('افتح الحكاية بالاشتراك', language);
  const waitingForNextEpisode = finished && Boolean(upcoming) && !planLocked;
  // The quiz follows the part content: no paywall bypass through the quiz card.
  const quizUnlocked = finished && !planLocked;

  return (
    <SiteLayout>
      <main>
        <Container className="py-7 sm:py-12">
          <nav aria-label={t('مسار التصفح', language)} className="flex flex-wrap items-center gap-2 text-[0.8125rem] text-ink-muted">
            <Link to="/stories" className="hover:text-brand-ink">{t('القصص', language)}</Link>
            {story?.collection?.title && (
              <>
                <span aria-hidden="true" className="text-ink-faint">/</span>
                <Link to={`/collections/${story.collection.slug}`} className="hover:text-brand-ink">{story.collection.title}</Link>
              </>
            )}
          </nav>

          {loading && <StoryDetailSkeleton />}
          {error && <div className="mt-8"><ErrorState message={error} /></div>}

          {story && (
            <>
              <section className="story-hero mt-6 grid items-start gap-10 sm:mt-10 lg:grid-cols-[minmax(0,0.78fr)_minmax(0,1.22fr)] lg:gap-14">
                <div className="w-full">
                  <div className="cover-frame">
                    <CoverArt
                      title={story.title}
                      cover={story.heroImage || story.cover}
                      variants={story.coverVariants}
                      seed={story.id}
                      priority
                      showTitle
                      sizes="(min-width: 1024px) 340px, 90vw"
                      className="h-full w-full"
                    />
                  </div>
                  {story.imageCredit && <p className="mt-3 text-center text-xs text-ink-faint lg:text-start">{t('حقوق الصورة', language)}: {story.imageCredit}</p>}
                </div>

                <div className="min-w-0">
                  <p className="ds-eyebrow">{sourceLabel}</p>
                  <h1 dir="auto" className="font-display mt-3 text-[2.6rem] leading-[1.28] text-ink sm:text-[3.5rem] sm:leading-[1.2]">{story.title}</h1>
                  <div className="mt-3"><FavoriteButton targetType="story" targetId={story.id} language={language} /></div>
                  <p dir="auto" className="mt-4 line-clamp-2 max-w-[38rem] font-reading text-[1.375rem] leading-[1.9] text-ink-muted">{story.summary || story.hook}</p>

                  <p className="mt-5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm text-ink-muted">
                    {parts.length > 0 && <span>{pluralParts(parts.length, language)}</span>}
                    {totalMinutes > 0 && <><span aria-hidden="true">·</span><span>{pluralMinutes(totalMinutes, language)}</span></>}
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1.5 text-ink">
                      <ShieldCheck size={14} className="text-brand-ink" aria-hidden="true" />
                      {story.reviewerName ? t('مراجعة علمية', language) : t('مراجعة موثوقة', language)}
                    </span>
                  </p>

                  {newPartAvailable && (
                    <p className="mt-5 inline-flex items-center gap-1.5 rounded-full bg-gold-soft px-3 py-1 text-xs font-semibold text-gold-ink">
                      <Sparkles size={13} aria-hidden="true" /> {order.newPart}
                    </p>
                  )}
                  <div className="mt-8 flex items-center gap-3">
                    {waitingForNextEpisode ? (
                      <span className={buttonClasses({ size: 'lg', variant: 'secondary', className: 'cursor-default' })}>
                        <Clock3 size={17} aria-hidden="true" /> {order.comingSoon}
                      </span>
                    ) : planLocked ? (
                      <button type="button" onClick={() => setPlansOpen(true)} className={buttonClasses({ size: 'lg' })}>
                        {primaryLabel}
                        <ChevronLeft size={17} className="ltr:rotate-180" aria-hidden="true" />
                      </button>
                    ) : (
                      <Link to={primaryHref} className={buttonClasses({ size: 'lg' })}>
                        {primaryLabel}
                        {!finished && <ChevronLeft size={17} className="ltr:rotate-180" aria-hidden="true" />}
                      </Link>
                    )}
                    <button
                      type="button"
                      onClick={() => void copyLink()}
                      aria-label={t('نسخ رابط الحكاية', language)}
                      title={t('نسخ رابط الحكاية', language)}
                      className="grid h-12 w-12 shrink-0 place-items-center rounded-full border border-line text-ink-muted transition hover:border-line-strong hover:text-ink"
                    >
                      <Share2 size={17} aria-hidden="true" />
                    </button>
                  </div>
                  {shareNotice && <p role="status" className="mt-2 text-xs text-ink-muted">{shareNotice}</p>}
                </div>
              </section>

              <div className="star-divider my-10 sm:my-14" aria-hidden="true">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                  <path d="M12 2.6 14.6 7.4 20 8.2 16.1 12 17 17.4 12 14.8 7 17.4 7.9 12 4 8.2 9.4 7.4Z" stroke="currentColor" strokeWidth="1.1" strokeLinejoin="round" />
                </svg>
              </div>

              <section aria-labelledby="journey-heading" className="ds-card theme-card p-5 sm:p-7">
                <div className="flex flex-wrap items-baseline justify-between gap-3">
                  <h2 id="journey-heading" className="font-display text-[1.375rem] font-semibold text-ink">{t('رحلة القراءة', language)}</h2>
                  <p className="text-sm text-ink-muted">
                    {completedCount} {t('من', language)} {totalParts} {t('أجزاء', language)}
                    {upcoming && <span> · +1 {t('قريبًا', language)}</span>}
                    {finished && !upcoming && !planLocked && <span className="text-success"> · {t('مكتملة', language)}</span>}
                  </p>
                </div>
                {user && parts.length > 0 && (
                  <div className="mt-3 h-1 w-full overflow-hidden rounded-full bg-surface-sunken" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progressPercent} aria-label={t('تقدّم القراءة', language)}>
                    <div className="h-full rounded-full bg-brand transition-[width] duration-300" style={{ width: `${progressPercent}%` }} />
                  </div>
                )}

                <ol className="journey mt-5">
                  {parts.map((part) => {
                    const status: StoryPartStatus = part.status
                      ?? (part.accessible === false ? 'locked_subscription' : 'available');
                    const done = status === 'completed';
                    const current = status === 'current';
                    const coming = status === 'coming_soon';
                    const lockedByOrder = status === 'locked_sequence';
                    const lockedByPlan = status === 'locked_subscription';
                    const needsAccount = status === 'login_required';
                    const position = publishedParts.findIndex((candidate) => candidate.id === part.id);
                    const previousNumber = position > 0 ? publishedParts[position - 1].partNumber : Math.max(1, part.partNumber - 1);
                    const state = done ? 'done' : current ? 'current' : 'locked';
                    return (
                      <li
                        key={part.id}
                        className="journey-row"
                        data-state={state}
                        aria-current={current ? 'step' : undefined}
                      >
                        <span className="journey-dot" aria-hidden="true">
                          {done ? <Check size={17} /> : coming ? <Clock3 size={15} /> : current ? part.partNumber : <LockKeyhole size={15} />}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="journey-title flex flex-wrap items-baseline gap-x-2" dir="auto">
                            <span className={`font-semibold text-ink ${current ? 'text-[1.0625rem]' : ''}`}>
                              {t('الجزء', language)} {part.partNumber} — {part.title}
                            </span>
                          </p>
                          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.8125rem] text-ink-muted">
                            {coming ? (
                              <span className="inline-flex items-center gap-1">
                                <Clock3 size={12} aria-hidden="true" />
                                {part.expectedAt ? order.releasesOn(part.expectedAt) : order.comingSoon}
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1">
                                <Clock3 size={12} aria-hidden="true" /> ≈ {pluralMinutes(part.estimatedReadingMinutes, language)}
                              </span>
                            )}
                            {(done || current) && <span aria-hidden="true">·</span>}
                            {done && <span className="text-success">{t('اكتمل', language)}</span>}
                            {current && <span>{order.nextPart}</span>}
                            {coming && part.teaser && <span dir="auto" className="line-clamp-1">· {part.teaser}</span>}
                          </p>
                        </div>
                        <div className="journey-actions shrink-0 self-center">
                          {coming ? (
                            <span className="inline-flex min-h-11 items-center rounded-full border border-line px-3.5 text-xs font-semibold text-ink-muted">
                              {order.comingSoon}
                            </span>
                          ) : lockedByOrder ? (
                            <button type="button" disabled aria-disabled="true" className="inline-flex min-h-11 cursor-not-allowed items-center rounded-full border border-line px-3.5 text-xs font-semibold text-ink-faint">
                              {order.finishFirst(previousNumber)}
                            </button>
                          ) : lockedByPlan ? (
                            <button type="button" onClick={() => setPlansOpen(true)} className="inline-flex min-h-11 items-center rounded-full border border-line px-3.5 text-xs font-semibold text-ink-muted hover:text-ink">
                              {t('افتح بالاشتراك', language)}
                            </button>
                          ) : needsAccount ? (
                            <Link to="/login" className="inline-flex min-h-11 items-center rounded-full border border-line px-3.5 text-xs font-semibold text-brand-ink">
                              {t('سجّل الدخول', language)}
                            </Link>
                          ) : (
                            <Link
                              to={`/stories/${story.slug}/read/${part.partNumber}`}
                              className={`inline-flex min-h-11 items-center gap-1.5 rounded-full px-4 text-xs font-semibold transition ${
                                current ? 'bg-brand text-brand-on hover:bg-brand-strong' : 'border border-line text-brand-ink hover:bg-brand-soft'
                              }`}
                            >
                              {done ? t('أعد القراءة', language) : current ? t('متابعة', language) : t('ابدأ', language)}
                            </Link>
                          )}
                        </div>
                      </li>
                    );
                  })}
                  <li className="journey-row" data-state={quizUnlocked ? 'todo' : 'locked'}>
                    <span className="journey-dot" aria-hidden="true">
                      {quizUnlocked ? <CircleHelp size={16} /> : <LockKeyhole size={15} />}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="journey-title font-semibold text-ink">{order.quiz}</p>
                      <p className="mt-1 text-[0.8125rem] text-ink-muted">
                        {quizUnlocked ? t('أجب عن أسئلة قصيرة مستندة إلى مصادر القصة.', language) : t('يُفتح الاختبار بعد إكمال الجزء الأخير', language)}
                      </p>
                    </div>
                    <div className="journey-actions shrink-0 self-center">
                      {quizUnlocked ? (
                        <Link to={`/stories/${story.slug}/read/${lastPart?.partNumber || 1}#quiz`} className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line px-4 text-xs font-semibold text-brand-ink hover:bg-brand-soft">
                          {order.quiz}
                        </Link>
                      ) : (
                        <button type="button" disabled aria-disabled="true" className="inline-flex min-h-11 cursor-not-allowed items-center rounded-full border border-line px-3.5 text-xs font-semibold text-ink-faint">
                          {t('يُفتح لاحقًا', language)}
                        </button>
                      )}
                    </div>
                  </li>
                </ol>

                {user && profile && (
                  <details className="mt-4 border-t border-line pt-3">
                    <summary className="cursor-pointer text-sm text-ink-muted hover:text-ink">
                      {profile.user.points} {retention.points} · {retention.days(profile.streak.current)} · {profile.level.name || profile.level.level}
                    </summary>
                    <div className="mt-3 grid gap-3 sm:grid-cols-3">
                      <div><p className="text-xs text-ink-faint">{retention.points}</p><p className="font-semibold text-ink">{profile.user.points}</p></div>
                      <div><p className="text-xs text-ink-faint">{retention.streakLabel}</p><p className="font-semibold text-ink">{retention.days(profile.streak.current)}</p></div>
                      <div><p className="text-xs text-ink-faint">{retention.level}</p><p className="font-semibold text-ink">{profile.level.name || profile.level.level}</p></div>
                    </div>
                  </details>
                )}
              </section>

              {(!!story.sourceReferences?.length || story.reviewerName) && (
                <details className="mt-8 border-t border-line">
                  <summary className="flex cursor-pointer items-center justify-between gap-3 py-4 text-sm font-semibold text-ink">
                    <span>{t('المصادر والمراجعة', language)}{story.sourceReferences?.length ? ` (${story.sourceReferences.length})` : ''}</span>
                    <ChevronDown size={16} className="text-ink-faint" aria-hidden="true" />
                  </summary>
                  <div className="pb-5">
                    {story.reviewerName && (
                      <p className="text-sm text-ink-muted">
                        {t('راجَعها:', language)} {/administration plateforme/i.test(story.reviewerName) ? t('لجنة المراجعة العلمية', language) : story.reviewerName}
                      </p>
                    )}
                    {!!story.sourceReferences?.length && (
                      <ul className="mt-3 space-y-2 text-sm leading-7 text-ink-muted">
                        {story.sourceReferences.map((source, index) => <li key={`${source.reference}-${index}`}>— {source.reference}</li>)}
                      </ul>
                    )}
                  </div>
                </details>
              )}

              {waitingForNextEpisode && upcoming && (
                <section className="ds-card theme-card mt-8 p-5 sm:p-6">
                  <p className="ds-eyebrow">{order.comingSoon}</p>
                  <h2 dir="auto" className="mt-2 font-display text-lg font-semibold text-ink">
                    {t('الجزء', language)} {upcoming.partNumber} — {upcoming.title}
                  </h2>
                  <p className="mt-1 text-sm text-ink-muted">{order.releasesOn(upcoming.expectedAt)}</p>
                  {upcoming.teaser && <p dir="auto" className="mt-2 text-sm leading-7 text-ink-muted">{upcoming.teaser}</p>}
                </section>
              )}

              <div className="mt-10 grid gap-4">
                <section className="ds-card theme-card p-5">
                  <p className="ds-eyebrow">{t('الحكاية التالية', language)}</p>
                  {nextStory ? (
                    <>
                      <h2 dir="auto" className="mt-2 line-clamp-2 text-base font-semibold text-ink">{nextStory.title}</h2>
                      <p dir="auto" className="mt-1 line-clamp-2 text-sm leading-7 text-ink-muted">{nextStory.hook || nextStory.summary}</p>
                      <Link to={`/stories/${nextStory.slug}`} className={buttonClasses({ variant: 'secondary', size: 'sm', className: 'mt-4' })}>
                        {t('اكتشف الحكاية', language)}
                      </Link>
                    </>
                  ) : (
                    <p className="mt-2 text-sm text-ink-muted">{t('اختر حكاية', language)}</p>
                  )}
                </section>
              </div>

              {!!recommendations.length && (
                <section className="mt-12" aria-labelledby="more-stories">
                  <h2 id="more-stories" className="text-xl font-semibold text-ink">{t('حكايات قد تناسبك', language)}</h2>
                  <div className="ds-scroll-x mt-4 flex gap-4 pb-2">
                    {recommendations.map((candidate) => (
                      <div key={candidate.id} className="w-[16rem] shrink-0 snap-start sm:w-[18rem]">
                        <StoryCard story={candidate} language={language} />
                      </div>
                    ))}
                  </div>
                  <div className="mt-2 text-end">
                    <Link to="/stories" className="text-sm font-semibold text-brand-ink hover:underline">{t('كل الحكايات', language)}</Link>
                  </div>
                </section>
              )}

              {playableVideos.length > 0 && (
                <section id="story-video" className="mt-12" aria-labelledby="watch-story">
                  <h2 id="watch-story" className="text-xl font-semibold text-ink">{t('شاهد الحكاية', language)}</h2>
                  <div className="mt-4 grid gap-4 sm:grid-cols-2">
                    {playableVideos.map((video) => <StoryVideoPlayer key={video.id} video={video} language={language} />)}
                  </div>
                </section>
              )}
            </>
          )}
        </Container>
        <SubscriptionPlansDialog open={plansOpen} onClose={() => setPlansOpen(false)} />
      </main>
    </SiteLayout>
  );
}
function embeddedVideoUrl(source: string) {
  try {
    const url = new URL(source);
    if (url.hostname === 'youtu.be') {
      const id = url.pathname.slice(1);
      return /^[\w-]{11}$/.test(id) ? `https://www.youtube-nocookie.com/embed/${id}` : null;
    }
    if (url.hostname === 'youtube.com' || url.hostname.endsWith('.youtube.com')) {
      const id = url.searchParams.get('v') || url.pathname.match(/^\/embed\/([\w-]{11})$/)?.[1];
      return id && /^[\w-]{11}$/.test(id) ? `https://www.youtube-nocookie.com/embed/${id}` : null;
    }
    if (url.hostname === 'vimeo.com' || url.hostname.endsWith('.vimeo.com')) {
      const id = url.pathname.match(/\/(?:video\/)?(\d+)\/?$/)?.[1];
      return id ? `https://player.vimeo.com/video/${id}` : null;
    }
  } catch {
    return null;
  }
  return null;
}

function StoryVideoPlayer({ video, language }: {
  video: NonNullable<StorySummary['videos']>[number];
  language: SiteLanguage;
}) {
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!video.mediaAssetId) return;
    let active = true;
    let objectUrl: string | null = null;
    api.getBlob(`/media-assets/${video.mediaAssetId}/file`)
      .then((file) => {
        objectUrl = URL.createObjectURL(file);
        if (active) setMediaUrl(objectUrl);
      })
      .catch((caught: unknown) => {
        if (active) setError(caught instanceof Error ? caught.message : 'تعذر تحميل الفيديو.');
      });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [video.mediaAssetId]);

  if (error) return <ErrorState message={error} />;
  const source = video.videoUrl || mediaUrl;
  if (!source) {
    if (!video.mediaAssetId) return null;
    return <div className="ds-skeleton aspect-video w-full rounded-2xl" aria-hidden="true" />;
  }
  const embedUrl = video.videoUrl ? embeddedVideoUrl(video.videoUrl) : null;
  return <article className="space-y-2">
    {embedUrl
      ? <iframe src={embedUrl} title={video.title || `${t('الحلقة', language)} ${video.episodeNumber}`} allow="encrypted-media; picture-in-picture; fullscreen" allowFullScreen loading="lazy" className="aspect-video w-full rounded-2xl bg-black" />
      : <video controls preload="none" className="w-full rounded-2xl bg-black" aria-label={video.title || `${t('الحلقة', language)} ${video.episodeNumber}`}>
          <source src={source} />
          {video.subtitles && <track kind="captions" src={video.subtitles} srcLang={language} label={language.toUpperCase()} default />}
        </video>}
    {video.title && <h3 className="font-semibold text-brand-ink">{video.title}</h3>}
    {video.description && <p className="text-sm leading-6 text-ink-muted">{video.description}</p>}
  </article>;
}

