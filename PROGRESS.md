# Payments / Orders / Books / Donations remediation

Branch: `fix/payments-donations-security`

Legend: [x] done, [~] partial, [ ] todo, [!] blocked (missing credentials).

## Phase 0 — Audit

- [x] Reproduce from code paths and identify root causes.
- [x] Stripe setup: keys, raw webhook body, signature verification, event table gap.
- [x] Local Stripe CLI instructions (README `Paiements Stripe en local`).
- [x] Inventory state writers and client-trusted fields.

## Phase 1 — Payment foundation

- [x] Extend order statuses and add `store_order_events`.
- [x] Add `stripe_events` with payload summary, result, error, processedAt.
- [x] Idempotent shared settlement with amount/currency verification.
- [x] Reconciliation endpoint `GET /orders/:id/status` and session route.
- [x] Scheduled reconciliation for pending orders/donations.
- [x] Admin payments health cards and per-order Stripe sync button.
- [x] Success page polling and paid/failed/timeout states.

## Phase 2 — Cart and downloads

- [x] Server cart routes (get/add/update/remove/merge).
- [x] Server-side price/stock/ownership validation and totals.
- [x] Header cart icon/count, cart page, guest localStorage cart and merge after login.
- [x] Checkout from cart, one order with multiple line items.
- [x] Order confirmation/thank-you route with every download.
- [x] One-time signed download tokens and download log.
- [x] Guest cart localStorage merge UI.

## Phase 3 — Admin orders and books

- [x] Admin order list includes every status, filters/search/pagination.
- [x] Admin order detail DTO with timeline and entitlements.
- [~] Admin order actions: sync, health, CSV/export; manual grant shipped on `/admin/orders` (grants missing lines, an active right shows as already granted and keeps its counters).
- [x] Fix book creation validation (empty translations no longer fail).
- [x] Book editor cover upload, alt text, weight/ISBN, preview key, private PDF.
- [x] Public ebook page: no shipping text, cover fallback, cart/buy buttons.

### Attribution manuelle d'un droit e-book (`/admin/orders`)

- [x] Un droit actif est affiché comme déjà accordé : le bloc « منح حق تحميل يدوي » n'apparaît que pour les lignes e-book sans droit actif, et la note « déjà accordé » le remplace quand toutes les lignes sont pourvues.
- [x] `POST /admin/store-orders/:id/entitlements/grant` répond `alreadyActive: true` sans `update`, sans audit et sans toucher `downloadCount`/`downloadLimit`/`startsAt` quand le droit est actif ; un droit révoqué, expiré, pas encore commencé ou absent est rouvert ou créé avec `downloadCount: 0`.
- [x] Couvert automatiquement : règles pures dans `tests/grant-entitlement.test.js` (5) et route HTTP dans `tests/grant-entitlement-route.test.js` (3 : création d'une ligne payée sans droit, droit actif intact, droit révoqué rouvert sans seconde ligne).
- [x] Suites de paiement ensemble (`paypal.e2e`, `paypal-books.e2e`, `payments`, `paymentsOrdersDonations`, `stripe-webhook`, les deux de grant) : 69/69 le 5 décembre 2026.
- [x] Vérifié à la main le 5 décembre 2026 : backend réel et jeton SUPER_ADMIN sur `/fr/admin/orders` ; les commandes 6/5/4/3/1 affichent « déjà accordé », la commande 2 garde le bloc ; un grant HTTP sur la commande 1 renvoie `alreadyActive: true` avec `downloadCount` 1 intact en base ; le grant via le bloc sur la commande 2 crée le droit 12, compteur 0, avec audit `GRANT_ENTITLEMENT`.
- [ ] Reste à vérifier à la main : un webhook Stripe réel déclenchant le grant sur une session payée, le rendu fr/ar/en du bloc et de la note, et la cohérence avec retours/remboursements.

## Phase 4 — Donations backend

- [x] Extend campaign model and add campaign items, places, updates.
- [x] Server-computed tiers/custom amounts and target progress.
- [x] Donation checkout and idempotent paid fulfillment.
- [x] Refunds reduce progress; manual/admin, CSV and admin refund routes.
- [x] Donation receipt, failed-payment and campaign-completion e-mails (templates in `059`, sent after commit).
- [~] Recurring lifecycle handled by invoice events; no end-to-end Stripe test run.

## Phase 5 — Donations UI

- [x] Admin campaigns editor, status actions, manual donations, refunds, CSV.
- [x] Public campaign cards/detail with progress, places, updates, tiers, custom amount.
- [x] Remove unconditional junk/test copy from the donation UI; seed now creates a clean 300-book campaign.

## Phase 6 — Tests

- [x] Pure payment/order/cart/donation maths and schema tests (11 new).
- [x] Webhook signature/idempotency tests in `stripe-webhook.test.js` (mocked; no Stripe fixtures or test DB).
- [x] Tamper/IDOR schema tests ; suite HTTP complète `npm run test:attack` : **38/38** le 7 décembre 2026 (injection `ownerId`/`userId`/`score` sur `/teams` refusée en 422, 20 avis simultanés sur un livre puis sur une histoire → un seul avis, index uniques `(storyId,userId)` et `(bookId,userId)`).
- [x] Stripe manual checklist written (`docs/stripe-manual-checklist.md`); not executed yet.

## Phase 7 — Security/report

- [x] SecurityEvent model, logging helper, admin route.
- [x] Admin Security log page with severity/type filters and alerts.
- [x] SECURITY.md route matrix and tamper test list.
- [x] README/env update, Stripe CLI instructions, migration 036 note.
- [x] Final report.

## Vérification

- 5 décembre 2026 : `node --test tests/donation-emails.test.js tests/stripe-webhook.test.js tests/paymentsOrdersDonations.test.js` → 30/30.
- 5 décembre 2026 : `node --test tests/paypal.e2e.test.js tests/paypal-books.e2e.test.js tests/payments.test.js tests/paymentsOrdersDonations.test.js tests/stripe-webhook.test.js tests/grant-entitlement.test.js tests/grant-entitlement-route.test.js` → 69/69 (attribution manuelle incluse).
- 7 décembre 2026 : `npm test` → **569/569** (531 principaux + 38 attaques, suite d’attaque intégrée) ; `npm run test:attack` seul → **38/38** (injection d’équipe, courses d’avis livres/histoires, index uniques).
- Non exécuté : `stripe listen`, paiements réels, e-mails réels. Voir `docs/stripe-manual-checklist.md`.

## Assumptions

1. EUR is the configured store currency; currency mismatch is rejected.
2. Existing Stripe credentials are not available in this environment, so live Stripe calls cannot be executed locally. Checkout/webhook behaviour is verified by unit/state tests and syntax/startup checks only.
3. Guest cart is stored in localStorage as item ids/quantities only; the server never trusts prices and revalidates at merge/checkout.
4. Campaign progress is always recomputed from paid donations.
5. Existing returns/refund services are reused; admin order refund continues through the existing returns workflow rather than a new duplicate refund engine.
6. Existing legacy order values `pending` and `cancelled` remain readable and normalize to `pending_payment` and `canceled`.