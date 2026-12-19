# AI stories — remboursement partiel et automatique

Fonctionnalité ajoutée sans modifier les achats, abonnements, paiements, rétractation, résiliation, facturation, génération d’histoires, dashboard ni l’e-commerce (Mystery Box, dons, retours produits).

## Règles de sécurité appliquées (étape 0)

Sources lues : `SECURITY.md`, `docs/securite.md`, `docs/api-securite.md`, `docs/aistories-archives.md`, `docs/securite-owasp-2025.md`, `docs/rapport-p1-securite-2026-12-16.md`, `docs/recette.md`.

- **Admin** : toutes les routes de validation, de décision et de gestion des motifs exigent `authenticate` + `allowRoles('ADMIN', 'SUPER_ADMIN')` (jeton `aud === 'admin'`, 2FA et statut de compte vérifiés par le middleware existant). Les routes lecteur `/me/refund-requests` exigent `READER` et filtrent sur `req.user.id`.
- **Entrées** : schémas Zod `.strict()` (champs inconnus rejetés en 422), identifiants entiers positifs, montants finis, positifs ou nuls, deux décimales maximum, longueurs de texte bornées. Aucun montant, statut, propriétaire ou prix n’est accepté du navigateur : tout est recalculé/relu côté serveur.
- **Paiements** : appels Stripe/PayPal uniquement côté backend ; remboursement sur le moyen d’origine (`payment_intent` Stripe ou capture PayPal d’origine) ; clé d’idempotence `aistories-refund-<demande>` pour le premier essai et nouvelle clé `aistories-refund-<demande>-r<essai>` à chaque relance. Avant toute relance après échec, l’état réel est relu chez le prestataire (liste des remboursements du `payment_intent` Stripe ; remboursements de la commande PayPal marqués `custom_id` `aistories-refund-<demande>` et statut de la capture) : si un remboursement existe déjà, il est repris tel quel sans nouvel appel ; sinon la relance part avec la nouvelle clé. Si l’état ne peut pas être vérifié ou si un remboursement existe sans être rattachable à la demande, la relance est refusée sans appel. Si le webhook (Stripe `charge.refunded` ou PayPal) a déjà marqué la commande remboursée avant la relance, la demande est finalisée quand même et le remboursement n’est pas compté une seconde fois (cumul et événement uniques). Statut verrouillé avant l’appel (`pending|refund_failed` → `processing`), statut final écrit seulement après confirmation du prestataire. Un remboursement PayPal déjà enregistré portant la même référence est ignoré par le webhook PayPal existant (pas de double comptage du cumul).
- **Cumul** : plafond serveur sur le total payé (commande ou échéance), en tenant compte de `refundedAmount`, des demandes réussies et des remboursements de retours existants. Un montant nul n’appelle pas le prestataire.
- **Journalisation** : `AuditLog` via `recordAudit` (admin, date, IP, métadonnées : proposition, déduction, usage, ancien/nouveau montant, raison, référence prestataire, échec) + historique métier `refund_request_events` attaché à la demande/commande + `StoreOrderEvent`. Les échecs prestataire sont aussi signalés dans le journal de sécurité (`security_events`) sans secret ni donnée personnelle.
- **Secrets / logs** : aucune clé ni donnée de carte manipulée ; messages d’erreur prestataire tronqués et jamais renvoyés tels quels au client.
- **Aucune suppression / archivage compatible** : le flux de remboursement ne supprime jamais commande, échéance, abonnement ni demande ; seuls des champs de statut/cumul changent. Les tables/triggers d’archive ne sont pas modifiés ; les clés étrangères de `refund_requests` vers la commande/l’abonnement/l’échéance sont en `ON DELETE SET NULL` et `targetReference` conserve le numéro de commande ou de facture, afin que l’archivage existant (déplacement puis suppression de la source) continue de fonctionner et que l’historique reste lisible.

## Tables AI stories et prestataires

