/*
 * Which GET responses may be stored on the device.
 *
 * This is an allowlist, not a blocklist: a path that is not listed here is
 * never written to disk. Cart, payments, orders and every admin route stay
 * network-only, so a stale copy can never be used to approve a payment or to
 * show another account's data.
 */

export type CacheScope = 'public' | 'private';
export type CachePolicy = {
  /** How long a stored copy stays usable. */
  ttlMs: number;
  /** Public = same for every reader; private = tied to the signed-in account. */
  scope: CacheScope;
};

const DAY = 24 * 60 * 60 * 1000;

/*
 * Ordered rules; the first match wins. Story parts are the long-lived ones:
 * they are the actual reading content the app must keep available offline.
 */
const RULES: Array<[RegExp, CachePolicy]> = [
  [/^\/auth\/me$/, { ttlMs: 30 * DAY, scope: 'private' }],
  [/^\/reading-progress$/, { ttlMs: 30 * DAY, scope: 'private' }],
  [/^\/me\/library$/, { ttlMs: 7 * DAY, scope: 'private' }],
  [/^\/me\/profile-summary$/, { ttlMs: 7 * DAY, scope: 'private' }],
  // Story parts can be subscriber-only: keyed by account, wiped on logout.
  [/^\/stories\/[^/]+\/parts\/\d+(\/quiz)?$/, { ttlMs: 30 * DAY, scope: 'private' }],
  [/^\/stories\/[^/]+$/, { ttlMs: 14 * DAY, scope: 'public' }],
  [/^\/stories$/, { ttlMs: 7 * DAY, scope: 'public' }],
  [/^\/collections(\/[^/]+)?$/, { ttlMs: 7 * DAY, scope: 'public' }],
  [/^\/books\/[^/]+$/, { ttlMs: 7 * DAY, scope: 'public' }],
  [/^\/books$/, { ttlMs: 7 * DAY, scope: 'public' }],
  [/^\/plans$/, { ttlMs: 7 * DAY, scope: 'public' }],
  [/^\/mystery-box\/[^/]+$/, { ttlMs: 3 * DAY, scope: 'public' }],
  [/^\/events(\/[^/]+)?$/, { ttlMs: 3 * DAY, scope: 'public' }]
];

/** Largest JSON body worth keeping; story parts are much smaller than this. */
export const MAX_JSON_CACHE_BYTES = 1_500_000;

export function cachePolicyFor(path: string): CachePolicy | null {
  const pathname = path.split('?')[0].replace(/\/+$/, '') || '/';
  for (const [pattern, policy] of RULES) {
    if (pattern.test(pathname)) return policy;
  }
  return null;
}
