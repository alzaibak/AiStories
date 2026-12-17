# Audit complet — « AI stories » (`islamic-stories-web`)

**Date** : 5 décembre 2026 · **Branche** : `main` · **Nature** : audit statique + exécution des vérifications non destructives.
**Aucun fichier applicatif n'a été modifié.** Seul ce document a été créé. L'arbre de travail contenait **une centaine d'entrées non commitées** (50 fichiers modifiés, 50 non suivis au moment du relevé) ; le dépôt a d'ailleurs été commité pendant l'audit (`HEAD` = `5a19941`, « Remove family profiles design and plan »). C'est l'état du 5 décembre 2026 qui est décrit ici ; les comptages exacts de fichiers peuvent varier de ±1.

---

## Résumé (10 lignes)

1. Projet **mature et bien tenu** : monorepo léger (React/Vite + Express/Sequelize/MySQL), 283 routes API, 81 modèles, 59 migrations, 69 fichiers de tests backend et 15 côté front.
2. Les vérifications passent : `tsc --noEmit` **0 erreur**, `npm run lint` **0 erreur** (40 avertissements), `vite build` **OK** (4 min 27 s, 673 kB) et `build:admin` **OK** (2 min 45 s, 857 kB).
3. En revanche `npm test` (front) est **rouge** : 8 tests sur 53 échouent, tous par dépassement du délai de 5 s, et la suite met 344 s.
4. **Risque critique n° 1** : `npm test --prefix backend` applique `sequelize.sync()` **et toutes les migrations** sur la base désignée par `MYSQL_DATABASE` — aucune base de test séparée. Lancé avec le `.env` de production, il migre la production.
5. **Risque critique n° 2** : `npm audit` (racine) remonte **13 vulnérabilités** (3 critiques, 1 haute, 9 modérées), dont `react-router` (haute, en production) et `tinypool`/`cross-spawn` (critiques, outillage). Le backend est **propre (0 vulnérabilité)**.
6. **8 routes API sont définies deux fois** ; les handlers de `storyPlatform.js` sont **masqués** par `badges.js`/`donationPlans.js` et ne s'exécutent jamais — avec des comportements divergents.
7. Le domaine **legacy « appels d'offres »** (12 modèles : `Organization`, `Tender`, `Offer`…) est toujours **synchronisé au démarrage** alors que la migration 003 devait le supprimer.
8. Monolithes : `storyPlatform.js` **4 449 l. / 122 routes**, `payments.js` **3 564 l. / 38 routes**, `StoryPlatform.tsx` **4 890 l. / 25 écrans**, `localization.ts` **2 161 l.**
9. Conventionnellement : pas un seul `TODO`/`FIXME` dans le code (bon point), mais les erreurs API sont écrites tantôt en français tantôt en anglais (67 « not found » vs 101 « introuvable ») et les réponses JSON n'ont pas de format unique.
10. Aucun bloquant fonctionnel nouveau, mais **le durcissement récent n'est pas versionné** (`.npmrc`, CI d'audit, `public/_headers`, migration 059) : un clone frais perd ces protections. `docs/api-securite.md` et `docs/recette.md` couvrent déjà sécurité/QA ; cet audit complète structure, dette et configuration.

---

## 1. Cartographie

### 1.1 Arborescence et rôle des dossiers

```
AI stories/
├── index.html               entrée du site public (Vite)
├── index.admin.html         entrée du portail d'administration (2e build Vite)
├── vite.config.ts           build/dev public — port 8080, proxy /api et /uploads → :5000
├── vite.admin.config.ts     build/dev admin — port 8081, outDir dist-admin, liste blanche de sortie
├── vitest.config.ts         tests unitaires front (jsdom)
├── eslint.config.js         ESLint 9 flat config (TS + react-hooks + react-refresh)
├── tsconfig*.json           TS non strict (cf. M3)
├── .npmrc                   ignore-scripts=true + min-release-age=7 (chaîne d'approvisionnement)
├── public/                  actifs statiques : marque, polices, robots, sitemap, _headers(.admin)
├── src/                     application React (site public + admin, 2 entrées)
│   ├── App.tsx              routeur du site public (37 entrées de route)
│   ├── AdminApp.tsx         routeur admin (51 entrées de route)
│   ├── pages/stories/       écrans : StoryPlatform.tsx (public), Admin*.tsx (back-office)
│   ├── components/          UI réutilisable (ui/, badges/, content/, mystery-box/)
│   ├── contexts/            StoryAuthContext (JWT + rôle), SiteThemeContext (thème/RTL)
│   ├── hooks/               useMysteryBox, useSubscriptionCheckout
│   ├── lib/                 api.ts (client HTTP), localization.ts, slug, plural, erreurs
│   ├── test/                15 fichiers Vitest
│   └── styles/              CSS global, polices, design system
├── backend/                 API Express + Sequelize (84 fichiers source, hors tests/migrations)
│   ├── index.js             bootstrap : sécurité HTTP, CORS, limiteurs, montage des routeurs, 4 planificateurs
│   ├── config/              environment.js (garde-fou .env), database.js (pool MySQL)
│   ├── models/              81 modèles Sequelize en 7 fichiers
│   ├── routes/              11 routeurs — 283 enregistrements de route
│   ├── middleware/          authorization.js, validation.js (Zod), validation métier
│   ├── utils/               domaine : paiements, stockage, e-mails, badges, retours, PDF…
│   ├── migrations/          59 migrations versionnées (001 → 059)
│   ├── scripts/             seed, superadmin, sauvegarde/restauration, sweep des uploads
│   ├── tests/               69 fichiers `node --test` + suite d'attaque + support
│   └── .env.example         référence de configuration la plus complète
├── scripts/qa/              harnais de recette Playwright (8 specs, seed, faux SMTP)
├── docs/                    15 documents (sécurité, RGPD, i18n, design system, recette, sauvegarde)
├── .github/                 Dependabot + CI « Audit des dépendances » (matrice racine/backend)
├── dist/, dist-admin/       sorties de build (gitignorées, présentes localement)
└── PROGRESS.md              journal de chantier terminé, resté à la racine (cf. F4)
```

Séparation nette des responsabilités : le **site public** et l'**admin** sont deux builds du même `src/` (deux `index.html`, deux origines, deux bases d'API), l'API est un service Express séparé. Aucun monorepo à workspaces : `npm ci` + `npm ci --prefix backend`.

### 1.2 Pages / écrans

**Site public — 25 écrans** (`src/App.tsx`, préfixés `/:locale` avec `fr|en|ar`, RTL en arabe) :

| Écran | Route | Composant |
|---|---|---|
| Accueil | `/:locale` | `LandingPage` |
| Liste des histoires | `stories` | `StoriesPage` |
| Collection | `collections/:slug` | `CollectionDetailPage` |
| Détail histoire | `stories/:slug`, `histoires/:slug` (alias) | `StoryDetailPage` |
| Lecteur d'épisode | `stories/:slug/read/:partNumber`, `histoires/...` (alias) | `ReaderPage` |
| Boutique | `books` | `BooksPage` |
| Fiche livre | `books/:slug`, `livres/:slug` (alias) | `BookDetailPage` |
| Panier | `cart` | `CartPage` |
| Mystery Box (entrée, fiche, succès) | `mystery-box`, `mystery-box/:slug`, `mystery-box/success` | `MysteryBoxEntryPage`, `MysteryBoxPage`, `MysteryBoxSuccessPage` |
| Dons | `donations`, `donate` (alias) | `DonationsPage` |
| Campagne de dons | `donation-campaigns/:slug` | `DonationCampaignPage` |
| Événements | `events` | `EventsPage` |
| Connexion / inscription | `login`, `register` | `ReaderAuthPage` |
| Demande d'histoire | `story-request`, `story-requests` (alias) | `StoryRequestPage` |
| Compte | `account` (`workspace` redirige) | `ProfilePage` |
| Suivi de retour | `account/returns/:returnId` | `ReturnTrackingPage` |
| Abonnement / tarifs | `membership`, `pricing` | `MembershipPage`, `PricingPage` |
| Retour de paiement | `checkout/result`, `orders/:id/thank-you` | `CheckoutResultPage`, `OrderThankYouPage` |
| Pages politiques | `policy`, `policy/sources`, `policy/depiction`, `policy/returns` | `PolicyPage`, `ReturnsPolicyRoute` |
| Design system | `design` | `DesignSystemPage` |
| 404 | `*` | `NotFound` |

