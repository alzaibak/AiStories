// Page extraite de StoryPlatform.tsx : chargée à la demande depuis App.tsx.
import { useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { ArrowUpLeft, Search } from 'lucide-react';
import { translateText as t } from '@/lib/localization';
import { StoryCard } from '@/components/ui/StoryCard';
import { useSiteLanguage } from '@/hooks/useLanguage';
import { SiteLayout, Link, StorySummary, CollectionSummary, useRemote, Container, SectionHeading, LoadingState, StoryGridSkeleton, ErrorState, EmptyState } from './StoryPlatform';

export function StoriesPage() {
  const [searchParams] = useSearchParams();
  const [search, setSearch] = useState(searchParams.get('q') || '');
  const [activeCollection, setActiveCollection] = useState<number | 'all'>('all');
  const [accessFilter, setAccessFilter] = useState<'all' | 'free' | 'paid'>('all');
  const { data: stories, loading, error } = useRemote<StorySummary[]>('/stories?limit=100');
  const { data: collections } = useRemote<CollectionSummary[]>('/collections');
  const filteredStories = useMemo(() => (stories || []).filter((story) => {
    const matchesSearch = `${story.title} ${story.summary} ${story.collection?.title || ''}`
      .toLocaleLowerCase('ar')
      .includes(search.trim().toLocaleLowerCase('ar'));
    const matchesCollection = activeCollection === 'all' || story.collectionId === activeCollection;
    // A free collection makes every story inside it readable without a plan.
    const isFree = Boolean(story.isFree || story.collection?.isFree);
    const matchesAccess = accessFilter === 'all' || (accessFilter === 'free' ? isFree : !isFree);
    return matchesSearch && matchesCollection && matchesAccess;
  }), [stories, search, activeCollection, accessFilter]);
  const language = useSiteLanguage();

  return (
    <SiteLayout>
      <main><Container className="py-12 sm:py-16">
        <p className="text-sm font-semibold tracking-widest text-brand-ink">مكتبة الحكايات</p>
        <div className="mt-3 flex flex-col justify-between gap-5 sm:flex-row sm:items-end">
          <div><h1 className="text-3xl font-semibold text-brand-ink sm:text-4xl">اختر حكايتك القادمة</h1><p className="mt-3 text-ink-muted">قصص موثقة، مقسمة إلى أجزاء قصيرة تناسب وقتك.</p></div>
          <label className="flex h-12 w-full items-center gap-3 rounded-full border border-line bg-surface px-4 sm:max-w-sm">
            <Search size={18} className="text-ink-muted" />
            <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="ابحث عن قصة أو موضوع" className="w-full bg-transparent text-sm outline-none placeholder:text-ink-muted" aria-label="ابحث عن قصة" />
          </label>
        </div>
        <div className="mt-7 flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-ink-muted">{t('الوصول', language)}:</span>
          {([
            { key: 'all' as const, label: 'الكل' },
            { key: 'free' as const, label: 'مجاني' },
            { key: 'paid' as const, label: 'بالاشتراك' }
          ]).map((option) => (
            <button
              key={option.key}
              type="button"
              onClick={() => setAccessFilter(option.key)}
              aria-pressed={accessFilter === option.key}
              className={`rounded-full px-4 py-2 text-sm font-semibold transition ${accessFilter === option.key ? 'bg-brand text-brand-on' : 'bg-surface-soft text-brand-ink hover:bg-brand-soft'}`}
            >{t(option.label, language)}</button>
          ))}
        </div>
        {!!collections?.length && <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setActiveCollection('all')}
            aria-pressed={activeCollection === 'all'}
            className={`rounded-full border px-4 py-2 text-sm font-semibold transition ${activeCollection === 'all' ? 'border-brand bg-brand text-brand-on' : 'border-line bg-surface text-brand-ink hover:border-brand/40'}`}
          >{t('كل القصص', language)}</button>
          {collections.map((collection) => (
            <button
              key={collection.id}
              type="button"
              onClick={() => setActiveCollection(collection.id)}
              aria-pressed={activeCollection === collection.id}
              className={`rounded-full border px-4 py-2 text-sm font-semibold transition ${activeCollection === collection.id ? 'border-brand bg-brand text-brand-on' : 'border-line bg-surface text-brand-ink hover:border-brand/40'}`}
            >{collection.title}</button>
          ))}
        </div>}
        {loading && <div className="mt-10"><StoryGridSkeleton count={6} className="sm:grid-cols-2 lg:grid-cols-3" /></div>}
        {error && <div className="mt-8"><ErrorState message={error} /></div>}
        {!loading && !error && !filteredStories.length && <div className="mt-8"><EmptyState>{search ? 'لا توجد حكايات تطابق بحثك.' : accessFilter !== 'all' ? `لا توجد حكايات ${accessFilter === 'free' ? 'مجانية' : 'بالاشتراك'} في هذا الاختيار.` : activeCollection === 'all' ? 'لا توجد حكايات منشورة حتى الآن.' : 'لا توجد حكايات منشورة في هذه المجموعة بعد.'}</EmptyState></div>}
        {!!filteredStories.length && (
          <div className="mt-10 space-y-12">
            {collections?.length ? collections
              .filter((collection) => activeCollection === 'all' || collection.id === activeCollection)
              .map((collection) => {
                const collectionStories = filteredStories.filter((story) => story.collectionId === collection.id);
                if (!collectionStories.length) return null;
                return <section id={`collection-${collection.id}`} key={collection.id}><SectionHeading eyebrow="مجموعة قصصية" title={collection.title} /><div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">{collectionStories.map((story) => <StoryCard key={story.id} story={story} />)}</div></section>;
              }) : <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">{filteredStories.map((story) => <StoryCard key={story.id} story={story} />)}</div>}
          </div>
        )}
      </Container></main>
    </SiteLayout>
  );
}

export function CollectionDetailPage() {
  const { slug = '' } = useParams();
  const { data: collection, loading, error } = useRemote<CollectionSummary>(`/collections/${encodeURIComponent(slug)}`);
  const language = useSiteLanguage();
  return <SiteLayout><main><Container className="py-9 sm:py-14">
    <Link to="/stories" className="inline-flex items-center gap-2 text-sm font-semibold text-brand-ink"><ArrowUpLeft size={17} />{t('العودة إلى القصص', language)}</Link>
    {loading && <LoadingState />}
    {error && <div className="mt-8"><ErrorState message={error} /></div>}
    {collection && <>
      <header className="mt-7 max-w-3xl">
        <p className="text-sm font-semibold text-brand-ink">{t('مجموعة قصص', language)}</p>
        <h1 className="mt-2 text-3xl font-semibold text-brand-ink sm:text-4xl">{collection.title}</h1>
        {collection.description && <p className="mt-4 leading-8 text-ink-muted">{collection.description}</p>}
      </header>
      {collection.stories?.length
        ? <div className="mt-9 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">{collection.stories.map((story) => <StoryCard key={story.id} story={{ ...story, collection }} />)}</div>
        : <p className="mt-8 rounded-2xl bg-surface-soft p-8 text-center text-ink-muted">{t('لا توجد قصص منشورة في هذه المجموعة بعد.', language)}</p>}
    </>}
  </Container></main></SiteLayout>;
}