- **Commandes** : `store_orders` (`paidAmount`, `total`, `totalMinor`, `status`, `refundedAmount`, `paymentProvider`, `stripePaymentIntentId`, `paypalCaptureId`, `paidAt`, `digitalConsentAt`), `store_order_items`, `store_order_events`, `entitlements` (`downloadCount`, `downloadLimit`, `revokedAt`).
- **Abonnements** : `subscriptions` (`status` ENUM inchangé, `cancelAtPeriodEnd`, `stripeSubscriptionId`, `expiresAt`), `subscription_payments` (`stripeInvoiceId`, `stripePaymentIntentId`, `amount`, `paidAt`), `plans` (`interval`).
- **Rétractation / retours** : la rétractation AI stories est portée par la demande de remboursement (motif `withdrawal_14d`, fenêtre légale paramétrable, consentement d’accès immédiat `digitalConsentAt`). Les tables physiques `return_requests` / `return_refunds` ne sont pas modifiées, seulement prises en compte dans le plafond de cumul.
- **Prestataires** : Stripe (Checkout `payment_intent`, abonnements `stripeSubscriptionId`, factures `SubscriptionPayment.stripePaymentIntentId`) et PayPal pour les commandes (`paypalCaptureId`, `paypal.refundCapture`). Les échéances d’abonnement sont Stripe ; pour une échéance historique sans `stripePaymentIntentId` (reprise 071), la référence est retrouvée via la facture Stripe (`invoices.retrieve`) avant l’appel, jamais depuis le client.
- **Usage / crédits** : le projet ne gère ni crédits ni compteur d’histoires générées. L’usage constaté expose donc : jours écoulés / jours de période (abonnement), téléchargements (`Entitlement.downloadCount / downloadLimit`), histoires lues (`ReadingProgress`), consentement d’accès immédiat ; `storiesGenerated` et `creditsUsed` valent `null` (`storiesGeneratedTracked: false`, `creditsTracked: false`).

## Ajouts base de données (migration 075, additive et idempotente)

- `refund_reasons` : motifs modifiables (code, catégorie, traductions ar/en/fr, base de prorata `auto|days|downloads|none`, fenêtre légale, actif, ordre). 4 motifs par défaut insérés s’ils manquent.
- `refund_requests` : cible (`order` / `subscription_payment`), motif (snapshot), statut (`pending`, `processing`, `refunded`, `partially_refunded`, `refund_failed`, `zero_amount`, `rejected`, `cancelled`), montants payé/proposé/déduit/final en centimes + décimal, usage, calcul, raison de modification, admin décideur, prestataire, référence, clé d’idempotence unique, tentatives, erreur, options, effets.
- `refund_request_events` : historique (acteur, type, note, métadonnées dont IP, admin, ancien/nouveau montant, référence).
- `subscription_payments.refundedAmount` et `subscriptions.withdrawnAt` (rétractation totale) ; `store_orders.refundedAmount` existait déjà (ajouté seulement s’il manque).
- `email_templates` : modèle `refund_request_processed` (ar/en/fr).
- Migration `076-aistories-refunds-archive.js` : clés étrangères `refund_requests` en `ON DELETE SET NULL` + colonne `targetReference` (numéro de commande / facture Stripe) pour ne pas bloquer l’archivage existant et conserver l’historique. Idempotente.

Commande : `npm run migrate --prefix backend` (sauvegarde préalable incluse). Les migrations 075 et 076 ont été appliquées à la base locale et à la base de test.

## Calcul

- Rétractation sans usage : total payé.
- Rétractation avec usage : total payé − part consommée.
  - Abonnement (`auto` → `days`) : `jours écoulés / jours de la période` (intervalle de la formule, ou écart jusqu’à l’échéance suivante ; mois = 30, année = 365).
  - Achat ponctuel (`auto` → `downloads`) : `téléchargements / limite` de téléchargement (tout téléchargé = part consommée), uniquement si le client a demandé l’accès immédiat (`store_orders.digitalConsentAt` renseigné) ; sans ce consentement, la rétractation reste totale. Pour un abonnement, l’accès est réputé immédiatement demandé (service actif dès le paiement).
- Autres motifs (`none`) : total de la commande / de l’échéance.
- Le motif est paramétrable par l’admin (base de prorata, fenêtre légale, libellés, actif).
- Le montant final est modifiable par l’admin (raison optionnelle), borné serveur entre 0 et le solde remboursable (total payé − déjà remboursé), y compris en cumul. Un montant final 0 est enregistré (`zero_amount`) sans appel prestataire.
- Ligne « Montant déduit » : détail chiffré (jours/ratio ou téléchargements/ratio), ligne de plafond éventuelle, explication localisée.

## Validation et effets

