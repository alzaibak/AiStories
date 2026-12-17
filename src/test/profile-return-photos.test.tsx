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

import ProfilePage from '@/pages/stories/ProfilePage';

let root: Root | undefined;
let container: HTMLDivElement | undefined;

const summary = {
  user: {
    id: 5,
    firstName: 'Sam',
    lastName: 'Reader',
    email: 'reader@example.com',
    language: 'ar',
    avatarUrl: null,
    createdAt: '2025-01-01T00:00:00.000Z',
    points: 120
  },
  plan: { name: 'Free', status: 'free', expiresAt: null, cancelAtPeriodEnd: false },
  level: { level: 2, name: 'قارئ', points: 120, nextLevel: { level: 3, points: 150 }, pointsToNext: 30, progressPercent: 40 },
  stats: { storiesCompleted: 3, quizPoints: 200, currentStreak: 5, badgesEarned: 3, badgesTotal: 13, partsRead: 12, quizzesCompleted: 2, certificates: 0 },
  streak: { current: 5, best: 7, week: [{ date: '2026-01-01', status: 'done' }] },
  continueReading: null,
  featuredBadges: [],
  nextBadges: [],
  recentAchievements: [],
  certificates: { earned: 0, inProgress: 0 },
  badges: []
};

const order = {
  id: 1,
  status: 'fulfilled',
  normalizedStatus: 'fulfilled',
  fulfillmentStatus: 'delivered',
  returnStatus: 'eligible',
  currency: 'EUR',
  total: '20.00',
  createdAt: '2026-01-01T00:00:00.000Z',
  deliveredAt: '2026-01-05T00:00:00.000Z',
  trackingNumber: null,
  items: [{
    id: 10,
    title: 'Livre papier',
    slug: 'livre-papier',
    cover: null,
    format: 'print',
    quantity: 1,
    unitPrice: '20.00',
    pricePaidAfterDiscount: null
  }],
  return: {
    enabled: true,
    eligible: true,
    windowEndsAt: '2027-01-01T00:00:00.000Z',
    isPhysical: true,
    existingRequest: null
  }
};

const eligibility = {
  currency: 'EUR',
  items: [{
    orderItemId: 10,
    title: 'Livre papier',
    quantity: 1,
    availableQuantity: 1,
    eligible: true,
    reasons: [],
    pricePaid: '20.00',
    refund: { amount: '20.00', amountMinor: 2000, legalPeriodApplied: true }
  }],
  totals: { refundAmount: '20.00', refundMinor: 2000, amountPaid: '20.00' }
};

async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function renderProfile() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <MemoryRouter initialEntries={['/ar/account']}>
        <Routes>
          <Route path="/:locale/account" element={<ProfilePage />} />
        </Routes>
      </MemoryRouter>
    );
    await flush();
  });
}

async function clickButton(label: string) {
  const button = [...(container?.querySelectorAll<HTMLButtonElement>('button') || [])]
    .find((candidate) => candidate.textContent?.includes(label));
  expect(button, `bouton ${label}`).toBeTruthy();
  await act(async () => {
    button?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flush();
  });
}

async function setPhotos(value: string) {
  const textarea = container?.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea[dir="ltr"]');
  expect(textarea).toBeTruthy();
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    setter?.call(textarea, value);
    textarea?.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function openReturnForm() {
  mocks.get.mockImplementation((path: string) => {
    if (path === '/me/profile-summary') return Promise.resolve(summary);
    if (path === '/me/orders') return Promise.resolve({ orders: [order] });
    if (path === '/me/returns/reasons') {
      return Promise.resolve({
        reasons: [{ code: 'damaged', label: 'endommagé', requiresDetails: true, requiresPhotos: true }]
      });
    }
    if (path === '/me/orders/1/returns/eligibility') return Promise.resolve(eligibility);
    return Promise.resolve([]);
  });
  mocks.post.mockImplementation((path: string) => {
    if (path === '/me/returns/quote') return Promise.resolve(eligibility);
    if (path === '/me/returns') return Promise.resolve({ id: 55 });
    return Promise.resolve({});
  });

  await renderProfile();
  await clickButton('الطلبات');
  await clickButton('إرجاع كتاب');
  await act(async () => { await flush(); });
  expect(container?.querySelector('[role="dialog"]')).toBeTruthy();
}

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.clearAllMocks();
});

describe('formulaire de retour : photos', () => {
  it('découpe les photos par ligne, ignore les lignes vides et accepte 8 photos', async () => {
    await openReturnForm();

    const lines = Array.from({ length: 8 }, (_, index) => `  https://api.dipahnt.fr/uploads/public/covers/retour-${index + 1}.jpg  `);
    await setPhotos(`\n${lines.join('\n\n')}\n`);

    await clickButton('مراجعة المبلغ');
    await act(async () => { await flush(); });
    expect(mocks.post).toHaveBeenCalledWith('/me/returns/quote', expect.any(Object));

    await clickButton('تأكيد الطلب');
    await act(async () => { await flush(); });

    const submitCall = mocks.post.mock.calls.find(([path]) => path === '/me/returns');
    expect(submitCall).toBeDefined();
    expect(submitCall?.[1]).toMatchObject({
      photos: Array.from({ length: 8 }, (_, index) => `https://api.dipahnt.fr/uploads/public/covers/retour-${index + 1}.jpg`)
    });
  });

  it('refuse plus de 8 photos avant de demander le devis', async () => {
    await openReturnForm();

    const photos = Array.from({ length: 9 }, (_, index) => `https://api.dipahnt.fr/uploads/public/covers/retour-${index + 1}.jpg`);
    await setPhotos(photos.join('\n'));

    await clickButton('مراجعة المبلغ');
    await act(async () => { await flush(); });

    const alert = container?.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('8');
    expect(mocks.post).not.toHaveBeenCalledWith('/me/returns/quote', expect.any(Object));
    expect(container?.textContent).not.toContain('تأكيد الطلب');
  });
});
