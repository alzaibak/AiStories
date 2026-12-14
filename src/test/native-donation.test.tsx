import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  auth: {
    user: {
      id: 5,
      email: 'reader@example.com',
      firstName: 'Sam',
      lastName: 'Reader',
      role: 'READER',
      subscriptions: []
    },
    isLoading: false,
    logout: vi.fn(),
    refreshUser: vi.fn(),
    error: null
  },
  get: vi.fn(),
  post: vi.fn()
}));

vi.mock('@/contexts/StoryAuthContext', () => ({
  useStoryAuth: () => mocks.auth
}));
// The bell polls the API on a timer and keeps Vitest open after the test.
vi.mock('@/components/NotificationBell', () => ({
  NotificationBell: () => null
}));
// Avoids loading the native Network plugin in jsdom; unrelated to the gate.
vi.mock('@/hooks/useOfflineStatus', () => ({ useOfflineStatus: () => true }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: {
    get: mocks.get,
    post: mocks.post,
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
    getBlob: vi.fn()
  }
}));

import { DonationCampaignPage, DonationsPage } from '@/pages/stories/DonationPages';

let root: Root | undefined;
let container: HTMLDivElement | undefined;

const campaign = {
  id: 3,
  title: 'حملة اختبار',
  description: 'وصف الحملة',
  currency: 'EUR',
  goalAmount: '1000',
  raisedAmount: '100'
};

const campaignDetail = {
  ...campaign,
  slug: 'qa-campagne',
  summary: 'ملخص الحملة',
  status: 'active',
  canDonate: true,
  allowCustomAmount: true,
  allowRecurring: true,
  allowAnonymous: true,
  minAmount: '1',
  maxAmount: null,
  donorCount: 0,
  targetUnits: null,
  sponsoredUnits: 0,
  unitName: '',
  costPerUnit: null,
  totalCost: '0',
  amountPercent: 10,
  tiers: [{ id: 1, label: 'مستوى تجريبي', amount: '10' }],
  items: [],
  places: [],
  updates: [],
  supporters: [],
  linked: { story: null, book: null, collection: null }
};

type NativeWindow = Window & { Capacitor?: { isNativePlatform: () => boolean } };

async function renderPage(native: boolean, path: string) {
  (window as NativeWindow).Capacitor = { isNativePlatform: () => native };
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/:locale/donations" element={<DonationsPage />} />
          <Route path="/:locale/donation-campaigns/:slug" element={<DonationCampaignPage />} />
        </Routes>
      </MemoryRouter>
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return container;
}

function mockCampaigns() {
  mocks.get.mockImplementation((path: string) => {
    if (path === '/donation-campaigns?limit=50') return Promise.resolve([campaign]);
    if (path === '/donation-campaigns/qa-campagne') return Promise.resolve(campaignDetail);
    if (path === '/cart') return Promise.resolve({ itemCount: 0 });
    return Promise.resolve([]);
  });
}

function controls(scope: ParentNode) {
  return Array.from(scope.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement>('input, textarea, button'));
}

function expectAllDisabled(scope: ParentNode) {
  const fields = controls(scope);
  expect(fields.length).toBeGreaterThan(0);
  expect(fields.every((field) => field.disabled)).toBe(true);
}

function noCheckoutRequest() {
  expect(mocks.post).not.toHaveBeenCalled();
  expect(mocks.get.mock.calls.some(([path]) => String(path).includes('/checkout'))).toBe(false);
}

// jsdom never loads Stripe.js, so a <script> assertion here would always pass.
// The real script and network proof is in
// scripts/qa/specs/07-native-donation.spec.ts.

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  delete (window as NativeWindow).Capacitor;
  root = undefined;
  container = undefined;
  vi.clearAllMocks();
});