**Portail admin — 35 écrans** (`src/AdminApp.tsx`, préfixés `/:locale/admin`) : connexion, inscription, réinitialisation de mot de passe, tableau de bord, contenus (histoires, collections, livres, quiz + éditeur, vidéos, médiathèque, file de relecture, demandes de contenu), communauté (badges, avis, événements, équipes), boutique (livres, Mystery Box + éditeur + achats, retours + réglages + détail), commandes, paiements, dons, codes promo, abonnements, système (utilisateurs, mot de passe, modèles d'e-mail, politiques, journal de sécurité).

### 1.3 Routes API

- **283 enregistrements de route**, **242 chemins méthode+chemin distincts**, dont **35 sans middleware d'authentification** (contenu public, webhooks, santé, CSP).
- Alias historique `/api/admin/*` réécrit vers `/api/v1/admin/*` (`backend/index.js:129`) ; auth admin sous `/api/v1/auth/*` et `/api/v1/admin/auth/*`.
- Répartition par routeur :

| Routeur | Routes | Rôle principal |
|---|---|---|
| `storyPlatform.js` | 122 | contenu public, lectures, quiz, progression, médias, back-office éditorial |
| `payments.js` | 38 | Stripe, PayPal, commandes, abonnements, dons, codes promo, remboursements |
| `returns.js` | 25 | retours/remboursements (lecteur + admin) |
| `roleAuthentication.js` | 24 | inscription/connexion par code e-mail, rôles, sessions |
| `mysteryBox.js` | 22 | Mystery Box (public + admin) |
| `donationPlans.js` | 21 | campagnes, paliers, contreparties, lieux, dons manuels, export |
| `badges.js` | 16 | badges, notifications, certificats, récompenses |
| `cart.js` | 7 | panier serveur (livres + Mystery Box, par langue) |
| `library.js` | 5 | bibliothèque « mes livres », commandes, adresse de livraison |
| `security.js` | 2 | journal d'événements de sécurité |
| `cspReports.js` | 1 | réception des rapports CSP |

Garde-fous : `authenticate` (JWT), `optionalAuthenticate`, `allowRoles('ADMIN','SUPER_ADMIN', …)`, et des raccourcis `...admins`, `...readers`, `...contentEditors`, `...publishers`, `...reviewers`. Aucune route `/admin/*` n'est dépourvue de garde (seules les 6 routes publiques d'inscription/connexion admin le sont, par nature) — ce point est confirmé par `docs/api-securite.md` (API5 : « Bon »).

**L'inventaire complet (méthode, chemin, garde) est en [Annexe A](#annexe-a--inventaire-des-routes-api).**

### 1.4 Modèles de données et relations

**81 modèles Sequelize** répartis en 7 fichiers.

| Famille | Modèles | Relations structurantes |
|---|---|---|
| Comptes | `User`, `EmailAuthChallenge`, `AdminPasswordReset` | `User` 1‑N `Subscription`, `Entitlement`, `ReadingProgress`, `QuizAttempt`, `BadgeAward`, `Certificate`, `StoreOrder`, `ReturnRequest`, `Notification`, `Story` (auteur/relecteur) |
| Éditorial | `Collection`, `Story`, `StoryPart`, `StoryPartBlock`, `StoryVideo`, `MediaAsset`, `StyleGuide`, `ReviewerNote`, `SlugRedirect` | `Collection` 1‑N `Story`/`Book` ; `Story` 1‑N `StoryPart` 1‑N `StoryPartBlock` ; `Story`/`StoryPart`/`Book` 1‑N `MediaAsset` |
| Quiz & progression | `Quiz`, `Question`, `QuizOption`, `QuizAttempt`, `ReadingProgress`, `BadgeType`, `BadgeAward`, `Certificate` | `Quiz` 1‑N `Question` 1‑N `QuizOption` ; `QuizAttempt` relie `User`+`Quiz` ; `BadgeType` 1‑N `BadgeAward` 1‑N `Certificate` |
| Boutique | `Book`, `StoreCart`, `StoreCartItem`, `StoreOrder`, `StoreOrderItem`, `Entitlement`, `DownloadToken`, `DownloadLog`, `ProcessedWebhookEvent` | `StoreCart` 1‑N `StoreCartItem` → `Book`/`MysteryBox` ; `StoreOrder` 1‑N `StoreOrderItem` 1‑1 `Entitlement` ; `Entitlement` 1‑N `DownloadLog` |
| Abonnements | `Plan`, `Subscription`, `PromoCode`, `PromoCodeRedemption` | `Plan` 1‑N `Subscription` (statut + période de grâce) |
| Dons | `DonationCampaign`, `DonationTier`, `CampaignItem`, `DistributionPlace`, `CampaignUpdate`, `Donation`, `RecurringDonation`, `PaypalEvent`, `StripeEvent` | `DonationCampaign` 1‑N `Donation`/`DonationTier`/`CampaignItem`/`DistributionPlace`/`CampaignUpdate` |
| Retours | `ReturnPolicySettings`, `ReturnRequest`, `ReturnItem`, `ReturnRefund`, `ReturnEvent`, `OrderRefundApproval` | `ReturnRequest` 1‑N `ReturnItem`/`ReturnRefund`/`ReturnEvent` ; rattaché à `StoreOrder` **ou** `MysteryBoxPurchase` |
| Mystery Box | `MysteryBox`, `MysteryBoxItem`, `MysteryBoxShipping`, `MysteryBoxAppearance`, `MysteryBoxPurchase`, `MysteryBoxNotifyRequest` | `MysteryBox` 1‑N `MysteryBoxItem`/`Purchase`, 1‑1 `Shipping`/`Appearance` ; `Purchase` 1‑N `Entitlement`/`ReturnRequest` |
| Communauté | `StoryReview`, `StoryRequest`, `CommunityEvent`, `EventEntry`, `Team`, `TeamMember`, `Notification`, `BadgeSettings` | `CommunityEvent` 1‑N `EventEntry` ; `Team` 1‑N `TeamMember` |
| Système | `PolicyPage`, `EmailTemplate`, `ScheduledReminder`, `SecurityEvent`, `StorageDeletionJob`, `AuditLog`, `ProcessedWebhookEvent` | tables techniques (journalisation, file, idempotence) |
| **Legacy (mort)** | `Organization`, `Tender`, `TenderItem`, `TenderInvitation`, `Offer`, `OfferItem`, `Document`, `Clarification`, `Message`, `PurchaseOrder`, `Product`, `Category` | plus utilisés par aucune route — cf. **E2** |

Argent : montants stockés en **centimes entiers** (`utils/donations.js`), conversion aux bords. Idempotence des webhooks : `StripeEvent`, `PaypalEvent`, `ProcessedWebhookEvent`.

### 1.5 Tâches planifiées

Toutes **in-process** (`setInterval` + verrou `running`, `unref()`), dans `backend/index.js` :

| Tâche | Intervalle (défaut) | Variable | Ligne |
|---|---|---|---|
| Réconciliation Stripe des paiements bloqués | 10 min | `PAYMENT_RECONCILE_INTERVAL_MS` | `index.js:289-307` |
| Rappels e-mail dus (`processDueReminders`) | 60 s | `REMINDER_POLL_INTERVAL_MS` | `index.js:310-330` |
| Mystery Box : activation/clôture + libération des réservations | 60 s | `MYSTERY_BOX_POLL_INTERVAL_MS` | `index.js:333-358` |
| Retours : expiration + rappels d'expédition | 5 min | `RETURN_POLL_INTERVAL_MS` | `index.js:361-385` |

Les trois derniers sont aussi déclenchables manuellement depuis l'admin (`POST /admin/system/reminders/process`). Hors application : **GitHub Actions** `dependency-audit.yml` (push `main`, PR, lundi 06:00 UTC) et Dependabot.

### 1.6 Services externes

| Service | Usage | Configuration | Fichiers |
|---|---|---|---|
| **Stripe** | Checkout livres/abonnements/dons, webhooks signés, remboursements | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | `utils/stripe.js`, `routes/payments.js` |
| **PayPal** | Dons ponctuels + commandes, webhooks vérifiés | `PAYPAL_CLIENT_ID/SECRET/WEBHOOK_ID/API_BASE` | `utils/paypal*.js` |
| **SMTP (nodemailer)** | Codes OTP, reçus, confirmations, rappels, modèles traduits | `SMTP_HOST/PORT/USER/PASSWORD/FROM` | `utils/email.js`, `utils/emailQueue.js` |
| **Stockage local** | Stockage privé des ebooks et médias (local uniquement) | `STORAGE_DRIVER`, `STORAGE_LOCAL_DIRECTORY` | `utils/documentStorage.js` |
| **MySQL** | Base unique | `MYSQL_*` | `config/database.js` |
| **Sharp / pdf-lib** | Normalisation d'images, génération PDF (ebook d'exemple, certificats) | — | `utils/publicImages.js`, `utils/certificatePdf.js` |
| **Swagger UI** | Documentation interactive `/api/v1/docs` (désactivée en production) | `API_DOCS_ENABLED` | `backend/openapi.js` |
| **ngrok** (dev) | Hôte de tunnel autorisé en dur | `vite.config.ts:36` | cf. **M6** |