1. Verrou de la demande et de la cible, recalcul serveur, contrôle du solde, passage `processing` avec clé d’idempotence (échec → 409, aucun appel).
2. Appel prestataire. Échec → `refund_failed`, message admin. Relance : état réel relu chez le prestataire d’abord ; remboursement déjà créé repris sans nouvel appel (le montant réel du prestataire est conservé), sinon nouvel essai avec une nouvelle clé d’idempotence (`-r2`, `-r3`…). Vérification impossible ou remboursement non rattachable → 502 sans nouvel appel (pas de double remboursement). Aucun statut remboursé sans confirmation.
3. Confirmation → transaction : statut demande + commande (`refunded` / `partially_refunded`, cumul `refundedAmount`), événement commande, `SubscriptionPayment.refundedAmount`.
4. Rétractation totale d’abonnement (motif rétractation + cumul = total payé) : annulation Stripe immédiate (`subscriptions.cancel`), abonnement `canceled`, `cancelAtPeriodEnd=false`, `expiresAt=now`, `withdrawnAt=now` → accès terminé et plus aucun prélèvement.
5. Sinon, option « résilier l’abonnement » : `setSubscriptionRenewal` existant (`cancel_at_period_end`, fin de période).
6. Achat ponctuel, option « retirer l’accès au contenu acheté » : `Entitlement.revokedAt = now` sur les lignes de la commande.
7. E-mail client `refund_request_processed` après commit (commande/échéance, motif, montant, détail du prorata, délai bancaire `REFUND_BANK_DELAY_DAYS` = 7 jours par défaut). Échec d’e-mail sans impact sur le remboursement.

## API

Admin (`/api/v1/admin/...`, ADMIN/SUPER_ADMIN) :

- `GET /refund-reasons?includeInactive=1`, `POST /refund-reasons`, `PATCH /refund-reasons/:id`
- `GET /refund-requests`, `POST /refund-requests`, `GET /refund-requests/:id`
- `POST /refund-requests/:id/validate` (`finalAmount`, `adjustmentReason`, `cancelSubscription`, `revokeAccess`)
- `POST /refund-requests/:id/reject`

Lecteur (`/api/v1/me/...`, READER, ses propres demandes uniquement) :

- `GET /refund-requests`, `POST /refund-requests` (`orderId` ou `subscriptionPaymentId`, `reasonCode`, `requestNote`).

Le dashboard admin ajoute la page `/:locale/admin/refunds` (liste, création, détail/validation, historique, gestion des motifs) et ne modifie aucun écran existant.

## Fichiers

Nouveaux :

- `backend/models/refunds.js`
- `backend/migrations/075-aistories-refunds.js`, `backend/migrations/076-aistories-refunds-archive.js`
- `backend/utils/refunds/calculator.js`, `service.js`, `emails.js`
- `backend/middleware/refundsValidation.js`
- `backend/routes/refunds.js`
- `src/pages/stories/AdminRefundsPage.tsx`
- `backend/tests/refund-calculator-ai.test.js`, `backend/tests/aistories-refunds.integration.test.js`
- `docs/aistories-refunds.md`

Modifications minimales de fichiers existants :

- `backend/models/index.js` : enregistrement des modèles de remboursement.
- `backend/models/storyPlatform.js` : `Subscription.withdrawnAt`, `SubscriptionPayment.refundedAmount`.
- `backend/index.js` : montage du routeur `routes/refunds`.
- `backend/routes/payments.js` : export de `setSubscriptionRenewal` (mécanisme de résiliation existant réutilisé) et garde idempotente dans `refundPaypalStoreOrder` (un remboursement déjà enregistré par une demande AI stories n’est pas recompté par le webhook PayPal) ; comportement existant inchangé pour les autres remboursements.
- `backend/utils/paypal.js` : paramètres optionnels `requestId` (clé d’idempotence) et `customId` (marque du remboursement dans la commande PayPal), plus `getOrder`/`getCapture` pour relire l’état réel avant une relance (comportement existant inchangé si absent).
- `backend/utils/emailLayout.js` : libellé du modèle `refund_request_processed`.
- `src/AdminApp.tsx`, `src/pages/stories/AdminLayout.tsx`, `src/lib/localization.ts` : route, lien de navigation et traductions.
- `src/pages/stories/StoryPlatform.tsx` : badge « Rétracté » dans la liste des abonnements existante quand `withdrawnAt` est renseigné (aucun autre changement).

## Vérifications

- `npm test -- tests/refund-calculator-ai.test.js tests/aistories-refunds.integration.test.js tests/aistories-archives.integration.test.js` : **47 tests verts** (base de test `islamic_stories_test`), couvrant aussi l’archivage d’une commande remboursée, le webhook PayPal après remboursement partiel, l’absence de consentement d’accès immédiat, la référence Stripe via facture et la rétractation totale d’abonnement.
- Tests existants ciblés : `models.test.js`, `openapi.test.js`, `payments.test.js`, `refund-approval.test.js`, `returns-routes.integration.test.js`, `write-route-guards.test.js`, `email-audit-fixes.test.js` : verts.
- Migration 075 et 076 rejouées deux fois (idempotence vérifiée), clés étrangères `refund_requests` contrôlées en `SET NULL`.
- `npm run build:admin` : OK. `npx tsc --noEmit -p tsconfig.app.json` ne remonte que 4 erreurs préexistantes dans `src/test/offline-policy.test.ts` (types Node absents), aucune dans les fichiers ajoutés.