const listCases = [
  { name: 'Arabic', path: '/ar/donations', notice: 'التبرع عبر البطاقة غير متاح داخل التطبيق', button: 'غير متاح', siteLabel: 'افتح صفحة التبرع في المتصفح' },
  { name: 'French', path: '/fr/donations', notice: 'Le don par carte n’est pas disponible dans l’application', button: 'Indisponible', siteLabel: 'Ouvrir la page de don dans votre navigateur' }
];

const detailCases = [
  { name: 'Arabic', path: '/ar/donation-campaigns/qa-campagne', notice: 'التبرع عبر البطاقة غير متاح داخل التطبيق', siteLabel: 'افتح صفحة التبرع في المتصفح' },
  { name: 'French', path: '/fr/donation-campaigns/qa-campagne', notice: 'Le don par carte n’est pas disponible dans l’application', siteLabel: 'Ouvrir la page de don dans votre navigateur' }
];

describe('native donation form', () => {
  it.each(listCases)('shows the $name notice and disables every control on the list', async ({ path, notice, button, siteLabel }) => {
    mockCampaigns();
    const page = await renderPage(true, path);

    expect(page.textContent).toContain(notice);
    const article = page.querySelector('article');
    expect(article).toBeTruthy();
    expectAllDisabled(article!);
    expect(article!.querySelector('button')?.textContent).toContain(button);
    const siteLink = page.querySelector<HTMLAnchorElement>('[data-testid="native-donation-site"]');
    expect(siteLink).toBeTruthy();
    expect(siteLink?.getAttribute('href')).toMatch(new RegExp(`/${path.split('/')[1]}/donations$`));
    expect(siteLink?.textContent).toContain(siteLabel);
    noCheckoutRequest();
  });

  it.each(listCases)('keeps the $name donation screen after the app becomes active again', async ({ path, notice, siteLabel }) => {
    mockCampaigns();
    const page = await renderPage(true, path);
    const siteLink = page.querySelector('[data-testid="native-donation-site"]');
    expect(siteLink).toBeTruthy();

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(page.textContent).toContain(notice);
    expect(page.querySelector('[data-testid="native-donation-site"]')).toBe(siteLink);
    expect(siteLink?.textContent).toContain(siteLabel);
  });

  it('blocks the list handler even if the disabled button is re-enabled', async () => {
    mockCampaigns();
    const page = await renderPage(true, '/ar/donations');
    const button = page.querySelector('article button') as HTMLButtonElement | null;
    expect(button).toBeTruthy();

    await act(async () => {
      button!.disabled = false;
      button!.click();
      await Promise.resolve();
    });

    noCheckoutRequest();
  });

  it.each(detailCases)('disables the $name campaign form and blocks a direct submit', async ({ path, notice, siteLabel }) => {
    mockCampaigns();
    const page = await renderPage(true, path);

    expect(page.textContent).toContain(notice);
    const form = Array.from(page.querySelectorAll('form')).find((node) => node.textContent?.includes('ساهم في الحملة'));
    expect(form).toBeTruthy();
    expectAllDisabled(form!);
    expect(form!.querySelector('input[type="radio"]')).toBeTruthy();
    const siteLink = form!.querySelector<HTMLAnchorElement>('[data-testid="native-donation-site"]');
    expect(siteLink).toBeTruthy();
    expect(siteLink?.getAttribute('href')).toMatch(new RegExp(`/${path.split('/')[1]}/donations$`));
    expect(siteLink?.textContent).toContain(siteLabel);
    await act(async () => {
      form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    noCheckoutRequest();
  });

  it('keeps the card donation on the website', async () => {
    mockCampaigns();
    const page = await renderPage(false, '/ar/donations');

    expect(page.textContent).not.toContain('التبرع عبر البطاقة غير متاح داخل التطبيق');
    expect(page.querySelector('[data-testid="native-donation-site"]')).toBeNull();
    const button = page.querySelector<HTMLButtonElement>('article button');
    expect(button).toBeTruthy();
    expect(button?.disabled).toBe(false);
  });
});
