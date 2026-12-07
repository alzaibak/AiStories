# Rapport de défauts — services externes

## Défauts trouvés et corrigés

1. **Commande inconnue Stripe → 500** : le webhook renvoyait 500 sur une commande inconnue. Corrigé : réponse `200` + alerte `stripe_order_not_found` (sévérité `high`).
2. **Webhooks bloqués par le limiteur** : les requêtes de paiement étaient soumises au plafond 20/min. Corrigé : exclusion via `isPaymentWebhookRequest` ; la signature fait office de contrôle d'accès.
3. **E-mails synchrones dans le webhook** : l'envoi SMTP bloquait la réponse (2 s). Corrigé : mise en file post-commit dans `scheduled_reminders` (`enqueueTransactionalEmail` + helpers `enqueueOrderConfirmationEmail`, `enqueueDonationReceiptEmail`, `enqueueCampaignCompletedEmail`, `enqueueDonationFailureEmail`) ; réponse 200 < 1 s.
4. **`processDueReminders` abandonnait le lot** au premier échec. Corrigé : traitement ligne par ligne, statut `failed` par ligne.
5. **Absence de plafond/backoff** sur la file d'e-mails. Corrigé : migration `060-email-queue-attempts.js` (colonne `attempts`, enum `failed`), modèle `ScheduledReminder`, plafond 5 tentatives, backoff `2 min × 2^(n-1)` plafonné à 1 h via `scheduledAt` repoussé ; abandon définitif au statut `failed`.
6. **Réconciliation sans confirmation** : la confirmation n'était pas mise en file pour PayPal (puis Stripe). Corrigé : enqueue de `order_confirmation` dans la transaction de règlement (Stripe et PayPal) ; suppression des envois directs post-commit et de `sendOrderConfirmationEmail`.
7. **Pannes de services externes** : risque d'écriture partielle (Stripe timeout/500/401/429/malformé ; PayPal 401/500/429/malformé/timeout/capture). Corrigé et couvert par `external-service-failures.test.js` (11) : aucune écriture partielle, reprise unique.
8. **Double débit / double droit** lors d'un webhook tardif ou perdu. Corrigé et couvert par `payment-reconciliation.integration.test.js`.

## Défauts restants / non couverts

- **STARTTLS et authentification SMTP réels** non testés (capture locale en TCP brut).
- **Tests e2e dépendants de doubles** (`ScheduledReminder` + livraison immédiate) : harnais fragile.
- **Flakiness** : `ER_LOCK_DEADLOCK` et `Unknown database '…_test'` en exécution parallèle ; repasse verte isolément et en relance.
- **Pas de test de charge**, ni de domaine personnalisé, ni de test sur environnement publié.
- **Campagne de don** non couverte par le test SMTP (le scénario « reçu de don » porte sur un don sans campagne).