import { useState } from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, clearAuthState } from '@/lib/api';
import { UploadProgress } from '@/components/content/UploadProgress';

const { compressMock } = vi.hoisted(() => ({ compressMock: vi.fn() }));

vi.mock('@/lib/imageCompression', () => ({
  compressImageForUpload: (file: File, options?: { onProgress?: (value: number) => void }) =>
    compressMock(file, options)
}));

type ProgressListener = (event: { lengthComputable: boolean; loaded: number; total: number }) => void;

/** Capte le rejet d'un appel `api` en le typant : sans type de succès, `request<T>`
 *  renvoie `unknown`, ce qui rend l'erreur inexploitable dans les assertions. */
async function settledError(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    return error as ApiError;
  }
  throw new Error('La promesse aurait dû être rejetée.');
}

class FakeXhr {
  static instances: FakeXhr[] = [];
  upload: { onprogress: ProgressListener | null } = { onprogress: null };
  timeout = 0;
  status = 0;
  responseText = '';
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  method = '';
  url = '';
  headers: Record<string, string> = {};
  withCredentials = false;
  body: FormData | null = null;

  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }

  send(body: FormData) {
    this.body = body;
    FakeXhr.instances.push(this);
  }

  progress(loaded: number, total: number) {
    this.upload.onprogress?.({ lengthComputable: true, loaded, total });
  }

  finish(status: number, payload: unknown) {
    this.status = status;
    this.responseText = JSON.stringify(payload);
    this.onload?.();
  }
}

const originalXhr = globalThis.XMLHttpRequest;

async function flush() {
  for (let index = 0; index < 4; index += 1) await Promise.resolve();
}

function barValue(container: HTMLElement) {
  return container.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow');
}

function UploadBar({ file }: { file: File }) {
  const [progress, setProgress] = useState<number | null>(null);
  return (
    <div>
      <button
        type="button"
        onClick={() => {
          setProgress(0);
          void api.uploadImage<{ url: string }>('/admin/content/images', file, { role: 'cover' }, setProgress);
        }}
      >
        send
      </button>
      {progress !== null && <UploadProgress value={progress} />}
    </div>
  );
}

beforeEach(() => {
  FakeXhr.instances = [];
  globalThis.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest;
  localStorage.clear();
  clearAuthState();
  document.cookie = 'stories_csrf=csrf-upload; path=/';
  compressMock.mockReset();
});

afterEach(() => {
  globalThis.XMLHttpRequest = originalXhr;
  localStorage.clear();
  clearAuthState();
  vi.unstubAllGlobals();
});