### 1.7 Schémas des flux principaux

**A. Inscription lecteur (par code e-mail, sans mot de passe initial)**

```
Navigateur /fr/register
   │ POST /reader/auth/register/request-code {email}
   ├──────────────► EmailAuthChallenge (code 6 chiffres, TTL 10 min, 5 essais, renvoi 60 s)
   │                        └── e-mail SMTP
   │ POST /reader/auth/register/verify-code {email, code}
   │◄────────────── OK (hash comparé à OTP_HASH_SECRET)
   │ POST /reader/auth/register {prénom, nom, mot de passe, code}
   ├──────────────► User(role=READER, status=ACTIVE)
   └ connexion : cookie HttpOnly `stories_sid` + jeton CSRF `X-CSRF-Token`
```

**B. Connexions**

```
Lecteur :  POST /auth/login {email, password}  ──► JWT (rate-limit 10/15 min)
Admin   :  POST /admin/auth/login              ──► défi OTP par e-mail
           POST /admin/auth/verify-code        ──► JWT admin (ADMIN | SUPER_ADMIN)
           Toute route /admin/* : authenticate + allowRoles(...)
Mot de passe oublié : /auth/password/request-code → /verify-code → /reset
```

**C. Action principale — lire une histoire**

```
GET /stories/:slug                statut de chaque partie calculé serveur
                                  (completed | current | available | locked_sequence |
                                   locked_subscription | login_required | coming_soon)
GET /stories/:slug/parts/:n       contenu si canAccessPart (gratuit / abonnement / séquence)
GET /stories/:slug/parts/:n/quiz  quiz publié, questions mélangées
POST /quizzes/:id/start           tentative chronométrée
POST /quizzes/:id/attempts        correction serveur → note, BadgeAward, Certificate
POST /stories/:slug/parts/:n/complete   ReadingProgress
PUT  /reading-progress/:storyId   reprise de lecture
```

**D. Paiement (livre papier ou ebook)**

```
CartPage → POST /cart/items
   └─► POST /payments/books/checkout   prix/format/stock/port/promo recalculés serveur
         └─► Stripe Checkout Session ──► redirection Stripe ──► retour navigateur
               └─► POST /payments/webhook (corps brut, signature vérifiée, StripeEvent idempotent)
                     └─► StoreOrder(status=paid) + Entitlement + e-mails
                           └─► GET /orders/:id/thank-you
                                 └─► GET /books/:slug/download (quota 1) ou
                                     POST /books/:slug/download-token → GET /downloads/:token
Réconciliation : GET /orders/:id/status (polling 2 s) + tâche planifiée 10 min
```

**E. Don (Stripe ou PayPal)**

```
POST /donations/checkout {campagne?, palier?, montant}
   ├─ Stripe ─► webhook ─────────────────────────┐
   └─ PayPal ─► POST /payments/paypal/webhook ───┤ CHECKOUT.ORDER.APPROVED
                                                 │ PAYMENT.CAPTURE.COMPLETED / DENIED / REFUNDED
                                                 ▼
                     Donation(status=paid) → recomputeCampaignProgress (projection, verrou ligne)
                                                 └─► reçu e-mail
Le navigateur ne passe jamais un don à « paid ».
```

---

## 2. Qualité du code

### 2.1 Code mort

| Élément | Emplacement | Constat |
|---|---|---|
| **8 handlers de route jamais exécutés** | `backend/routes/storyPlatform.js:2077, 2119, 2230, 2249, 2262, 2274, 2429, 2446` | masqués par `badges.js` et `donationPlans.js` montés avant (`index.js:239-249`). Comportements divergents : le `GET /donation-campaigns` de `donationPlans.js` filtre/pagine/calcule l'état, celui de `storyPlatform.js` renvoie la liste brute ; le `PATCH` admin de `storyPlatform.js` ne recalcule pas la progression. |
| **12 modèles legacy** | `backend/models/tendering.js`, `Product.js`, `Category.js` ; `models/index.js:1-30` | `Organization`, `Tender`, `Offer`… plus référencés par aucune route (seulement par `migrate.js` et `mediaCleanup.js`). **Tables recréées à chaque démarrage** (`migrate.js:40-53`). |
| **Composant exporté jamais importé** | `src/pages/stories/StoryPlatform.tsx:3923` (`AccountPage`) | doublon mort de `ProfilePage` (utilisé par `App.tsx:75`). |
| **Alias d'URL sans redirection** | `src/App.tsx:56, 58, 66, 69, 74` | `histoires/*`, `livres/*`, `donate`, `story-requests` rendent le même écran que la route canonique → contenu dupliqué (SEO). |

Aucun **`TODO` / `FIXME` / `HACK` / `XXX`** dans `backend/`, `src/`, `scripts/` ni `docs/` (recherche exhaustive) : point positif notable. Aucun bloc de code commenté significatif.

### 2.2 Logique dupliquée à factoriser

| Duplication | Emplacements | Remarque |
|---|---|---|
| Handlers de campagne de dons | `donationPlans.js:202-345` **vs** `storyPlatform.js:2077-2292` | deux implémentations complètes (~290 l. dupliquées) |
| Handlers de badges admin | `badges.js:202-263` **vs** `storyPlatform.js:2119, 2429, 2446` | idem |
| `parseId(value, label)` | `badges.js:28`, `mysteryBox.js:53`, `payments.js:108`, `returns.js:37`, `storyPlatform.js:265` | 5 copies, libellés désaccordés (`Identifiant` / `Identifier`) |
| Helpers de slug | `storyPlatform.js:383-443` (`contentSlug`, `uniqueSlugFor`, `assertUniqueSlug`) **et** `donationPlans.js` (`uniqueCampaignSlug`) | deux moteurs de slug |
| Messages d'erreur métier | 367 clés `message:` écrites à la main dans les routes **vs** `utils/apiErrors.js` (traductions ar/en/fr) | la table de traduction est contournée dans la majorité des handlers |
| Logique de paiement | `utils/paypal.js`, `paypalDonations.js`, `paypalOrders.js` | découpage cohérent mais recouvrements de helpers de capture |

### 2.3 Fichiers trop longs / fonctions trop complexes

| Fichier | Lignes | Contenu |
|---|---|---|
| `src/pages/stories/StoryPlatform.tsx` | **4 890** | 25 écrans + header/footer + panier + paiement + auth admin dans un seul module |
| `backend/routes/storyPlatform.js` | **4 449** | 122 routes, éditorial + lecture + quiz + médias + communauté |
| `backend/routes/payments.js` | **3 564** | 38 routes ; la **1re route commence ligne 1 839** (≈ 1 800 l. de helpers/schémas avant) |
| `src/pages/stories/AdminMysteryBoxPages.tsx` | 2 601 | 3 écrans + formulaires |
| `src/lib/localization.ts` | 2 161 | dictionnaires + 10 tables de traduction successives |
| `src/pages/stories/ProfilePage.tsx` | 2 009 | compte + commandes + abonnements + retours |
| `backend/utils/returns/service.js` | 1 387 | machine à états des retours |
| `backend/models/storyPlatform.js` | 1 139 | 52 modèles + associations |
| `src/pages/stories/AdminContentPage.tsx` | 1 540 | éditeur d'histoires/livres/collections |

