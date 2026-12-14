import { useEffect, useRef, useState } from 'react';
import { WifiOff, Wifi } from 'lucide-react';
import { useSiteLanguage } from '@/hooks/useLanguage';
import { useOfflineStatus } from '@/hooks/useOfflineStatus';
import { translateText as t } from '@/lib/localization';

/**
 * A thin, non-blocking strip shown when the device has no network, then for a
 * few seconds when the connection returns. It tells the reader that the app
 * still works from what is stored on the phone.
 */
export function OfflineBanner() {
  const language = useSiteLanguage();
  const online = useOfflineStatus();
  const [justReconnected, setJustReconnected] = useState(false);
  const wasOffline = useRef(!online);

  useEffect(() => {
    if (!online) {
      wasOffline.current = true;
      setJustReconnected(false);
      return;
    }
    if (!wasOffline.current) return;
    wasOffline.current = false;
    setJustReconnected(true);
    const timer = window.setTimeout(() => setJustReconnected(false), 4000);
    return () => window.clearTimeout(timer);
  }, [online]);

  if (online && !justReconnected) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className={`flex items-center justify-center gap-2 border-b px-4 py-2 text-center text-xs font-semibold leading-5 ${
        online
          ? 'border-line bg-brand-soft text-brand-ink'
          : 'border-gold-soft bg-gold-soft text-brand-ink'
      }`}
    >
      {online ? <Wifi size={14} aria-hidden="true" /> : <WifiOff size={14} aria-hidden="true" />}
      <span>
        {online
          ? t('عاد الاتصال بالإنترنت.', language)
          : t('لا يوجد اتصال بالإنترنت — تقرأ الآن ما حفظته على هذا الجهاز.', language)}
      </span>
    </div>
  );
}
