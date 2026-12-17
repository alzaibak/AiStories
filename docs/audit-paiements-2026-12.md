# Audit paiements — décembre 2026 (lecture seule)

Périmètre : Stripe Checkout, webhooks Stripe, PayPal Orders/Capture et webhook
PayPal, commandes boutique, dons, droits de téléchargement. Aucun code de
paiement n’a été modifié pendant cet audit.

## Points vérifiés dans le code

| Contrôle | Constat | Référence |
|---|---|---|
| Prix recalculés côté serveur | Les montants des lignes sont recalculés depuis la base (`priceForFormat`, devise du livre, quantité, frais de port) avant la création de la session Stripe/PayPal. Le corps de la requête ne fixe jamais le prix. | `backend/routes/payments.js` `createPendingOrder`, `backend/utils/bookAvailability.js` |
| Codes promo | Le coupon Stripe est créé après validation serveur (période, limites, portée) et le montant payé est comparé au montant attendu. | `backend/routes/payments.js` |
| Signature webhook Stripe | Le corps brut est vérifié par `stripe.webhooks.constructEvent(rawBody, signature, secret)` ; une signature absente ou invalide renvoie 400 et journalise `stripe_webhook_signature_invalid`. | `verifyStripeWebhookSignature`, `stripeWebhookHandler` |
| Signature webhook PayPal | Vérification via l’API PayPal `verify-webhook-signature`, refus 400 et événement de sécurité si invalide. | `paypalWebhookHandler` |
| Idempotence | Les événements traités sont enregistrés (`processed_webhook_events`, `stripe_events`, `paypal_events`) ; le paiement d’une commande/don n’est réglé qu’une seule fois et l’e-mail de confirmation est mis en file dans la même transaction. | `settleStoreOrder`, `settleDonation` |
| Montant et devise | Le montant encaissé (`amount_total` / montant PayPal) et la devise sont comparés à la commande ; un écart passe la commande en `amount_mismatch` sans accorder de droit. | `payments.js`, tests `payments*.test.js` |
| Droits de téléchargement | Chaque téléchargement revérifie le droit (compte, expiration, révocation, quota) et utilise un jeton signé à usage unique ; le téléchargement direct n’est jamais public. | `backend/routes/storyPlatform.js`, `backend/utils/downloadTokens.js`, `bookDownloads.js` |
| Statut payé | Seuls les webhooks signés ou la réconciliation serveur écrivent le statut payé ; aucune route cliente ne peut le faire. | `payments.js`, `orderState.js` |
| Secrets et erreurs | Aucune clé secrète dans le code ; `config/environment.js` refuse une clé live hors production ; les erreurs client restent génériques et les journaux ne contiennent ni mot de passe ni donnée de carte. | `backend/config/environment.js`, `utils/errorLogging.js` |
| Limitation de débit | Webhooks exemptés de quota (signature comme authentification), endpoints de paiement limités, limiteurs par IP + par compte sur les connexions. | `backend/index.js` |

## Vérifications à faire avec les vraies clés (non exécutables en local)

1. Paiement Stripe test complet : panier → Checkout → webhook `checkout.session.completed` signé par Stripe CLI → commande payée + droit de téléchargement.
2. Rejeu du même webhook : aucun second règlement, aucun second e-mail.
3. Webhook avec signature invalide : réponse 400, commande inchangée.
4. Paiement PayPal sandbox (commande et don) puis webhook `PAYMENT.CAPTURE.COMPLETED`.
5. Remboursement/annulation Stripe : statut et droit mis à jour selon les règles existantes.

## Conclusion

Aucun écart bloquant identifié en lecture de code sur le périmètre paiement.
Les tests automatisés existants (`payments`, `paymentsOrdersDonations`,
`stripe-webhook`, `paypal.e2e`, `paypal-books.e2e`, `grant-entitlement*`,
`payment-reconciliation.integration`) restent la référence pour les
régressions.
