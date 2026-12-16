# Sécurité des routes d'écriture — AI stories

**Date :** 2 décembre 2026
**Mise à jour :** 16 décembre 2026 — rate limit de `POST /mystery-box/:slug/track`, avis publics anonymisés et accès administrateur à `GET /health/backup`.
**Principe appliqué :** tout ce que le front-end envoie est non fiable. Le serveur authentifie, relit le statut en base, vérifie le rôle et la propriété, valide avec un schéma strict, recalcule les valeurs critiques et n'accepte que les transitions d'état prévues.
**Phase :** audit + corrections ciblées (argent et droits d'abord), avec un test d'attaque par correction.
**État des tests :** `node --test` dans `backend/` → **318 tests, 318 réussis, 0 échec** (8 nouveaux tests d'attaque).

---

## 1. Légende

| Colonne | Signification |
|---|---|
| **Auth** | `—` route publique · `JWT` jeton de session · `JWT+code` jeton court de vérification/réinitialisation · `Signature` webhook Stripe |
| **Rôle** | rôle(s) accepté(s) par `allowRoles` ; `public` = aucun rôle |
| **Statut** | `ACTIVE` = `authenticate` relit l'utilisateur en base et refuse `PENDING`/`SUSPENDED`, un jeton d'une autre version ou une audience incohérente (`backend/middleware/authorization.js:4-39`) |
| **Propriété** | `soi` = filtré par `req.user.id` dans la requête SQL · `cible` = admin sur une ressource désignée · `n/a` |
| **Validation** | `strict` = zod `.strict()`, champ inconnu rejeté (422) · `zod` = zod (champs inconnus retirés) · `manuelle` = liste blanche codée à la main · `—` = aucun corps attendu |

Toutes les réponses d'erreur passent par `apiErrorResponse` : 5xx génériques, 4xx localisés, jamais de pile ni de SQL (`backend/utils/apiErrors.js`).

---

## 2. Matrice des routes d'écriture

### 2.1 Authentification et comptes (`backend/routes/roleAuthentication.js`)

| Route | Auth | Rôle | Statut | Propriété | Validation |
|---|---|---|---|---|---|
| POST `/reader/auth/register/request-code` | — | public | — | e-mail ciblé | zod + limite 5/15 min |
| POST `/reader/auth/register/verify-code` | — | public | — | code lié à l'e-mail | zod + OTP 5 essais |
| POST `/reader/auth/register` | JWT+code | public | — | `challengeId` du jeton | zod |
| POST `/auth/login` | — | public | — | — | zod + limite 10/15 min |
| POST `/auth/password/request-code` | — | public | — | — | zod + limite 5/15 min |
| POST `/auth/password/verify-code` | — | public | — | code lié au compte | zod |
| POST `/auth/password/change` | JWT | READER+ (admin refusé) | ACTIVE | soi | zod |
| POST `/auth/password/reset` | JWT+code | public | ACTIVE | challenge du jeton | zod |
| POST `/auth/email/request-code` | — | public | — | — | zod + limite 5/15 min |
| POST `/auth/email/verify-code` | — | public | — | code lié au compte | zod |
| POST `/admin/auth/invitations` | JWT | SUPER_ADMIN | ACTIVE | — | zod + limite |
| POST `/admin/auth/register/request-code` | — | public | — | invitation existante | zod + limite |
| POST `/admin/auth/register/verify-code` | — | public | — | invitation | zod |
| POST `/admin/auth/register` | JWT+code | public | — | `challengeId` + rôle du jeton | zod |
| POST `/admin/auth/login` | — | public | — | — | zod + verrou 5 échecs + 2ᵉ facteur |
| POST `/admin/auth/verify-code` | — | public | ACTIVE | code du compte | zod |
| PATCH `/admin/auth/admins/:id/approval` | JWT | SUPER_ADMIN | ACTIVE | cible | zod |
| PATCH `/admin/users/:id/role` | JWT | SUPER_ADMIN | ACTIVE | cible ≠ soi, ≠ SUPER_ADMIN | zod |
| POST `/admin/superadmin/change-password` | JWT | SUPER_ADMIN | ACTIVE | soi | zod |
| POST `/admin/users/:id/reset-password` | JWT | SUPER_ADMIN | ACTIVE | cible admin | — |
| POST `/admin/auth/reset-password` | JWT+code | public | ACTIVE | jeton haché du compte | zod |

### 2.2 Panier (`backend/routes/cart.js`)

| Route | Auth | Rôle | Statut | Propriété | Validation |
|---|---|---|---|---|---|
| POST `/cart/items` | JWT | READER | ACTIVE | panier de `req.user.id` | strict |
| PATCH `/cart/items/:bookId` | JWT | READER | ACTIVE | panier de `req.user.id` | strict |
| DELETE `/cart/items/:bookId` | JWT | READER | ACTIVE | panier de `req.user.id` | — |
| DELETE `/cart/items/mystery-box/:boxId` | JWT | READER | ACTIVE | panier de `req.user.id` | — |
| DELETE `/cart` | JWT | READER | ACTIVE | panier de `req.user.id` | — |
| POST `/cart/merge` | JWT | READER | ACTIVE | panier de `req.user.id` | strict |

### 2.3 Argent — parcours lecteur (`backend/routes/payments.js`)

| Route | Auth | Rôle | Statut | Propriété | Validation |
|---|---|---|---|---|---|
| POST `/payments/books/checkout` | JWT | READER | ACTIVE | commande créée pour soi | strict + `Idempotency-Key` + prix serveur + carte/PayPal |
| POST `/payments/subscriptions/checkout` | JWT | READER | ACTIVE | abonnement pour soi | strict + prix du plan en base |
| POST `/gift-codes/redeem` | JWT | READER | ACTIVE | soi + verrou transactionnel | strict |
| POST `/donations/checkout` | JWT | READER | ACTIVE | don pour soi | strict + montant borné serveur |
| POST `/donation-campaigns/:id/checkout` | JWT | READER | ACTIVE | don pour soi | strict + offre/prix en base |
| POST `/donations/recurring/:id/cancel` | JWT | READER | ACTIVE | `{ id, userId }` + état | — |
| POST `/subscriptions/:id/cancel` | JWT | READER | ACTIVE | `{ id, userId }` + état | — |
| POST `/subscriptions/:id/resume` | JWT | READER | ACTIVE | `{ id, userId }` + état | — |
| GET `/payments/session/:sessionId` | JWT | READER+ | ACTIVE | `{ sessionId, userId }` | — |

### 2.4 Argent — administration (`backend/routes/payments.js`, `donationPlans.js`, `returns.js`)

| Route | Auth | Rôle | Statut | Propriété | Validation |
|---|---|---|---|---|---|
| POST `/admin/plans` | JWT | ADMIN/SUPER | ACTIVE | — | zod |
| PATCH `/admin/plans/:id` | JWT | ADMIN/SUPER | ACTIVE | — | zod |
| POST/PATCH/DELETE `/admin/money/promo-codes[/:id]` | JWT | ADMIN/SUPER | ACTIVE | — | zod |
| POST `/admin/store-orders/:id/sync` | JWT | ADMIN/SUPER | ACTIVE | — | — |
| POST `/admin/store-orders/:id/refund` | JWT | ADMIN/SUPER | ACTIVE | — | — + double validation au-delà du seuil |
| POST `/admin/store-orders/:id/refund/approval` | JWT | ADMIN/SUPER | ACTIVE | approbateur ≠ demandeur | **strict (corrigé)** |
| POST `/admin/store-orders/:id/resend-confirmation` | JWT | ADMIN/SUPER | ACTIVE | — | — |
| POST `/admin/store-orders/:id/entitlements/grant` | JWT | ADMIN/SUPER | ACTIVE | ligne de la commande | manuelle (motif 3-500) |
| PATCH `/admin/store-orders/:id/fulfillment` | JWT | ADMIN/SUPER | ACTIVE | — | strict + machine à états |
| POST `/admin/entitlements/:id/reset-downloads` | JWT | ADMIN/SUPER | ACTIVE | — | — |
| POST `/admin/entitlements/:id/revoke` | JWT | ADMIN/SUPER | ACTIVE | — | manuelle (motif 3-500) |
| PATCH `/admin/subscriptions/:id` | JWT | ADMIN/SUPER | ACTIVE | — | zod |
| POST `/admin/subscriptions/:id/cancel\|resume` | JWT | ADMIN/SUPER | ACTIVE | — | — |
| POST `/admin/money/donation-campaigns` | JWT | ADMIN/SUPER | ACTIVE | — | zod |
| PATCH `/admin/money/donation-campaigns/:id` | JWT | ADMIN/SUPER | ACTIVE | — | zod |
| POST `/admin/money/donation-campaigns/:id/recompute\|duplicate` | JWT | ADMIN/SUPER | ACTIVE | — | — |
| POST/PATCH/DELETE `/admin/money/donation-campaigns/:id/tiers[/:tierId]` | JWT | ADMIN/SUPER | ACTIVE | offre de la campagne | strict |
| POST/PATCH `/admin/money/donation-campaigns/:id/items[/:itemId]` | JWT | ADMIN/SUPER | ACTIVE | article de la campagne | strict |
| POST/PATCH `/admin/money/donation-campaigns/:id/places[/:placeId]` | JWT | ADMIN/SUPER | ACTIVE | lieu de la campagne | strict |
| POST `/admin/money/donation-campaigns/:id/updates` | JWT | ADMIN/SUPER | ACTIVE | — | strict |
| POST `/admin/money/donations/manual` | JWT | ADMIN/SUPER | ACTIVE | — | strict |
| POST `/admin/money/donations/:id/refund` | JWT | ADMIN/SUPER | ACTIVE | — | — + idempotence Stripe |
| PUT `/admin/returns/settings` | JWT | ADMIN/SUPER | ACTIVE | — | zod |
| PATCH `/admin/returns/:id/notes` | JWT | ADMIN/SUPER | ACTIVE | — | zod |
| POST `/admin/returns/:id/approve` | JWT | ADMIN/SUPER | ACTIVE | — | — + machine à états |
| POST `/admin/returns/:id/reject` | JWT | ADMIN/SUPER | ACTIVE | — | zod |
| POST `/admin/returns/:id/received\|inspect\|close\|override` | JWT | ADMIN/SUPER | ACTIVE | — | zod + machine à états |
| POST `/admin/returns/:id/refund` | JWT | ADMIN/SUPER | ACTIVE | — | — + verrou `FOR UPDATE` + plafond payé |
| PATCH `/admin/orders/:id/delivery-date` | JWT | ADMIN/SUPER | ACTIVE | — | zod |
| PATCH `/admin/readers/:id/returns-flag` | JWT | ADMIN/SUPER | ACTIVE | cible | zod |

### 2.5 Mystery Box (`backend/routes/mysteryBox.js`)

| Route | Auth | Rôle | Statut | Propriété | Validation |
|---|---|---|---|---|---|
| POST `/mystery-box/:slug/notify` | JWT optionnel | public | — | e-mail fourni | zod |
| POST `/mystery-box/:slug/track` | — | public | — | — | zod + **30/min par IP (route)** |
| POST `/mystery-box/:slug/checkout` | JWT | READER | ACTIVE | réservation pour soi | zod + prix/stock serveur |
| POST `/mystery-box/:slug/checkout/cancel` | JWT | READER | ACTIVE | `{ boxId, userId }` | — |
| POST `/admin/mystery-boxes` | JWT | ADMIN/SUPER | ACTIVE | — | zod |
| PATCH `/admin/mystery-boxes/:id` | JWT | ADMIN/SUPER | ACTIVE | — | zod |
| DELETE `/admin/mystery-boxes/:id` | JWT | ADMIN/SUPER | ACTIVE | — | — |
| POST `/admin/mystery-boxes/:id/duplicate\|activate\|schedule\|deactivate\|archive` | JWT | ADMIN/SUPER | ACTIVE | — | zod (schedule) / — |
| PATCH `/admin/mystery-boxes/purchases/:purchaseId/shipping` | JWT | ADMIN/SUPER | ACTIVE | — | zod |

Le suivi `POST /mystery-box/:slug/track` passe par un limiteur de route dédié (`trackRateLimit`, `backend/routes/mysteryBox.js`) : **30 requêtes par minute et par IP**. Au-delà, la réponse est **429** avec `code: RATE_LIMITED` et le compteur n'est pas incrémenté. Le limiteur global de 300 requêtes / 15 min / IP reste appliqué.

### 2.6 Retours — parcours lecteur (`backend/routes/returns.js`)

| Route | Auth | Rôle | Statut | Propriété | Validation |
|---|---|---|---|---|---|
| POST `/me/returns/quote` | JWT | READER | ACTIVE | `userId` + commande/achat | zod |
| POST `/me/returns` | JWT | READER | ACTIVE | `userId` | zod + règles serveur |
| POST `/me/returns/:id/tracking` | JWT | READER | ACTIVE | `{ id, userId }` + état | zod |
| POST `/me/returns/:id/cancel` | JWT | READER | ACTIVE | `{ id, userId }` + état | — |
| PUT/DELETE `/me/shipping-address` | JWT | READER | ACTIVE | soi | zod |

### 2.7 Lecture, quiz, communauté (`backend/routes/storyPlatform.js`)

| Route | Auth | Rôle | Statut | Propriété | Validation |
|---|---|---|---|---|---|
| POST `/stories/:slug/parts/:partNumber/complete` | JWT | **READER (corrigé)** | ACTIVE | progression de soi + séquence serveur | — |
| POST `/stories/:id/reviews` | JWT | **READER (corrigé)** | ACTIVE | soi + cible publiée + unicité | **strict (corrigé)** |
| POST `/books/:id/reviews` | JWT | **READER (corrigé)** | ACTIVE | soi + cible publiée + unicité | **strict (corrigé)** |
| POST `/story-requests` | — | public | — | — | **strict + 10/h (corrigé)** |
| POST `/quizzes/:id/start` | JWT | READER+ | ACTIVE | tentative de soi | — + accès quiz |
| POST `/quizzes/:id/attempts` | JWT | READER+ | ACTIVE | `{ attemptId, userId }` + chrono serveur | zod |
| PUT `/reading-progress/:storyId` | JWT | READER+ | ACTIVE | soi + appartenance des parties | zod |
| POST `/events/:id/entries` | JWT | **READER (corrigé)** | ACTIVE | soi + score serveur | **strict, score ignoré (corrigé)** |
| POST `/teams` | JWT | **READER (corrigé)** | ACTIVE | `ownerId` = soi | **strict (corrigé)** |
| POST `/teams/join` | JWT | **READER (corrigé)** | ACTIVE | soi | **strict (corrigé)** |
| POST `/reminders` | JWT | **READER (corrigé)** | ACTIVE | soi + préférence | **strict (corrigé)** |
| PATCH `/account/email-preferences` | JWT | READER+ | ACTIVE | soi | manuelle (booléens) |
| PATCH `/me/badges/:id/feature` | JWT | READER | ACTIVE | `{ id, userId }` | manuelle |

### 2.8 Administration contenu, communauté, système (`backend/routes/storyPlatform.js`, `badges.js`)

| Route | Auth | Rôle | Statut | Propriété | Validation |
|---|---|---|---|---|---|
| POST/PATCH/DELETE `/admin/content/collections[/:id]` | JWT | ADMIN/SUPER/EDITOR | ACTIVE | — | zod |
| POST/PATCH/DELETE `/admin/content/stories[/:id]` | JWT | ADMIN/SUPER/EDITOR | ACTIVE | — | zod |
| PUT `/admin/content/stories/:id/reviewer` | JWT | ADMIN/SUPER/EDITOR | ACTIVE | — | manuelle |
| POST `/admin/content/stories/:id/submit-review\|publish\|unpublish\|archive` | JWT | ADMIN/SUPER (+EDITOR pour submit) | ACTIVE | — | — + machine à états |
| POST `/admin/content/stories/:id/review` | JWT | ADMIN/SUPER | ACTIVE | — | zod |
| POST/PATCH/DELETE `/admin/content/parts[/:id]`, `/move`, `/duplicate` | JWT | ADMIN/SUPER/EDITOR | ACTIVE | — | zod |
| POST/PATCH `/admin/content/stories/:id/videos`, `/admin/content/videos/:id` | JWT | ADMIN/SUPER/EDITOR | ACTIVE | — | zod |
| POST `/admin/content/videos/:id/submit-review\|review` | JWT | ADMIN/SUPER/EDITOR / ADMIN/SUPER | ACTIVE | — | zod |
| POST/PATCH/DELETE `/admin/content/quizzes[/:id]` + questions/submit/review/duplicate | JWT | ADMIN/SUPER/EDITOR | ACTIVE | — | zod |
| POST/PATCH/DELETE `/admin/content/books[/:id]` + publish/unpublish/archive | JWT | ADMIN/SUPER/EDITOR / ADMIN/SUPER | ACTIVE | — | zod + checklist |
| POST `/admin/content/images` | JWT | ADMIN/SUPER/EDITOR | ACTIVE | — | multer + `sharp` (MIME réel, dimensions) |
| POST `/admin/content/media`, `/media/upload-url` | JWT | ADMIN/SUPER/EDITOR | ACTIVE | — | zod |
| POST `/admin/content/media/:id/upload\|complete` | JWT | ADMIN/SUPER/EDITOR | ACTIVE | `uploadedBy` = soi | magic bytes + taille |
| DELETE `/admin/content/media/:id` | JWT | ADMIN/SUPER/EDITOR | ACTIVE | — | — |
| POST/PATCH `/admin/content/style-guides[/:id]` | JWT | ADMIN/SUPER/EDITOR | ACTIVE | — | zod |
| POST `/admin/community/events` · PATCH `/admin/community/events/:id` | JWT | ADMIN/SUPER | ACTIVE | — | zod |
| POST/PATCH/DELETE `/admin/community/badges[/:id]`, `/duplicate` | JWT | ADMIN/SUPER | ACTIVE | — | liste blanche (`badgePayload`) + types de critères validés |
| POST `/admin/community/badges/:id/award` · DELETE `…/award/:userId` | JWT | ADMIN/SUPER | ACTIVE | cible + motif | manuelle |
| PUT `/admin/community/badges/settings` | JWT | ADMIN/SUPER | ACTIVE | — | manuelle |
| POST `/admin/community/reviews/:id/moderate` | JWT | ADMIN/SUPER | ACTIVE | — | **strict (corrigé)** |
| PATCH `/admin/content/requests/:id` | JWT | ADMIN/SUPER/EDITOR | ACTIVE | — | **strict (corrigé)** |
| POST `/admin/content/requests/:id/convert` | JWT | ADMIN/SUPER/EDITOR | ACTIVE | — | — |
| POST/PATCH `/admin/system/email-templates[/:id]` | JWT | ADMIN/SUPER | ACTIVE | — | zod |
| PUT `/admin/system/policy/:code` | JWT | ADMIN/SUPER | ACTIVE | — | zod |
| POST `/admin/system/reminders/process` | JWT | ADMIN/SUPER | ACTIVE | — | — |
| POST `/admin/community/badges/recompute` | JWT | ADMIN/SUPER | ACTIVE | — | — |
| POST `/payments/webhook` | Signature | Stripe | — | — | brut + `constructEvent` + idempotence |

### 2.9 Contrôles de lecture durcis

| Route | Auth | Rôle | Statut | Contrôle |
|---|---|---|---|---|
| GET `/stories/:id/reviews` · GET `/books/:id/reviews` | — | public | — | Avis `approved` uniquement (100 max). L'auteur est anonymisé en initiales (`{ name: 'A.B.' }`) ou `{ name: 'Lecteur' }` ; jamais d'identifiant, de nom complet ni d'e-mail. |
| GET `/health/backup` | JWT | ADMIN/SUPER_ADMIN | ACTIVE | 200 ou 503 ; réponse en `Cache-Control: private, no-store`. **401** sans jeton, **403** pour `READER` et `EDITOR`. `/health` reste public. |

Tests de non-régression : `backend/tests/mystery-box-track-rate-limit.test.js`, `backend/tests/write-route-guards.test.js` (« les avis publics masquent l’identité complète du lecteur »), `backend/tests/health-backup-access.test.js`.

---

## 3. Corrections appliquées (par gravité)

| # | Gravité | Faille | Correction | Test d'attaque |
|---|---|---|---|---|
| 1 | **Élevée** | `POST /events/:id/entries` stockait un `score` fourni par le navigateur quand l'événement n'avait pas de quiz : n'importe qui pouvait prendre la tête du classement. | Le score est toujours calculé serveur (`0` sans quiz, score de la tentative de quiz sinon). Schéma `eventEntrySchema` strict : tout corps contenant `score` est refusé en 422. `storyPlatform.js` (route `/events/:id/entries`), `storyValidation.js`. | `un score envoyé par le navigateur ne peut pas entrer dans un événement` : `{score:9999}` → **422**, puis `{}` → **201 avec score 0**. |
| 2 | **Élevée** | `POST /stories/:id/reviews` et `/books/:id/reviews` : aucun schéma (corps jusqu'à 2 Mo), cible non vérifiée (avis sur une histoire inexistante ou non publiée), aucun rôle, aucun anti-doublon, réponse = ligne complète. | `reviewSubmissionSchema` strict (note 1-5, titre ≤ 255, corps 1-4000), rôle `READER`, cible publiée obligatoire (404 sinon), un seul avis `pending`/`approved` par utilisateur et par cible (409), réponse limitée aux champs publics. | 4 tests : corps 4 001 car. → **422 sans écriture**, histoire non publiée → **404**, doublon → **409**, jeton éditeur → **403**. |
| 3 | **Moyenne** | `POST /story-requests` public : aucun schéma, longueurs non bornées, `status`/`userId` ignorés mais champ inconnu accepté, aucun anti-abus dédié. | `storyRequestSchema` strict (titre 3-200, description 10-4000, source ≤ 500, e-mail validé) + limiteur 10 requêtes/heure/IP (`index.js`). Le serveur force `status: 'new'` et `userId: null`. | `{…, status:'accepted'}` → **422 sans écriture** ; requête valide → **201**, `status === 'new'`, `userId === null`. |
| 4 | **Moyenne** | `POST /admin/store-orders/:id/refund/approval` : `decision` et `note` non validés (note illimitée, décision libre). | `refundApprovalSchema` strict (`decision` ∈ `approve|reject`, note ≤ 1 000). | note de 1 001 car. → **422** ; `decision:'refund-everything'` → **422**. |
| 5 | **Moyenne** | `POST /admin/community/reviews/:id/moderate` : `moderationNote` illimité, statut vérifié à la main. | `reviewModerationSchema` strict + réponse limitée aux champs de modération. | Couvert par la suite de validation (`validation.test.js`) et la matrice. |
| 6 | **Moyenne** | `PATCH /admin/content/requests/:id` : `status` arbitraire (chaîne libre) et `adminNotes` illimité. | `contentRequestUpdateSchema` strict (`status` ∈ `new|accepted|rejected|converted`, notes ≤ 5 000, au moins un champ). | Couvert par la suite de validation. |
| 7 | **Faible** | Routes lecteur sans `allowRoles` : complétion de partie, avis, événements, équipes, rappels. Le jeton admin était déjà bloqué par l'audience, mais aucun rôle n'était exigé explicitement. | `allowRoles('READER')` ajouté sur ces six routes. | Jetons `EDITOR` **et** `REVIEWER`, en audience admin **et** en audience cliente → **403** sur la publication d'avis, aucune écriture. |
| 8 | **Faible** | `POST /teams`, `/teams/join`, `/reminders` : validation manuelle, champs non bornés. | `teamCreateSchema`, `teamJoinSchema`, `reminderSchema` stricts (nom ≤ 120, pseudonyme ≤ 80, code de rappel unique, date ISO, `metadata` bornée). | Couvert par la suite de validation ; charge utile front (`{name, displayName}`, `{inviteCode, displayName}`) inchangée. |

**Aucune rupture d'interface :** les charges utiles réellement envoyées par le front (`StoryPlatform.tsx:3824-3833`, `:4149`, `:2938`) correspondent exactement aux nouveaux schémas.

---

## 4. Contrôles encore manquants (documentés, non corrigés)

Ces points sont **admin-only** ou sans impact de privilège, donc volontairement laissés pour une passe ultérieure :

| Route | Manque | Gravité | Pourquoi c'est acceptable aujourd'hui |
|---|---|---|---|
| `POST /admin/community/badges/:id/award` | Le statut du lecteur ciblé n'est pas vérifié (un compte `SUSPENDED` peut recevoir un badge). | Faible | Action admin, motivée et auditée (`AWARD_BADGE`). |
| `POST /admin/money/donations/:id/refund` | Pas de corps validé ni de motif obligatoire ; pas de double validation au-delà d'un seuil (contrairement aux commandes). | Faible | `stripe.refunds.create` porte une clé d'idempotence (`donation-refund-<id>`), le statut `paid` est exigé et la progression est recalculée. |
| `POST /admin/entitlements/:id/reset-downloads` | Pas de motif (contrairement à `revoke`). | Faible | Action auditée, réversible, sans impact financier. |
| `POST /admin/store-orders/:id/sync`, `/resend-confirmation`, `/admin/system/reminders/process`, `/admin/content/requests/:id/convert`, `/admin/community/badges/:id/duplicate` | Aucun corps validé. | Faible | Ces routes n'acceptent pas de données utilisateur (identifiants d'URL uniquement). |
| `POST /admin/plans` (`planSchema`) | Schéma zod non `.strict()` : les champs inconnus sont **retirés** au lieu d'être rejetés. | Faible | Aucune attribution de masse possible (zod supprime l'inconnu) ; seul le code HTTP diffère. |
| `PUT /admin/community/badges/settings` | Nombre de paliers non plafonné. | Faible | Admin-only, payload limité à 2 Mo par `express.json`. |
| Doublons morts | `/admin/money/donation-campaigns` et `/admin/community/badges` existent aussi dans `storyPlatform.js` (versions moins protégées), jamais atteintes car `donationPlans.js`/`badges.js` sont montés avant. | Faible | Inatteignables aujourd'hui ; à supprimer pour éviter qu'une future correction vise la mauvaise copie. |

---

## 5. Calculs critiques et concurrence

| Sujet | État | Preuve |
|---|---|---|
| Prix, remises, frais, totaux | Recalculés serveur à chaque lecture du panier et à la création de la commande ; montants en **centimes entiers**. Le front n'envoie que des identifiants et des quantités. | `cart.js` (`cartDto`), `payments.js` (`createPendingOrder`, `toMinorUnits`), schémas `.strict()` |
| Montant du don | Borné serveur (1 à 999 999,99 EUR), devise imposée, offre résolue en base. | `payments.js` `/donations/checkout`, `/donation-campaigns/:id/checkout` |
| Montant du remboursement | Jamais fourni par le client : calculé depuis `paidAmount`/`refundAmount`, plafonné au montant payé. | `refundApproval.js` (`orderRefundableAmountMinor`), `returns/service.js:1032-1075` |
| Machine à états commande | Transitions refusées (paiement double, retour arrière de livraison, second remboursement). | `orderState.js`, `payments.js` (fulfillment, webhook) |
| Machine à états retour | `inspected`/`refund_pending` requis, un seul remboursement `pending|succeeded`. | `returns/service.js:1038-1048` |
| Double envoi de paiement | Clé d'idempotence par commande et par don, rejeu Stripe dédupliqué par `ProcessedWebhookEvent`. | `payments.js:1488-1520`, `:1344-1352` |
| Accès concurrents | `FOR UPDATE` sur OTP, jetons de téléchargement, réservations Mystery Box, retours, codes cadeaux. | `emailAuthentication`/`roleAuthentication.js:139-157`, `downloadTokens.js:27-60`, `returns/service.js:1038`, `payments.js:1747-1770` |
| Score de quiz / événement | Calculé et chronométré serveur ; le score client est désormais rejeté. | `storyPlatform.js` (`/quizzes/:id/attempts`, `/events/:id/entries`) |
| Progression de lecture | Revalidée (appartenance, accès, séquence) avant attribution de points ou de badges. | `storyPlatform.js` (`/reading-progress/:storyId`, `/parts/:n/complete`) |

---

## 6. Vérifications effectuées

| Vérification | Résultat |
|---|---|
| `node --test tests/write-route-guards.test.js` | 8/8 réussis |
| `node --test` (suite backend complète) | **318/318 réussis**, 0 échec |
| Comptes `SUSPENDED` et `PENDING` avec un jeton encore valide | **401** sur `POST /stories/:id/reviews` et `POST /cart/items`, aucune écriture |
| Charges utiles front compatibles | `{name, displayName}`, `{inviteCode, displayName}`, `{title, description, source, contactEmail}`, `{}` pour les entrées d'événement, `{rating, title, body}` |
| Aucun test existant cassé | Confirmé par la suite complète |

**Non vérifié :** aucun test d'intrusion sur une instance en fonctionnement ; les routes admin n'ont pas été exercées de bout en bout avec un vrai compte (seuls les garde-fous de validation et de rôle sont couverts) ; la base MySQL réelle n'a pas été sollicitée (modèles simulés dans les tests) ; les points du §4 restent ouverts par choix.

---

## 7. Campagne de tests d'attaque HTTP (requêtes falsifiées)

Suite automatisée : `backend/tests/attack/api-attacks.attack.js` (harnais `harness.js`). Extension `.attack.js` volontaire : `node --test` global ne la lance pas (elle exige MySQL et dure ~3 min) ; commande dédiée :

```bash
cd backend && node --test --test-force-exit tests/attack/api-attacks.attack.js
```
**Résultat du dernier passage : 33 tests, 33 réussis, 0 échec, 0 `todo`.**

### Cadre

- Base MySQL **locale et jetable** (`aistories_attack_*`, supprimée en fin de passage) ; création refusée si l'hôte n'est pas de boucle locale. La base du projet n'est jamais touchée.
- Aucun appel prestataire sortant : Stripe est en mode test, les signatures de webhook sont calculées localement (HMAC) ; SMTP pointe sur un port local fermé.
- Seed : deux lecteurs A et B (isolation), un admin, un éditeur, un relecteur, un compte `SUSPENDED`, un compte `PENDING`, un livre publié, deux commandes, un retour, un achat Mystery Box, une offre et un code cadeau.
- Chaque attaque vérifie le **code de refus** *et* l'**état de la base** après la requête.

### Couverture et résultats

| Catégorie | Attaques envoyées | Résultat observé |
|---|---|---|
| Jeton absent / expiré / altéré / re-signé avec un rôle gonflé / ancien après changement de mot de passe / compte supprimé | 7 variantes sur `POST /cart/items` | **401** systématique, aucune ligne créée |
| Statut du compte | `SUSPENDED` et `PENDING` avec un jeton `ACTIVE` valide | **401**, aucune écriture |
| Rôles | `READER` sur route admin, `EDITOR` sur route super-admin, `EDITOR`/`REVIEWER` sur publication et sur avis lecteur, `REVIEWER` sur modération | **403** ; rôle en base inchangé ; aucun avis créé |
| IDOR (A vise B) | commande, retour (lecture + annulation), achat Mystery Box, adresse de livraison | **404** ; statut du retour et adresse de B inchangés ; contrôle positif 200 sur sa propre commande |
| Montants et prix | `price`/`unitPrice`/`total`/`userId` dans la ligne de panier ; quantités `0`, négative, `1000`, `'2'`, `null`, `[]`, `1e21` ; ligne de checkout falsifiée | **422** à chaque fois, compteurs de lignes inchangés |
| Statuts forcés | `PATCH`/`PUT`/`POST /orders/:id`, `/orders/:id/status`, `fulfillment` par un lecteur | **403/404/405** ; commande toujours `paid` + `unfulfilled` |
| Attribution de masse | `ownerId`/`userId`/`score` sur `POST /teams`, `status`/`userId` sur `POST /story-requests` | **422**, aucune équipe ni demande créée |
| Injection | `' OR 1=1 --`, `{"$gt":""}`, `<script>`, `'; DROP TABLE users; --` | **201** avec valeurs stockées **littéralement** ; aucune ligne parasite, table `users` intacte |
| Webhooks | sans signature, signature invalide, montant falsifié, événement valide puis rejoué | **400 / 400** ; montant falsifié → commande `amount_mismatch` et **0 droit** ; valide → 1 droit, rejeu → toujours 1 |
| Fichiers | texte renommé `.png`, fichier de 9 Mo, nom `../../evil.png` | Faux fichier refusé (422) ; fichier géant refusé en **413 `UPLOAD_TOO_LARGE`** sans écriture ; nom malveillant ignoré (nom généré côté serveur), rien hors du dossier |
| Débit et force brute | 11 connexions échouées, 6 connexions admin échouées, 6 demandes de code | **429** après 10 (lecteur), verrouillage du compte admin, **429** après 5 demandes de code |
| Concurrence | 20 avis simultanés du même lecteur sur le même livre | **1 seul avis créé** (transaction + verrou), test bloquant |

### Constats ouverts issus de la campagne

**A. Course TOCTOU sur l'unicité des avis — CORRIGÉ.** `POST /stories/:id/reviews` et `POST /books/:id/reviews` vérifiaient l'absence d'avis puis écrivaient : 20 requêtes simultanées créaient jusqu'à **13 avis**. La vérification et l'écriture sont désormais dans une **transaction** qui verrouille la ligne de l'histoire ou du livre (`SELECT … FOR UPDATE`), puis relit l'avis existant avec le même verrou : les requêtes concurrentes sont sérialisées, la deuxième reçoit **409 `REVIEW_ALREADY_SUBMITTED`**. Vérifié par le test `7.1`, désormais **bloquant** (0 `todo`) : 20 requêtes simultanées → 1 avis créé en base.

*Pourquoi pas d'index unique ?* La règle métier autorise un nouvel avis après un rejet ou un masquage (`status NOT IN ('pending','approved')`). Un index `UNIQUE (userId, storyId)` interdirait cette reprise. Une variante possible serait un index unique sur des colonnes générées (`CASE WHEN status IN ('pending','approved') THEN storyId END`), mais elle impose de **supprimer les doublons existants** lors de la migration : à faire avec un accord explicite, hors de cette passe.

**B. Téléversement trop volumineux — CORRIGÉ.** `POST /admin/content/images` refusait le fichier sans écrire, mais `MulterError: File too large` n'ayant pas de statut HTTP, le client recevait un 500. `errorStatus` traduit désormais `LIMIT_FILE_SIZE` en **413**, avec le corps `UPLOAD_TOO_LARGE` déjà prévu par `apiErrorResponse` (`backend/utils/apiErrors.js`). Vérifié par le test `8.2` : 413 + `code: UPLOAD_TOO_LARGE`, aucune écriture.

**C. `bookCheckoutSchema` non strict — CONSTat ERRONÉ, RETIRÉ.** Vérification faite (`git show HEAD` puis test HTTP) : le schéma était **déjà** `.strict()` au premier niveau. Le constat venait d'une lecture partielle du fichier, interrompue avant le `.strict()` final. Le test `4.3` couvre désormais réellement les clés de tête (`total`, `status`, `currency`, `userId`) : **422** pour chacune, aucune commande créée. Aucun correctif n'était nécessaire.

### Limites de la campagne

- Aucun prestataire réel : les chemins qui appellent Stripe (paiement, remboursement, abonnement) ne sont exercés que jusqu'à la validation, pas jusqu'au bout ; un sandbox Stripe serait nécessaire.
- Pas de test de la double authentification admin, des gabarits d'e-mail, ni des téléchargements de PDF (stockage local uniquement).
- Les codes à usage unique (OTP) ne sont pas testés de bout en bout faute de transport e-mail ; seule la limitation d'envoi est vérifiée.
- Les migrations ne sont pas rejouables telles quelles sur une base vierge (la migration 009 référence `mystery_boxes` avant sa création) : le harnais construit le schéma depuis les modèles puis applique les migrations en ignorant tables/colonnes déjà présentes. À corriger dans une passe dédiée.
