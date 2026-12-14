import { useEffect, useState } from 'react';
import { currentOnlineState, subscribeConnectivity } from '@/lib/offline/runtime';

/**
 * True while the device has a network. The value follows browser events and,
 * on a phone, the native Network plugin. It is only a hint for the UI: every
 * request still falls back to the offline cache on its own.
 */
export function useOfflineStatus(): boolean {
  const [online, setOnline] = useState(currentOnlineState);
  useEffect(() => subscribeConnectivity(setOnline), []);
  return online;
}
