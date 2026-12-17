import { duplicateEmailMessages, type AuthLanguage } from './authErrors';
import { compressImageForUpload } from './imageCompression';
import { isSiteLanguage, translateText } from './localization';
import { jsonCacheKey, OfflineUnavailableError, readCachedJson, writeCachedJson } from './offline/cache';
import { cachePolicyFor } from './offline/policy';

const IS_ADMIN_APP = import.meta.env.VITE_APP_TARGET === 'admin';
/*
 * En production, `vite build` exige `VITE_API_URL` (plugin `require-api-url`) :
 * le repli ne doit jamais désigner un port fixe, qui peut appartenir à un autre
 * projet sur la machine. Relatif, il interroge l'origine du site lui-même.
 */
const CLIENT_API_BASE_URL = import.meta.env.DEV
  ? '/api/v1'
  : import.meta.env.VITE_API_URL || '/api/v1';
const ADMIN_API_BASE_URL = import.meta.env.VITE_ADMIN_API_URL ||
  (import.meta.env.DEV ? '/api/v1/admin' : `${window.location.origin}/api/admin`);
const REQUEST_TIMEOUT_MS = 15000;
// Un envoi multipart peut être plus lent qu'une requête JSON : délai dédié.
const UPLOAD_TIMEOUT_MS = 60000;
export type UserRole = 'SUPER_ADMIN' | 'ADMIN' | 'READER' | 'EDITOR' | 'REVIEWER';
export type ApiFieldError = { field: string; code: string; message: string };

export class ApiError extends Error {
  code?: string;
  fields?: Record<string, string>;
  existingPart?: { id: number; partNumber: number };
  missing?: Array<{ code: string; field?: string; itemId?: number; needed?: number }>;
  errors?: ApiFieldError[];
  status?: number;
  suggestion?: string;

  constructor(
    message: string,
    code?: string,
    fields?: Record<string, string>,
    existingPart?: { id: number; partNumber: number },
    missing?: Array<{ code: string; field?: string; itemId?: number; needed?: number }>,
    errors?: ApiFieldError[],
    status?: number,
    suggestion?: string
  ) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.fields = fields;
    this.existingPart = existingPart;
    this.missing = missing;
    this.errors = errors;
    this.status = status;
    this.suggestion = suggestion;
  }
}

export interface PlatformUser {
  id: number;
  firstName: string;
  lastName: string;
  email: string;
  role: UserRole;
  status: 'ACTIVE' | 'PENDING' | 'SUSPENDED';
  emailVerifiedAt: string | null;
  mustChangePassword?: boolean;
  language: 'fr' | 'en' | 'ar';
  emailPreferences?: { marketing: boolean; reminders: boolean; inApp?: Record<string, boolean> };
  subscriptions?: ReaderSubscription[];
}

export interface ReaderSubscription {
  id: number;
  planId: number;
  status: 'active' | 'trialing' | 'past_due' | 'canceled' | 'incomplete' | 'incomplete_expired' | 'unpaid' | 'paused' | 'expired';
  startedAt: string | null;
  expiresAt: string | null;
  gracePeriodEndsAt: string | null;
  cancelAtPeriodEnd: boolean;
  accessActive: boolean;
  canManageRenewal?: boolean;
  plan?: {
    id: number;
    name: string;
    slug: string;
    price: number | string;
    currency: string;
    interval: string;
    translations?: Partial<Record<'ar' | 'en' | 'fr', { name: string; features: string[] }>>;
  };
}

const LEGACY_AUTH_TOKEN_KEYS = ['storiesToken', 'tenderingToken'];
const CSRF_COOKIE = 'stories_csrf';
const CSRF_HEADER = 'X-CSRF-Token';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const PUBLIC_AUTH_PATHS = [
  '/auth/login',
  '/admin/auth/login',
  '/admin/auth/verify-code',
  '/auth/password/request-code',
  '/auth/password/verify-code',
  '/auth/password/reset',
  '/reader/auth/register/request-code',
  '/reader/auth/register/verify-code',
  '/reader/auth/register',
  '/admin/auth/register/request-code',
  '/admin/auth/register/verify-code',
  '/admin/auth/register'
];

let csrfToken: string | null = null;
let csrfRefreshPromise: Promise<void> | null = null;

function clearLegacyAuthTokens() {
  try {
    for (const key of LEGACY_AUTH_TOKEN_KEYS) localStorage.removeItem(key);
  } catch {
    /* Storage disabled: nothing to clean. */
  }
}

