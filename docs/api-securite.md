# Audit de sécurité de l'API — AI stories

- **Périmètre** : API Express du dossier `backend/` (`/api/v1`, alias legacy `/api/admin`), soit **278 routes distinctes** (286 enregistrements de routeur).
- **Date de l'audit** : 3 décembre 2026.
- **Mise à jour** : 16 décembre 2026 — limiteur de route sur `mystery-box/{param}/track`, avis publics anonymisés, `GET /api/v1/health/backup` réservé aux administrateurs.
- **Référentiel** : OWASP API Security Top 10, **édition 2023** (API1:2023 – API10:2023).
- **Nature** : audit statique (lecture du code + inventaire généré à l'exécution). Aucun test intrusif, aucune modification de code.
- **Aucun fichier applicatif n'a été modifié** par cet audit.

## 0. Version du référentiel OWASP

La page projet d'OWASP (`https://owasp.org/www-project-api-security/`) et la page des éditions
(`https://owasp.org/API-Security/editions/`) ne listent que deux éditions : **2019** et **2023**.
Il n'existe, à la date de cet audit, **aucune édition 2024, 2025 ou 2026** de l'API Security Top 10.
Le « OWASP Top 10:2025 » publié fin 2025 est le classement des risques **applications web**, un
document distinct qui ne remplace pas l'API Security Top 10. L'audit suit donc bien l'édition 2023.

## 1. Synthèse

| # | Risque (2023) | État | Constats |
|---|---|---|---|
| API1 | Broken Object Level Authorization (BOLA) | **Bon** | Aucune route en défaut trouvée ; 2 anciennes alertes (médias) sont couvertes par `canAccessMedia`. Réserves de couverture de test. |
| API2 | Broken Authentication | **Partiel** | Verrouillage robuste côté admin, absent côté lecteur ; codes OTP bien conçus. |
| API3 | Broken Object Property Level Authorization | **À corriger** | `GET /me/returns/:id` renvoie le modèle brut (notes internes, staff) ; champs éditoriaux sensibles ouverts aux `EDITOR`. |
| API4 | Unrestricted Resource Consumption | **À corriger** | Pas de `trust proxy` + limiteurs en mémoire ; listes admin non paginées ; pas de quota par utilisateur. |
| API5 | Broken Function Level Authorization (BFLA) | **Bon** | Toutes les routes `/admin/*` portent `allowRoles` ; actions `PUT/DELETE/PATCH` incluses. |
| API6 | Unrestricted Access to Sensitive Business Flows | **Partiel** | `notify` mystery box et `story-requests` publics sans confirmation ; pas de CAPTCHA sur l'envoi de codes. |
| API7 | Server Side Request Forgery (SSRF) | **Bon** | Aucun fetch serveur d'URL fournie par l'utilisateur. |
| API8 | Security Misconfiguration | **Partiel** | Swagger public, alias `/api/admin` qui contourne les limiteurs par préfixe, `trust proxy` absent. |
| API9 | Improper Inventory Management | **Partiel** | 8 routes dupliquées (handlers morts divergents), alias legacy, OpenAPI couvre 122/278 opérations. |
| API10 | Unsafe Consumption of APIs | **Partiel** | Stripe/PayPal corrects ; SMTP sans délais d'attente. |

**Gravité globale** : aucun défaut critique. Trois constats **élevés** (E1 API3 sur les retours, E2
API4/API8 sur le proxy et les limiteurs, E3 API2 sur le verrouillage des comptes lecteurs), huit **moyens**
(M1 à M8), le reste en **faible/informationnel** (F1 à F9).

## 2. Méthode

1. **Inventaire mécanique** des routes : chargement de l'application avec `allowRoles`, `validateBody` et
   `express-rate-limit` instrumentés, puis parcours de la pile de routeurs Express. Résultat : 286
   enregistrements, **278 routes distinctes**, dont **158 avec paramètre** (149 authentifiées).
   - Auth : `none` 38, `optional` 7, `required` 241.
   - Rôles : aucun 64, `READER` 48, `ADMIN,SUPER_ADMIN` 119, `ADMIN,SUPER_ADMIN,EDITOR` 47,
     `SUPER_ADMIN` 7, `ADMIN,REVIEWER` 1.
   - Validation : 103 routes avec un schéma zod (3 non introspectables automatiquement) ; **178 écritures**
     (comptage sur les 286 enregistrements, doublons inclus), dont **75 sans `validateBody`** :
     majoritairement des actions sans corps (suppressions, annulations, `feature`), des uploads multipart
     contrôlés par `multer` et des webhooks protégés par signature.
   - Limiteurs de route : quiz `start`/`attempts` 10/min, images 30/min, `upload-url` 60/h, et `POST /api/v1/mystery-box/{param}/track` 30/min par IP (ajouté le 16 décembre 2026).
2. **Lecture ciblée** des handlers et middlewares : `index.js`, `middleware/authorization.js`,
   `middleware/validation.js`, `middleware/storyValidation.js`, `routes/roleAuthentication.js`,
   `routes/security.js`, `routes/cart.js`, `routes/library.js`, `routes/returns.js` (+
   `utils/returns/service.js`), `routes/badges.js`, `routes/mysteryBox.js`, `routes/payments.js`,
   `routes/donationPlans.js`, `routes/storyPlatform.js`, `utils/stripe.js`, `utils/paypal.js`,
   `utils/email.js`, `models/returns.js`.
3. **Vérification des privilèges par méthode HTTP** : chaque `PUT`/`PATCH`/`DELETE` sous `/admin` a été
   confronté à son `allowRoles` et à son schéma de validation.
4. La colonne « propriété » du tableau indique `compte (lu)` quand le scoping a été **vérifié dans le
   handler**, `compte (détecté)` quand il résulte de l'inventaire, `rôle` pour les routes staff, `public`
   pour les routes sans authentification.

> Limite : la suite `npm test` exécute désormais les 38 tests d'attaque (en plus des 531 tests principaux) et couvre
> plusieurs scénarios de possession ; elle ne remplace pas une revue route par route et ne couvre pas les
> routes ajoutées depuis. Les cellules « lu » sont les seules vérifiées manuellement.

## 3. Inventaire : route × auth × rôle × propriété × validation × limite

Toutes les routes ci-dessous sont en plus soumises au limiteur global `300 requêtes / 15 min / IP`.
`rôle` = accès réservé au personnel, sans notion de propriété par utilisateur ; `compte (lu)` =
contrôle de possession vérifié dans le handler ; `compte (détecté)` = déduit de l'inventaire.

> Mise à jour du 16 décembre 2026 : les avis publics (`GET /api/v1/stories/{param}/reviews`
> et `GET /api/v1/books/{param}/reviews`) n'exposent que les initiales de l'auteur
> (`{ name: "A.B." }` ou `{ name: "Lecteur" }`), sans identifiant, nom complet ni e-mail.
> `GET /api/v1/health/backup` exige une session `ADMIN` ou `SUPER_ADMIN` (401 sans jeton,
> 403 sinon) et répond en `Cache-Control: private, no-store` ; `/api/v1/health` reste public.

### Catalogue public (22 routes)

| Route | Auth | Rôle | Propriété | Validation | Limite |
|---|---|---|---|---|---|
| `GET /api/v1/openapi.json` | non | — | public | — | global |
| `GET /api/v1/health` | non | — | public | — | global |
| `GET /api/v1/plans` | non | — | public | — | global |
| `GET /api/v1/collections` | non | — | public | — | global |
| `GET /api/v1/collections/{param}` | non | — | public | — | global |
| `GET /api/v1/stories` | non | — | public | — | global |
| `GET /api/v1/stories/{param}` | optionnelle | tout compte | public (opt.) | — | global |
| `GET /api/v1/stories/{param}/parts/{param}` | optionnelle | tout compte | public (opt.) | — | global |
| `POST /api/v1/stories/{param}/parts/{param}/complete` | JWT | READER | compte (détecté) | aucune | global |
| `GET /api/v1/stories/{param}/parts/{param}/quiz` | optionnelle | tout compte | public (opt.) | — | global |
| `GET /api/v1/books` | non | — | public | — | global |
| `GET /api/v1/books/{param}` | non | — | public | — | global |
| `GET /api/v1/books/{param}/access` | JWT | tout compte | compte (lu) | — | global |
| `GET /api/v1/books/{param}/download` | JWT | tout compte | compte (lu) | — | global |
| `POST /api/v1/books/{param}/download-token` | JWT | tout compte | compte (lu) | aucune | global |
| `GET /api/v1/books/{param}/local-download` | JWT | tout compte | compte (lu) | — | global |
| `GET /api/v1/books/{param}/sample-download` | JWT | tout compte | compte (détecté) | — | global |
| `GET /api/v1/stories/{param}/reviews` | non | — | public (auteur anonymisé : initiales) | — | global |
| `POST /api/v1/stories/{param}/reviews` | JWT | READER | compte (détecté) | zod (3 champs) | global |
| `GET /api/v1/books/{param}/reviews` | non | — | public (auteur anonymisé : initiales) | — | global |
| `POST /api/v1/books/{param}/reviews` | JWT | READER | compte (détecté) | zod (3 champs) | global |
| `GET /api/v1/policy/{param}` | non | — | public | — | global |

### Authentification (8 routes)

| Route | Auth | Rôle | Propriété | Validation | Limite |
|---|---|---|---|---|---|
| `POST /api/v1/auth/login` | non | — | public | zod (2 champs) | 10/15 min (préfixe) |
| `POST /api/v1/auth/password/request-code` | non | — | public | zod (3 champs) | 5/15 min (préfixe) |
| `POST /api/v1/auth/password/verify-code` | non | — | public | zod (3 champs) | global |
| `POST /api/v1/auth/password/change` | JWT | tout compte | compte (lu) | zod (2 champs) | global |
| `POST /api/v1/auth/password/reset` | non | — | public | zod (3 champs) | global |
| `POST /api/v1/auth/email/request-code` | non | — | public | zod (2 champs) | global |
| `POST /api/v1/auth/email/verify-code` | non | — | public | zod (2 champs) | global |
| `GET /api/v1/auth/me` | JWT | tout compte | compte (détecté) | — | global |

### Inscription et connexion lecteur (3 routes)

| Route | Auth | Rôle | Propriété | Validation | Limite |
|---|---|---|---|---|---|
| `POST /api/v1/reader/auth/register/request-code` | non | — | public | zod (2 champs) | global |
| `POST /api/v1/reader/auth/register/verify-code` | non | — | public | zod (2 champs) | global |
| `POST /api/v1/reader/auth/register` | non | — | public | zod (5 champs) | global |

### Dons et campagnes (8 routes)

| Route | Auth | Rôle | Propriété | Validation | Limite |
|---|---|---|---|---|---|
| `POST /api/v1/gift-codes/redeem` | JWT | READER | compte (détecté) | zod (1 champs) | global |
| `POST /api/v1/donations/checkout` | JWT | READER | compte (détecté) | zod (8 champs) | 20/min (préfixe) |
| `POST /api/v1/donation-campaigns/{param}/checkout` | JWT | READER | compte (détecté) | zod (8 champs) | 20/min (préfixe) |
| `GET /api/v1/donations/recurring` | JWT | READER | compte (lu) | — | 20/min (préfixe) |
| `POST /api/v1/donations/recurring/{param}/cancel` | JWT | READER | compte (lu) | aucune | 20/min (préfixe) |
| `GET /api/v1/donation-campaigns` | non | — | public | — | 20/min (préfixe) |
| `GET /api/v1/donation-campaigns/{param}` | non | — | public | — | 20/min (préfixe) |
| `GET /api/v1/my-donations` | JWT | tout compte | compte (détecté) | — | global |

### Compte et préférences (9 routes)

| Route | Auth | Rôle | Propriété | Validation | Limite |
|---|---|---|---|---|---|
| `GET /api/v1/me/mystery-boxes` | JWT | READER | compte (lu) | — | global |
| `GET /api/v1/me/badges` | JWT | READER | compte (lu) | — | global |
| `PATCH /api/v1/me/badges/{param}/feature` | JWT | READER | compte (lu) | aucune | global |
| `GET /api/v1/me/profile-summary` | JWT | READER | compte (lu) | — | global |
| `GET /api/v1/me/notifications` | JWT | READER | compte (lu) | — | global |
| `GET /api/v1/me/shipping-address` | JWT | READER | compte (lu) | — | global |
| `PUT /api/v1/me/shipping-address` | JWT | READER | compte (lu) | zod (7 champs) | global |
| `DELETE /api/v1/me/shipping-address` | JWT | READER | compte (lu) | — | global |
| `PATCH /api/v1/account/email-preferences` | JWT | tout compte | compte (lu) | aucune | global |

### Panier, commandes et paiements (18 routes)

| Route | Auth | Rôle | Propriété | Validation | Limite |
|---|---|---|---|---|---|
| `POST /api/v1/payments/webhook` | non | — | public | aucune | 20/min (préfixe) |
| `POST /api/v1/payments/paypal/webhook` | non | — | public | aucune | 20/min (préfixe) |
| `GET /api/v1/cart` | JWT | READER | compte (lu) | — | 60/min (préfixe) |
| `POST /api/v1/cart/items` | JWT | READER | compte (lu) | zod (5 champs) | 60/min (préfixe) |
| `PATCH /api/v1/cart/items/{param}` | JWT | READER | compte (lu) | zod (3 champs) | 60/min (préfixe) |
| `DELETE /api/v1/cart/items/mystery-box/{param}` | JWT | READER | compte (lu) | — | 60/min (préfixe) |
| `DELETE /api/v1/cart/items/{param}` | JWT | READER | compte (lu) | — | 60/min (préfixe) |
| `DELETE /api/v1/cart` | JWT | READER | compte (lu) | — | 60/min (préfixe) |
| `POST /api/v1/cart/merge` | JWT | READER | compte (lu) | zod (1 champs) | 60/min (préfixe) |
| `POST /api/v1/payments/books/checkout` | JWT | READER | compte (lu) | zod (6 champs) | 20/min (préfixe) |
| `POST /api/v1/payments/subscriptions/checkout` | JWT | READER | compte (lu) | zod (3 champs) | 20/min (préfixe) |
| `GET /api/v1/payments/donations/{param}/status` | JWT | READER | compte (lu) | — | 20/min (préfixe) |
| `GET /api/v1/orders` | JWT | READER | compte (détecté) | — | global |
| `GET /api/v1/orders/{param}/status` | JWT | READER | compte (lu) | — | global |
| `GET /api/v1/orders/{param}` | JWT | READER | compte (lu) | — | global |
| `GET /api/v1/payments/session/{param}` | JWT | tout compte | compte (lu) | — | 20/min (préfixe) |
| `POST /api/v1/subscriptions/{param}/cancel` | JWT | READER | compte (lu) | aucune | global |
| `POST /api/v1/subscriptions/{param}/resume` | JWT | READER | compte (lu) | aucune | global |

### Bibliothèque et téléchargements (4 routes)

| Route | Auth | Rôle | Propriété | Validation | Limite |
|---|---|---|---|---|---|
| `GET /api/v1/me/orders/{param}/returns/eligibility` | JWT | READER | compte (lu) | — | global |
| `GET /api/v1/me/library` | JWT | READER | compte (lu) | — | global |
| `GET /api/v1/me/orders` | JWT | READER | compte (lu) | — | global |
| `GET /api/v1/downloads/{param}` | non | — | jeton opaque à usage unique ; livre visible (non archivé, publié) | — | 30/min (préfixe) |

Un lien `GET /api/v1/downloads/{param}` n'est accepté que si le livre reste visible : non archivé et publié
(`status: "published"` ou `isPublished: true`). Un lien valide pour une fiche archivée répond `404` avant
toute consommation du jeton ou du quota, même s'il a été émis avant l'archivage. Un lien invalide, expiré
ou révoqué répond `403` avant la lecture du livre.

### Retours (8 routes)

| Route | Auth | Rôle | Propriété | Validation | Limite |
|---|---|---|---|---|---|
| `GET /api/v1/returns/policy` | non | — | public | — | global |
| `GET /api/v1/me/returns/reasons` | JWT | READER | compte (lu) | — | global |
| `POST /api/v1/me/returns/quote` | JWT | READER | compte (lu) | zod (non introspectable) | global |
| `POST /api/v1/me/returns` | JWT | READER | compte (lu) | zod (non introspectable) | global |
| `GET /api/v1/me/returns` | JWT | READER | compte (lu) | — | global |
| `GET /api/v1/me/returns/{param}` | JWT | READER | compte (lu) | — | global |
| `POST /api/v1/me/returns/{param}/tracking` | JWT | READER | compte (lu) | zod (2 champs) | global |
| `POST /api/v1/me/returns/{param}/cancel` | JWT | READER | compte (lu) | aucune | global |

### Mystery box (7 routes)

| Route | Auth | Rôle | Propriété | Validation | Limite |
|---|---|---|---|---|---|
| `GET /api/v1/mystery-box/active` | non | — | public | — | global |
| `GET /api/v1/mystery-box/purchases/{param}` | JWT | READER | compte (lu) | — | global |
| `POST /api/v1/mystery-box/{param}/notify` | optionnelle | tout compte | public (opt.) | zod (2 champs) | global |
| `POST /api/v1/mystery-box/{param}/track` | non | — | public | zod (1 champs) | 30/min par IP (route) |
| `GET /api/v1/mystery-box/{param}` | optionnelle | tout compte | public (opt.) | — | global |
| `POST /api/v1/mystery-box/{param}/checkout/cancel` | JWT | READER | compte (détecté) | aucune | global |
| `POST /api/v1/mystery-box/{param}/checkout` | JWT | READER | compte (détecté) | zod (4 champs) | global |

### Quiz, badges, progression, communauté (16 routes)

| Route | Auth | Rôle | Propriété | Validation | Limite |
|---|---|---|---|---|---|
| `POST /api/v1/quizzes/{param}/start` | JWT | tout compte | compte (lu) | aucune | [object Object] (route) |
| `POST /api/v1/quizzes/{param}/attempts` | JWT | tout compte | compte (lu) | zod (2 champs) | [object Object] (route) |
| `GET /api/v1/quiz-attempts` | JWT | tout compte | compte (lu) | — | global |
| `GET /api/v1/badges` | JWT | tout compte | compte (détecté) | — | global |
| `GET /api/v1/certificates` | JWT | tout compte | compte (lu) | — | global |
| `GET /api/v1/certificates/{param}/pdf` | JWT | tout compte | compte (lu) | — | global |
| `POST /api/v1/story-requests` | non | — | public | zod (4 champs) | 10/h (préfixe) |
| `GET /api/v1/events` | non | — | public | — | global |
| `GET /api/v1/events/{param}/leaderboard` | non | — | public | — | global |
| `POST /api/v1/events/{param}/entries` | JWT | READER | compte (détecté) | zod (non introspectable) | global |
| `POST /api/v1/teams` | JWT | READER | compte (détecté) | zod (2 champs) | global |
| `POST /api/v1/teams/join` | JWT | READER | compte (détecté) | zod (2 champs) | global |
| `GET /api/v1/teams/me` | JWT | tout compte | compte (lu) | — | global |
| `POST /api/v1/reminders` | JWT | READER | compte (lu) | zod (3 champs) | global |
| `GET /api/v1/reading-progress` | JWT | tout compte | compte (lu) | — | global |
| `PUT /api/v1/reading-progress/{param}` | JWT | tout compte | compte (lu) | zod (2 champs) | global |

### Médias (2 routes)

| Route | Auth | Rôle | Propriété | Validation | Limite |
|---|---|---|---|---|---|
| `GET /api/v1/media-assets/{param}/url` | optionnelle | tout compte | public (opt.) | — | global |
| `GET /api/v1/media-assets/{param}/file` | optionnelle | tout compte | public (opt.) | — | global |

### Administration — contenu (58 routes)

| Route | Auth | Rôle | Propriété | Validation | Limite |
|---|---|---|---|---|---|
| `GET /api/v1/admin/content/requests` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | — | global |
| `PATCH /api/v1/admin/content/requests/{param}` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | zod (2 champs) | global |
| `POST /api/v1/admin/content/requests/{param}/convert` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | aucune | global |
| `GET /api/v1/admin/content/collections` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | — | global |
| `POST /api/v1/admin/content/collections` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | zod (14 champs) | global |
| `PATCH /api/v1/admin/content/collections/{param}` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | zod (14 champs) | global |
| `DELETE /api/v1/admin/content/collections/{param}` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | — | global |
| `GET /api/v1/admin/content/stories` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | — | global |
| `GET /api/v1/admin/content/review-queue` | JWT | ADMIN, REVIEWER | rôle | — | global |
| `POST /api/v1/admin/content/stories` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | zod (23 champs) | global |
| `PATCH /api/v1/admin/content/stories/{param}` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | zod (23 champs) | global |
| `DELETE /api/v1/admin/content/stories/{param}` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | — | global |
| `PUT /api/v1/admin/content/stories/{param}/reviewer` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | aucune | global |
| `POST /api/v1/admin/content/stories/{param}/submit-review` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | aucune | global |
| `POST /api/v1/admin/content/stories/{param}/review` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (2 champs) | global |
| `POST /api/v1/admin/content/stories/{param}/publish` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `POST /api/v1/admin/content/stories/{param}/unpublish` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `POST /api/v1/admin/content/stories/{param}/archive` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `POST /api/v1/admin/content/stories/{param}/parts` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | zod (15 champs) | global |
| `PATCH /api/v1/admin/content/parts/{param}` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | zod (15 champs) | global |
| `POST /api/v1/admin/content/parts/{param}/move` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | aucune | global |
| `POST /api/v1/admin/content/parts/{param}/duplicate` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | aucune | global |
| `GET /api/v1/admin/content/parts/{param}/impact` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | — | global |
| `DELETE /api/v1/admin/content/parts/{param}` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | — | global |
| `POST /api/v1/admin/content/stories/{param}/videos` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | zod (15 champs) | global |
| `PATCH /api/v1/admin/content/videos/{param}` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | zod (15 champs) | global |
| `GET /api/v1/admin/content/videos` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | — | global |
| `POST /api/v1/admin/content/videos/{param}/submit-review` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | aucune | global |
| `POST /api/v1/admin/content/videos/{param}/review` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (2 champs) | global |
| `GET /api/v1/admin/content/quizzes` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | — | global |
| `POST /api/v1/admin/content/quizzes/{param}/questions` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | zod (13 champs) | global |
| `GET /api/v1/admin/content/quizzes/{param}` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | — | global |
| `GET /api/v1/admin/content/quizzes/{param}/stats` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | — | global |
| `POST /api/v1/admin/content/quizzes` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | zod (15 champs) | global |
| `POST /api/v1/admin/content/stories/{param}/quizzes` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | zod (13 champs) | global |
| `PATCH /api/v1/admin/content/quizzes/{param}` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | zod (15 champs) | global |
| `POST /api/v1/admin/content/quizzes/{param}/submit-review` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | aucune | global |
| `POST /api/v1/admin/content/quizzes/{param}/review` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (2 champs) | global |
| `POST /api/v1/admin/content/quizzes/{param}/unpublish` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `POST /api/v1/admin/content/quizzes/{param}/duplicate` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | aucune | global |
| `DELETE /api/v1/admin/content/quizzes/{param}` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | — | global |
| `GET /api/v1/admin/content/books` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | — | global |
| `POST /api/v1/admin/content/books` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | zod (24 champs) | global |
| `PATCH /api/v1/admin/content/books/{param}` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | zod (24 champs) | global |
| `DELETE /api/v1/admin/content/books/{param}` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | — | global |
| `POST /api/v1/admin/content/books/{param}/publish` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `POST /api/v1/admin/content/books/{param}/unpublish` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `POST /api/v1/admin/content/books/{param}/archive` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `POST /api/v1/admin/content/images` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | aucune | [object Object] (route) |
| `POST /api/v1/admin/content/media` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | zod (10 champs) | global |
| `POST /api/v1/admin/content/media/upload-url` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | zod (9 champs) | [object Object] (route) |
| `POST /api/v1/admin/content/media/{param}/upload` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | aucune | global |
| `POST /api/v1/admin/content/media/{param}/complete` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | aucune | global |
| `GET /api/v1/admin/content/media` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | — | global |
| `DELETE /api/v1/admin/content/media/{param}` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | — | global |
| `GET /api/v1/admin/content/style-guides` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | — | global |
| `PATCH /api/v1/admin/content/style-guides/{param}` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | zod (4 champs) | global |
| `POST /api/v1/admin/content/style-guides` | JWT | ADMIN, SUPER_ADMIN, EDITOR | rôle | zod (4 champs) | global |

### Administration — argent (27 routes)

| Route | Auth | Rôle | Propriété | Validation | Limite |
|---|---|---|---|---|---|
| `GET /api/v1/admin/plans` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `GET /api/v1/admin/money/promo-codes` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `POST /api/v1/admin/money/promo-codes` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (14 champs) | global |
| `PATCH /api/v1/admin/money/promo-codes/{param}` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (14 champs) | global |
| `DELETE /api/v1/admin/money/promo-codes/{param}` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `GET /api/v1/admin/money/promo-codes/{param}/redemptions` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `GET /api/v1/admin/money/recurring-donations` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `POST /api/v1/admin/plans` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (9 champs) | global |
| `PATCH /api/v1/admin/plans/{param}` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (9 champs) | global |
| `GET /api/v1/admin/money/donation-campaigns` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `POST /api/v1/admin/money/donation-campaigns` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (25 champs) | global |
| `PATCH /api/v1/admin/money/donation-campaigns/{param}` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (25 champs) | global |
| `POST /api/v1/admin/money/donation-campaigns/{param}/recompute` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `POST /api/v1/admin/money/donation-campaigns/{param}/duplicate` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `GET /api/v1/admin/money/donation-campaigns/{param}/full` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `POST /api/v1/admin/money/donation-campaigns/{param}/tiers` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (5 champs) | global |
| `PATCH /api/v1/admin/money/donation-campaigns/{param}/tiers/{param}` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (5 champs) | global |
| `DELETE /api/v1/admin/money/donation-campaigns/{param}/tiers/{param}` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `POST /api/v1/admin/money/donation-campaigns/{param}/items` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (5 champs) | global |
| `PATCH /api/v1/admin/money/donation-campaigns/{param}/items/{param}` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (5 champs) | global |
| `POST /api/v1/admin/money/donation-campaigns/{param}/places` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (12 champs) | global |
| `PATCH /api/v1/admin/money/donation-campaigns/{param}/places/{param}` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (12 champs) | global |
| `POST /api/v1/admin/money/donation-campaigns/{param}/updates` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (3 champs) | global |
| `GET /api/v1/admin/money/donations` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `POST /api/v1/admin/money/donations/manual` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (8 champs) | global |
| `POST /api/v1/admin/money/donations/{param}/refund` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `GET /api/v1/admin/money/donations/export.csv` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |

### Administration — boutique (23 routes)

| Route | Auth | Rôle | Propriété | Validation | Limite |
|---|---|---|---|---|---|
| `GET /api/v1/admin/store-orders` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `GET /api/v1/admin/store-orders/{param}` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `POST /api/v1/admin/store-orders/{param}/sync` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `POST /api/v1/admin/store-orders/{param}/refund` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `POST /api/v1/admin/store-orders/{param}/refund/approval` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (2 champs) | global |
| `POST /api/v1/admin/store-orders/{param}/resend-confirmation` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `POST /api/v1/admin/store-orders/{param}/entitlements/grant` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `PATCH /api/v1/admin/store-orders/{param}/fulfillment` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (2 champs) | global |
| `GET /api/v1/admin/returns/settings` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `PUT /api/v1/admin/returns/settings` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (18 champs) | global |
| `GET /api/v1/admin/returns/dashboard` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `GET /api/v1/admin/returns/export.csv` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `GET /api/v1/admin/returns` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `GET /api/v1/admin/returns/{param}` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `PATCH /api/v1/admin/returns/{param}/notes` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (1 champs) | global |
| `POST /api/v1/admin/returns/{param}/approve` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `POST /api/v1/admin/returns/{param}/reject` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (1 champs) | global |
| `POST /api/v1/admin/returns/{param}/received` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (1 champs) | global |
| `POST /api/v1/admin/returns/{param}/inspect` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (4 champs) | global |
| `POST /api/v1/admin/returns/{param}/refund` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `POST /api/v1/admin/returns/{param}/close` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (1 champs) | global |
| `POST /api/v1/admin/returns/{param}/override` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (4 champs) | global |
| `PATCH /api/v1/admin/orders/{param}/delivery-date` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (2 champs) | global |

### Administration — utilisateurs et sécurité (21 routes)

| Route | Auth | Rôle | Propriété | Validation | Limite |
|---|---|---|---|---|---|
| `POST /api/v1/admin/auth/invitations` | JWT | SUPER_ADMIN | rôle | zod (5 champs) | global |
| `POST /api/v1/admin/auth/register/request-code` | non | — | public | zod (2 champs) | global |
| `GET /api/v1/admin/auth/admins/pending` | JWT | SUPER_ADMIN | rôle | — | global |
| `POST /api/v1/admin/auth/register/verify-code` | non | — | public | zod (2 champs) | global |
| `POST /api/v1/admin/auth/register` | non | — | public | zod (6 champs) | global |
| `POST /api/v1/admin/auth/login` | non | — | public | zod (2 champs) | global |
| `POST /api/v1/admin/auth/verify-code` | non | — | public | zod (2 champs) | global |
| `PATCH /api/v1/admin/auth/admins/{param}/approval` | JWT | SUPER_ADMIN | rôle | zod (1 champs) | global |
| `GET /api/v1/admin/users` | JWT | SUPER_ADMIN | rôle | — | global |
| `PATCH /api/v1/admin/users/{param}/role` | JWT | SUPER_ADMIN | rôle | zod (1 champs) | global |
| `POST /api/v1/admin/users/{param}/reset-password` | JWT | SUPER_ADMIN | rôle | aucune | global |
| `POST /api/v1/admin/auth/reset-password` | non | — | public | zod (3 champs) | global |
| `GET /api/v1/admin/security-events` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `GET /api/v1/admin/security-events/summary` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `GET /api/v1/admin/system/email-templates` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `POST /api/v1/admin/system/email-templates` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (3 champs) | global |
| `PATCH /api/v1/admin/system/email-templates/{param}` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (3 champs) | global |
| `POST /api/v1/admin/system/email-templates/{param}/test` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `GET /api/v1/admin/system/policy` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `PUT /api/v1/admin/system/policy/{param}` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (1 champs) | global |
| `POST /api/v1/admin/system/reminders/process` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |

### Administration — divers (44 routes)

| Route | Auth | Rôle | Propriété | Validation | Limite |
|---|---|---|---|---|---|
| `POST /api/v1/admin/superadmin/change-password` | JWT | SUPER_ADMIN | rôle | zod (2 champs) | global |
| `POST /api/v1/admin/entitlements/{param}/reset-downloads` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `POST /api/v1/admin/entitlements/{param}/revoke` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `GET /api/v1/admin/payments/health` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `PATCH /api/v1/admin/subscriptions/{param}` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (5 champs) | global |
| `POST /api/v1/admin/subscriptions/{param}/cancel` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `POST /api/v1/admin/subscriptions/{param}/resume` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `GET /api/v1/admin/mystery-boxes` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `POST /api/v1/admin/mystery-boxes` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (27 champs) | global |
| `GET /api/v1/admin/mystery-boxes/{param}` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `PATCH /api/v1/admin/mystery-boxes/{param}` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (28 champs) | global |
| `DELETE /api/v1/admin/mystery-boxes/{param}` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `POST /api/v1/admin/mystery-boxes/{param}/duplicate` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `POST /api/v1/admin/mystery-boxes/{param}/activate` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `POST /api/v1/admin/mystery-boxes/{param}/schedule` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `POST /api/v1/admin/mystery-boxes/{param}/deactivate` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `POST /api/v1/admin/mystery-boxes/{param}/archive` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `GET /api/v1/admin/mystery-boxes/{param}/stats` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `GET /api/v1/admin/mystery-boxes/{param}/purchases` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `PATCH /api/v1/admin/mystery-boxes/purchases/{param}/shipping` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (3 champs) | global |
| `GET /api/v1/admin/mystery-boxes/{param}/export.csv` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `PATCH /api/v1/admin/readers/{param}/returns-flag` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (2 champs) | global |
| `GET /api/v1/admin/community/badges` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `POST /api/v1/admin/community/badges` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `PATCH /api/v1/admin/community/badges/{param}` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `POST /api/v1/admin/community/badges/{param}/duplicate` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `DELETE /api/v1/admin/community/badges/{param}` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `POST /api/v1/admin/community/badges/{param}/award` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `DELETE /api/v1/admin/community/badges/{param}/award/{param}` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `PUT /api/v1/admin/community/badges/settings` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `GET /api/v1/admin/community/certificates` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `GET /api/v1/admin/community/certificates/sample.pdf` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `PUT /api/v1/admin/community/certificates` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `POST /api/v1/admin/community/badges/recompute` | JWT | ADMIN, SUPER_ADMIN | rôle | aucune | global |
| `GET /api/v1/admin/community/events` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `POST /api/v1/admin/community/events` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (8 champs) | global |
| `PATCH /api/v1/admin/community/events/{param}` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (8 champs) | global |
| `GET /api/v1/admin/community/events/{param}/entries` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `GET /api/v1/admin/community/teams` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `GET /api/v1/admin/community/reviews` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `POST /api/v1/admin/community/reviews/{param}/moderate` | JWT | ADMIN, SUPER_ADMIN | rôle | zod (2 champs) | global |
| `GET /api/v1/admin/community/badges/{param}/awards` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `GET /api/v1/admin/community/reports` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `GET /api/v1/admin/subscriptions` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |
| `GET /api/v1/health/backup` | JWT | ADMIN, SUPER_ADMIN | rôle | — | global |

## 4. Constats détaillés

### 4.1 Élevés

#### E1 — API3 : `GET /me/returns/:id` expose les notes internes et les données staff

`backend/routes/returns.js:175-184` renvoie **le modèle Sequelize brut** (`res.json(request)`), et
`utils/returns/service.js` (`getReturnRequest`) inclut en plus l'utilisateur et les événements :

- `internalNotes` (`models/returns.js:107`) — notes internes de modération ;
- `inspectionNotes`, `inspectionResult` — conclusion d'inspection avant annonce au client ;
- `createdByAdminId` — identifiant du membre du staff ayant créé le retour ;
- `user.returnsBlocked` / `user.returnsBlockedReason` — motif interne de blocage des retours ;
- `events[]` — journal complet (acteurs, identifiants staff, notes `note`), y compris les événements
  internes qui ne sont pas destinés au lecteur ;
- `GET /me/returns` (`returns.js:166-173`) renvoie de la même façon toutes les colonnes des retours.

**Impact** : un lecteur apprend qu'il est « signalé », lit les notes d'inspection internes et les
identifiants du staff. C'est une violation de la propriété au niveau des champs (API3), pas une BOLA :
le `userId` est bien filtré.

**Correction** : ajouter un `serializeReturn(request, { admin })` en liste blanche
(id, statut, motif, quantités, montants remboursés, suivi, photos, échéances, événements `public`)
et n'exposer `internalNotes`, `inspectionNotes`, `createdByAdminId`, `returnsBlockedReason` que pour
`admin`. Effort : 0,5 j ; risque : faible (tests de contrat à ajuster).

#### E2 — API4/API8 : `trust proxy` absent ⇒ les limiteurs partagent une seule IP en production

Aucune occurrence de `app.set('trust proxy', …)` dans `backend/` (vérifié par recherche globale), alors
que `express-rate-limit` utilise son générateur de clé par défaut (`req.ip`). Derrière un reverse proxy
(Nginx, Caddy, Cloudflare), `req.ip` devient l'IP du proxy pour **tous** les clients :

- le plafond global `300 requêtes / 15 min / IP` (`index.js`) s'applique alors à l'ensemble du trafic :
  quelques utilisateurs actifs suffisent à renvoyer `429` à tout le monde ;
- le limiteur de connexion `10 / 15 min` (`/auth/login`) devient un **verrou global** : au 11ᵉ essai de
  connexion sur la plateforme, plus personne ne peut se connecter pendant 15 minutes ;
- les limiteurs `payments` (20/min), `cart` (60/min), `downloads` (30/min), `quizzes` (30/min),
  `story-requests` (10/h) perdent leur granularité par client.

À l'inverse, activer `trust proxy` sans liste de proxys de confiance rend `X-Forwarded-For` falsifiable et
donc les limiteurs contournables. **Impact** : déni de service de fait sur l'authentification et sur l'API.

**Correction** : `app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS) || 1)` uniquement derrière un
proxy connu, `app.set('trust proxy', false)` en exposition directe ; ajouter un
`keyGenerator` par utilisateur authentifié (`req.user.id`) et un magasin partagé (`rate-limit-redis`)
si plusieurs instances. Effort : 0,5 j ; risque : moyen (à valider par environnement).

#### E3 — API2 : aucun verrouillage par compte pour les lecteurs

`routes/roleAuthentication.js` applique un verrouillage (5 échecs / 15 min) **aux seuls comptes admin**
(`adminLoginFailedAttempts`). Côté lecteur, la seule protection est le limiteur d'IP `10 / 15 min`
(`index.js`, `/api/v1/auth/login`). Un attaquant distribué (botnet, proxies résidentiels) teste un mot de
passe courant sur des milliers de comptes sans jamais déclencher de blocage, et un mot de passe faible
peut être martelé pendant des jours.

**Correction** : compteur d'échecs par compte (colonne `failedLoginCount` + `lockedUntil`, ou Redis
`login:fail:<userId>`), backoff exponentiel, réponse identique quelle que soit l'existence du compte,
journalisation dans `security_events` (le journal existe déjà) et alerte au-delà d'un seuil. Effort : 1 j ;
risque : faible.

