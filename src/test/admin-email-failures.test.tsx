import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
  getBlob: vi.fn()
}));

vi.mock('@/lib/api', () => {
  class ApiError extends Error {}
  return { api: apiMock, ApiError };
});

vi.mock('@/contexts/StoryAuthContext', () => ({
  useStoryAuth: () => ({
    user: {
      id: 991,
      firstName: 'QA',
      lastName: 'Admin',
      email: 'qa.admin@qa.test',
      role: 'ADMIN',
      status: 'ACTIVE',
      emailVerifiedAt: null,
      language: 'fr'
    },
    isLoading: false,
    logout: vi.fn()
  })
}));

vi.mock('@/pages/stories/AdminOrderShippedEmailPreview', () => ({
  OrderShippedEmailPreview: () => null
}));

import { AdminEmailTemplatesPage } from '@/pages/stories/AdminOperationsPages';

type Delivery = {
  id: number;
  recipient: string;
  templateCode: string | null;
  status: string;
  errorCode: string | null;
  createdAt: string;
};

const templatesResponse = {
  items: [
    {
      id: 1,
      code: 'order_shipped',
      isActive: true,
      translations: {
        ar: { subject: 'تم شحن طلبك', body: 'نص عربي' },
        fr: { subject: 'Votre commande a été expédiée', body: 'Texte français' },
        en: { subject: 'Your order has shipped', body: 'English text' }
      }
    }
  ],
  total: 1,
  page: 1,
  limit: 20
};

function delivery(overrides: Partial<Delivery> & Pick<Delivery, 'id' | 'recipient' | 'status'>): Delivery {
  return {
    templateCode: 'order_shipped',
    errorCode: null,
    createdAt: new Date(Date.UTC(2026, 11, 17, 10, overrides.id)).toISOString(),
    ...overrides
  };
}

let root: Root | undefined;
let container: HTMLDivElement | undefined;

async function renderAt(path: string) {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/:locale/admin/system/emails" element={<AdminEmailTemplatesPage />} />
        </Routes>
      </MemoryRouter>
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  apiMock.get.mockImplementation((path: string) => {
    if (path.startsWith('/admin/system/email-templates')) return Promise.resolve(templatesResponse);
    if (path === '/admin/system/email-deliveries?limit=20') return Promise.resolve({ items: [] });
    return Promise.resolve({});
  });
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.clearAllMocks();
});

describe('admin — affichage des échecs d’envoi des e-mails', () => {
  it('affiche des codes d’erreur SMTP lisibles dans le journal en français et en anglais', async () => {
    const deliveries = [
      delivery({ id: 1, recipient: 'envoye@example.test', status: 'sent' }),
      delivery({ id: 2, recipient: 'connexion@example.test', status: 'failed', errorCode: 'ESOCKET' }),
      delivery({ id: 3, recipient: 'auth@example.test', status: 'failed', errorCode: 'EAUTH' }),
      delivery({ id: 4, recipient: 'inconnu@example.test', status: 'failed', errorCode: 'EUNKNOWN' })
    ];
    apiMock.get.mockImplementation((path: string) => {
      if (path.startsWith('/admin/system/email-templates')) return Promise.resolve(templatesResponse);
      if (path === '/admin/system/email-deliveries?limit=20') return Promise.resolve({ items: deliveries });
      return Promise.resolve({});
    });

    await renderAt('/fr/admin/system/emails');
    expect(container?.textContent).toContain('Journal des derniers e-mails');
    expect(container?.textContent).toContain('Connexion au serveur e-mail impossible (ESOCKET)');
    expect(container?.textContent).toContain('Le serveur e-mail a refusé l’authentification (EAUTH)');
    expect(container?.textContent).toContain('EUNKNOWN');
    expect(container?.textContent).toContain('Échec');
    expect(container?.textContent).toContain('Envoyé');

    await renderAt('/en/admin/system/emails');
    expect(container?.textContent).toContain('Recent email log');
    expect(container?.textContent).toContain('Could not connect to the mail server (ESOCKET)');
    expect(container?.textContent).toContain('The mail server rejected authentication (EAUTH)');
    expect(container?.textContent).toContain('Failed');
    expect(container?.textContent).toContain('Sent');
  });

  it('affiche le nombre d’échecs dans la notice et rafraîchit le journal après le traitement des rappels', async () => {
    const initialDeliveries = [
      delivery({ id: 1, recipient: 'avant@example.test', status: 'sent' })
    ];
    const refreshedDeliveries = [
      delivery({ id: 2, recipient: 'echec@example.test', status: 'failed', errorCode: 'ECONNREFUSED' }),
      ...initialDeliveries
    ];
    let deliveryRequests = 0;
    apiMock.get.mockImplementation((path: string) => {
      if (path.startsWith('/admin/system/email-templates')) return Promise.resolve(templatesResponse);
      if (path === '/admin/system/email-deliveries?limit=20') {
        deliveryRequests += 1;
        return Promise.resolve({ items: deliveryRequests === 1 ? initialDeliveries : refreshedDeliveries });
      }
      return Promise.resolve({});
    });
    apiMock.post.mockResolvedValue({ processed: 7, sent: 2, failed: 5 });

    await renderAt('/fr/admin/system/emails');
    expect(container?.textContent).toContain('avant@example.test');
    expect(container?.textContent).not.toContain('echec@example.test');
    expect(deliveryRequests).toBe(1);

    const processButton = Array.from(container?.querySelectorAll<HTMLButtonElement>('button') || [])
      .find((button) => button.textContent?.includes('Traiter les rappels dus maintenant'));
    expect(processButton).toBeTruthy();

    await act(async () => {
      Simulate.click(processButton!);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(apiMock.post).toHaveBeenCalledWith('/admin/system/reminders/process', {});
    expect(deliveryRequests).toBe(2);
    expect(container?.querySelector('[role="status"]')?.textContent)
      .toBe('Rappels vérifiés: 7 · Envoyés: 2 · Échecs: 5');
    expect(container?.textContent).toContain('echec@example.test');
    expect(container?.textContent).toContain('Connexion au serveur e-mail impossible (ECONNREFUSED)');
    expect(container?.textContent).toContain('avant@example.test');
  });
});