clearLegacyAuthTokens();

export function clearAuthState() {
  csrfToken = null;
  clearLegacyAuthTokens();
}

function readCsrfCookie(): string | null {
  if (typeof document === 'undefined') return null;
  for (const part of document.cookie.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== CSRF_COOKIE) continue;
    try {
      return decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      return part.slice(index + 1).trim();
    }
  }
  return null;
}

function currentCsrfToken(): string | null {
  return csrfToken || readCsrfCookie();
}

function rememberCsrfToken(body: unknown) {
  if (body && typeof body === 'object' && typeof (body as { csrfToken?: unknown }).csrfToken === 'string') {
    csrfToken = (body as { csrfToken: string }).csrfToken;
  }
}

function isCsrfFailure(status: number, body: Record<string, unknown>) {
  return status === 403 && body.code === 'CSRF_INVALID';
}

/**
 * Récupère le jeton CSRF courant quand un autre onglet a reconnecté la session
 * et fait tourner le cookie. Les appels concurrents partagent la même requête.
 */
function refreshCsrfToken(): Promise<void> {
  if (!csrfRefreshPromise) {
    csrfRefreshPromise = request<{ csrfToken?: string }>('/auth/me')
      .then((body) => {
        if (body && typeof body === 'object' && typeof body.csrfToken === 'string') {
          rememberCsrfToken(body);
        } else {
          // Repli sur le cookie lisible si la réponse ne le rappelle pas.
          csrfToken = null;
        }
      })
      .finally(() => {
        csrfRefreshPromise = null;
      });
  }
  return csrfRefreshPromise;
}

function applyCsrfHeader(headers: Headers, method: string) {
  if (SAFE_METHODS.has(method)) return;
  const token = currentCsrfToken();
  if (token) headers.set(CSRF_HEADER, token);
}

function hasSessionHint(): boolean {
  try {
    return Boolean(localStorage.getItem('storiesUserSnapshot'));
  } catch {
    return false;
  }
}

function sessionCacheNamespace(): string | null {
  try {
    const raw = localStorage.getItem('storiesUserSnapshot');
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { user?: { id?: number } };
    return parsed?.user?.id ? `user-${parsed.user.id}` : null;
  } catch {
    return null;
  }
}

function isPublicAuthPath(path: string): boolean {
  return PUBLIC_AUTH_PATHS.some((candidate) => path === candidate || path.startsWith(`${candidate}?`));
}

function notifyExpiredSession() {
  clearAuthState();
  window.dispatchEvent(new CustomEvent('story-auth:expired'));
}

function apiUrl(path: string) {
  if (IS_ADMIN_APP && path.startsWith('/admin/')) {
    return `${ADMIN_API_BASE_URL}${path.slice('/admin'.length)}`;
  }
  return `${CLIENT_API_BASE_URL}${path}`;
}

type ApiErrorContext = {
  path: string;
  language: string;
  bearerToken?: string;
  dispatchSaveError?: boolean;
};

/**
 * Construit l'ApiError d'une réponse en erreur et déclenche les événements
 * partagés (échec de sauvegarde, session expirée, erreurs de formulaire admin),
 * pour que le chemin fetch (request) et le chemin XMLHttpRequest
 * (uploadWithProgress) restent strictement alignés.
 */
function apiErrorFromResponse(status: number, body: Record<string, unknown>, context: ApiErrorContext): ApiError {
  const { path, language, bearerToken, dispatchSaveError = true } = context;
  if (dispatchSaveError) window.dispatchEvent(new Event('save:error'));
  if (status === 401 && !bearerToken && !isPublicAuthPath(path) && hasSessionHint()) {
    notifyExpiredSession();
  }
  if (Array.isArray(body.errors) && body.errors.length && path.startsWith('/admin/') && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('admin-form-errors', {
      detail: { errors: body.errors, message: body.message || '', suggestion: body.suggestion || '' }
    }));
  }
  if (
    status === 409 &&
    typeof body.message === 'string' &&
    /e-?mail/i.test(body.message) &&
    /(déjà|already|exists)/i.test(body.message)
  ) {
    return new ApiError(
      duplicateEmailMessages[language as AuthLanguage],
      typeof body.code === 'string' ? body.code : undefined
    );
  }
  return new ApiError(
    typeof body.message === 'string' && body.message ? body.message : `Erreur API (${status}).`,
    typeof body.code === 'string' ? body.code : undefined,
    body.fields as Record<string, string> | undefined,
    body.existingPart as ApiError['existingPart'],
    body.missing as ApiError['missing'],
    body.errors as ApiFieldError[] | undefined,
    status,
    typeof body.suggestion === 'string' ? body.suggestion : undefined
  );
}

