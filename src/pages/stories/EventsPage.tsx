// Page extraite de StoryPlatform.tsx : chargée à la demande depuis App.tsx.
import { useState } from 'react';
import { useStoryAuth } from '@/contexts/StoryAuthContext';
import { api } from '@/lib/api';
import { translateText as t } from '@/lib/localization';
import { useSiteLanguage } from '@/hooks/useLanguage';
import { PageHeader } from '@/components/ui/PageHeader';
import { SiteLayout, useRemote, Container, LoadingState, ErrorState, EmptyState, PublicEvent, LeaderboardEntry } from './StoryPlatform';

export function EventsPage() {
  const language = useSiteLanguage();
  const { user } = useStoryAuth();
  const { data: events, loading, error } = useRemote<PublicEvent[]>('/events?limit=50');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  async function join(event: PublicEvent) {
    if (!user || user.role !== 'READER') {
      window.location.assign(`/${language}/login`);
      return;
    }
    setBusyId(event.id);
    setMessage(null);
    try {
      const result = await api.post<{ score: number }>(`/events/${event.id}/entries`, {});
      setMessage(`${t('تم تسجيل مشاركتك بنجاح.', language)} ${result.score}`);
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : t('تعذر تسجيل المشاركة.', language));
    } finally {
      setBusyId(null);
    }
  }

  async function showLeaderboard(event: PublicEvent) {
    setSelectedId(event.id);
    try {
      setLeaderboard(await api.get<LeaderboardEntry[]>(`/events/${event.id}/leaderboard`));
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : t('تعذر تحميل الترتيب.', language));
    }
  }

  return <SiteLayout><main><Container className="py-12 sm:py-16">
    <PageHeader
      eyebrow={t('المجتمع', language)}
      title={t('المسابقات والفعاليات', language)}
      subtitle={t('تابع المسابقات القادمة وشارك فيها، أو راجع ترتيب المشاركين.', language)}
    />
    {message && <p role="status" className="mt-5 rounded-xl bg-brand-soft p-4 text-brand-ink">{message}</p>}
    {loading && <LoadingState />}
    {error && <ErrorState message={error} />}
    {!loading && !error && !events?.length && <EmptyState>{t('لا توجد فعاليات منشورة حاليًا.', language)}</EmptyState>}
    <div className="mt-8 grid gap-5 md:grid-cols-2">{events?.map((event) => <article key={event.id} className="rounded-3xl border border-line bg-surface p-6">
      <h2 className="text-xl font-semibold text-brand-ink">{event.title}</h2>
      <p className="mt-2 whitespace-pre-wrap leading-7 text-ink-muted">{event.rules}</p>
      {(event.winnerDisplayName || event.winnerAnnouncement) && <div className="mt-4 rounded-2xl bg-gold-soft p-4 text-gold-ink"><h3 className="font-semibold">{t('إعلان الفائز', language)}{event.winnerDisplayName ? ` · ${event.winnerDisplayName}` : ''}</h3>{event.winnerAnnouncement && <p className="mt-2 whitespace-pre-wrap text-sm leading-7">{event.winnerAnnouncement}</p>}</div>}
      <p className="mt-4 text-xs text-ink-muted">{new Date(event.startsAt).toLocaleString(language)} – {new Date(event.endsAt).toLocaleString(language)}</p>
      <div className="mt-5 flex flex-wrap gap-2"><button onClick={() => void join(event)} disabled={busyId === event.id} className="rounded-full bg-brand px-4 py-2 text-sm font-semibold text-brand-on disabled:opacity-50">{busyId === event.id ? t('جارٍ التسجيل…', language) : t('شارك', language)}</button><button onClick={() => void showLeaderboard(event)} className="rounded-full border border-line px-4 py-2 text-sm font-semibold text-brand-ink">{t('لوحة المتصدرين', language)}</button></div>
      {selectedId === event.id && <ol className="mt-4 space-y-2 border-t pt-4">{leaderboard.length ? leaderboard.map((item) => <li key={`${event.id}-${item.rank}`} className="flex justify-between text-sm"><span>{item.rank}. {item.displayName}</span><strong>{item.score}</strong></li>) : <li className="text-sm text-ink-muted">{t('لا توجد مشاركات حتى الآن.', language)}</li>}</ol>}
    </article>)}</div>
  </Container></main></SiteLayout>;
}

