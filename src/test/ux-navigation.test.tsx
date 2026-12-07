import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

/*
 * Navigation par rôle et adresses canoniques du lot 1 :
 * - les anciennes URL redirigent vers /stories, /books, /pricing, /donations,
 *   /story-request et /admin/orders ;
 * - chaque rôle voit une seule entrée par fonction dans le menu admin.
 */

const auth = vi.hoisted(() => ({
  user: null as null | { id: number; role: string; firstName: string; lastName: string; email: string; mustChangePassword?: boolean }
}));

vi.mock('@/contexts/StoryAuthContext', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/contexts/StoryAuthContext')>();
  return {
    ...original,
    StoryAuthProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
    useStoryAuth: () => ({ user: auth.user, isLoading: false, logout: vi.fn(), refresh: vi.fn() })
  };
});

vi.mock('@/pages/stories/StoryPlatform', () => ({
  BookGridSkeleton: () => <div aria-hidden="true" />,
  HeroPanelSkeleton: () => <div aria-hidden="true" />,
  StoryGridSkeleton: () => <div aria-hidden="true" />,
  StoryDetailSkeleton: () => <div aria-hidden="true" />,
  PanelSkeleton: () => <div aria-hidden="true" />,
  SiteLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
  SiteShell: ({ children }: { children: ReactNode }) => <>{children}</>,
  Container: ({ children }: { children: ReactNode }) => <>{children}</>,
  AdminLoginPage: () => <div>admin-login-view</div>,
  AdminStoreOrdersPage: () => <div>admin-orders-view</div>,
  AdminSubscriptionsPage: () => <div>admin-subscriptions-view</div>
}));
vi.mock('@/pages/stories/HomePage', () => ({ LandingPage: () => <div>home-view</div> }));
vi.mock('@/pages/stories/StoriesPages', () => ({
  StoriesPage: () => <div>stories-view</div>,
  CollectionDetailPage: () => <div>collection-view</div>
}));
vi.mock('@/pages/stories/StoryPage', () => ({ StoryDetailPage: () => <div>story-view</div> }));
vi.mock('@/pages/stories/ReaderPage', () => ({ ReaderPage: () => <div>reader-view</div> }));
vi.mock('@/pages/stories/BooksPages', () => ({
  BooksPage: () => <div>books-view</div>,
  BookDetailPage: () => <div>book-view</div>
}));
vi.mock('@/pages/stories/DonationPages', () => ({
  DonationsPage: () => <div>donations-view</div>,
  DonationCampaignPage: () => <div>donation-campaign-view</div>
}));
vi.mock('@/pages/stories/EventsPage', () => ({ EventsPage: () => <div>events-view</div> }));
vi.mock('@/pages/stories/CartPage', () => ({ CartPage: () => <div>cart-view</div> }));
vi.mock('@/pages/stories/ReaderAuthPages', () => ({ ReaderAuthPage: () => <div>auth-view</div> }));
vi.mock('@/pages/stories/PricingPages', () => ({
  PricingPage: () => <div>pricing-view</div>,
  StoryRequestPage: () => <div>story-request-view</div>
}));
vi.mock('@/pages/stories/PolicyPages', () => ({ PolicyPage: () => <div>policy-view</div> }));
vi.mock('@/pages/stories/ReturnsPolicyPage', () => ({ ReturnsPolicyRoute: () => <div>returns-policy-view</div> }));
vi.mock('@/pages/stories/CheckoutPages', () => ({
  CheckoutResultPage: () => <div>checkout-result-view</div>,
  OrderThankYouPage: () => <div>order-thank-you-view</div>
}));
vi.mock('@/pages/stories/ProfilePage', () => ({
  default: () => <div>account-view</div>,
  ReturnTrackingPage: () => <div>return-tracking-view</div>
}));
vi.mock('@/pages/NotFound', () => ({ default: () => <div>not-found-view</div> }));
vi.mock('@/pages/stories/AdminContentPage', () => ({ default: () => <div>admin-content-form-view</div> }));
vi.mock('@/pages/stories/AdminCommunityPages', () => ({
  AdminBadgesPage: () => <div>admin-badges-view</div>,
  AdminReviewsPage: () => <div>admin-reviews-view</div>,
  AdminStoryRequestsPage: () => <div>admin-requests-view</div>
}));
vi.mock('@/pages/stories/AdminQuizPages', () => ({
  AdminQuizzesPage: () => <div>admin-quizzes-view</div>,
  AdminQuizEditorPage: () => <div>admin-quiz-editor-view</div>
}));
vi.mock('@/pages/stories/AdminMediaPages', () => ({
  AdminVideosPage: () => <div>admin-videos-view</div>,
  AdminMediaLibraryPage: () => <div>admin-media-view</div>
}));
vi.mock('@/pages/stories/AdminOperationsPages', () => ({
  AdminDonationsPage: () => <div>admin-donations-view</div>,
  AdminEmailTemplatesPage: () => <div>admin-emails-view</div>,
  AdminEventsPage: () => <div>admin-events-view</div>,
  AdminPromoCodesPage: () => <div>admin-promo-view</div>,
  AdminPolicyPage: () => <div>admin-policy-view</div>,
  AdminSecurityLogPage: () => <div>admin-security-view</div>,
  AdminTeamsPage: () => <div>admin-teams-view</div>
}));
vi.mock('@/pages/stories/AdminMysteryBoxPages', () => ({
  AdminMysteryBoxesPage: () => <div>admin-boxes-view</div>,
  AdminMysteryBoxEditorPage: () => <div>admin-box-editor-view</div>,
  AdminMysteryBoxPurchasesPage: () => <div>admin-box-purchases-view</div>
}));
vi.mock('@/pages/stories/AdminDashboardPages', () => ({
  AdminBooksPage: () => <div>admin-books-view</div>,
  AdminCollectionsPage: () => <div>admin-collections-view</div>,
  AdminDashboardPage: () => <div>admin-dashboard-view</div>,
  AdminReviewQueuePage: () => <div>admin-review-view</div>,
  AdminStoriesPage: () => <div>admin-stories-view</div>
}));
vi.mock('@/pages/stories/AdminAccountPages', () => ({
  AdminChangePasswordPage: () => <div>admin-password-view</div>,
  AdminPasswordResetPage: () => <div>admin-reset-view</div>,
  AdminRegisterPage: () => <div>admin-register-view</div>,
  AdminUsersPage: () => <div>admin-users-view</div>
}));
vi.mock('@/pages/stories/AdminReturnsPages', () => ({
  AdminReturnsPage: () => <div>admin-returns-view</div>,
  AdminReturnDetailPage: () => <div>admin-return-detail-view</div>,
  AdminReturnSettingsPage: () => <div>admin-return-settings-view</div>
}));

