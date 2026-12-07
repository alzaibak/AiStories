# Tests des services externes — Histoires Islamiques

Mode **test uniquement** : aucune adresse e-mail réelle, aucun paiement réel, SMTP de capture local, base `islamic_stories_test` (et base dédiée `_test` pour la réconciliation).

## Périmètre couvert (étapes 1 à 6)

| Étape | Domaine | Fichiers de test | Résultat |
|---|---|---|---|
| 1 | Base de test + migrations | `npm test --prefix backend` | 514/514, exit 0 |
| 2 | Webhooks Stripe/PayPal : signature, corps brut, rejeu, hors ordre, commande inconnue, panne DB | `tests/stripe-webhook-edge-cases.test.js` (10) | vert |
| 2 | Limiteur : webhooks exclus du 20/min | `tests/payments-webhook-rate-limit.test.js` (30 signés sans 429) | vert |
| 3 | Découplage post-commit (Stripe puis PayPal), réponse 200 < 1 s avec SMTP 2 s | `tests/stripe-webhook-ack.test.js`, `tests/paypal-webhook-ack.test.js` | vert |
| 3 | File durable + dédup | harnais e2e PayPal doublés | 19/19 |
| 3 | Reprise ligne par ligne de `processDueReminders` | `tests/email-queue-retry.test.js` | vert |
| 3 | Plafond 5 tentatives + backoff exponentiel + statut `failed` | `tests/email-queue-attempts.test.js` (3) | vert |
| 4 | Pannes Stripe (timeout, 500, 401, 429, corps malformé) sans écriture partielle + reprise unique | `tests/external-service-failures.test.js` (11) | vert |
| 4 | Pannes PayPal (401, 500, 429, malformé, timeout, capture) | idem | vert |
| 5 | Réconciliation : webhook perdu/tardif Stripe et PayPal, aucune double capture ni double droit | `tests/payment-reconciliation.integration.test.js` | vert |
| 6 | SMTP de capture : confirmation FR, reçu AR, échec FR ; contenu, langue, unicité | `tests/email-delivery-smtp.integration.test.js` (3) | vert |

## Commandes

- Suite complète : `npm test --prefix backend` (≈ 9–10 min).
- Sous-ensemble : `node backend/tests/support/run-tests.js <fichiers>`.
- Migration tentatives appliquée en base de test : `backend/migrations/060-email-queue-attempts.js`.

## Comportements garantis et vérifiés

- Webhook de commande inconnue (Stripe) → `200` + alerte `stripe_order_not_found` (sévérité `high`), jamais 500.
- Webhooks exclus du limiteur 20/min (`isPaymentWebhookRequest`) ; la signature est le contrôle d'accès.
- E-mails mis en file dans la transaction (`scheduled_reminders`, catégorie `transactional`, `dedupeKey`), traités par `processDueReminders` (poll 60 s).
- `processDueReminders` continue ligne par ligne (`failed`, pas d'abandon du lot).
- Plafond `EMAIL_QUEUE_MAX_ATTEMPTS = 5`, backoff `2 min × 2^(n-1)` plafonné à 1 h via `scheduledAt` repoussé ; statut `failed` à l'abandon ; un envoi définitivement en échec cesse d'être retenté.
- Réconciliation : enqueue de la confirmation dans la transaction de règlement (Stripe **et** PayPal) ; envois directs post-commit supprimés ; `sendOrderConfirmationEmail` supprimée.
- SMTP de capture : adresses `@exemple.test`, décodage MIME, vérification de l'objet exact lu depuis le gabarit en base, du montant/devise et de la référence réelle (commande/don), et de l'unicité après rejeux/doubles passages de la file.

## Défauts trouvés et corrigés

Voir `docs/rapport-defauts-services-externes.md`.

## Limites connues

- STARTTLS/auth SMTP réels non testés (capture locale en TCP brut).
- Tests e2e dépendants de doubles (`ScheduledReminder` + livraison immédiate).
- Flakiness connue : `ER_LOCK_DEADLOCK` et une fois `Unknown database '…_test'` en exécution parallèle ; repasse verte isolément et en relance.
- Pas de test de charge ni de test sur domaine personnalisé.