### 4.2 Moyens

#### M1 — API3 : champs éditoriaux sensibles modifiables par un `EDITOR`

`PATCH /admin/content/stories/:id` (`routes/storyPlatform.js:2921`) utilise
`schemas.storySchema.partial()` ; ce schéma contient `isFree` et `publishAt`
(`middleware/storyValidation.js:110-111`) et `isStoryOfTheWeek` (`:114`). Un `EDITOR` peut donc fixer le
**caractère gratuit/payant** d'une histoire, sa **date de publication** et sa mise en avant, alors que la
publication est une action `ADMIN` (route dédiée). Le champ `status` n'est pas dans le schéma et zod
supprime les clés inconnues, donc pas d'escalade vers la publication directe : l'écart reste au niveau des
propriétés.

**Correction** : scinder les schémas (`storyContentSchema` pour `EDITOR`, `storyCommercialSchema`
`isFree`/`publishAt`/`isStoryOfTheWeek` réservé à `ADMIN`) et fusionner selon `req.user.role`.
Effort : 0,5 j ; risque : faible.

#### M2 — API4 : listes non paginées et requêtes coûteuses

- `GET /admin/content/stories` (`storyPlatform.js:2874`) renvoie **toutes** les histoires avec toutes
  leurs parties et tous leurs blocs (`separate: true`), sans `limit` ni `offset`.