import App from '@/App';
import AdminApp from '@/AdminApp';

let root: Root | undefined;
let container: HTMLDivElement | undefined;

async function renderAt(path: string, AppComponent = App) {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  window.history.replaceState({}, '', path);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root?.render(<AppComponent />));
}

function adminLinks() {
  const navs = Array.from(container?.querySelectorAll('nav') ?? []);
  const sidebar = navs.find((nav) => nav.querySelector('a[href="/fr/admin"]'));
  return Array.from(sidebar?.querySelectorAll('a') ?? []);
}

function adminLabels() {
  return adminLinks().map((link) => (link.textContent || '').trim()).filter(Boolean);
}

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  auth.user = null;
  window.history.replaceState({}, '', '/');
});

describe('adresses canoniques du lot 1', () => {
  it('redirige les anciennes adresses publiques vers les URL canoniques', async () => {
    await renderAt('/fr/membership');
    expect(window.location.pathname).toBe('/fr/pricing');
    expect(container?.textContent).toContain('pricing-view');

    await renderAt('/fr/donate?campagne=ecole#don');
    expect(window.location.pathname + window.location.search + window.location.hash).toBe('/fr/donations?campagne=ecole#don');
    expect(container?.textContent).toContain('donations-view');

    await renderAt('/fr/story-requests');
    expect(window.location.pathname).toBe('/fr/story-request');
    expect(container?.textContent).toContain('story-request-view');

    await renderAt('/fr/histoires/histoire-exemple');
    expect(window.location.pathname).toBe('/fr/stories/histoire-exemple');
    expect(container?.textContent).toContain('story-view');

    await renderAt('/fr/histoires/histoire-exemple/read/2');
    expect(window.location.pathname).toBe('/fr/stories/histoire-exemple/read/2');
    expect(container?.textContent).toContain('reader-view');

    await renderAt('/fr/livres/livre-exemple');
    expect(window.location.pathname).toBe('/fr/books/livre-exemple');
    expect(container?.textContent).toContain('book-view');
  });

  it('garde une seule page de commandes et supprime les réglages factices', async () => {
    auth.user = { id: 1, role: 'ADMIN', firstName: 'Amina', lastName: 'Test', email: 'amina@example.test' };

    await renderAt('/fr/admin/money/payments', AdminApp);
    expect(window.location.pathname).toBe('/fr/admin/orders');
    expect(container?.textContent).toContain('admin-orders-view');

    await renderAt('/fr/admin/system', AdminApp);
    expect(window.location.pathname).toBe('/fr/admin');
    expect(container?.textContent).toContain('admin-dashboard-view');
    expect(container?.textContent).not.toContain('admin-module-view');
  });
});

