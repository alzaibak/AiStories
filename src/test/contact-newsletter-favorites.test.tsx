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
    user: { id: 5, firstName: 'Reader', lastName: 'Test', email: 'reader@example.test', role: 'READER', status: 'ACTIVE', emailVerifiedAt: null, language: 'fr' },
    isLoading: false,
    logout: vi.fn()
  })
}));

import { ContactPage } from '@/pages/stories/ContactPage';
import { NewsletterSignup } from '@/components/NewsletterSignup';
import { FavoritesList } from '@/components/FavoritesList';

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

function setField(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype = element instanceof HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('contact, newsletter et favoris', () => {
  it('envoie le formulaire de contact en français avec la langue active', async () => {
    apiMock.post.mockResolvedValueOnce({ id: 1, message: 'ok' });
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/fr/contact']}>
          <Routes>
            <Route path="/:locale/contact" element={<ContactPage />} />
          </Routes>
        </MemoryRouter>
      );
    });
    await flush();
    expect(container.textContent).toContain('Nous contacter');
    const inputs = Array.from(container.querySelectorAll('input'));
    const textarea = container.querySelector('textarea') as HTMLTextAreaElement;
    await act(async () => {
      setField(inputs[0], 'Amina Test');
      setField(inputs[1], 'amina@example.test');
      setField(inputs[2], 'Question commande');
      setField(textarea, 'Bonjour, où en est ma commande ?');
    });
    const form = container.querySelector('form') as HTMLFormElement;
    await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await flush();
    expect(apiMock.post).toHaveBeenCalledWith('/contact', {
      name: 'Amina Test',
      email: 'amina@example.test',
      subject: 'Question commande',
      message: 'Bonjour, où en est ma commande ?',
      language: 'fr'
    });
    expect(container.textContent).toContain('Votre message a bien été envoyé');
  });

  it('inscrit à la newsletter avec double confirmation (message générique)', async () => {
    apiMock.post.mockResolvedValueOnce({ message: 'ok' });
    await act(async () => {
      root.render(<NewsletterSignup language="fr" />);
    });
    const input = container.querySelector('input[type="email"]') as HTMLInputElement;
    await act(async () => { setField(input, 'reader@example.test'); });
    const form = container.querySelector('form') as HTMLFormElement;
    await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await flush();
    expect(apiMock.post).toHaveBeenCalledWith('/newsletter/subscribe', { email: 'reader@example.test', language: 'fr' });
    expect(container.textContent).toContain('lien de confirmation');
  });

  it('affiche les favoris du lecteur et permet d’en retirer un', async () => {
    apiMock.get.mockResolvedValueOnce({
      items: [{
        favoriteId: 3, id: 9, type: 'story', slug: 'histoire-test', title: 'Histoire test',
        summary: '', cover: null, href: '/stories/histoire-test'
      }]
    });
    apiMock.delete.mockResolvedValueOnce(undefined);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <FavoritesList language="fr" />
        </MemoryRouter>
      );
    });
    await flush();
    expect(container.textContent).toContain('Favoris');
    expect(container.textContent).toContain('Histoire test');
    const remove = Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.includes('Retirer des favoris'));
    expect(remove).toBeTruthy();
    await act(async () => { remove?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();
    expect(apiMock.delete).toHaveBeenCalledWith('/me/favorites/story/9');
    expect(container.textContent).not.toContain('Histoire test');
  });
});
