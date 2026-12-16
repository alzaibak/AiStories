import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, clearAuthState } from '@/lib/api';
import {
  clearHttpCache, clearPrivateCache, jsonCacheKey, readCachedJson, writeCachedJson
} from '@/lib/offline/cache';
import { getOfflineEbook, saveEbookOffline } from '@/lib/offline/ebooks';

const DAY = 24 * 60 * 60 * 1000;
const policy = { ttlMs: DAY, scope: 'public' as const };
const privatePolicy = { ttlMs: DAY, scope: 'private' as const };

beforeEach(async () => {
  clearAuthState();
  localStorage.clear();
  await clearHttpCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('JSON cache', () => {
  it('stores and reads a public response', async () => {
    const key = jsonCacheKey('/stories?lang=ar', policy, null);
    await writeCachedJson(key, { items: [{ id: 1, title: 'حكاية' }] }, policy);
    await expect(readCachedJson(key, policy)).resolves.toEqual({ items: [{ id: 1, title: 'حكاية' }] });
  });

  it('drops an expired copy instead of serving old content forever', async () => {
    const shortLived = { ttlMs: 1, scope: 'public' as const };
    const key = jsonCacheKey('/stories?lang=ar', shortLived, null);
    await writeCachedJson(key, { items: [] }, shortLived);
    await new Promise((resolve) => setTimeout(resolve, 10));
    await expect(readCachedJson(key, shortLived)).resolves.toBeUndefined();
  });

  it('separates two accounts signed in on the same device', async () => {
    const readerA = jsonCacheKey('/me/library', privatePolicy, 'token-a');
    const readerB = jsonCacheKey('/me/library', privatePolicy, 'token-b');
    expect(readerA).not.toBe(readerB);
    await writeCachedJson(readerA, { ebooks: ['a'] }, privatePolicy);
    await expect(readCachedJson(readerB, privatePolicy)).resolves.toBeUndefined();
  });

  it('removes private copies and purchased e-books on logout but keeps public content', async () => {
    const publicKey = jsonCacheKey('/books?lang=ar', policy, null);
    const privateKey = jsonCacheKey('/me/library', privatePolicy, 'token-a');
    await writeCachedJson(publicKey, { books: [] }, policy);
    await writeCachedJson(privateKey, { ebooks: [] }, privatePolicy);
    const blob = new Blob(['%PDF-1.4 private'], { type: 'application/pdf' });
    await saveEbookOffline('private-book', blob, { title: 'Private', ownerId: 7, language: 'fr' });
    await expect(getOfflineEbook('private-book', 7, 'fr')).resolves.not.toBeNull();

    await clearPrivateCache();

    await expect(readCachedJson(privateKey, privatePolicy)).resolves.toBeUndefined();
    await expect(getOfflineEbook('private-book', 7, 'fr')).resolves.toBeNull();
    await expect(readCachedJson(publicKey, policy)).resolves.toEqual({ books: [] });
  });

  it('serves a stored GET when the network disappears', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ items: [{ id: 7 }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    })));
    await api.get('/stories');
    // The cache write is fire-and-forget: let it reach IndexedDB.
    await new Promise((resolve) => setTimeout(resolve, 100));

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(api.get('/stories')).resolves.toEqual({ items: [{ id: 7 }] });
  });
});

describe('offline e-books', () => {
  it('keeps a purchased PDF and returns the same bytes', async () => {
    const blob = new Blob(['%PDF-1.4 demo'], { type: 'application/pdf' });
    await expect(saveEbookOffline('demo-book', blob, { title: 'Demo', ownerId: 7, language: 'fr' })).resolves.toBe(true);
    const saved = await getOfflineEbook('demo-book', 7, 'fr');
    expect(saved?.meta.title).toBe('Demo');
    expect(saved?.blob.size).toBe(blob.size);
  });

  it('never shows one account’s PDF to another account or language', async () => {
    const blob = new Blob(['%PDF-1.4 private'], { type: 'application/pdf' });
    await saveEbookOffline('owned-book', blob, { title: 'Owned', ownerId: 7, language: 'fr' });
    await expect(getOfflineEbook('owned-book', 8)).resolves.toBeNull();
    await expect(getOfflineEbook('owned-book', 7, 'en')).resolves.toBeNull();
    await expect(getOfflineEbook('owned-book', 7)).resolves.not.toBeNull();
  });
});
