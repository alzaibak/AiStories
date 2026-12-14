import { test, expect, type Locator, type Page } from '@playwright/test';
import { QA_DATA } from '../helpers';

/*
 * Permanent browser check for the native donation gate.
 *
 * Prerequisites: the QA API on 127.0.0.1:5055, the public QA Vite server on
 * 127.0.0.1:5173, and scripts/qa/qa-data.json seeded by seed-qa.cjs.
 *
 * The test simulates the Android Capacitor bridge before the app loads. It
 * checks the Arabic and French list/detail screens, the disabled controls, and
 * that no Stripe script or /checkout request can start.
 */

const CASES = [
  {
    locale: 'ar',
    list: '/ar/donations',
    detail: `/ar/donation-campaigns/${QA_DATA.campaignSlug}`,
    notice: 'التبرع عبر البطاقة غير متاح داخل التطبيق',
    button: 'غير متاح',
    siteLabel: 'افتح صفحة التبرع في المتصفح'
  },
  {
    locale: 'fr',
    list: '/fr/donations',
    detail: `/fr/donation-campaigns/${QA_DATA.campaignSlug}`,
    notice: 'Le don par carte n’est pas disponible dans l’application',
    button: 'Indisponible',
    siteLabel: 'Ouvrir la page de don dans votre navigateur'
  }
] as const;

test.use({ viewport: { width: 393, height: 851 }, isMobile: true, hasTouch: true });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'androidBridge', { configurable: true, value: {} });
    Object.defineProperty(window, 'Capacitor', {
      configurable: true,
      value: { isNativePlatform: () => true, getPlatform: () => 'android' }
    });
  });
});

function trackPaymentRequests(page: Page) {
  const stripe: string[] = [];
  const checkout: string[] = [];
  page.on('request', (request) => {
    const url = request.url();
    if (/stripe/i.test(url)) stripe.push(url);
    if (url.includes('/checkout')) checkout.push(url);
  });
  return { stripe, checkout };
}

async function expectAllDisabled(scope: Locator) {
  const controls = scope.locator('input, textarea, button');
  const count = await controls.count();
  expect(count, 'le bloc de don doit contenir des champs').toBeGreaterThan(0);
  const states = await controls.evaluateAll((nodes) =>
    nodes.map((node) => (node as HTMLInputElement | HTMLButtonElement).disabled)
  );
  expect(states.every(Boolean), 'tous les champs et boutons du don doivent être désactivés').toBe(true);
}

async function expectNoStripe(page: Page) {
  await expect(page.locator('script[src*="stripe"]')).toHaveCount(0);
}

for (const { locale, list, detail, notice, button, siteLabel } of CASES) {
  test(`${locale} : don natif — champs désactivés, aucun Stripe ni /checkout`, async ({ page }) => {
    const requests = trackPaymentRequests(page);

    // List: every campaign control is disabled, and the handler refuses even
    // if the disabled attribute is removed from the DOM.
    await page.goto(list, { waitUntil: 'domcontentloaded' });
    const noticeBox = page.getByRole('status').filter({ hasText: notice }).first();
    await expect(noticeBox).toBeVisible();

    const article = page.locator('article').first();
    await expect(article).toBeVisible();
    await expectAllDisabled(article);

    const listButton = article.locator('button').first();
    await expect(listButton).toBeDisabled();
    await expect(listButton).toContainText(button);

    const siteLink = page.getByTestId('native-donation-site').first();
    await expect(siteLink).toBeVisible();
    await expect(siteLink).toHaveAttribute('href', new RegExp(`/${locale}/donations$`));
    await expect(siteLink).toContainText(siteLabel);
    await expectNoStripe(page);

    await listButton.evaluate((node) => {
      (node as HTMLButtonElement).disabled = false;
      node.click();
    });
    await page.waitForTimeout(300);
    // If the native guard disappeared, an anonymous visitor would be sent to
    // /login before any checkout call. The URL catches that regression.
    expect(new URL(page.url()).pathname, 'la liste de don reste affichée').toBe(list);
    expect(requests.checkout, 'aucune requête /checkout depuis la liste').toEqual([]);

    // Detail: the form controls are disabled, and a direct submit bypassing
    // the disabled button still does not start a checkout.
    await page.goto(detail, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('status').filter({ hasText: notice }).first()).toBeVisible();

    const form = page.locator('form').filter({ hasText: notice }).first();
    await expect(form).toBeVisible();
    await expectAllDisabled(form);

    const detailButton = form.locator('button').first();
    await expect(detailButton).toBeDisabled();
    await expect(detailButton).toContainText(button);
    await expect(form.getByTestId('native-donation-site')).toHaveAttribute(
      'href',
      new RegExp(`/${locale}/donations$`)
    );
    await expectNoStripe(page);

    await form.evaluate((node) => (node as HTMLFormElement).requestSubmit());
    await page.waitForTimeout(500);

    // Same regression guard for the direct form submit: without the native
    // gate, an anonymous visitor would leave the campaign page for /login.
    expect(new URL(page.url()).pathname, 'le détail de la campagne reste affiché').toBe(detail);
    expect(requests.checkout, 'aucune requête /checkout depuis le détail').toEqual([]);
    expect(requests.stripe, 'aucune requête Stripe').toEqual([]);
  });
}
