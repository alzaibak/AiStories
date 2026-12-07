# Checklist manuelle Stripe

Ce que l'automatisation ne couvre pas : elle teste la signature, l'idempotence, les écarts de montant,
le panier vidé, la réconciliation et les e-mails avec des doublures. Rien ici n'appelle Stripe pour de vrai.
À exécuter sur une base de test, avec des clés `sk_test_…` et un SMTP de capture.

## 0. Préparation

- [ ] `STRIPE_SECRET_KEY` et `STRIPE_WEBHOOK_SECRET` sont ceux du mode test.
- [ ] `stripe listen --forward-to http://localhost:5000/api/v1/payments/webhook` tourne, et le
      `whsec_…` affiché est bien celui de `backend/.env`.
- [ ] `npm run migrate --prefix backend` est passé : les modèles `donation_failed` et
      `campaign_completed` (migration `059`) sont présents dans `email_templates` et actifs.
- [ ] Le serveur SMTP de capture (`scripts/qa/smtp-sink.cjs`) reçoit les messages, pas une vraie boîte.

## 1. Livre numérique

- [ ] Acheter un ebook avec `4242 4242 4242 4242` (date future, CVC quelconque).
- [ ] Webhook `checkout.session.completed` reçu, commande `paid` puis `fulfilled`.
- [ ] Le livre acheté disparaît du panier, et seulement la ligne achetée.
- [ ] Un `Entitlement` actif est créé, avec la langue achetée.
- [ ] Un seul e-mail `order_confirmation` reçu, dans la langue du lecteur.
- [ ] Télécharger le fichier depuis le compte : une fois, puis le quota se ferme.

## 2. Paiement échoué

- [ ] Payer avec `4000 0000 0000 0002` : la commande reste `pending_payment` puis `failed`, le stock
      réservé est rendu, et aucune confirmation n'est envoyée.
- [ ] Les événements `payment_failed` sont visibles dans la timeline de la commande.

## 3. Abonnement

- [ ] Souscrire une formule avec une carte de test : la commande Stripe s'ouvre avec le bon montant.
- [ ] `customer.subscription.created` crée la ligne `active`, et l'accès premium s'ouvre.
- [ ] `invoice.paid` à la période suivante envoie `subscription_renewal` une seule fois.
- [ ] `invoice.payment_failed` passe `past_due`, ouvre la période de grâce, et ne coupe pas l'accès
      avant `gracePeriodEndsAt`.
- [ ] Annulation en fin de période : `cancelAtPeriodEnd`, l'accès reste jusqu'à `expiresAt`.

## 4. Don unique

- [ ] Don par carte : `paid`, reçu `donation_receipt` une seule fois, progression recalculée.
- [ ] Abandonner la page Stripe : la session expire, le don passe `failed`, et l'e-mail
      `donation_failed` arrive sans débit.
- [ ] Échouer avec `4000 0000 0000 0002` : même résultat, `pending` → `failed`, un seul e-mail.
- [ ] Rejouer le même événement (`stripe events resend …`) : aucun second e-mail.

## 5. Fin de campagne

- [ ] Campagne dont l'objectif est presque atteint, politique de dépassement `close`.
- [ ] Offrir le montant qui dépasse l'objectif : la campagne passe `completed` et l'e-mail
      `campaign_completed` arrive au créateur de la campagne, une seule fois.
- [ ] Rejouer le webhook : aucun second e-mail de fin de campagne.
- [ ] Rembourser un don : la progression baisse, la campagne reste `completed` (le statut ne revient pas).

## 6. Retours et remboursements

- [ ] Rembourser une commande papier : `charge.refunded` passe la commande `refunded`, les droits
      numériques sont révoqués, le retour attendu est signalé.
- [ ] Rembourser un don : `refunded`, progression recalculée.
- [ ] Ouvrir un litige (`charge.dispute.created`) : commande `amount_mismatch`, expédition gelée,
      `payment_dispute` critique dans le journal de sécurité.

## 7. Réconciliation et bords

- [ ] Désactiver le tunnel (`stripe listen` arrêté), payer, puis rouvrir la page de succès : la
      réconciliation marque la commande payée sans webhook.
- [ ] Montant ou devise modifié (session créée à la main) : `amount_mismatch`, aucun droit accordé.
- [ ] Double livraison du même événement : un seul traitement, la seconde réponse est `duplicate`.
- [ ] Signature forgée (`curl` avec un mauvais en-tête) : 400, `stripe_webhook_signature_invalid` dans
      le journal de sécurité.
- [ ] La page admin des commandes et le bouton « synchroniser » ne laissent aucune commande
      bloquée en `pending_payment` après la réconciliation.

## 8. Grant manuel d'un droit e-book

- [ ] Se connecter en SUPER_ADMIN et ouvrir `/fr/admin/orders` : une ligne e-book dont le droit est
      actif affiche « déjà accordé », sans bloc « منح حق تحميل يدوي ».
- [ ] Une ligne payée sans droit actif montre le bloc ; le grant crée le droit avec
      `downloadCount = 0`, `downloadLimit = 1`, un `startsAt` immédiat et un audit `GRANT_ENTITLEMENT`.
- [ ] Un droit révoqué est rouvert sur la même ligne : compteur remis à 0, `startsAt` neuf, audit
      ajouté, sans seconde ligne.
- [ ] Un droit expiré est rouvert de la même façon, et son `expiresAt` passé est effacé.
- [ ] **Un droit déjà actif ne se re-accorde pas, `downloadCount` intact** : noter les valeurs de la
      ligne, lancer le grant (bloc ou `POST /api/v1/admin/store-orders/<orderId>/entitlements/grant`),
      vérifier la réponse `alreadyActive: true` et `downloadCount` inchangé, puis relire la ligne.

Vérification SQL, à lancer avant puis après le grant sur un droit actif :

```sql
-- Mêmes valeurs avant/après : compteur, limite, dates, langue ; une seule ligne.
SELECT id, orderItemId, userId, downloadCount, downloadLimit,
       startsAt, revokedAt, expiresAt, contentLanguage
FROM entitlements
WHERE orderItemId = <orderItemId>;

-- Aucune ligne créée et aucun audit ajouté par ce grant.
SELECT COUNT(*) AS lignes FROM entitlements WHERE orderItemId = <orderItemId>;
SELECT COUNT(*) AS audits
FROM audit_logs
WHERE action = 'GRANT_ENTITLEMENT'
  AND JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.orderItemId')) = CAST(<orderItemId> AS CHAR);
```

Alignement avec l'existant : `tests/grant-entitlement.test.js` (règles pures) et
`tests/grant-entitlement-route.test.js` (route HTTP : création, droit actif intact, un droit révoqué
et un droit expiré rouverts sans toucher aux autres droits) couvrent ces cas avec des doublures ;
les 7 suites de paiement ensemble donnent 71/71. Déjà vérifié à la main avec un vrai backend et un
jeton SUPER_ADMIN : commandes 6/5/4/3/1 en « déjà accordé », commande 2 avec le bloc, grant HTTP sur
la commande 1 → `alreadyActive: true`, `downloadCount` 1 intact en base. À refaire ici : ces mêmes
étapes sur une base de test, avec un vrai webhook Stripe.

## Ce que cette checklist ne couvre pas

- Les cartes 3D Secure et les moyens de paiement régionaux, qui dépendent du compte Stripe.
- Le remboursement de frais de livraison réels, les transporteurs et les numéros de suivi.
- La délivrabilité réelle des e-mails : le SMTP de capture ne prouve pas la réception.
