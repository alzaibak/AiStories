/*
 * JSON cache for the offline mode.
 *
 * Keys are namespaced by account: a private response written while reader A
 * was signed in can never be served to reader B on the same phone. The token
 * itself is never stored; only a short non-cryptographic fingerprint of it is
 * used as a namespace.
 */

import { HTTP_STORE, FILE_STORE, readEntry, writeEntry, readKeys, deleteEntry, clearStore } from './db';
import { MAX_JSON_CACHE_BYTES, type CachePolicy } from './policy';

/** Raised when a GET has no network and nothing usable on the device. */
export class OfflineUnavailableError extends Error {
  code = 'OFFLINE_NO_CACHE';

  constructor(message: string) {
    super(message);
    this.name = 'OfflineUnavailableError';
  }
}

/** FNV-1a over the token: separates accounts without writing the token. */
function tokenNamespace(token: string | null): string {
  if (!token) return 'anon';
  let hash = 0x811c9dc5;
  for (let index = 0; index < token.length; index += 1) {
    hash ^= token.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `u${(hash >>> 0).toString(36)}`;
}

export function jsonCacheKey(path: string, policy: CachePolicy, token: string | null): string {
  const scope = policy.scope === 'private' ? `p:${tokenNamespace(token)}` : 'pub';
  return `${scope}:${path}`;
}

function sizeOf(value: unknown): number {
  try {
    return new Blob([JSON.stringify(value)]).size;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

export async function writeCachedJson(key: string, value: unknown, policy: CachePolicy): Promise<void> {
  const bytes = sizeOf(value);
  if (!Number.isFinite(bytes) || bytes > MAX_JSON_CACHE_BYTES) return;
  await writeEntry(HTTP_STORE, { key, value, savedAt: Date.now(), bytes });
}

export async function readCachedJson<T>(key: string, policy: CachePolicy): Promise<T | undefined> {
  const entry = await readEntry<T>(HTTP_STORE, key);
  if (!entry) return undefined;
  if (Date.now() - entry.savedAt > policy.ttlMs) {
    await deleteEntry(HTTP_STORE, key);
    return undefined;
  }
  return entry.value;
}

/**
 * Drops every private copy; called on logout so the next account starts clean.
 * Purchased e-books live in FILE_STORE and are private too: they must not
 * outlive the session on a shared device.
 */
export async function clearPrivateCache(): Promise<void> {
  const keys = await readKeys(HTTP_STORE);
  await Promise.all([
    ...keys.filter((key) => key.startsWith('p:')).map((key) => deleteEntry(HTTP_STORE, key)),
    clearStore(FILE_STORE)
  ]);
}

/** Drops the whole HTTP cache, public entries included. */
export async function clearHttpCache(): Promise<void> {
  await clearStore(HTTP_STORE);
}
