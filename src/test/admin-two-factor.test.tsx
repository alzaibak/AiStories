import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock('@/lib/api', () => ({
  api: apiMock,
  ApiError: class ApiError extends Error {}
}));
vi.mock('@/contexts/StoryAuthContext', () => ({
  useStoryAuth: () => ({
    user: { id: 1, firstName: 'Admin', lastName: 'Test', email: 'admin@example.test', role: 'ADMIN', status: 'ACTIVE', emailVerifiedAt: null, language: 'fr' },
    isLoading: false,
    logout: vi.fn()
  })
}));

import { AdminTwoFactorPage } from '@/pages/stories/AdminSitePages';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
});

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function renderPage() {
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={['/fr/admin/system/2fa']}>
        <Routes>
          <Route path="/:locale/admin/system/2fa" element={<AdminTwoFactorPage />} />
        </Routes>
      </MemoryRouter>
    );
  });
  await flush();
}

function setInput(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('page Code FA (TOTP) administrateur', () => {
  it('affiche le QR code puis masque le formulaire dès l’activation et garde la durée', async () => {
    apiMock.get.mockResolvedValueOnce({ enabled: false, verified: true, verifiedUntil: null, remainingSeconds: null });
    apiMock.post.mockImplementation(async (path: string) => {
      if (path === '/admin/2fa/setup') {
        return { secret: 'JBSWY3DPEHPK3PXP', otpauthUrl: 'otpauth://totp/Test:admin?secret=JBSWY3DPEHPK3PXP', qrCodeDataUrl: 'data:image/png;base64,AAAA' };
      }
      if (path === '/admin/2fa/enable') {
        return { enabled: true, verified: true, verifiedUntil: new Date(Date.now() + 3600 * 1000).toISOString(), remainingSeconds: 3600 };
      }
      return {};
    });
    await renderPage();
    expect(container.textContent).toContain('Configurer la vérification');
    const activate = Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.includes('Activer la vérification'));
    expect(activate).toBeTruthy();
    await act(async () => { activate?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();

    const qr = container.querySelector('img');
    expect(qr).toBeTruthy();
    expect(qr?.getAttribute('src')).toContain('data:image/png;base64');
    expect(container.textContent).toContain('JBSWY3DPEHPK3PXP');

    const codeInput = container.querySelector('input[inputmode="numeric"]') as HTMLInputElement;
    expect(codeInput).toBeTruthy();
    await act(async () => { setInput(codeInput, '123456'); });
    const form = container.querySelector('form') as HTMLFormElement;
    await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await flush();

    expect(apiMock.post).toHaveBeenCalledWith('/admin/2fa/enable', { code: '123456' });
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('Vérification activée');
    expect(container.textContent).toContain('Vérification active. Temps restant');
    expect(container.textContent).toMatch(/\d{2}:\d{2}/);
  });

  it('quand le code FA est déjà activé, seul l’état et la durée restante sont affichés', async () => {
    apiMock.get.mockResolvedValueOnce({
      enabled: true,
      verified: true,
      verifiedUntil: new Date(Date.now() + 1800 * 1000).toISOString(),
      remainingSeconds: 1800
    });
    await renderPage();
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).not.toContain('Configurer la vérification');
    expect(container.textContent).toContain('Vérification activée');
    expect(container.textContent).toMatch(/\d{2}:\d{2}/);
  });

  it('affiche l’écran de blocage quand la vérification est expirée côté serveur', async () => {
    apiMock.get.mockResolvedValueOnce({ enabled: true, verified: false, verifiedUntil: null, remainingSeconds: 0 });
    await renderPage();
    expect(container.textContent).toContain('Vérification requise');
    expect(container.textContent).not.toContain('Configurer la vérification');
  });
});