export async function request<T>(path: string, init: RequestInit = {}, bearerToken?: string, retriedCsrf = false): Promise<T> {
  clearLegacyAuthTokens();
  const isFormData = typeof FormData !== 'undefined' && init.body instanceof FormData;
  const headers = new Headers(init.headers);
  if (!isFormData && init.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const method = (init.method || 'GET').toUpperCase();
  if (bearerToken) headers.set('Authorization', `Bearer ${bearerToken}`);
  applyCsrfHeader(headers, method);

  const controller = new AbortController();
  const abortFromCaller = () => controller.abort(init.signal?.reason);
  if (init.signal?.aborted) abortFromCaller();
  else init.signal?.addEventListener('abort', abortFromCaller, { once: true });
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const language = window.location.pathname.match(/^\/(ar|en|fr)(?:\/|$)/)?.[1] || 'ar';
  const messageLanguage = isSiteLanguage(language) ? language : 'ar';
  headers.set('Accept-Language', language);
  const localizedPath = method === 'GET' && isSiteLanguage(language) && !/[?&]lang=/.test(path)
    ? `${path}${path.includes('?') ? '&' : '?'}lang=${language}`
    : path;
  /*
   * Offline mode: an allowlisted GET is written to IndexedDB after a successful
   * response, and served from there when the network is gone. Writes, payments
   * and admin routes are never cached (see offline/policy.ts).
   */
  const cachePolicy = method === 'GET' ? cachePolicyFor(localizedPath) : null;
  const cacheKey = cachePolicy ? jsonCacheKey(localizedPath, cachePolicy, sessionCacheNamespace()) : '';

  try {
    const response = await fetch(apiUrl(localizedPath), {
      ...init,
      credentials: 'include',
      headers,
      signal: controller.signal
    });
    if (response.status === 204) return undefined as T;
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (
        !retriedCsrf &&
        !bearerToken &&
        !SAFE_METHODS.has(method) &&
        !isPublicAuthPath(path) &&
        isCsrfFailure(response.status, body)
      ) {
        await refreshCsrfToken();
        return request(path, init, bearerToken, true);
      }
      // Code FA administrateur expiré ou en attente : l'interface redemande le code.
      if (response.status === 403 && body?.code === 'TWO_FACTOR_REQUIRED' && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('admin-2fa-required', { detail: { expired: Boolean(body.expired) } }));
      }
      throw apiErrorFromResponse(response.status, body, {
        path,
        language,
        bearerToken,
        dispatchSaveError: method !== 'GET'
      });
    }
    rememberCsrfToken(body);
    if (cachePolicy) void writeCachedJson(cacheKey, body, cachePolicy);
    return body as T;
  } catch (error) {
    const abortedByCaller = Boolean(init.signal?.aborted);
    if (!abortedByCaller) {
      const timedOut = controller.signal.aborted;
      // Only a network failure may fall back to the device copy. An API error
      // (4xx/5xx) proves the server answered and must reach the caller as is.
      const networkFailure = timedOut || error instanceof TypeError;
      if (networkFailure && cachePolicy) {
        const cached = await readCachedJson<T>(cacheKey, cachePolicy);
        if (cached !== undefined) {
          window.dispatchEvent(new Event('offline:cache-hit'));
          return cached;
        }
      }
      if (timedOut) {
        throw new Error('La demande prend plus de temps que prévu. Vérifiez votre connexion et réessayez dans un instant.');
      }
      if (networkFailure && method === 'GET') {
        throw new OfflineUnavailableError(translateText(
          'لا يوجد اتصال بالإنترنت، وهذا المحتوى غير محفوظ على هذا الجهاز.',
          messageLanguage
        ));
      }
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    init.signal?.removeEventListener('abort', abortFromCaller);
  }
}

/**
 * Envoi multipart avec suivi de progression (XMLHttpRequest, seul moyen
 * d'obtenir l'avancement réel d'un téléversement côté navigateur).
 */
