// Page extraite de StoryPlatform.tsx : chargée à la demande depuis App.tsx.
import { BookOpen, Bookmark, ChevronLeft, Clock3, Heart, Search, ShieldCheck, Sparkles } from 'lucide-react';
import { useStoryAuth } from '@/contexts/StoryAuthContext';
import { translateText as t } from '@/lib/localization';
import { buttonClasses } from '@/components/ui/Button';
import { StoryCard } from '@/components/ui/StoryCard';
import { MysteryBoxCard } from '@/components/mystery-box/MysteryBoxCard';
import { useMysteryBox } from '@/hooks/useMysteryBox';
import { useSiteLanguage } from '@/hooks/useLanguage';
import { SiteLayout, Link, useLocalizedNavigate, StorySummary, BookSummary, useRemote, Container, SectionHeading, BookCard, HeroPanelSkeleton, HeroBrandPanel, StoryGridSkeleton, BookGridSkeleton, ErrorState, EmptyState } from './StoryPlatform';

export function LandingPage() {
  const language = useSiteLanguage();
  const { user, isLoading: authLoading } = useStoryAuth();
  const { data: stories, loading, error } = useRemote<StorySummary[]>('/stories?limit=4');
  const { data: books, loading: booksLoading } = useRemote<BookSummary[]>('/books?limit=3');
  const navigate = useLocalizedNavigate();
  const { box: mysteryBox, loading: mysteryBoxLoading } = useMysteryBox(language);

  return (
    <SiteLayout>
      <main>
        <section className="home-hero relative overflow-hidden text-brand-on">
          <div className="absolute inset-0 opacity-30" style={{ backgroundImage: 'radial-gradient(circle at 85% 20%, rgb(var(--ds-gold-rgb) / .55) 0, transparent 26%), radial-gradient(circle at 12% 90%, rgb(var(--ds-brand-rgb) / .55) 0, transparent 32%)' }} />
          <Container className="relative grid min-h-[570px] gap-12 py-16 md:grid-cols-[1.05fr_0.95fr] md:items-center md:py-24">
            <div>
              <span className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-surface/5 px-4 py-2 text-sm text-gold-ink">
                <Sparkles size={16} /> حكايات من نور الهداية
              </span>
              <h1 className="mt-7 max-w-2xl text-4xl font-semibold leading-[1.45] tracking-tight sm:text-5xl lg:text-6xl">
                قصصٌ تُروى… <span className="text-gold-ink">وقيمٌ تبقى.</span>
              </h1>
              <p className="mt-6 max-w-xl text-base leading-8 text-brand-on/80 sm:text-lg">
                عِش مع قصص الأنبياء والصحابة ومحطات التاريخ الإسلامي، في تجربة قراءة ممتعة وموثوقة لكل أفراد الأسرة.
              </p>
              <div className="mt-9 flex flex-wrap gap-3">
                <Link to="/stories" className={buttonClasses({ variant: 'gold', size: 'lg' })}>
                  {t('ابدأ القراءة', language)}
                  <ChevronLeft size={18} />
                </Link>
                <a href="#start-journey" className={buttonClasses({ variant: 'secondary', size: 'lg', className: 'border-brand-on/30 bg-brand-on/10 text-brand-on hover:border-brand-on/50 hover:bg-brand-on/15' })}>
                  {t('كيف تعمل الحكايات؟', language)}
                </a>
              </div>
              <p className="mt-4 text-sm text-brand-on/70">
                {t('مجاني للبدء', language)} · {t('أجزاء قصيرة', language)} · {t('تقدّمك محفوظ', language)}
              </p>
              <div className="mt-8 flex flex-wrap gap-x-7 gap-y-3 text-sm text-brand-on/80">
                <span className="inline-flex items-center gap-2"><ShieldCheck size={17} /> {t('مراجعة وتوثيق', language)}</span>
                <span className="inline-flex items-center gap-2"><BookOpen size={17} /> {t('أجزاء قصيرة', language)}</span>
                <span className="inline-flex items-center gap-2"><Bookmark size={17} /> {t('تقدّمك محفوظ', language)}</span>
                <span className="inline-flex items-center gap-2"><Heart size={17} /> {t('محتوى عائلي', language)}</span>
              </div>
            </div>
            <div className="relative mx-auto w-full max-w-md">
              {mysteryBoxLoading
                ? <HeroPanelSkeleton />
                : mysteryBox
                  ? <MysteryBoxCard box={mysteryBox} language={language} onBuy={(value) => navigate(`/mystery-box/${value.slug}`)} />
                  : <HeroBrandPanel language={language} />}
            </div>
          </Container>
        </section>

        <section id="start-journey" className="scroll-mt-24 border-b border-line bg-surface-soft py-14 sm:py-20">
          <Container>
            <div className="max-w-2xl">
              <p className="text-sm font-semibold tracking-[0.18em] text-brand-ink">{t('ابدأ من هنا', language)}</p>
              <h2 className="mt-3 text-2xl font-semibold text-ink sm:text-3xl">{t('ثلاث خطوات، وحكاية تبدأ', language)}</h2>
              <p className="mt-3 leading-8 text-ink-muted">{t('لا تحتاج إلى معرفة مسبقة. اختر حكاية، اقرأ جزءًا قصيرًا، وعد متى شئت.', language)}</p>
            </div>
            <ol className="mt-9 grid gap-4 md:grid-cols-3">
              {[
                { icon: Search, title: 'اختر حكاية', body: 'تصفح المكتبة حسب المجموعة، أو ابحث عن موضوع يناسب وقتك واهتمامك.' },
                { icon: Clock3, title: 'اقرأ جزءًا قصيرًا', body: 'كل جزء مصمم لقراءة هادئة في نحو 5 إلى 8 دقائق، دون التزام طويل.' },
                { icon: Bookmark, title: 'احفظ تقدّمك', body: 'أنشئ حسابًا مجانيًا لتحفظ مكانك وتتابع من حيث توقفت في أي وقت.' }
              ].map((step, index) => (
                <li key={step.title} className="ds-card relative flex flex-col gap-3 p-6">
                  <div className="flex items-center justify-between">
                    <span className="grid h-11 w-11 place-items-center rounded-2xl bg-brand-soft text-brand-ink"><step.icon size={20} aria-hidden="true" /></span>
                    <span className="text-sm font-semibold text-ink-faint">{String(index + 1).padStart(2, '0')}</span>
                  </div>
                  <h3 className="text-lg font-semibold text-ink">{t(step.title, language)}</h3>
                  <p className="text-sm leading-7 text-ink-muted">{t(step.body, language)}</p>
                </li>
              ))}
            </ol>
            <div className="mt-7 flex flex-wrap items-center gap-3">
              <Link to="/stories" className={buttonClasses({ size: 'md' })}>
                {t('تصفح الحكايات', language)}
                <ChevronLeft size={17} />
              </Link>
              <Link to="/pricing" className={buttonClasses({ variant: 'secondary', size: 'md' })}>
                {t('ما الذي أحتاجه؟', language)}
              </Link>
            </div>
          </Container>
        </section>

        <Container className="py-16 sm:py-20">
          <SectionHeading eyebrow="اختر رحلتك" title="حكايات لكل قارئ" action={<Link to="/stories" className="text-sm font-semibold text-brand-ink hover:text-brand-ink">كل القصص <ChevronLeft className="inline" size={17} /></Link>} />
          {loading && <StoryGridSkeleton count={4} className="sm:grid-cols-2 lg:grid-cols-4" />}
          {error && <ErrorState message={error} />}
          {!loading && !error && !stories?.length && <EmptyState>نعمل على تجهيز أولى الحكايات المنشورة. عُد إلينا قريبًا.</EmptyState>}
          {!!stories?.length && <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">{stories.map((story) => <StoryCard key={story.id} story={story} />)}</div>}
        </Container>

        <section className="bg-surface-soft py-16 sm:py-20">
          <Container>
            <SectionHeading eyebrow="مكتبة البيت" title="كتب تجمع العائلة" action={<Link to="/books" className="text-sm font-semibold text-brand-ink">زيارة المتجر <ChevronLeft className="inline" size={17} /></Link>} />
            {booksLoading ? <BookGridSkeleton count={3} /> : !books?.length ? <EmptyState>قريبًا، ستجد هنا كتبًا مختارة للصغار والكبار.</EmptyState> : <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">{books.map((book) => <BookCard key={book.id} book={book} />)}</div>}
            <p className="mt-5 text-center text-xs text-ink-muted">استعرض الكتب ثم تابع إلى صفحة الكتاب لإتمام الدفع الآمن عند تفعيل إعدادات Stripe.</p>
          </Container>
        </section>

        {/* Only readers without an account see the invitation to register. */}
        {!authLoading && !user && <Container className="py-16 sm:py-20">
          <div className="grid gap-6 rounded-[2rem] bg-brand p-8 text-brand-on sm:grid-cols-[1fr_auto] sm:items-center sm:p-12">
            <div>
              <p className="text-sm font-semibold text-gold-ink">مساحة آمنة للعائلة</p>
              <h2 className="mt-3 text-2xl font-semibold">تعلّم، تأمّل، وشارك الحكاية</h2>
              <p className="mt-3 max-w-2xl leading-7 text-brand-on/75">أنشئ حسابك لمتابعة تقدّمك والاطّلاع على حالة اشتراكك، واستمتع بمحتوى يتدرج معك خطوة بخطوة.</p>
            </div>
            <Link to="/register" className="inline-flex items-center justify-center gap-2 rounded-full bg-gold-soft px-6 py-3 font-semibold text-brand-ink hover:bg-gold-soft">إنشاء حساب مجاني <ChevronLeft size={17} /></Link>
          </div>
        </Container>}
      </main>
    </SiteLayout>
  );
}

