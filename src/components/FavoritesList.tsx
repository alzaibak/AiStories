import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { BookOpen, Heart } from 'lucide-react';
import { api } from '@/lib/api';
import type { SiteLanguage } from '@/lib/localization';

type FavoriteItem = {
  favoriteId: number;
  id: number;
  type: 'story' | 'book';
  slug: string;
  title: string;
  summary: string;
  cover: string | null;
  href: string;
};

const COPY: Record<SiteLanguage, {
  title: string;
  empty: string;
  error: string;
  remove: string;
  loading: string;
}> = {
  ar: {
    title: 'المفضلة',
    empty: 'لا توجد عناصر في المفضلة بعد. اضغط على القلب في صفحة القصة أو الكتاب لإضافته.',
    error: 'تعذر تحميل المفضلة.',
    remove: 'إزالة من المفضلة',
    loading: 'جارٍ التحميل…'
  },
  en: {
    title: 'Favorites',
    empty: 'No favorites yet. Press the heart on a story or book page to add one.',
    error: 'Could not load favorites.',
    remove: 'Remove from favorites',
    loading: 'Loading…'
  },
  fr: {
    title: 'Favoris',
    empty: 'Aucun favori pour le moment. Appuyez sur le cœur d’une histoire ou d’un livre pour l’ajouter.',
    error: 'Impossible de charger les favoris.',
    remove: 'Retirer des favoris',
    loading: 'Chargement…'
  }
};

export function FavoritesList({ language }: { language: SiteLanguage }) {
  const copy = COPY[language];
  const [items, setItems] = useState<FavoriteItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    Promise.resolve(api.get<{ items: FavoriteItem[] }>(`/me/favorites?lang=${language}`))
      .then((result) => {
        if (!active) return;
        setItems(Array.isArray(result?.items) ? result.items : []);
        setError(null);
      })
      .catch(() => { if (active) setError(copy.error); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [language, copy.error]);

  async function remove(item: FavoriteItem) {
    setItems((current) => current.filter((entry) => entry.favoriteId !== item.favoriteId));
    try {
      await api.delete(`/me/favorites/${item.type}/${item.id}`);
    } catch {
      setError(copy.error);
    }
  }

  return (
    <section className="rounded-2xl border border-line bg-surface p-5" dir={language === 'ar' ? 'rtl' : 'ltr'}>
      <h2 className="inline-flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-brand-ink">
        <Heart size={16} aria-hidden="true" /> {copy.title}
      </h2>
      {loading && <p role="status" className="mt-3 text-sm text-ink-muted">{copy.loading}</p>}
      {error && <p role="alert" className="mt-3 text-sm font-semibold text-danger">{error}</p>}
      {!loading && !error && items.length === 0 && <p className="mt-3 text-sm leading-6 text-ink-muted">{copy.empty}</p>}
      {items.length > 0 && (
        <ul className="mt-4 grid gap-3 sm:grid-cols-2">
          {items.map((item) => (
            <li key={item.favoriteId} className="flex gap-3 rounded-xl border border-line p-3">
              {item.cover
                ? <img src={item.cover} alt="" loading="lazy" className="h-16 w-12 rounded object-cover" />
                : <span className="flex h-16 w-12 items-center justify-center rounded bg-brand-soft text-brand-ink"><BookOpen size={18} aria-hidden="true" /></span>}
              <div className="min-w-0 flex-1">
                <Link to={`/${language}${item.href}`} className="line-clamp-2 font-semibold text-ink hover:text-brand-ink">{item.title}</Link>
                <p className="mt-1 text-xs text-ink-muted">{item.type === 'book' ? (language === 'fr' ? 'Livre' : language === 'en' ? 'Book' : 'كتاب') : (language === 'fr' ? 'Histoire' : language === 'en' ? 'Story' : 'قصة')}</p>
                <button type="button" onClick={() => void remove(item)} className="mt-1 text-xs font-semibold text-danger underline">{copy.remove}</button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
