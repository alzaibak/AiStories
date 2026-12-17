import { Suspense, lazy, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { StoryAuthProvider } from '@/contexts/StoryAuthContext';
import { SiteThemeProvider } from '@/contexts/SiteThemeContext';
import { ScrollToTop } from '@/components/ScrollToTop';
import { isSiteLanguage } from '@/lib/localization';
import {
  BookGridSkeleton,
  Container,
  HeroPanelSkeleton,
  PanelSkeleton,
  SiteShell,
  StoryDetailSkeleton,
  StoryGridSkeleton
} from '@/pages/stories/StoryPlatform';
import NotFound from '@/pages/NotFound';

/*
 * Chaque page est son propre chunk : la page d'accueil n'embarque plus le
 * lecteur, le panier ni le tunnel de commande. Les squelettes sont ceux des
 * pages elles-mêmes, pour que le remplacement du fallback ne déplace rien
 * (aucun CLS réintroduit). Le châssis (SiteShell) est monté une seule fois
 * autour de l'Outlet et le fallback est rendu à l'intérieur : le header et le
 * footer restent affichés pendant le chargement du chunk. Les pages ne gardent
 * que la traduction de leur propre arbre (SiteLayout).
 */
const LandingPage = lazy(() => import('@/pages/stories/HomePage').then((module) => ({ default: module.LandingPage })));
const StoriesPage = lazy(() => import('@/pages/stories/StoriesPages').then((module) => ({ default: module.StoriesPage })));
const CollectionDetailPage = lazy(() => import('@/pages/stories/StoriesPages').then((module) => ({ default: module.CollectionDetailPage })));
const StoryDetailPage = lazy(() => import('@/pages/stories/StoryPage').then((module) => ({ default: module.StoryDetailPage })));
const ReaderPage = lazy(() => import('@/pages/stories/ReaderPage').then((module) => ({ default: module.ReaderPage })));
const BooksPage = lazy(() => import('@/pages/stories/BooksPages').then((module) => ({ default: module.BooksPage })));
const BookDetailPage = lazy(() => import('@/pages/stories/BooksPages').then((module) => ({ default: module.BookDetailPage })));
const CartPage = lazy(() => import('@/pages/stories/CartPage').then((module) => ({ default: module.CartPage })));
const DonationsPage = lazy(() => import('@/pages/stories/DonationPages').then((module) => ({ default: module.DonationsPage })));
const DonationCampaignPage = lazy(() => import('@/pages/stories/DonationPages').then((module) => ({ default: module.DonationCampaignPage })));
const EventsPage = lazy(() => import('@/pages/stories/EventsPage').then((module) => ({ default: module.EventsPage })));
const ReaderAuthPage = lazy(() => import('@/pages/stories/ReaderAuthPages').then((module) => ({ default: module.ReaderAuthPage })));
const PricingPage = lazy(() => import('@/pages/stories/PricingPages').then((module) => ({ default: module.PricingPage })));
const StoryRequestPage = lazy(() => import('@/pages/stories/PricingPages').then((module) => ({ default: module.StoryRequestPage })));
const PolicyPage = lazy(() => import('@/pages/stories/PolicyPages').then((module) => ({ default: module.PolicyPage })));
const LegalPage = lazy(() => import('@/pages/stories/LegalPages').then((module) => ({ default: module.LegalPage })));
const ContactPage = lazy(() => import('@/pages/stories/ContactPage').then((module) => ({ default: module.ContactPage })));
const ReturnsPolicyRoute = lazy(() => import('@/pages/stories/ReturnsPolicyPage').then((module) => ({ default: module.ReturnsPolicyRoute })));
const CheckoutResultPage = lazy(() => import('@/pages/stories/CheckoutPages').then((module) => ({ default: module.CheckoutResultPage })));
const OrderThankYouPage = lazy(() => import('@/pages/stories/CheckoutPages').then((module) => ({ default: module.OrderThankYouPage })));
const ProfilePage = lazy(() => import('@/pages/stories/ProfilePage'));
const ReturnTrackingPage = lazy(() => import('@/pages/stories/ProfilePage').then((module) => ({ default: module.ReturnTrackingPage })));
const MysteryBoxEntryPage = lazy(() => import('@/pages/stories/MysteryBoxPage').then((module) => ({ default: module.MysteryBoxEntryPage })));
const MysteryBoxPage = lazy(() => import('@/pages/stories/MysteryBoxPage').then((module) => ({ default: module.MysteryBoxPage })));
const MysteryBoxSuccessPage = lazy(() => import('@/pages/stories/MysteryBoxPage').then((module) => ({ default: module.MysteryBoxSuccessPage })));
const DesignSystemPage = lazy(() => import('@/pages/DesignSystemPage'));

type FallbackVariant = 'hero' | 'grid' | 'books' | 'detail' | 'panel';

/*
 * The fallback keeps the final page's geometry: same container, same grid
 * columns, same two-column hero or detail split, and a compact panel for the
 * form-like pages. The header and footer stay mounted while the chunk loads,
 * so navigation never flashes a bare skeleton.
 */
function RouteFallback({ variant = 'grid' }: { variant?: FallbackVariant }) {
  return (
    <main aria-busy="true">
        {variant === 'hero' ? (
          <>
          <section className="home-hero relative overflow-hidden text-brand-on">
            <div className="absolute inset-0 opacity-30" aria-hidden="true" style={{ backgroundImage: 'radial-gradient(circle at 85% 20%, rgb(var(--ds-gold-rgb) / .55) 0, transparent 26%), radial-gradient(circle at 12% 90%, rgb(var(--ds-brand-rgb) / .55) 0, transparent 32%)' }} />
            <Container className="relative grid min-h-[570px] gap-12 py-16 md:grid-cols-[1.05fr_0.95fr] md:items-center md:py-24">
              <div aria-hidden="true">
                <div className="h-9 w-56 rounded-full border border-white/20 bg-surface/5" />
                <div className="mt-7 space-y-3">
                  <div className="h-12 w-full max-w-2xl animate-pulse rounded-2xl bg-brand-on/10 sm:h-14" />
                  <div className="h-12 w-4/5 max-w-xl animate-pulse rounded-2xl bg-brand-on/10 sm:h-14" />
                </div>
                <div className="mt-6 space-y-3">
                  <div className="h-4 w-full max-w-xl rounded-full bg-brand-on/10" />
                  <div className="h-4 w-3/4 max-w-md rounded-full bg-brand-on/10" />
                </div>
                <div className="mt-9 flex flex-wrap gap-3">
                  <div className="h-12 w-40 rounded-full bg-gold-soft/40" />
                  <div className="h-12 w-40 rounded-full bg-brand-on/10" />
                </div>
              </div>
              <div className="relative mx-auto w-full max-w-md"><HeroPanelSkeleton /></div>
            </Container>
          </section>
          <div aria-hidden="true" className="min-h-[70vh] bg-surface" />
          </>
        ) : variant === 'detail' ? (
          <Container className="py-7 sm:py-12">
            <div aria-hidden="true" className="flex flex-wrap items-center gap-2">
              <div className="h-3 w-16 rounded-full bg-surface-soft" />
              <div className="h-3 w-3 rounded-full bg-surface-soft" />
              <div className="h-3 w-24 rounded-full bg-surface-soft" />
            </div>
            <StoryDetailSkeleton />
          </Container>
        ) : variant === 'panel' ? (
          <Container className="py-12 sm:py-16">
            <PanelSkeleton />
          </Container>
        ) : (
          <Container className="py-12 sm:py-16">
            <div aria-hidden="true">
              <div className="h-3 w-32 rounded-full bg-surface-soft" />
              <div className="mt-3 h-9 w-72 max-w-full rounded-2xl bg-surface-soft" />
              <div className="mt-3 h-4 w-96 max-w-full rounded-full bg-surface-soft" />
              {variant === 'grid' ? <div className="mt-7 h-12 w-full max-w-sm rounded-full bg-surface-soft" /> : null}
              {variant === 'grid' ? <div className="mt-4 h-10 w-64 max-w-full rounded-full bg-surface-soft" /> : null}
            </div>
            <div className="mt-10">
              {variant === 'books'
                ? <BookGridSkeleton count={6} />
                : <StoryGridSkeleton count={6} className="sm:grid-cols-2 lg:grid-cols-3" />}
            </div>
          </Container>
        )}
    </main>
  );
}

function Load({ variant, children }: { variant?: FallbackVariant; children: ReactNode }) {
  return <Suspense fallback={<RouteFallback variant={variant} />}>{children}</Suspense>;
}

function LocalizedRoutes() {
  const { locale = '' } = useParams();
  const location = useLocation();
  if (!isSiteLanguage(locale)) {
    return <Navigate to={`/ar${location.pathname}${location.search}${location.hash}`} replace />;
  }
  return <SiteShell><Outlet /></SiteShell>;
}

function LegacyRouteRedirect() {
  const location = useLocation();
  return <Navigate to={`/ar${location.pathname === '/' ? '' : location.pathname}${location.search}${location.hash}`} replace />;
}

/*
 * Anciennes adresses conservées pour les liens d'e-mails, favoris et
 * notifications : redirection vers l'URL canonique, sans perdre la requête.
 */
function LegacyRedirect({ to }: { to: string }) {
  const params = useParams();
  const location = useLocation();
  const path = to.replace(/:(\w+)/g, (_, key: string) => params[key] ?? '');
  return <Navigate to={`/${params.locale ?? 'ar'}${path}${location.search}${location.hash}`} replace />;
}

export default function App() {
  return (
    <BrowserRouter>
      <SiteThemeProvider>
        <StoryAuthProvider>
        <ScrollToTop />
        <Routes>
          <Route path="/:locale" element={<LocalizedRoutes />}>
            <Route index element={<Load variant="hero"><LandingPage /></Load>} />
            <Route path="stories" element={<Load><StoriesPage /></Load>} />
            <Route path="collections/:slug" element={<Load><CollectionDetailPage /></Load>} />
            <Route path="histoires/:slug" element={<LegacyRedirect to="/stories/:slug" />} />
            <Route path="stories/:slug" element={<Load variant="detail"><StoryDetailPage /></Load>} />
            <Route path="histoires/:slug/read/:partNumber" element={<LegacyRedirect to="/stories/:slug/read/:partNumber" />} />
            <Route path="stories/:slug/read/:partNumber" element={<Load variant="panel"><ReaderPage /></Load>} />
            <Route path="books" element={<Load variant="books"><BooksPage /></Load>} />
            <Route path="cart" element={<Load variant="panel"><CartPage /></Load>} />
            <Route path="mystery-box/success" element={<Load variant="panel"><MysteryBoxSuccessPage /></Load>} />
            <Route path="mystery-box/:slug" element={<Load variant="panel"><MysteryBoxPage /></Load>} />
            <Route path="mystery-box" element={<Load variant="panel"><MysteryBoxEntryPage /></Load>} />
            <Route path="donations" element={<Load variant="panel"><DonationsPage /></Load>} />
            <Route path="donate" element={<LegacyRedirect to="/donations" />} />
            <Route path="donation-campaigns/:slug" element={<Load variant="panel"><DonationCampaignPage /></Load>} />
            <Route path="events" element={<Load variant="panel"><EventsPage /></Load>} />
            <Route path="livres/:slug" element={<LegacyRedirect to="/books/:slug" />} />
            <Route path="books/:slug" element={<Load variant="detail"><BookDetailPage /></Load>} />
            <Route path="login" element={<Load variant="panel"><ReaderAuthPage key="login" mode="login" /></Load>} />
            <Route path="register" element={<Load variant="panel"><ReaderAuthPage key="register" mode="register" /></Load>} />
            <Route path="story-request" element={<Load variant="panel"><StoryRequestPage /></Load>} />
            <Route path="story-requests" element={<LegacyRedirect to="/story-request" />} />
            <Route path="account" element={<Load variant="panel"><ProfilePage /></Load>} />
            <Route path="membership" element={<LegacyRedirect to="/pricing" />} />
            <Route path="pricing" element={<Load variant="panel"><PricingPage /></Load>} />
            <Route path="checkout/result" element={<Load variant="panel"><CheckoutResultPage /></Load>} />
            <Route path="orders/:id/thank-you" element={<Load variant="panel"><OrderThankYouPage /></Load>} />
            <Route path="policy" element={<Load variant="panel"><PolicyPage kind="overview" /></Load>} />
            <Route path="policy/sources" element={<Load variant="panel"><PolicyPage kind="sources" /></Load>} />
            <Route path="policy/depiction" element={<Load variant="panel"><PolicyPage kind="depiction" /></Load>} />
            <Route path="policy/returns" element={<Load variant="panel"><ReturnsPolicyRoute /></Load>} />
            <Route path="mentions-legales" element={<Load variant="panel"><LegalPage code="legal-notice" /></Load>} />
            <Route path="cgv" element={<Load variant="panel"><LegalPage code="terms-of-sale" /></Load>} />
            <Route path="confidentialite" element={<Load variant="panel"><LegalPage code="privacy-policy" /></Load>} />
            <Route path="cookies" element={<Load variant="panel"><LegalPage code="cookie-policy" /></Load>} />
            <Route path="contact" element={<Load variant="panel"><ContactPage /></Load>} />
            <Route path="account/returns/:returnId" element={<Load variant="panel"><ReturnTrackingPage /></Load>} />
            <Route path="design" element={<Load variant="panel"><DesignSystemPage /></Load>} />
            <Route path="workspace" element={<Navigate to="../account" replace />} />
            <Route path="*" element={<NotFound />} />
          </Route>
          <Route path="*" element={<LegacyRouteRedirect />} />
        </Routes>
        </StoryAuthProvider>
      </SiteThemeProvider>
    </BrowserRouter>
  );
}