describe('menu admin par rôle', () => {
  it('n’affiche qu’une seule entrée commandes pour un administrateur', async () => {
    auth.user = { id: 1, role: 'ADMIN', firstName: 'Amina', lastName: 'Test', email: 'amina@example.test' };
    await renderAt('/fr/admin', AdminApp);

    expect(adminLinks().filter((link) => link.getAttribute('href') === '/fr/admin/orders')).toHaveLength(1);
    expect(container?.querySelector('a[href="/fr/admin/money/payments"]')).toBeNull();
    expect(container?.querySelector('a[href="/fr/admin/system"]')).toBeNull();
    expect(container?.textContent).not.toContain('إعدادات النظام');
    expect(container?.textContent).not.toContain('مدفوعات Stripe');
    expect(new Set(adminLabels()).size).toBe(adminLabels().length);
  });

  it('ne montre ni argent ni système à un éditeur', async () => {
    auth.user = { id: 2, role: 'EDITOR', firstName: 'Youssef', lastName: 'Test', email: 'youssef@example.test' };
    await renderAt('/fr/admin', AdminApp);

    expect(container?.querySelector('a[href="/fr/admin/orders"]')).toBeNull();
    expect(container?.querySelector('a[href="/fr/admin/subscriptions"]')).toBeNull();
    expect(container?.querySelector('a[href="/fr/admin/money/donations"]')).toBeNull();
    expect(container?.querySelector('a[href="/fr/admin/system/users"]')).toBeNull();
    expect(container?.querySelector('a[href="/fr/admin/content/stories"]')).not.toBeNull();
  });

  it('limite un relecteur à la vue d’ensemble et à sa file de relecture', async () => {
    auth.user = { id: 3, role: 'REVIEWER', firstName: 'Nour', lastName: 'Test', email: 'nour@example.test' };
    await renderAt('/fr/admin', AdminApp);

    expect(adminLinks()).toHaveLength(2);
    expect(container?.querySelector('a[href="/fr/admin/content/review-queue"]')).not.toBeNull();
  });

  it('retire la file de relecture au super administrateur mais garde les comptes', async () => {
    auth.user = { id: 4, role: 'SUPER_ADMIN', firstName: 'Sami', lastName: 'Test', email: 'sami@example.test' };
    await renderAt('/fr/admin', AdminApp);

    expect(container?.querySelector('a[href="/fr/admin/content/review-queue"]')).toBeNull();
    expect(container?.querySelector('a[href="/fr/admin/system/users"]')).not.toBeNull();
  });
});
