import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn(), uploadFile: vi.fn() }));
vi.mock('@/lib/api', () => {
  class ApiError extends Error {
    fields?: Record<string, string>;
  }
  return { api: apiMock, ApiError };
});

const auth = vi.hoisted(() => ({ role: 'ADMIN' }));
vi.mock('@/contexts/StoryAuthContext', () => ({
  useStoryAuth: () => ({
    user: {
      id: 2,
      firstName: 'Test',
      lastName: 'User',
      email: 'user@example.test',
      role: auth.role,
      status: 'ACTIVE',
      emailVerifiedAt: null,
      language: 'fr'
    },
    isLoading: false,
    logout: vi.fn()
  })
}));

import AdminContentPage from '@/pages/stories/AdminContentPage';
import { AdminBooksPage } from '@/pages/stories/AdminDashboardPages';

const books = [{
  id: 11,
  title: 'Livre existant',
  description: 'Description',
  slug: 'livre-existant',
  format: 'ebook',
  price: '12.00',
  currency: 'EUR',
  isPublished: true,
  status: 'published',
  publishedAt: '2026-01-01T00:00:00.000Z',
  fileStorageKey: 'books/ar.pdf',
  bookFiles: { ar: { key: 'books/ar.pdf' } }
}];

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
          <Route path="/:locale/admin/shop/books" element={<AdminBooksPage />} />
          <Route path="/:locale/admin/shop/books/new" element={<AdminContentPage />} />
        </Routes>
      </MemoryRouter>
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  auth.role = 'ADMIN';
  apiMock.get.mockImplementation((path: string) => {
    if (path === '/admin/content/books') return Promise.resolve(books);
    return Promise.resolve([]);
  });
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.clearAllMocks();
});

describe('création de livre réservée aux administrateurs', () => {
  it('masque le bouton d’ajout de livre pour un éditeur sans retirer la modification', async () => {
    auth.role = 'EDITOR';
    await renderAt('/fr/admin/shop/books');

    expect(container?.querySelector('a[href="/fr/admin/shop/books/new"]')).toBeNull();
    expect(container?.querySelector('a[href="/fr/admin/shop/books/11/edit"]')).not.toBeNull();
    expect(container?.textContent).toContain('Livre existant');
  });

  it('montre le bouton d’ajout de livre pour un administrateur', async () => {
    await renderAt('/fr/admin/shop/books');

    expect(container?.querySelector('a[href="/fr/admin/shop/books/new"]')).not.toBeNull();
  });

  it('remplace le formulaire d’ajout par un message clair pour un éditeur', async () => {
    auth.role = 'EDITOR';
    await renderAt('/fr/admin/shop/books/new');

    expect(container?.textContent).toContain('La création d’un nouveau livre est réservée aux administrateurs.');
    expect(container?.textContent).not.toContain('Ajouter un livre dans ses langues');
    expect(container?.querySelector('form')).toBeNull();
    expect(container?.querySelector('a[href="/fr/admin/shop/books"]')).not.toBeNull();
    expect(apiMock.post).not.toHaveBeenCalled();
  });

  it('montre le formulaire d’ajout de livre à un administrateur', async () => {
    await renderAt('/fr/admin/shop/books/new');

    expect(container?.textContent).toContain('Ajouter un livre dans ses langues');
    expect(container?.textContent).not.toContain('La création d’un nouveau livre est réservée aux administrateurs.');
    expect(container?.querySelector('form')).not.toBeNull();
  });
});
