import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, clearAuthState, request } from '@/lib/api';

function clearCookies() {
  for (const part of document.cookie.split(';')) {
    const name = part.split('=')[0]?.trim();
    if (name) document.cookie = `${name}=; Max-Age=0; path=/`;
  }
}

describe('erreurs API', () => {
  afterEach(() => {
    clearAuthState();
    clearCookies();
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('explique clairement qu’un e-mail existe déjà et indique quoi faire', async () => {
    window.history.replaceState({}, '', '/fr/signup');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ message: 'Cette adresse e-mail est déjà utilisée.' }),
      { status: 409, headers: { 'Content-Type': 'application/json' } }
    )));

    await expect(request('/reader/auth/register/request-code', {
      method: 'POST',
      body: JSON.stringify({ email: 'existing@example.test' })
    })).rejects.toThrow(
      'Cette adresse e-mail est déjà associée à un compte. Connectez-vous ou utilisez une autre adresse.'
    );
    window.history.replaceState({}, '', '/');
  });

  it('envoie la langue de la route aux endpoints de lecture', async () => {
    window.history.replaceState({}, '', '/fr/stories');
    const fetchMock = vi.fn().mockResolvedValue(new Response(
      JSON.stringify([]),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    ));
    vi.stubGlobal('fetch', fetchMock);

    await request('/stories');

    expect(fetchMock.mock.calls[0][0]).toContain('/stories?lang=fr');
    expect(fetchMock.mock.calls[0][1].credentials).toBe('include');
    expect(new Headers(fetchMock.mock.calls[0][1].headers).has('Authorization')).toBe(false);
    window.history.replaceState({}, '', '/');
  });

  it('envoie le jeton CSRF reçu de l’API sur les écritures, sans stocker de session dans localStorage', async () => {
    window.history.replaceState({}, '', '/fr/account');
    localStorage.setItem('storiesToken', 'ancien-jeton');
    localStorage.setItem('tenderingToken', 'ancien-jeton-legacy');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(
        JSON.stringify({ user: { id: 7 }, subscriptions: [], csrfToken: 'csrf-session' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      ))
      .mockResolvedValueOnce(new Response(
        JSON.stringify({ items: [] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      ));
    vi.stubGlobal('fetch', fetchMock);

    await api.get('/auth/me');
    await api.post('/cart/items', { bookId: 1 });

    const postInit = fetchMock.mock.calls[1][1];
    const headers = new Headers(postInit.headers);
    expect(postInit.credentials).toBe('include');
    expect(headers.get('X-CSRF-Token')).toBe('csrf-session');
    expect(headers.has('Authorization')).toBe(false);
    expect(localStorage.getItem('storiesToken')).toBeNull();
    expect(localStorage.getItem('tenderingToken')).toBeNull();
    window.history.replaceState({}, '', '/');
  });

  it('lit aussi le cookie CSRF lisible quand il est disponible', async () => {
    window.history.replaceState({}, '', '/fr/account');
    document.cookie = 'stories_csrf=csrf-cookie; path=/';
    const fetchMock = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ ok: true }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    ));
    vi.stubGlobal('fetch', fetchMock);

    await api.patch('/account/email-preferences', { marketing: false });

    expect(new Headers(fetchMock.mock.calls[0][1].headers).get('X-CSRF-Token')).toBe('csrf-cookie');
    window.history.replaceState({}, '', '/');
  });

  it('signale une session expirée sans exposer de jeton stocké', async () => {
    window.history.replaceState({}, '', '/fr/account');
    localStorage.setItem('storiesUserSnapshot', JSON.stringify({ user: { id: 7 }, savedAt: Date.now() }));
    localStorage.setItem('storiesToken', 'ancien-jeton');
    const expired = vi.fn();
    window.addEventListener('story-auth:expired', expired);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ message: 'Identifiants invalides ou compte indisponible.' }),
      { status: 401, headers: { 'Content-Type': 'application/json' } }
    )));

    await expect(request('/auth/me')).rejects.toThrow('Identifiants invalides ou compte indisponible.');

    expect(expired).toHaveBeenCalledOnce();
    expect(localStorage.getItem('storiesToken')).toBeNull();
    window.removeEventListener('story-auth:expired', expired);
    window.history.replaceState({}, '', '/');
  });

  it('ne déconnecte pas une session pour un jeton ponctuel de vérification', async () => {
    localStorage.setItem('storiesUserSnapshot', JSON.stringify({ user: { id: 7 }, savedAt: Date.now() }));
    const expired = vi.fn();
    window.addEventListener('story-auth:expired', expired);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ message: 'Jeton invalide ou expiré.' }),
      { status: 401, headers: { 'Content-Type': 'application/json' } }
    )));

    await expect(api.postWithBearer('/reader/auth/register', {}, 'verification-token'))
      .rejects.toThrow('Jeton invalide ou expiré.');

    expect(expired).not.toHaveBeenCalled();
    window.removeEventListener('story-auth:expired', expired);
  });

  it('n’envoie pas d’en-tête CSRF sur une lecture', async () => {
    window.history.replaceState({}, '', '/fr/account');
    document.cookie = 'stories_csrf=csrf-cookie; path=/';
    const fetchMock = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ items: [] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    ));
    vi.stubGlobal('fetch', fetchMock);

    await api.get('/cart');
    expect(new Headers(fetchMock.mock.calls[0][1].headers).has('X-CSRF-Token')).toBe(false);
    window.history.replaceState({}, '', '/');
  });
});
