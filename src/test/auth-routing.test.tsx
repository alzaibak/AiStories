import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/contexts/StoryAuthContext', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/contexts/StoryAuthContext')>();
  return {
    ...original,
    StoryAuthProvider: ({ children }: { children: ReactNode }) => <>{children}</>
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
vi.mock('@/pages/stories/ReaderAuthPages', async () => {
  const { useState } = await import('react');
  const { Link } = await import('react-router-dom');
  return {
    ReaderAuthPage: ({ mode }: { mode: string }) => {
      const [email, setEmail] = useState('');
      return <div>
        <div>auth-{mode}</div>
        <input aria-label="auth-email" value={email} onChange={(event) => setEmail(event.target.value)} />
        <Link to={mode === 'login' ? '/ar/register' : '/ar/login'}>switch-auth-mode</Link>
      </div>;
    }
  };
});
vi.mock('@/pages/stories/PricingPages', () => ({
  PricingPage: () => <div>pricing-view</div>,
  StoryRequestPage: () => <div>story-request-view</div>
}));
vi.mock('@/pages/stories/PolicyPages', () => ({
  PolicyPage: ({ kind }: { kind: string }) => <div>policy-{kind}</div>
}));
vi.mock('@/pages/stories/ReturnsPolicyPage', () => ({
  ReturnsPolicyRoute: () => <div>returns-policy-view</div>
}));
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
vi.mock('@/pages/stories/AdminLayout', async () => {
  const { Outlet } = await import('react-router-dom');
  return { default: () => <div>admin-shell<Outlet /></div> };
});
vi.mock('@/pages/stories/AdminDashboardPages', () => ({
  AdminBooksPage: () => <div>admin-books-view</div>,
  AdminCollectionsPage: () => <div>admin-collections-view</div>,
  AdminDashboardPage: () => <div>admin-dashboard-view</div>,
  AdminModulePage: () => <div>admin-module-view</div>,
  AdminReviewQueuePage: () => <div>admin-review-view</div>,
  AdminStoriesPage: () => <div>admin-stories-view</div>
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

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  window.history.replaceState({}, '', '/');
});

describe('routes de la plateforme de récits', () => {
  it('monte la page d’accueil et les pages de découverte', async () => {
    await renderAt('/ar');
    expect(container?.textContent).toContain('home-view');
    await renderAt('/fr/stories');
    expect(container?.textContent).toContain('stories-view');
    await renderAt('/fr/collections/example');
    expect(container?.textContent).toContain('collection-view');
    await renderAt('/en/stories/histoire-exemple');
    expect(container?.textContent).toContain('story-view');
    await renderAt('/ar/stories/histoire-exemple/read/1');
    expect(container?.textContent).toContain('reader-view');
  });

  it('monte la boutique et ses fiches livres', async () => {
    await renderAt('/fr/books');
    expect(container?.textContent).toContain('books-view');
    await renderAt('/en/books/livre-exemple');
    expect(container?.textContent).toContain('book-view');
  });

  it('monte les pages publiques des événements et dons', async () => {
    await renderAt('/ar/events');
    expect(container?.textContent).toContain('events-view');
    await renderAt('/fr/donations');
    expect(container?.textContent).toContain('donations-view');
  });

  it('isole le tableau de bord admin dans son application dédiée', async () => {
    await renderAt('/fr/admin');
    expect(container?.textContent).toContain('not-found-view');
    await renderAt('/ar/', AdminApp);
    expect(window.location.pathname).toBe('/ar/admin/login');
    expect(container?.textContent).toContain('admin-login-view');
    await renderAt('/', AdminApp);
    expect(window.location.pathname).toBe('/ar/admin/login');
    expect(container?.textContent).toContain('admin-login-view');
    await renderAt('/fr/admin', AdminApp);
    expect(container?.textContent).toContain('admin-shell');
    expect(container?.textContent).toContain('admin-dashboard-view');
    await renderAt('/en/admin/content/stories', AdminApp);
    expect(container?.textContent).toContain('admin-stories-view');
    await renderAt('/ar/admin/content/stories/12/parts/new', AdminApp);
    expect(container?.textContent).toContain('admin-content-form-view');
    await renderAt('/fr/admin/content/collections/2/edit', AdminApp);
    expect(container?.textContent).toContain('admin-content-form-view');
    await renderAt('/fr/admin/shop/books', AdminApp);
    expect(container?.textContent).toContain('admin-books-view');
    await renderAt('/fr/admin/shop/books/new', AdminApp);
    expect(container?.textContent).toContain('admin-content-form-view');
  });

  it('monte les formulaires lecteur, le compte et les politiques', async () => {
    await renderAt('/ar/login');
    expect(container?.textContent).toContain('auth-login');
    await renderAt('/fr/register');
    expect(container?.textContent).toContain('auth-register');
    await renderAt('/en/account');
    expect(container?.textContent).toContain('account-view');
    await renderAt('/ar/membership');
    expect(window.location.pathname).toBe('/ar/pricing');
    expect(container?.textContent).toContain('pricing-view');
    await renderAt('/fr/pricing');
    expect(container?.textContent).toContain('pricing-view');
    await renderAt('/fr/policy/sources');
    expect(container?.textContent).toContain('policy-sources');
    await renderAt('/en/policy/depiction');
    expect(container?.textContent).toContain('policy-depiction');
  });

  it('efface les champs quand on passe de connexion à inscription', async () => {
    await renderAt('/ar/login');
    const input = container?.querySelector<HTMLInputElement>('[aria-label="auth-email"]');
    const switchLink = container?.querySelector<HTMLAnchorElement>('a[href="/ar/register"]');
    expect(input).toBeTruthy();
    expect(switchLink).toBeTruthy();

    await act(async () => {
      input!.value = 'old@example.test';
      Simulate.change(input!);
    });
    expect(input!.value).toBe('old@example.test');

    await act(async () => {
      switchLink!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(window.location.pathname).toBe('/ar/register');
    expect(container?.querySelector<HTMLInputElement>('[aria-label="auth-email"]')?.value).toBe('');
  });

  it('redirige l’ancien espace vers le compte et affiche une page introuvable autrement', async () => {
    await renderAt('/workspace');
    expect(window.location.pathname).toBe('/ar/account');
    expect(container?.textContent).toContain('account-view');
    await renderAt('/ar/route-inconnue');
    expect(container?.textContent).toContain('not-found-view');
  });
});
