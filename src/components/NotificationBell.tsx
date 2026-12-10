import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bell, CheckCheck, X } from 'lucide-react';
import { api } from '@/lib/api';
import type { SiteLanguage } from '@/lib/localization';

type NotificationItem = {
  id: number;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  groupKey: string | null;
  readAt: string | null;
  createdAt: string;
};

const COPY = {
  fr: {
    aria: 'Notifications',
    title: 'Notifications',
    all: 'Toutes',
    unread: 'Non lues',
    markAll: 'Tout marquer comme lu',
    empty: 'Vous êtes à jour.',
    loading: 'Chargement…',
    error: 'Impossible de charger les notifications.',
    close: 'Fermer'
  },
  en: {
    aria: 'Notifications',
    title: 'Notifications',
    all: 'All',
    unread: 'Unread',
    markAll: 'Mark all as read',
    empty: 'You are all caught up.',
    loading: 'Loading…',
    error: 'Could not load notifications.',
    close: 'Close'
  },
  ar: {
    aria: 'الإشعارات',
    title: 'الإشعارات',
    all: 'الكل',
    unread: 'غير المقروءة',
    markAll: 'تعليم الكل كمقروء',
    empty: 'لا توجد إشعارات جديدة.',
    loading: 'جارٍ التحميل…',
    error: 'تعذّر تحميل الإشعارات.',
    close: 'إغلاق'
  }
} as const;

type GroupedItem = NotificationItem & { groupCount: number };

function groupItems(items: NotificationItem[]): GroupedItem[] {
  const groups = new Map<string, GroupedItem>();
  for (const item of items) {
    const key = item.groupKey ? `${item.type}:${item.groupKey}` : `id:${item.id}`;
    const existing = groups.get(key);
    if (existing) {
      existing.groupCount += 1;
      if (!existing.readAt && item.readAt) existing.readAt = item.readAt;
      continue;
    }
    groups.set(key, { ...item, groupCount: 1 });
  }
  return [...groups.values()];
}

function formatDate(value: string, language: SiteLanguage) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(language === 'ar' ? 'ar' : language, {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit'
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function NotificationBell({ language }: { language: SiteLanguage }) {
  const copy = COPY[language] || COPY.fr;
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const loadCount = useCallback(() => {
    api.get<{ unreadCount: number }>('/me/notifications/unread-count')
      .then((response) => setUnreadCount(Number(response.unreadCount) || 0))
      .catch(() => {});
  }, []);

  useEffect(() => {
    void loadCount();
    const timer = window.setInterval(() => void loadCount(), 60_000);
    return () => window.clearInterval(timer);
  }, [loadCount]);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setFailed(false);
    api.get<{ items: NotificationItem[]; unreadCount: number }>('/me/notifications?limit=20')
      .then((response) => {
        setItems(response.items || []);
        setUnreadCount(Number(response.unreadCount) || 0);
      })
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      triggerRef.current?.focus();
    };
    const onPointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [open]);

  const visible = useMemo(
    () => groupItems(filter === 'unread' ? items.filter((item) => !item.readAt) : items),
    [items, filter]
  );

  function openItem(item: GroupedItem) {
    if (!item.readAt) {
      setItems((current) => current.map((entry) => (
        entry.type === item.type && (entry.groupKey || `id:${entry.id}`) === (item.groupKey || `id:${item.id}`)
          ? { ...entry, readAt: new Date().toISOString() }
          : entry
      )));
      setUnreadCount((current) => Math.max(0, current - item.groupCount));
      void api.post(`/me/notifications/${item.id}/read`, {}).catch(() => {});
    }
    setOpen(false);
    if (item.link) navigate(item.link);
  }

  async function markAllRead() {
    try {
      await api.post('/me/notifications/read-all', {});
      const now = new Date().toISOString();
      setItems((current) => current.map((item) => ({ ...item, readAt: item.readAt || now })));
      setUnreadCount(0);
    } catch {
      // Keep the current state; the next poll retries the count.
    }
  }

  const label = unreadCount > 0 ? `${copy.aria}, ${unreadCount}` : copy.aria;

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        className="header-icon relative grid h-10 min-w-10 place-items-center rounded-full"
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((current) => !current)}
      >
        <Bell size={19} strokeWidth={1.9} aria-hidden="true" />
        {unreadCount > 0 && (
          <span className="absolute -end-0.5 -top-0.5 grid h-5 min-w-5 place-items-center rounded-full bg-brand px-1 text-[10px] font-semibold text-brand-on">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={copy.title}
          className="ds-pop absolute end-0 top-full z-40 mt-2 w-[22rem] max-w-[calc(100vw-2rem)] overflow-hidden rounded-2xl border border-line bg-surface shadow-lift"
        >
          <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
            <h2 className="text-sm font-semibold text-ink">{copy.title}</h2>
            <button type="button" className="rounded-full p-1 text-ink-muted hover:bg-surface-soft" aria-label={copy.close} onClick={() => setOpen(false)}>
              <X size={16} aria-hidden="true" />
            </button>
          </div>

          <div className="flex items-center gap-1 border-b border-line px-2 py-1.5">
            {(['all', 'unread'] as const).map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => setFilter(value)}
                aria-pressed={filter === value}
                className={`rounded-full px-3 py-1.5 text-xs font-semibold ${filter === value ? 'bg-brand-soft text-brand-ink' : 'text-ink-muted hover:bg-surface-soft'}`}
              >
                {value === 'all' ? copy.all : `${copy.unread}${unreadCount ? ` (${unreadCount})` : ''}`}
              </button>
            ))}
            <button
              type="button"
              onClick={() => void markAllRead()}
              disabled={!unreadCount}
              className="ms-auto inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 text-xs font-semibold text-brand-ink hover:bg-brand-soft disabled:opacity-40"
            >
              <CheckCheck size={14} aria-hidden="true" /> {copy.markAll}
            </button>
          </div>

          <div className="max-h-[26rem] overflow-y-auto">
            {loading && <p className="px-4 py-6 text-center text-sm text-ink-muted">{copy.loading}</p>}
            {!loading && failed && <p className="px-4 py-6 text-center text-sm text-danger">{copy.error}</p>}
            {!loading && !failed && !visible.length && (
              <p className="px-4 py-8 text-center text-sm text-ink-muted">{copy.empty}</p>
            )}
            <ul>
              {visible.map((item) => (
                <li key={`${item.type}:${item.groupKey || item.id}`} className="border-b border-line/70 last:border-b-0">
                  <button
                    type="button"
                    onClick={() => openItem(item)}
                    className={`flex w-full items-start gap-3 px-4 py-3 text-start transition hover:bg-surface-soft ${item.readAt ? '' : 'bg-brand-soft/40'}`}
                  >
                    <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${item.readAt ? 'bg-transparent' : 'bg-brand'}`} aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-start justify-between gap-2">
                        <span className={`text-sm ${item.readAt ? 'font-medium text-ink-muted' : 'font-semibold text-ink'}`}>
                          {item.title}
                          {item.groupCount > 1 && <span className="ms-1 text-xs font-semibold text-brand-ink">×{item.groupCount}</span>}
                        </span>
                        <time className="shrink-0 text-[11px] text-ink-faint" dateTime={item.createdAt}>{formatDate(item.createdAt, language)}</time>
                      </span>
                      {item.body && <span className="mt-0.5 block truncate text-xs text-ink-muted">{item.body}</span>}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