- `GET /admin/community/badges/recompute` traite jusqu'à 500 utilisateurs et évalue tous les badges à
  chaque appel, sans limiteur dédié.
- `GET /teams/me` exécute une requête `ReadingProgress.findAll` **par membre** (N+1).
- `GET /me/mystery-boxes` est plafonné à 30 mais `GET /badges`, `GET /certificates` et `GET /collections`
  ne sont pas paginés (volumes faibles aujourd'hui, non bornés par construction).
- `GET /admin/money/donation-campaigns` exécute `paidDonations()` **par campagne** de la page (N+1).

**Correction** : pagination obligatoire avec plafond (`limit ≤ 100`, `page`), `include` paresseux pour les
blocs, agrégation SQL pour les totaux de campagne, et `express-rate-limit` sur `recompute`/exports.
Effort : 1 j ; risque : faible.

#### M3 — API4 : limiteurs en mémoire, aucun quota par utilisateur

`express-rate-limit` utilise son magasin mémoire par défaut : les compteurs repartent à zéro à chaque
redémarrage et ne sont **pas partagés entre instances**. Aucun quota par utilisateur authentifié n'existe
(le plafond est toujours par IP), et les exports (`GET /admin/returns/export.csv`, plafonné à 5 000 lignes
mais généré en mémoire à chaque appel) ne sont protégés que par le plafond global.

**Correction** : magasin Redis partagé, `keyGenerator` utilisateur pour les routes authentifiées, limiteur
dédié sur les exports (ex. 5/h/admin). Effort : 1 j ; risque : faible.

#### M4 — API6 : `POST /mystery-box/:slug/notify` accepte une adresse arbitraire

`routes/mysteryBox.js` (≈ l. 300-350) : route publique, e-mail **fourni par le client**, sans
confirmation (pas de double opt-in), sans limiteur dédié (seul le plafond global de 300/15 min) et sans
CAPTCHA. N'importe qui peut inscrire l'adresse d'un tiers, déclencher des envois vers cette adresse et
polluer la liste d'attente. `POST /mystery-box/:slug/track` est public et incrémente des compteurs
(empoisonnement d'analytics) ; depuis le 16 décembre 2026 il est limité à **30 requêtes/min/IP**
(**429 `RATE_LIMITED`**, sans incrément du compteur), mais il n'est pas encore dédupliqué par session.

**Correction** : e-mail de confirmation avec jeton avant inscription définitive, limiteur 5/h/IP + 3/h par
adresse, CAPTCHA ou preuve de travail, et compteurs `track` dédupliqués par session signée. Effort : 1 j ;
risque : faible.

#### M5 — API6 : `POST /story-requests` public, contenu libre et e-mail non vérifié

`routes/storyPlatform.js:1909` : route **sans authentification** (malgré l'usage de `req.user`, toujours
`undefined`), validée par zod, limitée à 10/h/IP. Le `contactEmail` est arbitraire et jamais vérifié : un
robot peut créer des demandes en masse (stockage, charge de modération) et inscrire l'adresse d'un tiers.

**Correction** : exiger une session (`optionalAuthenticate` puis `authenticate` sur les demandes
anonymes ?), double opt-in sur `contactEmail`, CAPTCHA, purge automatique des demandes non confirmées.
Effort : 1 j ; risque : faible.

#### M6 — API2/API6 : envoi de codes sans CAPTCHA et sans plafond par destinataire

`POST /auth/request-code` (5/15 min par IP) et `POST /auth/login` (10/15 min par IP) sont bien protégés
côté IP, et le renvoi est limité à 60 s par challenge. En revanche, rien ne plafonne le nombre de codes
envoyés **à une même adresse** sur la journée, ni ne distingue un robot d'un humain : depuis plusieurs IP,
on peut bombarder la boîte d'une victime (« e-mail bombing ») et consommer le crédit SMTP.

**Correction** : plafond par adresse destinataire (ex. 5 codes/heure, 20/jour) dans le même compteur que
le renvoi, CAPTCHA après 3 demandes, et alerte sur les pics d'envoi. Effort : 0,5 j ; risque : faible.

#### M7 — API8 : documentation et alias d'API exposés

- `GET /api/v1/docs` (Swagger UI) et `GET /api/v1/openapi.json` sont **publics** : l'inventaire complet,
  y compris les routes `/admin/*`, est énumérable sans authentification.
- L'alias legacy `app.use('/api/admin', …)` réécrit vers `/api/v1/admin` : un appel via
  `/api/admin/payments/...` n'est **jamais** couvert par les limiteurs montés sur `/api/v1/<préfixe>`
  (`payments` 20/min, `cart` 60/min, `downloads` 30/min…). Il double aussi la surface d'inventaire et de
  journalisation.

**Correction** : conditionner Swagger à `NODE_ENV !== 'production'` ou à une session `ADMIN`, monter les
limiteurs sur le chemin réécrit (ou supprimer l'alias après migration des clients), et journaliser l'usage
de l'alias pour mesurer son trafic résiduel. Effort : 0,5 j ; risque : faible.

#### M8 — API10 : SMTP sans délais d'attente

`backend/utils/email.js:38-45` crée le transporteur Nodemailer **sans** `connectionTimeout`,
`greetingTimeout` ni `socketTimeout`. Un serveur SMTP lent ou bloqué retient la requête HTTP (envoi de
code, réinitialisation, e-mails de commande en file) jusqu'au délai TCP du système, et les workers
s'accumulent. Les appels Stripe (`timeout: 10000`, `maxNetworkRetries: 2`) et PayPal
(`AbortSignal.timeout(10000)`, cache de jeton, vérification de signature de webhook) sont, eux, corrects.

**Correction** : `connectionTimeout: 10000`, `greetingTimeout: 10000`, `socketTimeout: 20000`, un seul
réessai, et bascule en file (le mécanisme de file existe déjà) plutôt qu'un envoi synchrone dans la
requête. Effort : 0,5 j ; risque : faible.

### 4.3 Faibles / informationnels

| # | Risque | Constat | Correction |
|---|---|---|---|
| F1 | API9 | 8 routes enregistrées deux fois : `/admin/community/badges` (GET, POST, PATCH), `/donation-campaigns` (GET), `/admin/money/donation-campaigns` (GET, POST, PATCH) et `/admin/money/donations` (GET). Les copies de `storyPlatform.js` sont **inatteignables** (le routeur monté en premier répond) et divergent de l'implémentation effective — par exemple la copie morte de `POST /admin/community/badges` n'a pas de validation zod. | Supprimer les handlers morts. |
| F2 | API9 | `openapi.json` documente 122 opérations sur 278 (44 %) ; aucune politique de dépréciation (`Deprecation`/`Sunset`), un seul préfixe `v1`. | Générer la spec depuis les routeurs ou documenter l'écart, ajouter un en-tête `Deprecation` sur l'alias. |
| F3 | API3 | `GET /admin/users` exclut `passwordHash`, `tokenVersion`, `stripeCustomerId`, `stripeSubscriptionId` (correct) mais renvoie toutes les autres colonnes, dont adresses de livraison et préférences, pour tous les comptes. | Liste blanche par usage (liste vs fiche). |
| F4 | API5 | `PATCH /account/email-preferences`, `POST /books/:slug/download-token`, `POST /quizzes/:id/start` n'ont pas d'`allowRoles` : tout rôle authentifié (y compris `EDITOR`/`ADMIN`) peut les appeler. Sans impact (actions du titulaire), mais la matrice de rôles n'est pas explicite. | Ajouter `allowRoles('READER')` ou documenter l'intention. |
| F5 | API6 | `POST /teams/join` n'a pas de limiteur dédié : le code d'invitation (12 caractères base64url, 72 bits) n'est pas brute-forçable, mais les tentatives ne sont pas journalisées. | Limiteur 10/h/utilisateur + événement de sécurité sur échec répété. |
| F6 | API6 | `POST /reminders` accepte un `metadata` libre (chaînes ≤ 500) et un `code` unique : un lecteur peut programmer un volume illimité de rappels vers sa propre adresse, consommant le crédit SMTP. | Plafonner à N rappels actifs par utilisateur. |
| F7 | API8 | Aucune gestion explicite des méthodes non autorisées : Express répond `404` au lieu de `405` avec `Allow`, et `OPTIONS` est laissé à `cors()`. Pas de faille, mais l'inventaire des méthodes n'est pas annoncé. | Ajouter un handler `405` optionnel. |
| F8 | API10 | Les réponses PayPal sont consommées avec des valeurs par défaut (`body?.…`) et les erreurs sont converties en `502` sans exposer le détail — correct. Les URL sortantes proviennent uniquement de l'environnement (`PAYPAL_API_BASE`), donc une erreur de configuration peut rediriger le trafic, mais aucun utilisateur ne contrôle l'URL. | Valider `PAYPAL_API_BASE` (https, hôte attendu) au démarrage. |
| F9 | API7 | Aucun `fetch` serveur d'une URL fournie par l'utilisateur n'a été trouvé : `imageUrl`/`cover` sont validés en `https://` puis **rendus côté navigateur**, jamais récupérés par le serveur. Risque résiduel : pixel de suivi/hotlink dans le contenu éditorial. | Informationnel ; option : proxy d'images avec liste d'hôtes. |

### 4.4 Points conformes (à préserver)

- **API1 (BOLA)** : panier, bibliothèque, retours (`userId`), commandes (`loadOrderForUser`), sessions de
  paiement, dons et abonnements (`userId`), achats mystery box, tentatives de quiz
  (`userId + quizId`), certificats (`userId`), médias (`canAccessMedia`), progression de lecture
  (`req.user.id`), équipes (`/teams/me`), téléchargements (jeton opaque + quota + visibilité du livre).
  Les deux routes signalées par l'heuristique (`GET /media-assets/:id/url`, `/file`) sont bien contrôlées.
- **API5 (BFLA)** : 100 % des routes `/admin/*` portent `allowRoles`, `SUPER_ADMIN ⊆ ADMIN` est géré, les
  approbations de comptes admin sont réservées à `SUPER_ADMIN`, et le contrôle d'accès est refait **à
  chaque requête** (relecture de l'utilisateur : statut, rôle, `tokenVersion`, `mustChangePassword`).
- **API2 (codes)** : codes hachés en HMAC avec un secret distinct de celui du JWT, 6/8 chiffres, 5/3
  tentatives, expiration 10 min, renvoi 60 s, réponses anti-énumération sur la réinitialisation, jetons de
  challenge liés et valables 15 min.
- **API3 (sortie)** : `publicUser` exclut `passwordHash`/`tokenVersion` ; `/auth/me` masque les identifiants
  Stripe ; `serializeOrder` ne renvoie les identifiants Stripe et les événements qu'en mode admin.
- **API8** : `helmet`, `x-powered-by` désactivé, CORS par liste d'origines, corps JSON/urlencoded limités à
  2 Mo, erreurs `500` génériques (pile journalisée côté serveur uniquement), en-têtes `Cache-Control:
  private, no-store` sur les réponses personnelles.
- **API10 (Stripe/PayPal)** : signature de webhook vérifiée (Stripe HMAC sur corps brut, PayPal
  `verifyWebhook`), montants recalculés côté serveur, `maxNetworkRetries: 2`, délais de 10 s.

## 5. Plan de correction proposé

| Lot | Contenu | Constats | Effort | Risque |
|---|---|---|---|---|
| 1 | Sérialisation des retours (liste blanche lecteur/admin) | E1 | 0,5 j | Faible |
| 2 | `trust proxy` + magasin de limiteurs + clé par utilisateur | E2, M3 | 1 j | Moyen |
| 3 | Verrouillage par compte + journalisation des échecs | E3, M6 | 1 j | Faible |
| 4 | Scission des schémas de contenu (commercial vs éditorial) | M1 | 0,5 j | Faible |
| 5 | Pagination et agrégations (contenu admin, campagnes, équipes) | M2 | 1 j | Faible |
| 6 | Double opt-in + CAPTCHA sur `notify`, `story-requests`, codes | M4, M5, M6 | 1,5 j | Faible |
| 7 | Docs Swagger protégées, alias `/api/admin` limité ou retiré, doublons supprimés | M7, F1 | 0,5 j | Faible |
| 8 | Délais SMTP + file d'envoi | M8 | 0,5 j | Faible |
| 9 | Durcissement mineur (listes blanches admin, 405, limiteurs dédiés) | F3–F7 | 1 j | Faible |

**Ordre recommandé** : lots 1 et 2 d'abord (une fuite de données et un risque de déni de service), puis 3,
puis le reste par lots livrables indépendamment.

## 6. Limites de l'audit

- Analyse **statique** : aucun test d'intrusion, aucune requête forgée contre un environnement déployé.
- Les tests de possession (`BOLA`) n'ont pas été rejoués pour chaque route ; la colonne « propriété » du
  tableau distingue explicitement ce qui a été lu de ce qui est déduit de l'inventaire.
- La configuration de déploiement (reverse proxy, TLS, pare-feu, secrets d'environnement) n'est pas dans
  le dépôt : les constats E2, M7 et F8 en dépendent et doivent être confirmés sur l'environnement réel.
- Les dépendances npm n'ont pas été auditées (`npm audit`) dans le cadre de ce document.