Handlers les plus longs (écart entre deux déclarations de route) : `payments.js:1950` (**222 l.**, checkout livre), `payments.js:2436` (160 l., checkout campagne), `storyPlatform.js:2671` (137 l., progression de lecture), `storyPlatform.js:900` (123 l., détail d'histoire), `storyPlatform.js:3068` (121 l., archivage).

### 2.4 Incohérences de conventions

- **Langue des messages** : 101 « introuvable » vs 67 « not found » dans les routes ; `donationPlans.js` et `payments.js` mélangent les deux (`'Campaign not found.'` à côté de `'Campagne introuvable.'`).
- **Format des réponses** : 23 retours de modèle brut (`res.json(campaign)`) contre 14 enveloppes paginées (`{items,total,page,limit}`) ; 53 créations en `201` avec des formes variables.
- **Clés d'erreur** : 367 `message:` contre 2 `error:` (les 2 exceptions cassent le contrat côté client `ApiError`).
- **Nommage des fichiers** : `camelCase` (`storyPlatform.js`, `mysteryBox.js`) majoritaire, mais `backup-private-data.js`, `seed-superadmin.js`, `cleanupQaDonations.js` en `kebab-case` — trois styles sous `backend/`.
- **Structure des routeurs** : `badges.js`, `donationPlans.js`, `cart.js` utilisent des variables de garde (`const admins = [authenticate, allowRoles(…)]`) ; `storyPlatform.js`, `returns.js`, `mysteryBox.js` répètent `authenticate, allowRoles(...)` en ligne à chaque route.
- **Gestion d'erreurs** : tous les handlers passent par `next(error)` (bon), mais les 404 sont rendus tantôt par `notFound()` (`storyPlatform.js:275`), tantôt par `res.status(404).json({message})` inline.

### 2.5 TODO / FIXME / code commenté

**Aucun.** `PROGRESS.md` est un journal de chantier terminé (40 cases `[x]`, aucune case ouverte) : utile comme historique, mais sa place est dans `docs/` plutôt qu'à la racine du dépôt.

---

## 3. Dépendances et configuration

### 3.1 Dépendances — `npm audit`

**Racine (front + outillage) : 13 vulnérabilités — 3 critiques, 1 haute, 9 modérées.**

| Paquet | Gravité | Portée | Avis | Correctif |
|---|---|---|---|---|
| `react-router` (via `react-router-dom@6.30.1`) | **haute** | **production** | open redirect via `\` et tabulation, ReDoS `matchPath`, injection de constructeur en SSR | `react-router-dom@7.18.7` — **rupture** |
| `cross-spawn` 7.0.0‑7.1.0 | **critique** | dev (Windows) | injection de commande sur `.bat`/arguments | `npm audit fix` |
| `tinypool` ≤ 2.1.1 (via `vitest`) | **critique** | dev | pollution de prototype → RCE | `vitest@5.1.2` — **rupture** |
| `@vitest/mocker` ≤ 4.1.11 | modérée | dev | traversée de chemin, injection de mock | idem vitest |
| `minimatch` 7.0.0‑11.0.7 (via typescript-eslint) | modérée | dev | DoS par amplification de globs | `npm audit fix` |

**Backend : `found 0 vulnerabilities`.** La CI `.github/workflows/dependency-audit.yml` couvre déjà ce point (échec à partir de `high` en production, `critical` en dev) mais **ne s'exécute pas** ici (dépôt local, 101 fichiers non commités).

### 3.2 Variables d'environnement

- **Utilisées mais absentes de `backend/.env.example`** : `MYSTERY_BOX_POLL_INTERVAL_MS`, `PUBLIC_IMAGE_DIRECTORY`, `PUBLIC_MEDIA_BASE_URL`, `SUPERADMIN_RECOVERY_PASSWORD` (`PATH` est une variable système, hors sujet).
- **Front** : `.env.example` ne documente pas `VITE_APP_TARGET`, injectée au build par `vite.admin.config.ts:60` (`define`). Les 4 `VITE_*` publiques sont bien présentes.
- **Aucun secret en dur** : la recherche de `sk_live_`, `sk_test_`, `whsec_`, `AKIA`, `password = "…"` ne remonte que des **valeurs de test** dans `backend/tests/` et des **préfixes comparés** dans `config/environment.js` / `payments.js`.
- **Valeurs en dur problématiques** : `allowedHosts: ['combatable-lilith-unobjectivized.ngrok-free.dev']` (`vite.config.ts:36-38`) et le repli `\`${window.location.protocol}//${window.location.hostname}:5000/api/v1\`` (`src/lib/api.ts:5`) qui suppose l'API sur le port 5000 de l'hôte public.
- **Garde-fou bien conçu** : `environment.js` refuse de démarrer si une variable critique manque, si un secret fait < 64 caractères, ou si une clé Stripe `sk_live_` est utilisée hors `NODE_ENV=production`.

### 3.3 Scripts de lancement, build et test — état mesuré

| Commande | Résultat | Détail |
|---|---|---|
| `npx tsc --noEmit -p tsconfig.app.json` | **OK (exit 0)** | aucune erreur |
| `npm run lint` | **OK (exit 0)** | **0 erreur**, **40 avertissements** (`react-refresh/only-export-components` ×32, `react-hooks/exhaustive-deps` ×8) |
| `npx vite build` | **OK (exit 0)** | 4 min 27 s · `index-*.js` **672,94 kB** (gzip 188 kB) · avertissement chunk > 500 kB |
| `npx vite build --config vite.admin.config.ts` | **OK (exit 0)** | 2 min 45 s · `index.admin-*.js` **856,53 kB** (gzip 231 kB) · même avertissement |
| `npm test` (Vitest) | **ÉCHEC (exit 1)** | 6 fichiers / 15 en échec, **8 tests / 53 en échec**, tous en `Test timed out in 5000ms` ; 45 verts ; durée **344 s** (setup 293 s) |
| `npm test --prefix backend` | **NON EXÉCUTÉ** | le script lance `prepare-test-database.js` qui applique `sequelize.sync()` **et toutes les migrations** sur la base de `backend/.env` — risque réel sur les données (cf. **C1**). Volontairement écarté. |
| `npm audit` (racine / backend) | 13 vulns / **0 vuln** | cf. 3.1 |
| `npm run dev`, `dev:admin`, `preview` | non exécutés | scripts standards Vite, non nécessaires à l'audit |

**Documentation des scripts** : README correct pour `dev`, `dev:admin`, `build`, `build:admin`, `migrate`, `seed`, `seed:superadmin`, `reset:superadmin`. **Manquants** : aucun script `typecheck` (README impose `npx tsc --noEmit -p tsconfig.app.json` à la main), aucun script pour la suite Playwright (`@playwright/test` est installé et 8 specs existent dans `scripts/qa/specs/`), et `docs/recette.md` ne cite aucune commande `npm run`.

---

## 4. Risques

### 4.1 Tableau de synthèse

| # | Gravité | Risque | Où | Effort |
|---|---|---|---|---|
| **C1** | **Critique** | `npm test --prefix backend` migre et synchronise la base configurée (aucune base de test dédiée) | `backend/tests/support/prepare-test-database.js:18-38`, `backend/config/database.js:4-16`, `backend/package.json:16` | petit |
| **C2** | **Critique** | 13 vulnérabilités npm ; `react-router` haute **en production** | `package.json:15-16`, `package-lock.json` | moyen |
| **E1** | **Élevée** | 8 routes dupliquées : handlers morts divergents, correctifs appliqués au mauvais fichier | `storyPlatform.js:2077, 2119, 2230, 2249, 2262, 2274, 2429, 2446` vs `badges.js:202+`, `donationPlans.js:202+` | moyen |
| **E2** | **Élevée** | Schéma legacy « appels d'offres » recréé à chaque démarrage | `backend/migrate.js:40-53`, `backend/models/index.js:1-30`, `tendering.js`, `Product.js`, `Category.js` | moyen |
| **E3** | **Élevée** | Suite de tests front rouge (8/53) et très lente → pas de garde-fou de régression | `src/test/*.test.tsx` (6 fichiers), `vitest.config.ts` | moyen |
| **E4** | **Élevée** | Monolithes de 3 000 à 4 900 lignes (routes, modèles, écrans) | `storyPlatform.js`, `payments.js`, `StoryPlatform.tsx`, `models/storyPlatform.js` | grand |
| **E5** | **Élevée** | Le durcissement sécurité n'est **pas versionné** : `.npmrc`, CI d'audit, en-têtes HTTP, dernière migration, suite de tests et docs sont hors de git | `.npmrc`, `.github/`, `public/_headers(.admin)`, `backend/migrations/059-*.js`, `docs/api-securite.md`, `backend/tests/*` (tous `untracked`) | petit |
| **M1** | Moyenne | `parseId` dupliqué 5× avec libellés incohérents | `badges.js:28`, `mysteryBox.js:53`, `payments.js:108`, `returns.js:37`, `storyPlatform.js:265` | petit |
| **M2** | Moyenne | Contrat d'API hétérogène (langue, enveloppe, clés d'erreur) | `backend/routes/*.js` (67 « not found », 23 réponses brutes, 2 `error:`) | moyen |
| **M3** | Moyenne | TypeScript non strict : les erreurs de type passent | `tsconfig.app.json` (`strict:false`, `noImplicitAny:false`, `noUnusedLocals:false`) | moyen |
| **M4** | Moyenne | 8 avertissements `react-hooks/exhaustive-deps` → closures périmées possibles | `StoryPlatform.tsx:2097, 2120, 3481`, `AdminMysteryBoxPages.tsx:1318, 2411`, `AdminQuizPages.tsx:241, 283`, `ProfilePage.tsx:401` | moyen |
| **M5** | Moyenne | 4 variables d'environnement utilisées mais non documentées | `backend/.env.example` | petit |
| **M6** | Moyenne | Hôte de tunnel ngrok en dur + serveur de dev sur toutes les interfaces | `vite.config.ts:24, 36-38` ; `vite.admin.config.ts:87` | petit |
| **M7** | Moyenne | OpenAPI couvre ~102 chemins pour 242 routes (~42 %) | `backend/openapi.js`, `backend/index.js:228-235` | moyen |
| **M8** | Moyenne | Bundles monolithiques (673 kB / 857 kB), aucun découpage par route | `src/App.tsx`, `src/AdminApp.tsx`, `vite.config.ts` | moyen |
| **M9** | Moyenne | Pas de script `typecheck` ni `test:e2e` ; harnais Playwright non exposé | `package.json:8-19` | petit |
| **M10** | Moyenne | Handlers de 160 à 222 lignes (checkout, progression) | `payments.js:1950`, `:2436` ; `storyPlatform.js:2671` | moyen |
| **F1** | Faible | Alias d'URL legacy sans redirection 301 (contenu dupliqué) | `src/App.tsx:56, 58, 66, 69, 74` | petit |
| **F2** | Faible | `AccountPage` exporté et jamais importé | `src/pages/stories/StoryPlatform.tsx:3923` | petit |
| **F3** | Faible | README : coquille « dashborad », consignes de terminaux contradictoires | `README.md:2, 33-37` | petit |
| **F4** | Faible | `PROGRESS.md` (40 cases cochées, 0 ouverte) reste à la racine au lieu de `docs/` | `PROGRESS.md` | petit |
| **F5** | Faible | Arbre de travail sale en continu (≈100 entrées), risque de perdre du travail non commité | `git status` | petit |
| **F6** | Faible | README affirme que les migrations n'ont jamais tourné (obsolète) | `README.md:110` | petit |
| **F7** | Faible | `VITE_*` documentées en double (racine + backend) | `.env.example`, `backend/.env.example` | petit |

