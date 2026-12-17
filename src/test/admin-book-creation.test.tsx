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

const printedBook = {
  id: 12,
  title: 'Livre imprimé',
  description: 'Description',
  slug: 'livre-imprime',
  format: 'print',
  availabilityMode: 'both',
  price: '20.00',
  digitalPrice: '8.00',
  currency: 'EUR',
  stockQuantity: 5,
  isReturnable: true,
  returnWindowDays: 14,
  isPublished: true,
  status: 'published',
  publishedAt: '2026-01-01T00:00:00.000Z',
  fileStorageKey: null,
  bookFiles: {},
  shippingCountries: ['FR'],
  shippingFees: { FR: '5.00' },
  shippingFreeOver: '40.00'
};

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
          <Route path="/:locale/admin/shop/books/:bookId/edit" element={<AdminContentPage />} />
        </Routes>
      </MemoryRouter>
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function fillTitleAndSubmit(title: string) {
  const titleInput = container?.querySelector<HTMLInputElement>('input[data-field="translations.ar.title"]');
  expect(titleInput).not.toBeNull();
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(titleInput, title);
    titleInput?.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    container?.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  auth.role = 'ADMIN';
  apiMock.get.mockImplementation((path: string) => {
    if (path === '/admin/content/books') return Promise.resolve([...books, printedBook]);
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

describe('accès à la création de livre', () => {
  it('montre le bouton d’ajout de livre à un éditeur sans retirer la modification', async () => {
    auth.role = 'EDITOR';
    await renderAt('/fr/admin/shop/books');

    expect(container?.querySelector('a[href="/fr/admin/shop/books/new"]')).not.toBeNull();
    expect(container?.querySelector('a[href="/fr/admin/shop/books/11/edit"]')).not.toBeNull();
    expect(container?.textContent).toContain('Livre existant');
  });

  it('montre le bouton d’ajout de livre à un administrateur', async () => {
    await renderAt('/fr/admin/shop/books');

    expect(container?.querySelector('a[href="/fr/admin/shop/books/new"]')).not.toBeNull();
  });

  it('montre le formulaire d’ajout de livre à un éditeur', async () => {
    auth.role = 'EDITOR';
    await renderAt('/fr/admin/shop/books/new');

    expect(container?.textContent).toContain('Ajouter un livre dans ses langues');
    expect(container?.querySelector('form')).not.toBeNull();
  });

  it('montre le formulaire d’ajout de livre à un administrateur', async () => {
    await renderAt('/fr/admin/shop/books/new');

    expect(container?.textContent).toContain('Ajouter un livre dans ses langues');
    expect(container?.querySelector('form')).not.toBeNull();
  });

  it('désactive le prix et l’upload PDF pour un éditeur et annonce le brouillon à 0 € sans PDF', async () => {
    auth.role = 'EDITOR';
    await renderAt('/fr/admin/shop/books/new');

    expect(container?.textContent).toContain('Ce livre sera enregistré en brouillon numérique à 0 € et sans fichier PDF.');
    expect(container?.textContent).toContain('Le téléversement de PDF est désactivé pour les éditeurs.');
    expect(container?.textContent).toContain('Enregistrer comme brouillon');

    const availability = container?.querySelector<HTMLSelectElement>('[data-field="availabilityMode"]');
    expect(availability).not.toBeNull();
    expect(availability?.disabled).toBe(true);
    expect(availability?.value).toBe('digital_only');

    const priceInput = container?.querySelector<HTMLInputElement>('input[type="number"]');
    expect(priceInput).not.toBeNull();
    expect(priceInput?.disabled).toBe(true);
    expect(priceInput?.value).toBe('0');

    const pdfInputs = container?.querySelectorAll<HTMLInputElement>('input[type="file"][accept*="pdf"]') || [];
    expect(pdfInputs.length).toBe(3);
    for (const input of pdfInputs) expect(input.disabled).toBe(true);
  });

  it('laisse le prix et l’upload PDF actifs pour un administrateur', async () => {
    await renderAt('/fr/admin/shop/books/new');

    expect(container?.textContent).not.toContain('Ce livre sera enregistré en brouillon numérique à 0 €');
    const availability = container?.querySelector<HTMLSelectElement>('[data-field="availabilityMode"]');
    expect(availability?.disabled).toBe(false);
    const priceInput = container?.querySelector<HTMLInputElement>('input[type="number"]');
    expect(priceInput?.disabled).toBe(false);
    for (const input of container?.querySelectorAll<HTMLInputElement>('input[type="file"][accept*="pdf"]') || []) {
      expect(input.disabled).toBe(false);
    }
  });

  it('enregistre le livre d’un éditeur en brouillon à 0 € sans PDF puis revient à la liste', async () => {
    auth.role = 'EDITOR';
    apiMock.post.mockImplementation((path: string) => {
      if (path === '/admin/content/books') return Promise.resolve({ id: 99 });
      return Promise.resolve({});
    });
    await renderAt('/fr/admin/shop/books/new');
    await fillTitleAndSubmit('Livre éditeur');

    const createCall = apiMock.post.mock.calls.find(([path]) => path === '/admin/content/books');
    expect(createCall).toBeDefined();
    expect(createCall?.[1]).toMatchObject({ availabilityMode: 'digital_only', price: 0, digitalPrice: 0 });
    expect(createCall?.[1]).not.toHaveProperty('previewFileKey');
    expect(createCall?.[1]).not.toHaveProperty('bookFiles');
    expect(createCall?.[1]).not.toHaveProperty('isPublished');
    expect(apiMock.uploadFile).not.toHaveBeenCalled();
    expect(container?.textContent).toContain('Livre existant');
  });

  it('désactive le prix et l’upload PDF pour un éditeur en modification avec un message clair', async () => {
    auth.role = 'EDITOR';
    apiMock.patch.mockResolvedValue(books[0]);
    await renderAt('/fr/admin/shop/books/11/edit');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    expect(container?.textContent).toContain('Ce livre sera enregistré sans modification du prix, de la disponibilité ni du fichier PDF.');
    expect(container?.textContent).toContain('Le téléversement de PDF est désactivé pour les éditeurs.');
    const availability = container?.querySelector<HTMLSelectElement>('[data-field="availabilityMode"]');
    expect(availability?.disabled).toBe(true);
    expect(availability?.value).toBe('digital_only');
    const priceInput = container?.querySelector<HTMLInputElement>('input[type="number"]');
    expect(priceInput).not.toBeNull();
    expect(priceInput?.disabled).toBe(true);
    expect(Number(priceInput?.value)).toBe(12);
    const pdfInputs = container?.querySelectorAll<HTMLInputElement>('input[type="file"][accept*="pdf"]') || [];
    expect(pdfInputs.length).toBe(3);
    for (const input of pdfInputs) expect(input.disabled).toBe(true);

    await fillTitleAndSubmit('Livre existant modifié');
    const patchCall = apiMock.patch.mock.calls.find(([path]) => path === '/admin/content/books/11');
    expect(patchCall).toBeDefined();
    expect(patchCall?.[1]).toMatchObject({ title: 'Livre existant modifié', price: 12 });
    expect(apiMock.uploadFile).not.toHaveBeenCalled();
    expect(apiMock.post).not.toHaveBeenCalled();
  });

  it('désactive les champs commerciaux et de livraison pour un éditeur en modification avec un message clair', async () => {
    auth.role = 'EDITOR';
    apiMock.patch.mockResolvedValue(printedBook);
    await renderAt('/fr/admin/shop/books/12/edit');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    expect(container?.textContent).toContain('Ce livre sera enregistré sans modification du prix, de la disponibilité ni du fichier PDF.');
    expect(container?.textContent).toContain('Seul un administrateur peut modifier le prix, la disponibilité, la devise, le stock, les retours, la livraison et ajouter un PDF plus tard.');
    const availability = container?.querySelector<HTMLSelectElement>('[data-field="availabilityMode"]');
    expect(availability?.disabled).toBe(true);
    expect(availability?.value).toBe('both');

    const fields = [
      'currency',
      'stockQuantity',
      'isReturnable',
      'returnWindowDays',
      'shippingCountries',
      'shippingFreeOver',
      'shippingFees.0.country',
      'shippingFees.0.fee'
    ];
    for (const field of fields) {
      const input = container?.querySelector<HTMLInputElement>(`[data-field="${field}"]`);
      expect(input, field).not.toBeNull();
      expect(input?.disabled, field).toBe(true);
    }
    expect(container?.querySelector<HTMLInputElement>('[data-field="currency"]')?.value).toBe('EUR');
    expect(container?.querySelector<HTMLInputElement>('[data-field="stockQuantity"]')?.value).toBe('5');
    expect(container?.querySelector<HTMLInputElement>('[data-field="isReturnable"]')?.checked).toBe(true);
    expect(container?.querySelector<HTMLInputElement>('[data-field="returnWindowDays"]')?.value).toBe('14');
    expect(container?.querySelector<HTMLInputElement>('[data-field="shippingCountries"]')?.value).toBe('FR');
    expect(Number(container?.querySelector<HTMLInputElement>('[data-field="shippingFreeOver"]')?.value)).toBe(40);

    for (const field of ['shippingFees.europe', 'shippingFees.add', 'shippingFees.0.remove']) {
      const button = container?.querySelector<HTMLButtonElement>(`button[data-field="${field}"]`);
      expect(button, field).not.toBeNull();
      expect(button?.disabled, field).toBe(true);
    }
  });

  it('laisse les champs commerciaux et de livraison actifs pour un administrateur en modification', async () => {
    apiMock.patch.mockResolvedValue(printedBook);
    await renderAt('/fr/admin/shop/books/12/edit');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    expect(container?.textContent).not.toContain('Seul un administrateur peut modifier le prix, la disponibilité, la devise, le stock, les retours, la livraison');
    expect(container?.querySelector<HTMLSelectElement>('[data-field="availabilityMode"]')?.disabled).toBe(false);
    for (const field of [
      'currency',
      'stockQuantity',
      'isReturnable',
      'returnWindowDays',
      'shippingCountries',
      'shippingFreeOver',
      'shippingFees.0.country',
      'shippingFees.0.fee'
    ]) {
      const input = container?.querySelector<HTMLInputElement>(`[data-field="${field}"]`);
      expect(input, field).not.toBeNull();
      expect(input?.disabled, field).toBe(false);
    }
    for (const field of ['shippingFees.europe', 'shippingFees.add', 'shippingFees.0.remove']) {
      expect(container?.querySelector<HTMLButtonElement>(`button[data-field="${field}"]`)?.disabled, field).toBe(false);
    }
  });

  it('laisse le prix et l’upload PDF actifs pour un administrateur en modification', async () => {
    apiMock.patch.mockResolvedValue(books[0]);
    await renderAt('/fr/admin/shop/books/11/edit');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    expect(container?.textContent).not.toContain('Ce livre sera enregistré sans modification du prix, de la disponibilité');
    const priceInput = container?.querySelector<HTMLInputElement>('input[type="number"]');
    expect(priceInput?.disabled).toBe(false);
    for (const input of container?.querySelectorAll<HTMLInputElement>('input[type="file"][accept*="pdf"]') || []) {
      expect(input.disabled).toBe(false);
    }
  });

  it('ne tente aucun upload PDF ni aucune publication quand un éditeur soumet la création', async () => {
    auth.role = 'EDITOR';
    apiMock.post.mockImplementation((path: string) => {
      if (path === '/admin/content/books') return Promise.resolve({ id: 100 });
      return Promise.resolve({});
    });
    await renderAt('/fr/admin/shop/books/new');

    const publishCheckbox = container?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(publishCheckbox?.disabled).toBe(true);
    await fillTitleAndSubmit('Livre éditeur sans publication');

    expect(apiMock.post.mock.calls.filter(([path]) => path === '/admin/content/books')).toHaveLength(1);
    expect(apiMock.post.mock.calls.some(([path]) => String(path).includes('/publish'))).toBe(false);
    expect(apiMock.post.mock.calls.some(([path]) => String(path).includes('/media'))).toBe(false);
    expect(apiMock.uploadFile).not.toHaveBeenCalled();
    expect(apiMock.patch).not.toHaveBeenCalled();
  });
});
