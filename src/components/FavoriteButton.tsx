import { useEffect, useState } from 'react';
import { Heart } from 'lucide-react';
import { api } from '@/lib/api';
import { useStoryAuth } from '@/contexts/StoryAuthContext';
import type { SiteLanguage } from '@/lib/localization';

const COPY: Record<SiteLanguage, { add: string; remove: string; error: string }> = {
  ar: { add: 'أضف إلى المفضلة', remove: 'إزالة من المفضلة', error: 'تعذر تحديث المفضلة.' },
  en: { add: 'Add to favorites', remove: 'Remove from favorites', error: 'Could not update favorites.' },
  fr: { add: 'Ajouter aux favoris', remove: 'Retirer des favoris', error: 'Impossible de mettre à jour les favoris.' }
};

export function FavoriteButton({ targetType, targetId, language }: {
  targetType: 'story' | 'book';
  targetId: number;
  language: SiteLanguage;
}) {
  const copy = COPY[language];
  const { user } = useStoryAuth();
  const [active, setActive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!user || user.role !== 'READER' || !targetId) return;
    let mounted = true;
    Promise.resolve(api.get<{ items: Array<{ id: number; type: string }> }>(`/me/favorites?lang=${language}`))
      .then((result) => {
        if (!mounted) return;
        const items = Array.isArray(result?.items) ? result.items : [];
        setActive(items.some((item) => item.type === targetType && item.id === targetId));
      })
      .catch(() => { /* favori inconnu : bouton inactif */ });
    return () => { mounted = false; };
  }, [user, targetType, targetId, language]);

  if (!user || user.role !== 'READER') return null;

  async function toggle() {
    setBusy(true);
    setError(false);
    try {
      if (active) {
        await api.delete(`/me/favorites/${targetType}/${targetId}`);
        setActive(false);
      } else {
        await api.post('/me/favorites', { targetType, targetId });
        setActive(true);
      }
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        onClick={() => void toggle()}
        disabled={busy}
        aria-pressed={active}
        className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${active ? 'border-brand bg-brand text-brand-on' : 'border-line text-brand-ink hover:bg-brand-soft'}`}
      >
        <Heart size={14} aria-hidden="true" fill={active ? 'currentColor' : 'none'} />
        {active ? copy.remove : copy.add}
      </button>
      {error && <span role="alert" className="text-xs font-semibold text-danger">{copy.error}</span>}
    </span>
  );
}