### 4.2 Détail des risques critiques et élevés

**C1 — Les tests backend écrivent dans la base de développement/production.**
`backend/package.json:16` exécute `node tests/support/prepare-test-database.js` **avant** `node --test`. Ce script (`:18-38`) fait `sequelize.sync()` puis `runMigrations('up')` sur la connexion de `config/database.js`, qui ne lit que `MYSQL_DATABASE` (aucune variable `*_TEST`, aucun garde `NODE_ENV`). Si `backend/.env` pointe vers la base de production — c'est la configuration documentée par le README — un simple `npm test` applique **toutes les migrations non encore jouées**, dont la `003-remove-commerce-schema` explicitement **destructive et irréversible**. *Pourquoi c'est grave* : perte de données irréversible déclenchée par une commande de vérification. *Correction* : ajouter une garde qui refuse de démarrer si le nom de base ne se termine pas par `_test` (ou si `NODE_ENV !== 'test'`), lire `MYSQL_DATABASE_TEST` dans le script, documenter, et ajouter `npm run test:backend`. *Effort : petit.*

**C2 — Vulnérabilités de dépendances, dont une en production.**
`react-router` 6.0.0‑7.18.2 est **dans le bundle public** (open redirect via `\` et tabulation, ReDoS sur `matchPath`, injection de constructeur en hydratation SSR) : un lien `react-router` construit à partir d'une valeur utilisateur peut rediriger hors du site. Les deux critiques (`cross-spawn`, `tinypool`) sont de l'outillage de développement mais tournent sur la machine de build Windows. *Correction* : `npm audit fix` pour `cross-spawn`/`minimatch` (non cassant), puis lot dédié pour `react-router-dom@7` et `vitest@5` (ruptures : APIs de routeur, config Vitest). *Effort : moyen.*

**E1 — Routes dupliquées avec handlers morts.**
`index.js:239-249` monte `badges.js` puis `donationPlans.js` **avant** `storyPlatform.js` : pour un même `METHOD + path`, Express s'arrête au premier. Les 8 handlers de `storyPlatform.js` listés ne sont donc **jamais atteints**. Le danger n'est pas théorique : les deux versions ont divergé (le `GET /donation-campaigns` de `donationPlans.js` pagine, filtre et calcule `campaignState`, celui de `storyPlatform.js` renvoie les lignes brutes ; le `PATCH` admin de `storyPlatform.js` n'appelle pas `recomputeCampaignProgress`). Un correctif appliqué dans le fichier « visible » peut donc rester sans effet, et un test peut valider un contrat qui n'est pas celui servi. `docs/api-securite.md` (API9) signale déjà ces 8 routes. *Correction* : supprimer les 8 handlers morts et les helpers devenus inutilisés (`contentSlug`/`uniqueSlugFor` si plus référencés), puis test de non-régression sur `GET /donation-campaigns` et le CRUD badges admin. *Effort : moyen.*

**E2 — Le schéma legacy est ressuscité au démarrage.**
`migrate.js:40-53` appelle `models.Organization.sync()` puis `syncMissingBaseTables([User, Category, Product])`, et le serveur exécute les migrations **à chaque démarrage** (`index.js:250`). Les 12 modèles de `tendering.js` sont donc maintenus en base alors que la migration 003 avait pour but de les supprimer : schéma trompeur pour un nouvel arrivant, tables mortes à sauvegarder/restaurer, surface d'attaque inutile. *Correction* : retirer `Organization.sync()` et les modèles non utilisés du barrel `models/index.js`, ajouter une migration de `DROP TABLE` (séparée et réversible si possible), vérifier `mediaCleanup.js` qui les référence encore (`Category`, `Product`). *Effort : moyen.*

**E3 — La suite de tests frontend ne protège rien.**
8 tests échouent, tous avec `Test timed out in 5000ms` (aucune assertion en échec) : `admin-dashboard`, `admin-mystery-box` (×2), `home-hero-mystery-box`, `password-reset-form`, `profile-continue-reading`, `story-detail-journey`. La suite met 344 s dont 293 s de « setup ». Le rendu de `StoryPlatform.tsx` (4 890 l., 25 écrans) et de `AdminMysteryBoxPages.tsx` (2 601 l.) est probablement la cause du dépassement, mais **rien ne permet de l'affirmer sans instrumentation**. *Correction* : relever `testTimeout` à 15‑20 s pour distinguer lenteur et régression, isoler les composants lourds (mock du routeur/panier), puis découper les écrans (lot G). *Effort : moyen.*

**E4 — Monolithes.**
Au-delà de la lisibilité, ces fichiers expliquent la lenteur des tests, la taille des bundles (M8) et la difficulté à appliquer les correctifs au bon endroit (E1). *Correction* : découpage par domaine **sans changement de contrat HTTP** (`storyPlatform` → `content`, `reading`, `quizzes`, `media`, `community` ; `StoryPlatform.tsx` → un module par écran). *Effort : grand.*

**E5 — Le durcissement sécurité est hors de git.**
`git ls-files` confirme que sont **non suivis** : `.npmrc` (qui porte `ignore-scripts=true` et `min-release-age=7`), tout `.github/` (Dependabot + CI `dependency-audit.yml`), `public/_headers` et `public/_headers.admin` (CSP, HSTS, `X-Frame-Options` des deux hébergements statiques), `backend/migrations/059-donation-emails.js`, **16 fichiers de tests backend** (dont `tests/support/prepare-test-database.js`, `fakeStore.js`, `tests/attack/`, `pdf-document`, `trust-proxy`, `http-hardening`…), **7 utilitaires** (`trustProxy.js`, `uploadSweep.js`, `storageQuota.js`, `deletionJobs.js`, `pdfDocument.js`, `fileResponse.js`, `backupArchive.js`), `backend/routes/cspReports.js`, **3 scripts** (sauvegarde/restauration/sweep) et **10 documents** de sécurité/exploitation. *Pourquoi c'est grave* : un `git clone` ou un déploiement depuis le dépôt ne contient ni le blocage des scripts d'installation, ni les en-têtes de sécurité statiques, ni la dernière migration — et la CI d'audit ne s'exécute jamais sur le remote. S'y ajoute un fichier temporaire oublié, `backend/tmp-test-db.cjs`. *Correction* : commiter ces fichiers (lot 1) après revue, supprimer le fichier temporaire, ajouter `tmp-*` au `.gitignore` du backend. *Effort : petit.*

---

## 5. Plan de correction — lots indépendants et testables

Chaque lot peut être livré seul, dans l'ordre proposé (les lots 1 et 2 sont à faire en premier).

| Lot | Contenu | Risques couverts | Critère de done |
|---|---|---|---|
| **Lot 1 — Hygiène du dépôt** | Commiter les ~100 fichiers en attente (priorité : `.npmrc`, `.github/`, `public/_headers*`, `backend/migrations/059-*.js`, `backend/tests/`, `docs/`), supprimer `backend/tmp-test-db.cjs` ; archiver `PROGRESS.md` ; corriger README (coquille, consignes de terminaux, phrase obsolète sur les migrations) | E5, F3, F4, F5, F6 | `git status` propre ; CI d'audit visible sur le remote ; README relu |
| **Lot 2 — Sécurité des dépendances** | `npm audit fix` (cross-spawn, minimatch) ; PR dédiée `react-router-dom@7` + `vitest@5` ; `npm audit signatures` | C2 | `npm audit` = 0 (ou uniquement des modérées dev justifiées) ; `tsc`, `lint`, `build`, `test` rejoués |
| **Lot 3 — Isolation de la base de test** | Garde `_test` dans `config/database.js` ou `prepare-test-database.js`, `MYSQL_DATABASE_TEST`, doc `backend/README.md`, script `test:backend` | C1 | `npm test --prefix backend` refuse une base non `_test` ; suite verte sur une base jetable |
| **Lot 4 — Dédoublonnage des routes** | Supprimer les 8 handlers morts de `storyPlatform.js`, helpers orphelins ; test de non-régression dons/badges | E1, M1 (partiel) | `build` + tests backend verts ; `grep` ne trouve plus de doublon méthode+chemin |
| **Lot 5 — Nettoyage du legacy** | Retirer le sync `Organization`/`Category`/`Product` ; migration de `DROP TABLE` ; adapter `mediaCleanup.js` | E2 | Démarrage sans création de tables mortes ; migrations `up`/`down` idempotentes |
| **Lot 6 — Fiabilité des tests front** | Diagnostiquer les 8 timeouts, `testTimeout` explicite, mocks allégés, CI `lint + tsc + test` | E3, M9, M4 | `npm test` vert et < 120 s ; CI bloquante |
| **Lot 7 — Contrat d'API homogène** | `parseId`/`httpError` partagés ; messages via `utils/apiErrors.js` (une seule langue par requête) ; enveloppe `{items,total}` documentée ; `.env.example` complété | M1, M2, M5 | Revue `grep` : plus de « not found » en dur ; `.env.example` à jour |
| **Lot 8 — Découpage progressif** | `storyPlatform.js` et `payments.js` en routeurs de domaine ; `StoryPlatform.tsx` en modules par écran ; `manualChunks`/`lazy` par route | E4, M8, M10 | Contrats HTTP inchangés (tests verts) ; bundles < 500 kB par chunk |
| **Lot 9 — Qualité statique & doc** | Montée progressive vers `strict` (`noImplicitAny` d'abord) ; corriger les `exhaustive-deps` ; scripts `typecheck`, `test:e2e` ; compléter OpenAPI | M3, M4, M7, M9 | `tsc` strict sur `src/lib` et `src/hooks` ; 0 avertissement ESLint |
| **Lot 10 — Finitions** | Redirections 301 des alias ; supprimer `AccountPage` ; `allowedHosts` paramétrable ; repli d'API explicite | F1, F2, M6 | Tests de routage verts ; plus de valeur d'environnement en dur |

**Ordre recommandé** : 1 → 2 → 3 (sécurité et fiabilité), puis 4 → 5 (dette de schéma et de routes), puis 6 → 7, puis 8 → 9 → 10 (refactorisations lourdes, à faire après que la CI protège).

---

## Annexe A — Inventaire des routes API

283 enregistrements générés mécaniquement depuis `backend/routes/*.js`. Colonne « Garde » : `public` = aucune authentification, `authenticate` = JWT seul, `...admins`/`...readers`/`...contentEditors`/`...publishers`/`...reviewers` = tableaux `[authenticate, allowRoles(...)]` du fichier, `allowRoles(...)` = garde inline. Pour `GET /downloads/:token`, la garde décrit l’autorisation : jeton opaque à usage unique et livre visible (non archivé et publié).

> Les routes de `storyPlatform.js` marquées ⚠️ sont **masquées** par `badges.js` / `donationPlans.js` (cf. **E1**) : elles ne sont jamais servies.

#### badges.js — 16 route(s)

| Méthode | Chemin | Garde |
|---|---|---|
| GET | `/me/badges` | ...readers |
| PATCH | `/me/badges/:id/feature` | ...readers |
| GET | `/me/profile-summary` | ...readers |
| GET | `/me/notifications` | ...readers |
| GET | `/admin/community/badges` | ...admins |
| POST | `/admin/community/badges` | ...admins |
| PATCH | `/admin/community/badges/:id` | ...admins |
| POST | `/admin/community/badges/:id/duplicate` | ...admins |
| DELETE | `/admin/community/badges/:id` | ...admins |
| POST | `/admin/community/badges/:id/award` | ...admins |
| DELETE | `/admin/community/badges/:id/award/:userId` | ...admins |
| PUT | `/admin/community/badges/settings` | ...admins |
| GET | `/admin/community/certificates` | ...admins |
| GET | `/admin/community/certificates/sample.pdf` | ...admins |
| PUT | `/admin/community/certificates` | ...admins |
| POST | `/admin/community/badges/recompute` | ...admins |

#### cart.js — 7 route(s)

| Méthode | Chemin | Garde |
|---|---|---|
| GET | `/cart` | ...readers |
| POST | `/cart/items` | ...readers |
| PATCH | `/cart/items/:bookId` | ...readers |
| DELETE | `/cart/items/mystery-box/:boxId` | ...readers |
| DELETE | `/cart/items/:bookId` | ...readers |
| DELETE | `/cart` | ...readers |
| POST | `/cart/merge` | ...readers |

#### cspReports.js — 1 route(s)

| Méthode | Chemin | Garde |
|---|---|---|
| POST | `/csp-report` | public |

#### donationPlans.js — 21 route(s)

| Méthode | Chemin | Garde |
|---|---|---|
| GET | `/donation-campaigns` | public |
| GET | `/donation-campaigns/:slug` | public |
| GET | `/my-donations` | authenticate |
| GET | `/admin/money/donation-campaigns` | ...admins |
| POST | `/admin/money/donation-campaigns` | ...admins |
| PATCH | `/admin/money/donation-campaigns/:id` | ...admins |
| POST | `/admin/money/donation-campaigns/:id/recompute` | ...admins |
| POST | `/admin/money/donation-campaigns/:id/duplicate` | ...admins |
| GET | `/admin/money/donation-campaigns/:id/full` | ...admins |
| POST | `/admin/money/donation-campaigns/:id/tiers` | ...admins |
| PATCH | `/admin/money/donation-campaigns/:id/tiers/:tierId` | ...admins |
| DELETE | `/admin/money/donation-campaigns/:id/tiers/:tierId` | ...admins |
| POST | `/admin/money/donation-campaigns/:id/items` | ...admins |
| PATCH | `/admin/money/donation-campaigns/:id/items/:itemId` | ...admins |
| POST | `/admin/money/donation-campaigns/:id/places` | ...admins |
| PATCH | `/admin/money/donation-campaigns/:id/places/:placeId` | ...admins |
| POST | `/admin/money/donation-campaigns/:id/updates` | ...admins |
| GET | `/admin/money/donations` | ...admins |
| POST | `/admin/money/donations/manual` | ...admins |
| POST | `/admin/money/donations/:id/refund` | ...admins |
| GET | `/admin/money/donations/export.csv` | ...admins |

#### library.js — 5 route(s)

| Méthode | Chemin | Garde |
|---|---|---|
| GET | `/me/library` | ...readers |
| GET | `/me/orders` | ...readers |
| GET | `/me/shipping-address` | ...readers |
| PUT | `/me/shipping-address` | ...readers |
| DELETE | `/me/shipping-address` | ...readers |

#### mysteryBox.js — 22 route(s)

| Méthode | Chemin | Garde |
|---|---|---|
| GET | `/mystery-box/active` | public |
| GET | `/mystery-box/purchases/:id` | ...readers |
| GET | `/me/mystery-boxes` | ...readers |
| POST | `/mystery-box/:slug/notify` | optionalAuthenticate |
| POST | `/mystery-box/:slug/track` | public |
| GET | `/mystery-box/:slug` | optionalAuthenticate |
| POST | `/mystery-box/:slug/checkout/cancel` | ...readers |
| POST | `/mystery-box/:slug/checkout` | ...readers |
| GET | `/admin/mystery-boxes` | ...admins |
| POST | `/admin/mystery-boxes` | ...admins |
| GET | `/admin/mystery-boxes/:id` | ...admins |
| PATCH | `/admin/mystery-boxes/:id` | ...admins |
| DELETE | `/admin/mystery-boxes/:id` | ...admins |
| POST | `/admin/mystery-boxes/:id/duplicate` | ...admins |
| POST | `/admin/mystery-boxes/:id/activate` | ...admins |
| POST | `/admin/mystery-boxes/:id/schedule` | ...admins |
| POST | `/admin/mystery-boxes/:id/deactivate` | ...admins |
| POST | `/admin/mystery-boxes/:id/archive` | ...admins |
| GET | `/admin/mystery-boxes/:id/stats` | ...admins |
| GET | `/admin/mystery-boxes/:id/purchases` | ...admins |
| PATCH | `/admin/mystery-boxes/purchases/:purchaseId/shipping` | ...admins |
| GET | `/admin/mystery-boxes/:id/export.csv` | ...admins |

#### payments.js — 38 route(s)

| Méthode | Chemin | Garde |
|---|---|---|
| GET | `/plans` | public |
| GET | `/admin/plans` | ...admins |
| GET | `/admin/money/promo-codes` | ...admins |
| POST | `/admin/money/promo-codes` | ...admins |
| PATCH | `/admin/money/promo-codes/:id` | ...admins |
| DELETE | `/admin/money/promo-codes/:id` | ...admins |
| GET | `/admin/money/promo-codes/:id/redemptions` | ...admins |
| POST | `/payments/books/checkout` | ...readers |
| POST | `/payments/subscriptions/checkout` | ...readers |
| POST | `/gift-codes/redeem` | ...readers |
| POST | `/donations/checkout` | ...readers |
| POST | `/donation-campaigns/:id/checkout` | ...readers |
| GET | `/payments/donations/:id/status` | ...readers |
| GET | `/donations/recurring` | ...readers |
| POST | `/donations/recurring/:id/cancel` | ...readers |
| GET | `/admin/money/recurring-donations` | ...admins |
| GET | `/orders` | ...readers |
| GET | `/orders/:id/status` | ...readers |
| GET | `/orders/:id` | ...readers |
| GET | `/payments/session/:sessionId` | authenticate |
| POST | `/subscriptions/:id/cancel` | ...readers |
| POST | `/subscriptions/:id/resume` | ...readers |
| POST | `/admin/plans` | ...admins |
| GET | `/admin/store-orders` | ...admins |
| GET | `/admin/store-orders/:id` | ...admins |
| POST | `/admin/store-orders/:id/sync` | ...admins |
| POST | `/admin/store-orders/:id/refund` | ...admins |
| POST | `/admin/store-orders/:id/refund/approval` | ...admins |
| POST | `/admin/store-orders/:id/resend-confirmation` | ...admins |
| POST | `/admin/store-orders/:id/entitlements/grant` | ...admins |
| POST | `/admin/entitlements/:id/reset-downloads` | ...admins |
| POST | `/admin/entitlements/:id/revoke` | ...admins |
| GET | `/admin/payments/health` | ...admins |
| PATCH | `/admin/store-orders/:id/fulfillment` | ...admins |
| PATCH | `/admin/plans/:id` | ...admins |
| PATCH | `/admin/subscriptions/:id` | ...admins |
| POST | `/admin/subscriptions/:id/cancel` | ...admins |
| POST | `/admin/subscriptions/:id/resume` | ...admins |

#### returns.js — 25 route(s)

| Méthode | Chemin | Garde |
|---|---|---|
| GET | `/returns/policy` | public |
| GET | `/me/returns/reasons` | ...readers |
| GET | `/me/orders/:id/returns/eligibility` | ...readers |
| POST | `/me/returns/quote` | ...readers |
| POST | `/me/returns` | ...readers |
| GET | `/me/returns` | ...readers |
| GET | `/me/returns/:id` | ...readers |
| POST | `/me/returns/:id/tracking` | ...readers |
| POST | `/me/returns/:id/cancel` | ...readers |
| GET | `/admin/returns/settings` | ...admins |
| PUT | `/admin/returns/settings` | ...admins |
| GET | `/admin/returns/dashboard` | ...admins |
| GET | `/admin/returns/export.csv` | ...admins |
| GET | `/admin/returns` | ...admins |
| GET | `/admin/returns/:id` | ...admins |
| PATCH | `/admin/returns/:id/notes` | ...admins |
| POST | `/admin/returns/:id/approve` | ...admins |
| POST | `/admin/returns/:id/reject` | ...admins |
| POST | `/admin/returns/:id/received` | ...admins |
| POST | `/admin/returns/:id/inspect` | ...admins |
| POST | `/admin/returns/:id/refund` | ...admins |
| POST | `/admin/returns/:id/close` | ...admins |
| POST | `/admin/returns/:id/override` | ...admins |
| PATCH | `/admin/orders/:id/delivery-date` | ...admins |
| PATCH | `/admin/readers/:id/returns-flag` | ...admins |

#### roleAuthentication.js — 24 route(s)

| Méthode | Chemin | Garde |
|---|---|---|
| POST | `/reader/auth/register/request-code` | public |
| POST | `/reader/auth/register/verify-code` | public |
| POST | `/reader/auth/register` | public |
| POST | `/auth/login` | public |
| POST | `/auth/password/request-code` | public |
| POST | `/auth/password/verify-code` | public |
| POST | `/auth/password/change` | authenticate |
| POST | `/auth/password/reset` | public |
| POST | `/auth/email/request-code` | public |
| POST | `/auth/email/verify-code` | public |
| POST | `/admin/auth/invitations` | authenticate + allowRoles(SUPER_ADMIN) |
| POST | `/admin/auth/register/request-code` | public |
| GET | `/admin/auth/admins/pending` | authenticate + allowRoles(SUPER_ADMIN) |
| POST | `/admin/auth/register/verify-code` | public |
| POST | `/admin/auth/register` | public |
| POST | `/admin/auth/login` | public |
| POST | `/admin/auth/verify-code` | public |
| PATCH | `/admin/auth/admins/:id/approval` | authenticate + allowRoles(SUPER_ADMIN) |
| GET | `/admin/users` | authenticate + allowRoles(SUPER_ADMIN) |
| PATCH | `/admin/users/:id/role` | authenticate + allowRoles(SUPER_ADMIN) |
| POST | `/admin/superadmin/change-password` | authenticate + allowRoles(SUPER_ADMIN) |
| POST | `/admin/users/:id/reset-password` | authenticate + allowRoles(SUPER_ADMIN) |
| POST | `/admin/auth/reset-password` | public |
| GET | `/auth/me` | authenticate |

#### security.js — 2 route(s)

| Méthode | Chemin | Garde |
|---|---|---|
| GET | `/admin/security-events` | ...admins |
| GET | `/admin/security-events/summary` | ...admins |

#### storyPlatform.js — 122 route(s)

| Méthode | Chemin | Garde |
|---|---|---|
| GET | `/collections` | public |
| GET | `/collections/:slug` | public |
| GET | `/stories` | public |
| GET | `/stories/:slug` | optionalAuthenticate |
| GET | `/stories/:slug/parts/:partNumber` | optionalAuthenticate |
| POST | `/stories/:slug/parts/:partNumber/complete` | authenticate + allowRoles(READER) |
| GET | `/stories/:slug/parts/:partNumber/quiz` | optionalAuthenticate |
| GET | `/books` | public |
| GET | `/books/:slug` | public |
| GET | `/books/:slug/access` | authenticate |
| GET | `/books/:slug/download` | authenticate |
| POST | `/books/:slug/download-token` | authenticate |
| GET | `/downloads/:token` | jeton opaque à usage unique ; livre visible (non archivé et publié) |
| GET | `/books/:slug/local-download` | authenticate |
| GET | `/books/:slug/sample-download` | authenticate |
| GET | `/media-assets/:id/url` | optionalAuthenticate |
| GET | `/media-assets/:id/file` | optionalAuthenticate |
| POST | `/quizzes/:id/start` | authenticate |
| POST | `/quizzes/:id/attempts` | authenticate |
| GET | `/quiz-attempts` | authenticate |
| GET | `/badges` | authenticate |
| GET | `/certificates` | authenticate |
| GET | `/certificates/:id/pdf` | authenticate |
| GET | `/stories/:id/reviews` | public |
| POST | `/stories/:id/reviews` | authenticate + allowRoles(READER) |
| GET | `/books/:id/reviews` | public |
| POST | `/books/:id/reviews` | authenticate + allowRoles(READER) |
| POST | `/story-requests` | public |
| GET | `/events` | public |
| GET | `/events/:id/leaderboard` | public |
| POST | `/events/:id/entries` | authenticate + allowRoles(READER) |
| POST | `/teams` | authenticate + allowRoles(READER) |
| POST | `/teams/join` | authenticate + allowRoles(READER) |
| GET | `/teams/me` | authenticate |
| GET ⚠️ | `/donation-campaigns` | public |
| GET | `/policy/:code` | public |
| GET ⚠️ | `/admin/community/badges` | authenticate + allowRoles(ADMIN,SUPER_ADMIN) |
| GET | `/admin/community/events` | authenticate + allowRoles(ADMIN,SUPER_ADMIN) |
| POST | `/admin/community/events` | authenticate + allowRoles(ADMIN,SUPER_ADMIN) |
| PATCH | `/admin/community/events/:id` | authenticate + allowRoles(ADMIN,SUPER_ADMIN) |
| GET | `/admin/community/events/:id/entries` | authenticate + allowRoles(ADMIN,SUPER_ADMIN) |
| GET | `/admin/community/teams` | authenticate + allowRoles(ADMIN,SUPER_ADMIN) |
| GET ⚠️ | `/admin/money/donation-campaigns` | authenticate + allowRoles(ADMIN,SUPER_ADMIN) |
| POST ⚠️ | `/admin/money/donation-campaigns` | authenticate + allowRoles(ADMIN,SUPER_ADMIN) |
| PATCH ⚠️ | `/admin/money/donation-campaigns/:id` | authenticate + allowRoles(ADMIN,SUPER_ADMIN) |
| GET ⚠️ | `/admin/money/donations` | authenticate + allowRoles(ADMIN,SUPER_ADMIN) |
| GET | `/admin/system/email-templates` | authenticate + allowRoles(ADMIN,SUPER_ADMIN) |
| POST | `/admin/system/email-templates` | authenticate + allowRoles(ADMIN,SUPER_ADMIN) |
| PATCH | `/admin/system/email-templates/:id` | authenticate + allowRoles(ADMIN,SUPER_ADMIN) |
| POST | `/admin/system/email-templates/:id/test` | authenticate + allowRoles(ADMIN,SUPER_ADMIN) |
| GET | `/admin/system/policy` | authenticate + allowRoles(ADMIN,SUPER_ADMIN) |
| PUT | `/admin/system/policy/:code` | authenticate + allowRoles(ADMIN,SUPER_ADMIN) |
| POST | `/reminders` | authenticate + allowRoles(READER) |
| PATCH | `/account/email-preferences` | authenticate |
| POST | `/admin/system/reminders/process` | authenticate + allowRoles(ADMIN,SUPER_ADMIN) |
| POST ⚠️ | `/admin/community/badges` | authenticate + allowRoles(ADMIN,SUPER_ADMIN) |
| PATCH ⚠️ | `/admin/community/badges/:id` | authenticate + allowRoles(ADMIN,SUPER_ADMIN) |
| GET | `/admin/community/reviews` | authenticate + allowRoles(ADMIN,SUPER_ADMIN) |
| POST | `/admin/community/reviews/:id/moderate` | authenticate + allowRoles(ADMIN,SUPER_ADMIN) |
| GET | `/admin/content/requests` | authenticate + allowRoles(ADMIN,SUPER_ADMIN,EDITOR) |
| PATCH | `/admin/content/requests/:id` | authenticate + allowRoles(ADMIN,SUPER_ADMIN,EDITOR) |
| POST | `/admin/content/requests/:id/convert` | authenticate + allowRoles(ADMIN,SUPER_ADMIN,EDITOR) |
| GET | `/admin/community/badges/:id/awards` | authenticate + allowRoles(ADMIN,SUPER_ADMIN) |
| GET | `/admin/community/reports` | authenticate + allowRoles(ADMIN,SUPER_ADMIN) |
| GET | `/reading-progress` | authenticate |
| PUT | `/reading-progress/:storyId` | authenticate |
| GET | `/admin/content/collections` | ...contentEditors |
| POST | `/admin/content/collections` | ...contentEditors |
| PATCH | `/admin/content/collections/:id` | ...contentEditors |
| DELETE | `/admin/content/collections/:id` | ...contentEditors |
| GET | `/admin/content/stories` | ...contentEditors |
| GET | `/admin/content/review-queue` | ...reviewers |
| POST | `/admin/content/stories` | ...contentEditors |
| PATCH | `/admin/content/stories/:id` | ...contentEditors |
| DELETE | `/admin/content/stories/:id` | ...contentEditors |
| PUT | `/admin/content/stories/:id/reviewer` | ...contentEditors |
| POST | `/admin/content/stories/:id/submit-review` | ...contentEditors |
| POST | `/admin/content/stories/:id/review` | ...publishers |
| POST | `/admin/content/stories/:id/publish` | ...publishers |
| POST | `/admin/content/stories/:id/unpublish` | ...publishers |
| POST | `/admin/content/stories/:id/archive` | ...publishers |
| POST | `/admin/content/stories/:id/parts` | ...contentEditors |
| PATCH | `/admin/content/parts/:id` | ...contentEditors |
| POST | `/admin/content/parts/:id/move` | ...contentEditors |
| POST | `/admin/content/parts/:id/duplicate` | ...contentEditors |
| GET | `/admin/content/parts/:id/impact` | ...contentEditors |
| DELETE | `/admin/content/parts/:id` | ...contentEditors |
| POST | `/admin/content/stories/:id/videos` | ...contentEditors |
| PATCH | `/admin/content/videos/:id` | ...contentEditors |
| GET | `/admin/content/videos` | ...contentEditors |
| POST | `/admin/content/videos/:id/submit-review` | ...contentEditors |
| POST | `/admin/content/videos/:id/review` | ...publishers |
| GET | `/admin/content/quizzes` | ...contentEditors |
| POST | `/admin/content/quizzes/:id/questions` | ...contentEditors |
| GET | `/admin/content/quizzes/:id` | ...contentEditors |
| GET | `/admin/content/quizzes/:id/stats` | ...contentEditors |
| POST | `/admin/content/quizzes` | ...contentEditors |
| POST | `/admin/content/stories/:id/quizzes` | ...contentEditors |
| PATCH | `/admin/content/quizzes/:id` | ...contentEditors |
| POST | `/admin/content/quizzes/:id/submit-review` | ...contentEditors |
| POST | `/admin/content/quizzes/:id/review` | ...publishers |
| POST | `/admin/content/quizzes/:id/unpublish` | ...publishers |
| POST | `/admin/content/quizzes/:id/duplicate` | ...contentEditors |
| DELETE | `/admin/content/quizzes/:id` | ...contentEditors |
| GET | `/admin/content/books` | ...contentEditors |
| POST | `/admin/content/books` | ...contentEditors |
| PATCH | `/admin/content/books/:id` | ...contentEditors |
| DELETE | `/admin/content/books/:id` | ...contentEditors |
| POST | `/admin/content/books/:id/publish` | ...publishers |
| POST | `/admin/content/books/:id/unpublish` | ...publishers |
| POST | `/admin/content/books/:id/archive` | ...publishers |
| POST | `/admin/content/images` | ...contentEditors |
| POST | `/admin/content/media` | ...contentEditors |
| POST | `/admin/content/media/upload-url` | ...contentEditors |
| POST | `/admin/content/media/:id/upload` | ...contentEditors |
| POST | `/admin/content/media/:id/complete` | ...contentEditors |
| GET | `/admin/content/media` | ...contentEditors |
| DELETE | `/admin/content/media/:id` | ...contentEditors |
| GET | `/admin/content/style-guides` | ...contentEditors |
| PATCH | `/admin/content/style-guides/:id` | ...contentEditors |
| POST | `/admin/content/style-guides` | ...contentEditors |
| GET | `/admin/subscriptions` | authenticate + allowRoles(ADMIN,SUPER_ADMIN) |