function uploadWithProgress<T>(path: string, body: FormData, onProgress: (percent: number) => void): Promise<T> {
  clearLegacyAuthTokens();
  const language = window.location.pathname.match(/^\/(ar|en|fr)(?:\/|$)/)?.[1] || 'ar';
  return new Promise<T>((resolve, reject) => {
    const send = (retriedCsrf: boolean) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', apiUrl(path));
      xhr.withCredentials = true;
      const csrf = currentCsrfToken();
      if (csrf) xhr.setRequestHeader(CSRF_HEADER, csrf);
      xhr.setRequestHeader('Accept-Language', language);
      xhr.timeout = UPLOAD_TIMEOUT_MS;
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
      };
      xhr.onload = () => {
        let parsed: Record<string, unknown> = {};
        try {
          parsed = xhr.responseText ? JSON.parse(xhr.responseText) : {};
        } catch {
          parsed = {};
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          onProgress(1);
          resolve(parsed as T);
          return;
        }
        if (!retriedCsrf && isCsrfFailure(xhr.status, parsed)) {
          void refreshCsrfToken().then(() => send(true), reject);
          return;
        }
        reject(apiErrorFromResponse(xhr.status, parsed, { path, language }));
      };
      xhr.onerror = () => reject(new Error('Le téléversement a échoué. Vérifiez votre connexion et réessayez.'));
      xhr.ontimeout = () => reject(new Error('Le téléversement prend plus de temps que prévu. Vérifiez votre connexion et réessayez.'));
      xhr.send(body);
    };
    send(false);
  });
}

async function requestBlob(path: string): Promise<Blob> {
  clearLegacyAuthTokens();
  const headers = new Headers();
  headers.set('Accept-Language', window.location.pathname.match(/^\/(ar|en|fr)(?:\/|$)/)?.[1] || 'ar');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(apiUrl(path), {
      credentials: 'include',
      headers,
      signal: controller.signal
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      if (response.status === 401 && hasSessionHint()) notifyExpiredSession();
      throw new ApiError(
        body.message || `Erreur API (${response.status}).`,
        body.code,
        body.fields,
        body.existingPart,
        body.missing,
        body.errors,
        response.status,
        body.suggestion
      );
    }
    return await response.blob();
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error('La demande prend plus de temps que prévu. Vérifiez votre connexion et réessayez dans un instant.');
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body: unknown, init: RequestInit = {}) =>
    request<T>(path, { ...init, method: 'POST', body: JSON.stringify(body) }),
  uploadFile: <T>(path: string, file: File, fields?: Record<string, string>, onProgress?: (percent: number) => void) => {
    const formData = new FormData();
    formData.append('file', file);
    Object.entries(fields || {}).forEach(([name, value]) => formData.append(name, value));
    if (!onProgress) return request<T>(path, { method: 'POST', body: formData });
    return uploadWithProgress<T>(path, formData, onProgress);
  },
  /**
   * Compresse une image avant envoi (canvas → WebP). À utiliser quand les
   * métadonnées du dépôt (nom, type MIME) doivent être enregistrées avant le
   * téléversement lui-même, comme dans la bibliothèque de médias.
   */
  prepareImage: (file: File, onProgress?: (percent: number) => void) =>
    compressImageForUpload(file, { onProgress }),
  /**
   * Envoi d'une image : compression canvas (redimensionnement + WebP) puis
   * téléversement, avec une progression qui couvre les deux phases (30 % / 70 %).
   * Avec `prepared`, le fichier déjà compressé est envoyé tel quel et seule la
   * phase d'envoi est rapportée (30 % → 100 %).
   */
  uploadImage: async <T>(
    path: string,
    file: File,
    fields?: Record<string, string>,
    onProgress?: (percent: number) => void,
    options: { prepared?: File } = {}
  ) => {
    const compressed = options.prepared || await compressImageForUpload(file, {
      onProgress: onProgress ? (value) => onProgress(value * 0.3) : undefined
    });
    return api.uploadFile<T>(path, compressed, fields, onProgress
      ? (value) => onProgress(0.3 + value * 0.7)
      : undefined);
  },
  patch: <T>(path: string, body: unknown) =>
    request<T>(path, { method: 'PATCH', body: JSON.stringify(body) }),
  put: <T>(path: string, body: unknown) =>
    request<T>(path, { method: 'PUT', body: JSON.stringify(body) }),
  postWithBearer: <T>(path: string, body: unknown, bearerToken: string) =>
    request<T>(path, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { Authorization: `Bearer ${bearerToken}` }
    }, bearerToken),
  getBlob: (path: string) => requestBlob(path),
  delete: <T>(path: string, body?: unknown) => request<T>(path, {
    method: 'DELETE',
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  })
};
