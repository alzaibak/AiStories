import { test, expect, type Page, type Route, type TestInfo } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

/*
 * Browser check for the return form photo limit.
 *
 * The API is mocked inside the browser so the test only needs the public Vite
 * server. It checks the real rendered form: 8 photos reach the quote and submit
 * steps, while 9 photos show the visible error and never call the quote route.
 */

const PHOTO_BASE = 'https://api.dipahnt.fr/uploads/public/covers/retour-';

const user = {
  id: 5,
  firstName: 'Sam',
  lastName: 'Reader',
  email: 'reader@example.com',
  role: 'READER',
  status: 'ACTIVE',
  emailVerifiedAt: '2025-01-01T00:00:00.000Z',
  language: 'ar',
  emailPreferences: { marketing: false, reminders: false },
  subscriptions: []
};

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

const reasons = {
  reasons: [{ code: 'damaged', label: 'endommagé', requiresDetails: true, requiresPhotos: true }]
};

type ReturnPayload = { photos?: string[] };

async function fulfillJson(route: Route, body: unknown) {
  await route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(body)
  });
}

async function mockApi(page: Page) {
  const captured: { quoteBodies: ReturnPayload[]; submitBodies: ReturnPayload[] } = {
    quoteBodies: [],
    submitBodies: []
  };

  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^\/api\/v1/, '');
    const method = request.method();

    if (method === 'POST' && path === '/me/returns/quote') {
      captured.quoteBodies.push(request.postDataJSON() as ReturnPayload);
      return fulfillJson(route, eligibility);
    }
    if (method === 'POST' && path === '/me/returns') {
      captured.submitBodies.push(request.postDataJSON() as ReturnPayload);
      return fulfillJson(route, { id: 55 });
    }
    if (path === '/auth/me') return fulfillJson(route, { user, subscriptions: [], csrfToken: 'qa-csrf' });
    if (path === '/me/profile-summary') return fulfillJson(route, summary);
    if (path === '/me/orders') return fulfillJson(route, { orders: [order] });
    if (path === '/me/returns/reasons') return fulfillJson(route, reasons);
    if (path === '/me/orders/1/returns/eligibility') return fulfillJson(route, eligibility);
    if (path === '/cart') return fulfillJson(route, { itemCount: 0 });
    if (path === '/me/notifications/unread-count') return fulfillJson(route, { unreadCount: 0 });
    if (path === '/mystery-box/active') return fulfillJson(route, { box: null });
    return fulfillJson(route, method === 'GET' ? [] : {});
  });

  return captured;
}

function photoUrls(count: number) {
  return Array.from({ length: count }, (_, index) => `${PHOTO_BASE}${index + 1}.jpg`);
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
  const file = testInfo.outputPath(name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file, fullPage: true });
  await testInfo.attach(name, { path: file, contentType: 'image/png' });
}

test('formulaire de retour : 8 photos acceptées, 9 photos refusées dans le navigateur', async ({ page }, testInfo) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.addInitScript(() => {
    localStorage.setItem('stories_cookie_consent_v1', JSON.stringify({
      necessary: true,
      analytics: false,
      marketing: false,
      savedAt: new Date().toISOString()
    }));
  });

  const captured = await mockApi(page);
  await page.goto('/ar/account?tab=orders', { waitUntil: 'domcontentloaded' });

  const openReturn = page.getByRole('button', { name: 'إرجاع كتاب', exact: true });
  await expect(openReturn).toBeVisible();
  await openReturn.click();

  const dialog = page.getByRole('dialog', { name: 'إرجاع كتاب' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('طلب إرجاع')).toBeVisible();

  const photosField = dialog.locator('textarea[dir="ltr"]');
  await expect(photosField).toBeVisible();

  const eightPhotos = photoUrls(8);
  await photosField.fill(`\n${eightPhotos.map((url) => `  ${url}  `).join('\n\n')}\n`);

  const reviewButton = dialog.getByRole('button', { name: 'مراجعة المبلغ' });
  await expect(reviewButton).toBeEnabled();
  await reviewButton.click();

  await expect(dialog.getByText('ملخص الاسترداد')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'تأكيد الطلب' })).toBeVisible();
  await capture(page, testInfo, 'retour-8-photos.png');

  await dialog.getByRole('button', { name: 'تأكيد الطلب' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('status').filter({ hasText: 'تم إرسال طلب الإرجاع.' })).toBeVisible();

  expect(captured.submitBodies).toHaveLength(1);
  expect(captured.submitBodies[0].photos).toEqual(eightPhotos);

  await expect(openReturn).toBeVisible();
  await openReturn.click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('textarea[dir="ltr"]')).toBeVisible();

  const ninePhotos = photoUrls(9);
  await dialog.locator('textarea[dir="ltr"]').fill(ninePhotos.join('\n\n'));

  const quoteCountBefore = captured.quoteBodies.length;
  await dialog.getByRole('button', { name: 'مراجعة المبلغ' }).click();

  const alert = dialog.getByRole('alert');
  await expect(alert).toBeVisible();
  await expect(alert).toContainText('يمكنك إضافة 8 روابط صور كحد أقصى.');
  await expect(dialog.getByText('ملخص الاسترداد')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'تأكيد الطلب' })).toHaveCount(0);
  expect(captured.quoteBodies).toHaveLength(quoteCountBefore);

  await capture(page, testInfo, 'retour-9-photos-refuse.png');

  expect(pageErrors).toEqual([]);
});
