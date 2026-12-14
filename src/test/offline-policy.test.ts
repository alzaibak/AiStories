import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { api } from '@/lib/api';
import { cachePolicyFor } from '@/lib/offline/policy';

describe('offline cache policy', () => {
  it('keeps the reading content a phone must open without network', () => {
    // Subscriber-only parts are keyed by account and wiped on logout.
    expect(cachePolicyFor('/stories/histoire/parts/2')).toMatchObject({ scope: 'private' });
    expect(cachePolicyFor('/stories/histoire/parts/2?lang=ar')).not.toBeNull();
    expect(cachePolicyFor('/stories/histoire')).toMatchObject({ ttlMs: 14 * 24 * 60 * 60 * 1000 });
    expect(cachePolicyFor('/books')).not.toBeNull();
    expect(cachePolicyFor('/plans')).not.toBeNull();
    expect(cachePolicyFor('/mystery-box/active')).not.toBeNull();
    expect(cachePolicyFor('/me/library')).toMatchObject({ scope: 'private' });
    expect(cachePolicyFor('/auth/me')).toMatchObject({ scope: 'private' });
  });

  it('never stores money, cart or admin responses', () => {
    expect(cachePolicyFor('/cart')).toBeNull();
    expect(cachePolicyFor('/payments/subscriptions/checkout')).toBeNull();
    expect(cachePolicyFor('/orders/12/status')).toBeNull();
    expect(cachePolicyFor('/admin/content/stories')).toBeNull();
    expect(cachePolicyFor('/me/orders')).toBeNull();
    expect(cachePolicyFor('/auth/login')).toBeNull();
  });
});

describe('offline requests', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('gives a clear error when the network is gone and nothing is stored', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(api.get('/stories')).rejects.toMatchObject({ code: 'OFFLINE_NO_CACHE' });
  });

  it('still surfaces a real API error instead of hiding it offline', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ message: 'Non autorisé', code: 'UNAUTHORIZED' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' }
    })));
    await expect(api.get('/me/library')).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED' });
  });
});

describe('native shell', () => {
  it('uses the origin allowed by the API CORS list', () => {
    const config = readFileSync(resolve(process.cwd(), 'capacitor.config.ts'), 'utf8');
    expect(config).toContain("androidScheme: 'https'");
    expect(config).toContain("iosScheme: 'capacitor'");
    const backend = readFileSync(resolve(process.cwd(), 'backend/index.js'), 'utf8');
    expect(backend).toContain("'https://localhost'");
    expect(backend).toContain("'capacitor://localhost'");
  });
});