describe('api.uploadImage', () => {
  it('compresses before sending and drives the progress from 0 to 100', async () => {
    const original = new File([new Uint8Array(900 * 1024)], 'photo.PNG', { type: 'image/png' });
    const compressed = new File([new Uint8Array(120 * 1024)], 'photo.webp', { type: 'image/webp' });
    let resolveCompression: ((file: File) => void) | null = null;
    let compressionProgress: ((value: number) => void) | null = null;
    compressMock.mockImplementation((file: File, options?: { onProgress?: (value: number) => void }) => {
      expect(file).toBe(original);
      compressionProgress = options?.onProgress || null;
      return new Promise<File>((resolve) => {
        resolveCompression = resolve;
      });
    });

    const values: number[] = [];
    const pending = api.uploadImage<{ url: string }>(
      '/admin/content/images',
      original,
      { role: 'cover', entity: 'stories', entityId: '42' },
      (value) => values.push(value)
    );

    // La compression est lancée avant tout envoi : aucun XHR n'existe encore.
    expect(compressMock).toHaveBeenCalledTimes(1);
    expect(FakeXhr.instances).toHaveLength(0);

    compressionProgress?.(0);
    compressionProgress?.(1);
    resolveCompression?.(compressed);
    await flush();

    expect(FakeXhr.instances).toHaveLength(1);
    const xhr = FakeXhr.instances[0];
    expect(xhr.method).toBe('POST');
    expect(xhr.url).toContain('/admin/content/images');
    expect(xhr.withCredentials).toBe(true);
    expect(xhr.headers['X-CSRF-Token']).toBe('csrf-upload');
    expect(xhr.headers.Authorization).toBeUndefined();
    const sent = xhr.body?.get('file') as File;
    expect(sent).toBe(compressed);
    expect(xhr.body?.get('role')).toBe('cover');
    expect(xhr.body?.get('entity')).toBe('stories');
    expect(xhr.body?.get('entityId')).toBe('42');

    xhr.progress(50, 100);
    xhr.finish(201, { url: '/uploads/public/covers/stories/42/cover.webp' });

    await expect(pending).resolves.toEqual({ url: '/uploads/public/covers/stories/42/cover.webp' });
    expect(values.map((value) => Math.round(value * 100))).toEqual([0, 30, 65, 100]);
  });

  it('sends the original file when compression returns it unchanged', async () => {
    const original = new File([new Uint8Array(300 * 1024)], 'photo.png', { type: 'image/png' });
    compressMock.mockImplementation(async (_file: File, options?: { onProgress?: (value: number) => void }) => {
      options?.onProgress?.(0);
      options?.onProgress?.(0.4);
      options?.onProgress?.(1);
      return original;
    });

    const values: number[] = [];
    const pending = api.uploadImage<{ url: string }>(
      '/admin/content/images',
      original,
      { role: 'cover' },
      (value) => values.push(value)
    );
    await flush();

    expect(FakeXhr.instances).toHaveLength(1);
    const xhr = FakeXhr.instances[0];
    const sent = xhr.body?.get('file') as File;
    expect(sent).toBe(original);
    expect(sent.name).toBe('photo.png');
    expect(sent.size).toBe(original.size);
    expect(sent.type).toBe('image/png');

    xhr.progress(25, 100);
    xhr.finish(201, { url: '/uploads/public/covers/photo.png' });
    await expect(pending).resolves.toEqual({ url: '/uploads/public/covers/photo.png' });

    expect(values[0]).toBe(0);
    expect(values[1]).toBeCloseTo(0.12);
    expect(values[2]).toBeCloseTo(0.3);
    expect(values[3]).toBeCloseTo(0.475);
    expect(values[values.length - 1]).toBe(1);
    expect(values).toEqual([...values].sort((left, right) => left - right));
  });

  it('shows the received percentages in the progress bar', async () => {
    const file = new File(['x'], 'photo.png', { type: 'image/png' });
    let resolveCompression: ((target: File) => void) | null = null;
    let compressionProgress: ((value: number) => void) | null = null;
    compressMock.mockImplementation((_file: File, options?: { onProgress?: (value: number) => void }) => {
      compressionProgress = options?.onProgress || null;
      compressionProgress?.(0);
      return new Promise<File>((resolve) => {
        resolveCompression = resolve;
      });
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(<UploadBar file={file} />);
    });

    const button = container.querySelector('button');
    expect(button).not.toBeNull();
    await act(async () => {
      button?.click();
    });
    expect(barValue(container)).toBe('0');

    await act(async () => {
      compressionProgress?.(1);
      resolveCompression?.(file);
      await flush();
    });
    expect(barValue(container)).toBe('30');

    await act(async () => {
      FakeXhr.instances[0].progress(1, 2);
    });
    expect(barValue(container)).toBe('65');

    await act(async () => {
      FakeXhr.instances[0].finish(201, { url: '/uploads/public/covers/photo.webp' });
      await flush();
    });
    expect(barValue(container)).toBe('100');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('builds the same error and events for an XMLHttpRequest failure', async () => {
    const file = new File(['x'], 'photo.png', { type: 'image/png' });
    compressMock.mockResolvedValue(file);
    const saveError = vi.fn();
    const formErrors = vi.fn();
    window.addEventListener('save:error', saveError);
    window.addEventListener('admin-form-errors', formErrors);
    const payload = {
      message: 'Image refusée.',
      code: 'IMAGE_TOO_SMALL',
      fields: { image: 'Dimensions minimales : 600 × 600 px.' },
      errors: [{ field: 'image', code: 'IMAGE_TOO_SMALL', message: 'Dimensions minimales : 600 × 600 px.' }],
      suggestion: 'Choisissez une image plus grande.'
    };

    const settled = settledError(
      api.uploadImage('/admin/content/images', file, { role: 'cover' }, () => {})
    );
    await flush();
    FakeXhr.instances[0].finish(422, payload);
    const error = await settled;

    window.removeEventListener('save:error', saveError);
    window.removeEventListener('admin-form-errors', formErrors);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      message: 'Image refusée.',
      code: 'IMAGE_TOO_SMALL',
      status: 422,
      fields: payload.fields,
      suggestion: 'Choisissez une image plus grande.'
    });
    expect(error.errors).toHaveLength(1);
    expect(saveError).toHaveBeenCalledTimes(1);
    expect(formErrors).toHaveBeenCalledTimes(1);
  });

  it('produces the same ApiError through fetch and XMLHttpRequest', async () => {
    const payload = {
      message: 'Refusé.',
      code: 'INVALID_IMAGE',
      fields: { image: 'invalide' },
      suggestion: 'Réessayez.'
    };
    const fetchMock = vi.fn(async () => ({ ok: false, status: 422, json: async () => payload }));
    vi.stubGlobal('fetch', fetchMock);
    const viaFetch = await settledError(api.post('/admin/content/images', {}));
    vi.unstubAllGlobals();

    const file = new File(['x'], 'photo.png', { type: 'image/png' });
    compressMock.mockResolvedValue(file);
    const viaXhrPromise = settledError(
      api.uploadImage('/admin/content/images', file, { role: 'cover' }, () => {})
    );
    await flush();
    FakeXhr.instances[0].finish(422, payload);
    const viaXhr = await viaXhrPromise;

    expect(viaFetch).toBeInstanceOf(ApiError);
    expect(viaXhr).toBeInstanceOf(ApiError);
    expect({
      message: viaXhr.message,
      code: viaXhr.code,
      status: viaXhr.status,
      fields: viaXhr.fields,
      suggestion: viaXhr.suggestion
    }).toEqual({
      message: viaFetch.message,
      code: viaFetch.code,
      status: viaFetch.status,
      fields: viaFetch.fields,
      suggestion: viaFetch.suggestion
    });
  });

  it('sends an already prepared image without compressing it again', async () => {
    const original = new File(['original'], 'photo.png', { type: 'image/png' });
    const prepared = new File(['compressed'], 'photo.webp', { type: 'image/webp' });
    const values: number[] = [];

    const pending = api.uploadImage(
      '/admin/content/media/1/upload',
      original,
      undefined,
      (value) => values.push(value),
      { prepared }
    );
    await flush();

    expect(compressMock).not.toHaveBeenCalled();
    expect(FakeXhr.instances).toHaveLength(1);
    expect(FakeXhr.instances[0].body?.get('file')).toBe(prepared);

    FakeXhr.instances[0].progress(50, 100);
    FakeXhr.instances[0].finish(201, { ok: true });
    await pending;

    expect(values.map((value) => Math.round(value * 100))).toEqual([65, 100]);
  });

  it('rafraîchit le jeton CSRF et rejoue le téléversement une seule fois', async () => {
    window.history.replaceState({}, '', '/fr/account');
    document.cookie = 'stories_csrf=csrf-nouveau; path=/';
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(
        JSON.stringify({ user: { id: 7 }, csrfToken: 'csrf-ancien' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      ))
      .mockResolvedValueOnce(new Response(
        JSON.stringify({ user: { id: 7 }, csrfToken: 'csrf-nouveau' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      ));
    vi.stubGlobal('fetch', fetchMock);
    const saveError = vi.fn();
    window.addEventListener('save:error', saveError);

    const file = new File(['x'], 'photo.png', { type: 'image/png' });
    compressMock.mockResolvedValue(file);
    await api.get('/auth/me');

    const pending = api.uploadImage<{ url: string }>(
      '/admin/content/images',
      file,
      { role: 'cover' },
      () => {}
    );
    await flush();
    expect(FakeXhr.instances).toHaveLength(1);
    expect(FakeXhr.instances[0].headers['X-CSRF-Token']).toBe('csrf-ancien');

    FakeXhr.instances[0].finish(403, {
      message: 'Jeton CSRF manquant ou invalide.',
      code: 'CSRF_INVALID'
    });
    await flush();
    await flush();

    expect(FakeXhr.instances).toHaveLength(2);
    expect(FakeXhr.instances[1].headers['X-CSRF-Token']).toBe('csrf-nouveau');
    FakeXhr.instances[1].finish(201, { url: '/uploads/public/photo.webp' });
    await expect(pending).resolves.toEqual({ url: '/uploads/public/photo.webp' });

    window.removeEventListener('save:error', saveError);
    expect(saveError).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1][0])).toContain('/auth/me');
    window.history.replaceState({}, '', '/');
  });
});
