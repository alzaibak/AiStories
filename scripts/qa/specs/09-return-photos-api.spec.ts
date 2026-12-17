import { test, expect, type Page, type TestInfo } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { QA_DATA } from '../helpers';

/*
 * Variante du test des photos de retour avec la VRAIE API QA.
 *
 * Prérequis : API QA sur 127.0.0.1:5055, site QA sur 127.0.0.1:5173,
 * QA_SEED_PASSWORD défini et seed-qa.cjs exécuté (il crée ou remet une commande
 * livrée il y a 5 jours, éligible au retour).
 *
 * Le test se connecte avec un vrai compte lecteur, choisit le motif « endommagé »
 * (photos obligatoires), refuse 9 photos sans appeler le devis, puis envoie
 * 8 photos à l'API réelle et vérifie que le retour est bien enregistré.
 */

const PHOTO_BASE = 'https://api.dipahnt.fr/uploads/public/covers/qa-retour-';
const RETURN_TITLE = QA_DATA.returnFixture?.title || 'QA retour — Livre papier';

function photoUrls(count: number) {
  return Array.from({ length: count }, (_, index) => `${PHOTO_BASE}${index + 1}.jpg`);
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
  const file = testInfo.outputPath(name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file, fullPage: true });
  await testInfo.attach(name, { path: file, contentType: 'image/png' });
}

test('formulaire de retour avec la vraie API QA : 9 photos refusées, 8 photos enregistrées', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  expect(QA_DATA.password, 'QA_SEED_PASSWORD doit être défini').not.toBe('');

  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  const quoteRequests: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/me/returns/quote') {
      quoteRequests.push(request.url());
    }
  });

  await page.addInitScript(() => {
    localStorage.setItem('stories_cookie_consent_v1', JSON.stringify({
      necessary: true,
      analytics: false,
      marketing: false,
      savedAt: new Date().toISOString()
    }));
  });

  await page.goto('/ar/login', { waitUntil: 'networkidle' });
  const loginForm = page.locator('main form').first();
  await loginForm.locator('input[type="email"]').fill(QA_DATA.emails.reader);
  await loginForm.locator('input[type="password"]').fill(QA_DATA.password);
  const loginResponsePromise = page.waitForResponse((response) => (
    response.request().method() === 'POST'
    && /\/auth\/login$/.test(new URL(response.url()).pathname)
  ));
  await loginForm.locator('button[type="submit"]').click();
  const loginResponse = await loginResponsePromise;
  expect(loginResponse.status(), await loginResponse.text()).toBe(200);
  await expect(page).not.toHaveURL(/\/login/);

  await page.goto('/ar/account?tab=orders', { waitUntil: 'domcontentloaded' });

  const orderArticle = page.locator('article').filter({ hasText: RETURN_TITLE }).first();
  await expect(orderArticle).toBeVisible();
  const openReturn = orderArticle.getByRole('button', { name: 'إرجاع كتاب', exact: true });
  await expect(openReturn).toBeVisible();
  await openReturn.click();

  const dialog = page.getByRole('dialog', { name: 'إرجاع كتاب' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('طلب إرجاع')).toBeVisible();

  // Le motif par défaut n'exige pas de photo : on choisit « endommagé ».
  await dialog.locator('select').selectOption('damaged');
  await dialog.locator('label').filter({ hasText: 'تفاصيل إضافية' }).locator('textarea')
    .fill('Livre abîmé pendant le transport (test QA).');

  const photosField = dialog.locator('textarea[dir="ltr"]');
  await expect(photosField).toBeVisible();

  const ninePhotos = photoUrls(9);
  await photosField.fill(ninePhotos.join('\n\n'));
  await dialog.getByRole('button', { name: 'مراجعة المبلغ' }).click();

  const alert = dialog.getByRole('alert');
  await expect(alert).toBeVisible();
  await expect(alert).toContainText('يمكنك إضافة 8 روابط صور كحد أقصى.');
  await expect(dialog.getByText('ملخص الاسترداد')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'تأكيد الطلب' })).toHaveCount(0);
  expect(quoteRequests, 'aucun appel au devis pour 9 photos').toHaveLength(0);
  await capture(page, testInfo, 'api-retour-9-photos-refuse.png');

  const eightPhotos = photoUrls(8);
  await photosField.fill(`\n${eightPhotos.map((url) => `  ${url}  `).join('\n\n')}\n`);
  await dialog.getByRole('button', { name: 'مراجعة المبلغ' }).click();

  await expect(dialog.getByText('ملخص الاسترداد')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'تأكيد الطلب' })).toBeVisible();
  expect(quoteRequests).toHaveLength(1);
  await capture(page, testInfo, 'api-retour-8-photos.png');

  const submitResponsePromise = page.waitForResponse((response) => (
    response.request().method() === 'POST'
    && new URL(response.url()).pathname === '/api/v1/me/returns'
  ));
  await dialog.getByRole('button', { name: 'تأكيد الطلب' }).click();
  const submitResponse = await submitResponsePromise;
  expect(submitResponse.status(), await submitResponse.text()).toBe(201);
  const submitted = await submitResponse.json();
  expect(submitted.photos).toEqual(eightPhotos);
  expect(submitted.reason).toBe('damaged');

  await expect(dialog).toBeHidden();
  await expect(page.getByRole('status').filter({ hasText: 'تم إرسال طلب الإرجاع.' })).toBeVisible();

  // Confirmation côté backend : le retour existe avec ses 8 photos.
  const stored = await page.request.get('/api/v1/me/returns');
  expect(stored.status()).toBe(200);
  const returns = await stored.json() as Array<{ id: number; photos: string[]; reason: string }>;
  const persisted = returns.find((entry) => entry.id === submitted.id);
  expect(persisted).toBeTruthy();
  expect(persisted?.photos).toEqual(eightPhotos);
  expect(persisted?.reason).toBe('damaged');

  expect(pageErrors).toEqual([]);
});
