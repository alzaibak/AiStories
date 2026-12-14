/*
 * First-launch preload.
 *
 * The catalogue is what makes the app useful before the reader has opened each
 * page: on a phone, one successful launch stores the story list, the book list
 * and the plans in the offline cache. It runs at most once a day, never blocks
 * the first screen, and fails silently when the network is gone.
 *
 * Story parts are not preloaded: there can be hundreds, and each one is only
 * needed once its story is opened. They are cached on first read.
 */

import { api } from '@/lib/api';
import { isNativeApp } from '@/lib/offline/runtime';
import type { SiteLanguage } from '@/lib/localization';

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

let running = false;

export async function warmOfflineCache(language: SiteLanguage): Promise<void> {
  if (!isNativeApp() || running) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  const markerKey = `offlineWarmupAt:${language}`;
  try {
    const last = Number(localStorage.getItem(markerKey) || 0);
    if (Number.isFinite(last) && Date.now() - last < ONE_DAY_MS) return;
    // Set the marker before the requests: a failing API must not retry on
    // every screen change.
    localStorage.setItem(markerKey, String(Date.now()));
  } catch {
    return;
  }
  running = true;
  try {
    const suffix = `lang=${language}`;
    // Exactly the requests the first screens make, so a cold offline start
    // shows the home page and the library instead of empty placeholders.
    await Promise.allSettled([
      api.get(`/stories?limit=4&${suffix}`),
      api.get(`/stories?limit=100&${suffix}`),
      api.get(`/books?limit=3&${suffix}`),
      api.get(`/books?limit=100&${suffix}`),
      api.get(`/collections?${suffix}`),
      api.get(`/plans?${suffix}`),
      api.get(`/mystery-box/active?${suffix}`)
    ]);
  } finally {
    running = false;
  }
}
