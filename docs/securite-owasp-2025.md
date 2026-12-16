# Audit de sécurité — AI stories (OWASP Top 10:2025)

**Date :** 2 décembre 2026
**Périmètre :** API Express (`backend/`, 20 478 lignes), SPA React (`src/`), scripts, dépendances, configuration versionnée.
**Mode :** lecture seule. Aucune modification de code, aucune requête envoyée à une instance en fonctionnement.
**Statut de ce document :** phase 1 (constat). Les correctifs viennent après relecture.

---

## 1. Méthode et couverture

| Élément | Ce qui a été fait |
|---|---|
| Inventaire des routes | Extraction exhaustive (`grep`) des ~190 déclarations de routes des 12 routeurs, avec leurs middlewares |
| Lecture ciblée | `index.js`, `middleware/authorization.js`, `middleware/validation.js`, `routes/roleAuthentication.js`, `routes/library.js`, `routes/cart.js`, `routes/security.js`, `utils/security.js`, `utils/sessionToken.js`, `utils/emailAuthentication.js`, `utils/downloadTokens.js`, `utils/documentStorage.js`, `utils/publicImages.js`, `utils/apiErrors.js`, `utils/contentAccess.js`, `utils/securityEvents.js`, `utils/audit.js`, `utils/email.js`, `utils/stripe.js`, `utils/returns/service.js`, `models/User.js`, `config/database.js`, `src/lib/api.ts` |
| Lecture par extraits | `routes/storyPlatform.js` (4 312 l.) et `routes/payments.js` (2 823 l.) : extraits ciblés sur l'authentification, la propriété, les contenus payants, le webhook, les médias. **Non lus intégralement.** |
| Dépendances | `npm audit --omit=dev` exécuté sur `backend/` et sur la racine |
| Configuration | `.gitignore`, `vite.config.ts`, `vite.admin.config.ts`, `index.html`, `index.admin.html`, `SECURITY.md`, absence de manifeste de déploiement |

**Échelle de gravité :** critique (exploitable, impact majeur), élevée (exploitable ou dépendance critique), moyenne (conditions d'exploitation particulières ou défense en profondeur), faible (hygiène / impact limité).

---

## 2. Tableau récapitulatif

| # | Catégorie | Constat | Gravité | Où | Correction proposée |
|---|---|---|---|---|---|
| F-01 | A01 Contrôle d'accès | Aucune faille exploitable identifiée (BOLA/BFLA/SSRF) — voir §3.1 | — | — | — |
| OBS-01 | A01 | Routes « admin money » dupliquées dans deux routeurs ; la seconde copie est morte | Faible | `backend/routes/storyPlatform.js:2150-2213` (jamais atteint), `backend/routes/donationPlans.js:265-330`, montage `backend/index.js:130-131` | Supprimer le doublon mort ou le faire pointer vers un service commun |
| OBS-02 | A01 | Le middleware laisse un jeton admin lire tout `GET /stories/...` (prévisualisation éditoriale) | Faible | `backend/middleware/authorization.js:23-27` | Restreindre la regex aux routes de lecture réellement nécessaires |
| F-02-1 | A02 Mauvaise configuration | `trust proxy` non configuré : limitation de débit et IP de journalisation basées sur l'IP du socket | Moyenne | `backend/index.js:54-100` (aucun `app.set('trust proxy')`), `backend/utils/securityEvents.js:5-7` | `app.set('trust proxy', 1)` derrière le proxy connu, puis vérifier que `req.ip` est l'IP cliente |
| F-02-2 | A02 | Swagger UI et OpenAPI publics : cartographie complète des routes et schémas admin | Faible | `backend/index.js:118-119` | Servir la doc seulement en développement ou derrière une authentification |
| F-02-3 | A02 | Origines de développement `localhost:8080/8081` acceptées aussi en production | Faible | `backend/index.js:25-26`, `30-34` | Conditionner ces origines à `NODE_ENV !== 'production'` |
| F-02-4 | A02 | CORS renvoie `origin: true` quand aucun `Origin` n'est présent | Faible | `backend/index.js:38` | Renvoyer explicitement `false` / ne rien renvoyer sans `Origin` |
| F-02-5 | A02 | Aucune CSP pour le SPA (pas de configuration d'hébergement dans le dépôt, `index.html` sans meta CSP) | Faible | `index.html`, `index.admin.html`, absence de `vercel.json`/`nginx.conf` | Ajouter CSP + `X-Content-Type-Options` + `Referrer-Policy` au niveau de l'hébergeur |
| F-03-1 | A03 Chaîne d'approvisionnement | `proxy-addr@2.0.7` vulnérable (usurpation d'IP) | **Critique** | `backend/package-lock.json` (transitif d'`express`) — GHSA-jqcg-44mw-7w3h | `npm audit fix` (>= 2.0.8) ; devient réellement exploitable dès que F-02-1 est corrigé |
| F-03-2 | A03 | `sequelize@6.37.7` — injection SQL via type de cast JSON | Élevée | `backend/package-lock.json` — GHSA-6457-6jrx-69cr | Monter Sequelize (correctif hors 6.37.7) ; aucun usage de `cast()` utilisateur trouvé, donc pas d'exploit identifié |
| F-03-3 | A03 | `mysql2@3.16.0` — downgrade d'authentification (identifiants en clair) + bombe de décompression | Élevée | `backend/package-lock.json` — GHSA-3f6p-5ww8-9rcr, GHSA-rgwj-5xj2-c3m3 | `npm audit fix` (>= 3.22.0) |
| F-03-4 | A03 | `nodemailer@6.10.1` — 26 avis *high* (injection SMTP, CRLF, DoS parseur) | Élevée | `backend/package-lock.json` — ex. GHSA-mm7p-fcc7-pg87, GHSA-268h-hp4c-crq3 | **Fait le 3 déc. : monté en 10.6.3** (voir le tableau des dépendances) ; exposition réduite (destinataires en base, pas de `raw`/`envelope`) |
| F-03-5 | A03 | `body-parser@1.20.4`, `path-to-regexp@0.1.12`, `lodash@4.17.21`, `qs@6.14.1`, `uuid@8.3.2`, `dottie`, `moment` vulnérables | Élevée | `backend/package-lock.json` — GHSA-v422-hmwv-36x6, GHSA-37ch-88jc-xwx2, GHSA-r5fr-rjxr-66jc, GHSA-2x7v-… | `npm audit fix` ; noter que les routes à plusieurs paramètres (`/stories/:slug/parts/:partNumber/quiz`) sont concernées par le ReDoS `path-to-regexp` |
| F-03-6 | A03 | Aucun pipeline CI/CD versionné (pas de `.github/workflows`), pas d'audit automatique ni de Dependabot | Moyenne | racine du dépôt | Ajouter un job `npm audit` + tests bloquants avant déploiement |
| F-03-7 | A03 | `react-router@6.x` haute gravité (open redirect via `Link`/`useNavigate`, ReDoS `matchPath`) + `react-router-dom` modéré | Moyenne | `package.json` (racine) — GHSA-wrjc-x8rr-h8h6, GHSA-2j2x-hqr9-3h42, GHSA-jjmj-jmhj-qwj2 | Monter vers 7.18.3+ (ou dernier 6.30.4+/7.18.3 selon compatibilité) |
| F-04-1 | A04 Cryptographie | Jeton de session en `localStorage`, 3 jours, sans révocation serveur | Moyenne | `src/lib/api.ts`, `backend/utils/sessionToken.js:20` | **Corrigé** : cookie `HttpOnly; Secure; SameSite=Lax` + CSRF double soumission ; `POST /auth/logout` efface les cookies (la révocation globale par `tokenVersion` reste portée par changement de mot de passe) |
| F-04-2 | A04 | Jeton non lié à l'appareil, pas de rotation ; audiences correctes | Faible | `backend/utils/sessionToken.js:12-21` | Accepté ; documenter la durée comme choix assumé |
| F-04-3 | A04 | Données personnelles (adresses, e-mails) en clair en base | Faible | `backend/models/User.js` (`shippingAddress`), modèles commandes | Chiffrement au repos (MySQL/disque) ou colonnes chiffrées pour l'adresse |
| F-05-1 | A05 Injection | Injection de formules CSV dans l'export des retours | Moyenne | `backend/utils/returns/service.js:1355-1358`, route `backend/routes/returns.js:275-308` | Préfixer `'` les cellules commençant par `= + - @` (comme `donationPlans`) |
| F-05-2 | A05 | Injection de formules CSV dans l'export Mystery Box | Moyenne | `backend/routes/mysteryBox.js:857-860`, `878-921` | Même correctif ; nom/ville/adresse sont saisis par l'acheteur |
| F-05-3 | A05 | Corps d'avis non borné (jusqu'à 2 Mo) et sans limite dédiée | Faible | `backend/routes/storyPlatform.js:1762-1781`, `1805-1824` | Tronquer `body` (ex. 4 000 car.) et limiter par utilisateur |
| F-06-1 | A06 Conception | `POST /story-requests` public, sans anti-bot, champs non bornés | Moyenne | `backend/routes/storyPlatform.js:1826-1845` ; seule limite globale `backend/index.js:54-59` | Limiteur dédié (ex. 5/h/IP) + longueurs maximales + honeypot/CAPTCHA |
| F-06-2 | A06 | Avis sans limite par utilisateur ni anti-doublon | Moyenne | `backend/routes/storyPlatform.js:1762`, `1805` | Un avis par (utilisateur, histoire/livre) + limite horaire |
| F-06-3 | A06 | `POST /reminders` : nombre de rappels et `metadata` non bornés | Faible | `backend/routes/storyPlatform.js:2305-2329` | Plafonner à un rappel actif par utilisateur, valider `metadata` |
| F-07-1 | A07 Authentification | Pas de verrouillage par compte côté lecteur ; seule la limite 10/15 min par IP | Moyenne | `backend/routes/roleAuthentication.js:258-280`, `backend/index.js:88` | Compteur d'échecs par compte + délai progressif (comme l'admin, `:665-707`) |
| F-07-2 | A07 | Énumération d'adresses e-mail sur l'inscription et la vérification | Moyenne | `backend/routes/roleAuthentication.js:155-174` (409 « déjà associée »), `:425-448` (400 vs 409), `backend/utils/emailAuthentication.js:64-70` | Réponse 202 générique dans les deux cas, envoi d'e-mail seulement si le compte existe |
| F-07-3 | A07 | Pas de révocation serveur au logout ; jeton valide jusqu'à 3 jours | Faible | `backend/utils/sessionToken.js:20` | **Partiel** : `POST /auth/logout` efface les cookies de session ; incrémenter `tokenVersion` si une révocation multi-appareils est souhaitée |
| F-08 | A08 Intégrité | Aucune faille identifiée — voir §3.8 | — | — | — |
| F-09-1 | A09 Journalisation | Échecs de connexion non journalisés : aucune alerte en cas de force brute | Moyenne | `backend/routes/roleAuthentication.js:258-280` (lecteur), `:665-707` (admin) | `logSecurityEvent` sur échec, agrégation par IP/compte, alerte au seuil |
| F-09-2 | A09 | Journalisation de l'objet d'erreur Sequelize complet (SQL + valeurs liées) | Moyenne | `backend/index.js:136` (`console.error('Erreur API :', error)`) | Journaliser `name`, `code`, `message` et un identifiant de corrélation, jamais l'objet brut |
| F-09-3 | A09 | IP des événements de sécurité issue de `X-Forwarded-For` non validé | Faible | `backend/utils/securityEvents.js:5-7` | Dériver de `req.ip` (après F-02-1) et ne pas lire l'en-tête directement |
| F-09-4 | A09 | Aucun journal d'accès HTTP structuré | Faible | `backend/index.js` (pas de middleware de log) | Ajouter un log d'accès JSON avec `requestId` |
| F-10-1 | A10 Conditions exceptionnelles | `void releaseDownload(...)` sans `.catch()` dans un callback `close` | Moyenne | `backend/routes/storyPlatform.js:1417`, `:1439` | `releaseDownload(...).catch(() => {})` |
| F-10-2 | A10 | Pas de gestion `unhandledRejection`/`uncaughtException`, pas d'arrêt gracieux, pas de timeout HTTP/SQL explicite | Faible | `backend/index.js:142-152`, `backend/config/database.js:9-17` | Ajouter les handlers + `server.requestTimeout` + timeout de requête Sequelize |
| F-10-3 | A10 | `errorStatus` propage `error.status` sans contrôle de plage | Faible | `backend/utils/apiErrors.js:158-163` | Normaliser sur 400-599 |

**Synthèse :** 1 critique, 5 élevées, 12 moyennes, 14 faibles. Les deux risques les plus concrets sont **les dépendances vulnérables (A03)** et **l'injection de formules CSV (A05)** ; aucune faille de contrôle d'accès exploitable n'a été trouvée.

---

## 3. Détail par catégorie

### 3.1 A01 — Contrôle d'accès défaillant : **non constaté**

Aucun cas de BOLA/IDOR, de BFLA, d'accès depuis un compte suspendu ni de SSRF n'a été identifié.

**Preuves de propriété (BOLA/IDOR)** — toutes les ressources « moi » sont filtrées par `req.user.id` :

- Commandes : `loadOrderForUser` filtre `{ id, userId }` — `backend/routes/payments.js:135` ; routes `/orders/:id`, `/orders/:id/status` — `:2123`, `:2148`.
- Sessions Stripe : `{ stripeCheckoutSessionId, userId }` sur commande, abonnement, don récurrent et don — `backend/routes/payments.js:2162`, `2182`, `2187`, `2191`.
- Abonnements : `{ id, userId }` — `backend/routes/payments.js:2228-2240`, `2242-2260`.
- Retours : `loadOrder(..., { userId })`, `getReturnRequest(id, { userId })`, `loadForUpdate(..., { userId })` — `backend/utils/returns/service.js:72-74`, `719-721`, `749-751`.
- Achats Mystery Box : `{ id, userId }` — `backend/routes/mysteryBox.js:191-195`.
- Certificats : `{ id, userId }` — `backend/routes/storyPlatform.js:1721-1724`.
- Tentatives de quiz : `{ id, quizId, userId }` — `backend/routes/storyPlatform.js:1539-1541`.
- Progression de lecture : `{ userId, storyId }` — `backend/routes/storyPlatform.js:2517-2520`, `2586-2594`.
- Médias privés créés par un éditeur : `media.uploadedBy !== req.user.id` → 404 — `backend/routes/storyPlatform.js:4118-4120`, `:4158-4160`.
- Téléchargements : jeton haché, lié à `userId`, verrouillé en transaction, usage unique — `backend/utils/downloadTokens.js:27-60`.

**Preuves de contrôle de rôle (BFLA)** :

- Audience séparée : un jeton admin est refusé sur les routes publiques et inversement — `backend/middleware/authorization.js:17-26` ; `aud` fixé à la création — `backend/utils/sessionToken.js:12-20`.
- `allowRoles` avec extension explicite `SUPER_ADMIN → ADMIN` — `backend/middleware/authorization.js:46-55`.
- Rôles par routeur : `contentEditors = ADMIN, SUPER_ADMIN, EDITOR` (`storyPlatform.js:124`), `reviewers = ADMIN, REVIEWER` (`:125`), `publishers = ADMIN, SUPER_ADMIN` (`:126`), `admins` sur tous les routeurs d'argent (`payments.js:78`, `returns.js:19`, `mysteryBox.js:43`, `badges.js:25`, `donationPlans.js:27`, `security.js:6`).
- Escalade bloquée : impossible de modifier son propre rôle ou celui d'un `SUPER_ADMIN` — `backend/routes/roleAuthentication.js:773-788` ; l'approbation d'admin est réservée au `SUPER_ADMIN` — `:745`.
- Compte suspendu : `user.status !== 'ACTIVE'` et `claims.status !== user.status` → 401 à **chaque** requête — `backend/middleware/authorization.js:12`.
- Changement de mot de passe obligatoire forcé — `backend/middleware/authorization.js:28`.

**SSRF :** aucun appel sortant vers une URL fournie par l'utilisateur. Les seuls `fetch` du dépôt sont dans les tests ; le backend utilise le SDK Stripe (`backend/utils/stripe.js`) et le stockage local (`backend/utils/documentStorage.js`) ; les fichiers privés sont servis par les routes authentifiées du projet. `media.externalUrl` est renvoyé au client, jamais récupéré côté serveur (`storyPlatform.js:1462`).

**Ce qui n'est pas couvert (défense en profondeur, pas des failles) :**

- OBS-01 : `/admin/money/donation-campaigns` (GET/POST/PATCH) existe dans deux routeurs ; `donationPlans` étant monté avant `storyPlatform` (`backend/index.js:130-131`), les routes de `storyPlatform.js:2150-2213` sont inatteignables. Risque : une future correction appliquée à la mauvaise copie.
- OBS-02 : la prévisualisation éditoriale (`backend/middleware/authorization.js:23-27`) autorise un jeton admin sur toute URL `GET` contenant `/stories/...`.

### 3.2 A02 — Mauvaise configuration de sécurité : **constaté**

**Constaté**

- **F-02-1 (moyenne)** — `trust proxy` absent. `backend/index.js` ne contient aucun `app.set('trust proxy', ...)`. Derrière un reverse proxy (le serveur écoute sur `0.0.0.0`, `index.js:146`), `req.ip` est l'IP du proxy : les limiteurs par IP (`index.js:54-100`) deviennent un quota **global** (10 connexions / 15 min pour tout le site → verrouillage collectif), et `X-Forwarded-For` est lu tel quel pour les événements de sécurité (`backend/utils/securityEvents.js:5-7`), donc forgeable.
- **F-02-2 (faible)** — `GET /api/v1/openapi.json` et `/api/v1/docs` sont publics et décrivent toutes les routes admin et leurs schémas — `backend/index.js:118-119`.
- **F-02-3 (faible)** — `http://localhost:8080` et `http://localhost:8081` sont ajoutés aux origines autorisées sans condition d'environnement — `backend/index.js:25-26`, `30-34`.
- **F-02-4 (faible)** — sans en-tête `Origin`, la callback renvoie `{ origin: true }` — `backend/index.js:38`. Sans cookies (authentification par `Bearer`), l'impact est limité.
- **F-02-5 (faible)** — pas de CSP : aucun manifeste d'hébergement dans le dépôt, et `index.html` / `index.admin.html` n'ont pas de `meta http-equiv="Content-Security-Policy"`.

**Non constaté**

- Mode debug : pas de `NODE_ENV=development` forcé ; Sequelize en `logging: false` — `backend/config/database.js:12` ; `x-powered-by` désactivé — `backend/index.js:23` ; `helmet()` actif — `:35`.
- Comptes ou mots de passe par défaut : `backend/scripts/seed-superadmin.js:15-24` exige un mot de passe de 14+ caractères, `mustChangePassword: true` (`:47`), et efface le secret du `.env` après création (`:80-82`) ; `backend/scripts/reset-superadmin.js:17-19` refuse de s'exécuter hors production ; `backend/utils/seedAdmin.js:9-11` refuse sans variables d'environnement.
- Dossiers exposés : seul `/uploads/public` est servi statiquement (`backend/index.js:109-113`) ; `backend/private_uploads/` est ignoré par Git (`.gitignore:14`) et servi uniquement par des routes authentifiées (`storyPlatform.js:1475-1494`) ; `localStoragePath` bloque la traversée (`backend/utils/documentStorage.js:92-101`).
- Messages d'erreur détaillés : toute réponse ≥ 500 est remplacée par un message générique — `backend/utils/apiErrors.js` (`apiErrorResponse`, branche `status >= 500`).
- Droits cloud/DB : non vérifiables depuis le dépôt (voir §5).

### 3.3 A03 — Défaillances de la chaîne d'approvisionnement : **constaté**

`npm audit --omit=dev` sur `backend/` : **12 vulnérabilités — 1 critique, 6 élevées, 5 modérées** (165 dépendances de production). Sur la racine : 3 (1 élevée, 2 modérées).

| Paquet installé | Gravité | Avis (exemple) | Correctif |
|---|---|---|---|
| `proxy-addr@2.0.7` | **Critique** | GHSA-jqcg-44mw-7w3h — usurpation d'IP via sous-réseau IPv6 mappé | ≥ 2.0.8 (`npm audit fix`) |
| `sequelize@6.37.7` | Élevée | GHSA-6457-6jrx-69cr — SQLi via type de cast JSON | version corrigée > 6.37.7 |
| `mysql2@3.16.0` | Élevée | GHSA-3f6p-5ww8-9rcr, GHSA-rgwj-5xj2-c3m3 | ≥ 3.22.0 |
| `nodemailer@6.10.1` | Élevée | 26 avis (GHSA-mm7p-fcc7-pg87, GHSA-268h-hp4c-crq3, …) | **corrigé le 3 déc. : 10.6.3** |
| `body-parser@1.20.4` | Élevée | GHSA-v422-hmwv-36x6, GHSA-27r3-jxmh-p828 | ≥ 1.20.9 |
| `path-to-regexp@0.1.12` | Élevée | GHSA-37ch-88jc-xwx2 — ReDoS avec plusieurs paramètres de route | ≥ 0.1.13 |
| `lodash@4.17.21` | Élevée | GHSA-r5fr-rjxr-66jc, GHSA-xxjr-mmjv-4gpg | version corrigée |
| `qs@6.14.1`, `uuid@8.3.2`, `dottie`, `moment` | Modérée | DoS / prototype pollution / traversée de chemin | `npm audit fix` |
| `react-router@6.x`, `react-router-dom`, `@remix-run/router` | Élevée / Modérée | GHSA-wrjc-x8rr-h8h6, GHSA-2j2x-hqr9-3h42, GHSA-jjmj-jmhj-qwj2 | 7.18.3+ |

**Réserve d'exploitabilité :**

- `proxy-addr` n'est réellement atteignable que si `trust proxy` est activé (→ devient critique après correction de F-02-1). C'est pourquoi les deux doivent être traités ensemble.
- `sequelize` : aucun `cast(` ni `sequelize.query` avec entrée utilisateur dans les routes (les requêtes SQL brutes sont dans `backend/migrations/`, avec littéraux ou `replacements`). Pas d'exploit identifié, dépendance vulnérable malgré tout.
- `nodemailer` : les destinataires viennent de la base (e-mails validés par zod), les sujets passent par `safeVariables` (CRLF retirés, `backend/utils/email.js:64-69`) et aucun `raw`, `envelope` ou `replyTo` utilisateur n'est utilisé. La majorité des avis n'est donc pas atteignable aujourd'hui, mais la version n'est plus maintenue.

**Autres constats**

- F-03-6 (moyenne) : pas de `.github/workflows`, donc pas d'audit de dépendances ni de tests bloquants avant déploiement.
- Aucun `preinstall`/`postinstall` dans `backend/package.json` ni `package.json` ; lockfiles présents (`backend/package-lock.json`, `package-lock.json`) ; pas d'image de conteneur ni d'extension tierce dans le dépôt.

### 3.4 A04 — Défaillances cryptographiques : **constaté**

**Constaté**

- **F-04-1 (moyenne)** — le jeton de session est stocké en `localStorage` (`src/lib/api.ts:84-104`) et envoyé en `Bearer` (`:126`). Toute XSS exploitable = vol immédiat du jeton. Durée de vie 3 jours pour un lecteur, 3 heures pour un admin (`backend/utils/sessionToken.js:20`). Il n'existe aucune route de déconnexion côté serveur : la révocation n'a lieu qu'au changement de mot de passe via `tokenVersion` (`backend/middleware/authorization.js:13`).
- **F-04-2 (faible)** — jeton non lié à l'appareil, sans rotation de refresh token.
- **F-04-3 (faible)** — `shippingAddress` et les e-mails sont stockés en clair (`backend/models/User.js`) ; le chiffrement dépend de MySQL et du disque, non vérifiable ici.

**Correctement protégé**

- Mots de passe : PBKDF2-SHA512, 310 000 itérations, sel aléatoire 16 octets — `backend/utils/security.js:6-12` ; comptes privilégiés en bcrypt coût 12 — `:14-16` ; comparaison à temps constant — `:26`.
- Codes OTP : `crypto.randomInt` (CSPRNG) — `backend/utils/emailAuthentication.js:10-11` ; stockage HMAC-SHA256 avec secret dédié, distinct de `JWT_SECRET` — `:14-27`.
- Jetons de téléchargement : `crypto.randomBytes(32)`, hachés SHA-256 en base, TTL 300 s, usage unique — `backend/utils/downloadTokens.js:6-11`, `27-60`.
- Réinitialisation admin : jeton 32 octets haché SHA-256, usage unique, 15 min — `backend/routes/roleAuthentication.js:832-840`, `873-903`.
- Secrets : longueur minimale imposée (`sessionToken.js:6`, `emailAuthentication.js:15-27`), `.env` ignoré (`.gitignore:11-14`), `.env.example` ne contient que des URLs publiques.
- Codes de vérification e-mail : `verificationSchema` impose 6 à 8 chiffres — `backend/middleware/validation.js:22-25`.

### 3.5 A05 — Injection : **constaté**

**Constaté**

- **F-05-1 (moyenne)** — `toCsv` n'échappe que les guillemets, sans neutraliser les préfixes de formule : `backend/utils/returns/service.js:1355-1358`. L'export `/admin/returns/export.csv` (`backend/routes/returns.js:275-308`) contient le nom du client, son e-mail, le motif de retour et le numéro de suivi — le motif est saisi par l'utilisateur. Un tableur ouvrant le fichier exécuterait `=HYPERLINK(...)` ou `=cmd|...`.
- **F-05-2 (moyenne)** — même défaut dans `csvCell` : `backend/routes/mysteryBox.js:857-860`, utilisé par `/admin/mystery-boxes/:id/export.csv` (`:878-921`) avec nom, ville, adresse et téléphone saisis par l'acheteur.
- **F-05-3 (faible)** — `POST /stories/:id/reviews` et `/books/:id/reviews` : `title` est tronqué à 255 caractères mais `body` n'est pas borné (`backend/routes/storyPlatform.js:1762-1781`, `1805-1824`), dans la limite du corps JSON de 2 Mo (`index.js:114`).

À noter : l'export des dons fait correctement le travail (`backend/routes/donationPlans.js:619-624` préfixe `'` pour `= + - @`), ce qui contredit l'affirmation générale de `SECURITY.md` (§ « Tamper tests », point 14) appliquée à tous les exports.

**Non constaté**

- **SQL/NoSQL** : accès exclusivement via Sequelize, entrées validées par zod (`.strict()` sur les schémas sensibles, ex. `backend/routes/cart.js:27-40`). Aucun `sequelize.query` avec interpolation dans les routes ; les appels bruts sont dans `backend/migrations/` avec littéraux ou `replacements` (`backend/migrate.js:77`).
- **Commandes système** : aucun `child_process`, `exec`, `spawn` ni `eval` dans le backend (recherche sur tout `backend/`).
- **XSS** : aucun `dangerouslySetInnerHTML` dans `src/`. Le seul `innerHTML`/`document.write` est la fenêtre d'impression admin (`src/pages/stories/AdminMysteryBoxPages.tsx:2460`) et chaque interpolation passe par `escapeHtml`.
- **Injection d'en-têtes e-mail** : `safeVariables` retire les retours à la ligne — `backend/utils/email.js:64-69` ; les adresses destinataires proviennent de la base après validation zod (`backend/middleware/validation.js:9-16`).
- **Injection dans les emails** : les corps de modèles sont rédigés par des admins ; les variables sont échappées par `textToEmailHtml`.

**Non applicable** : désérialisation de formats binaires, moteur de template exposé à l'utilisateur.

### 3.6 A06 — Conception non sécurisée : **constaté**

**Constaté**

- **F-06-1 (moyenne)** — `POST /api/v1/story-requests` est public (`backend/routes/storyPlatform.js:1826-1845`), sans limitateur dédié, sans anti-bot, et sans longueur maximale sur `title`, `description`, `source`, `contactEmail`. Seule la limite globale de 300 requêtes / 15 min s'applique (`backend/index.js:54-59`). Remplissage de base et pollution de la file de modération.
- **F-06-2 (moyenne)** — aucun contrôle d'unicité ni limite de fréquence sur les avis : un compte peut publier des milliers d'avis `pending` pour la même histoire (`backend/routes/storyPlatform.js:1762`, `1805`). Astroturfing et charge de modération.
- **F-06-3 (faible)** — `POST /reminders` accepte un nombre illimité de rappels futurs avec `metadata` libre (`backend/routes/storyPlatform.js:2305-2329`), ce qui alimente la file d'e-mails (`utils/emailQueue.js`). Seul le code `continue_reading` est accepté (bon point).

**Correctement protégé (règles métier côté serveur)**

- Prix, remises, total, devise et livraison recalculés serveur ; champs inconnus rejetés par zod strict — `backend/routes/cart.js:27-40`, `backend/routes/payments.js` (schémas) ; `SECURITY.md` documente la matrice.
- Machine à états des commandes — `backend/utils/orderState.js` ; transitions refusées (fulfillment arrière, double remboursement).
- Séquence de lecture imposée serveur : on ne peut pas marquer la partie N sans la N-1, ni sans droit d'accès — `backend/routes/storyPlatform.js:2586-2620`.
- Quiz : notation, points et chronomètre calculés côté serveur, réponses hors quiz rejetées — `backend/routes/storyPlatform.js:1535-1590`.
- Progression et badges : progression envoyée par le client, mais revalidée (appartenance à l'histoire, accès, séquence) avant attribution — `:2586-2635`.
- Concurrence : verrous `FOR UPDATE` sur OTP, jetons de téléchargement et quotas — `backend/utils/emailAuthentication.js` via `consumeCode`, `backend/utils/downloadTokens.js:27-60`.

### 3.7 A07 — Défaillances d'authentification : **constaté**

**Constaté**

- **F-07-1 (moyenne)** — la connexion lecteur n'a aucun verrouillage par compte : `backend/routes/roleAuthentication.js:258-280` vérifie le mot de passe sans compteur d'échecs. La seule protection est `authenticationRateLimit` (10 / 15 min **par IP**, `backend/index.js:88`), contournable par un attaquant distribué ou par rotation d'IP.
- **F-07-2 (moyenne)** — énumération de comptes :
  - `POST /reader/auth/register/request-code` renvoie 409 avec un message explicite « déjà associée à un compte » (`roleAuthentication.js:155-174` → `assertUnusedEmail`, `backend/utils/emailAuthentication.js:64-70`) ;
  - `POST /auth/email/request-code` distingue 400 (« impossible de démarrer ») et 409 (« déjà vérifiée ») — `roleAuthentication.js:425-448`.
  En revanche, la réinitialisation est volontairement générique (`:282-305`), ce qui montre que le modèle existe déjà dans le code.
- **F-07-3 (faible)** — pas de route de déconnexion : le jeton reste valide jusqu'à expiration (3 jours lecteur), la révocation n'arrivant qu'au changement de mot de passe — `backend/utils/sessionToken.js:20`, `backend/middleware/authorization.js:13`.

**Correctement protégé**

- OTP : 6 chiffres lecteur / 8 chiffres admin, HMAC-SHA256, 5 / 3 tentatives, expiration 10 min, anti-renvoi 60 s, `verifiedAt`/`consumedAt` contrôlés, comparaison à temps constant — `backend/utils/emailAuthentication.js:4-48` ; consommation transactionnelle avec verrou — `backend/routes/roleAuthentication.js:139-157`.
- Connexion admin = mot de passe **puis** code e-mail (double facteur de fait), verrouillage après 5 échecs pendant 15 min — `backend/routes/roleAuthentication.js:665-707`.
- Session admin : audience `admin`, 3 h — `backend/utils/sessionToken.js:12-20` ; un jeton admin ne peut pas agir sur le site public — `backend/middleware/authorization.js:25-27`.
- Comptes suspendus refusés à chaque requête — `authorization.js:12` ; `mustChangePassword` forcé — `:28`.
- Invitation admin obligatoire avant création d'un compte privilégié, avec vérification du rôle et de l'e-mail — `roleAuthentication.js:602-620`.
- Politique de mot de passe : 12 caractères minimum à l'inscription, 14 + complexité pour les admins — `backend/middleware/validation.js:3-8`, `:9-16`.

### 3.8 A08 — Défaillances d'intégrité des logiciels et des données : **non constaté**

- **Webhooks signés** : `POST /api/v1/payments/webhook` monte `express.raw` **avant** `express.json` (`backend/index.js:107` vs `:114`), vérifie la signature Stripe (`backend/routes/payments.js:1289-1291`, `:1293-1318`), journalise un `SecurityEvent` critique en cas d'échec (`:1310-1316`) et rend le traitement idempotent via `ProcessedWebhookEvent` (`:1344-1352`). Le montant et la devise sont revérifiés (`SECURITY.md`, tests `backend/tests/stripe-webhook.test.js`).
- **Fichiers vérifiés** : type MIME réel détecté par signature binaire (PDF, MP4, WebM, PNG, JPEG, WebP) et comparé au type déclaré — `backend/utils/documentStorage.js:215-247`, appelé à la finalisation `backend/routes/storyPlatform.js:4162-4175` ; taille maximale contrôlée deux fois (multer + métadonnées) ; images publiques retraitées par `sharp` et ré-encodées en WebP, ce qui élimine les charges embarquées — `backend/utils/publicImages.js:34-110`.
- **Scripts externes** : aucun. `index.html` ne charge que des polices et assets locaux, pas de CDN ni de script tiers, donc pas de SRI à auditer.
- **Mises à jour** : pas de mécanisme d'auto-update applicatif.
- **Désérialisation** : JSON uniquement, pas de `pickle`/`unserialize`.

Seule réserve : l'absence d'automatisation des mises à jour de dépendances (cf. F-03-6), qui est un problème de processus et non d'intégrité à l'exécution.

### 3.9 A09 — Défaillances de journalisation et d'alerte : **constaté**

**Constaté**

- **F-09-1 (moyenne)** — les échecs d'authentification ne produisent ni `SecurityEvent` ni `AuditLog` : `backend/routes/roleAuthentication.js:258-280` (lecteur) et `:665-707` (admin) se contentent d'incrémenter des compteurs. Aucune alerte ne part en cas de force brute ; le mécanisme d'alerte existe pourtant (`backend/utils/securityEvents.js:38-45`, `47-77`).
- **F-09-2 (moyenne)** — `console.error('Erreur API :', error)` (`backend/index.js:136`) sérialise l'erreur Sequelize complète, y compris le texte SQL et les valeurs liées. Un échec d'insertion utilisateur peut donc écrire un hachage de mot de passe, une adresse ou un jeton dans les logs.
- **F-09-3 (faible)** — `requestIp` lit `req.headers['x-forwarded-for']` sans validation (`backend/utils/securityEvents.js:5-7`) : l'IP enregistrée dans les événements de sécurité est forgeable par le client.
- **F-09-4 (faible)** — aucun middleware de journal d'accès (pas de `morgan`, `pino-http` ou équivalent) : les 4xx/5xx ne laissent de trace que par les `console.error` ponctuels.

**Correctement protégé**

- Journal d'audit applicatif pour les actions sensibles : `recordAudit` (`backend/utils/audit.js:3-15`) appelé sur les remboursements, changements de rôle, approbations, publications, réinitialisations, uploads (`roleAuthentication.js:745-757`, `773-788`, `828-860`, `storyPlatform.js:2914-2968`, `4009-4020`, `donationPlans.js:586-599`).
- Événements de sécurité typés avec sévérité et métadonnées : tentatives de téléchargement sans droit, jeton invalide, signature Stripe invalide — `backend/routes/storyPlatform.js:1320-1326`, `:1351-1357`, `backend/routes/payments.js:1311-1319`.
- Alerte e-mail immédiate pour `high`/`critical`, envoyée à `SECURITY_ALERT_EMAIL` et aux comptes admin — `backend/utils/securityEvents.js:38-77`.
- Consultation admin filtrée et non mise en cache — `backend/routes/security.js:8-56`.
- Journal des téléchargements (utilisateur, livre, IP, user-agent) — `backend/routes/storyPlatform.js:1364-1371`.
- Aucun jeton, mot de passe ou code OTP n'est journalisé en clair (hors F-09-2).

### 3.10 A10 — Mauvaise gestion des conditions exceptionnelles : **constaté**

**Constaté**

- **F-10-1 (moyenne)** — `void releaseDownload(...)` dans un écouteur `close` sans `.catch()` : `backend/routes/storyPlatform.js:1417` et `:1439`. Si la requête SQL échoue, la promesse rejetée n'est pas gérée ; depuis Node 15, cela termine le processus. Une panne base pendant un téléchargement interrompu peut donc faire tomber l'API.
- **F-10-2 (faible)** — pas de `process.on('unhandledRejection')`, ni `uncaughtException`, ni arrêt gracieux (`SIGTERM`) — `backend/index.js:142-152` ; pas de `server.requestTimeout` ni de timeout de requête Sequelize explicite (`backend/config/database.js:9-17`, `acquire: 30000` seulement pour le pool).
- **F-10-3 (faible)** — `errorStatus` renvoie `error.status` sans vérifier qu'il s'agit d'un code HTTP valide (`backend/utils/apiErrors.js`, fonction `errorStatus`) : une erreur portant `status: 200` produirait une réponse incohérente.

**Non constaté (pas de fail-open)**

- `authenticate` échoue **fermé** : toute anomalie renvoie 401 ou passe en erreur 500, jamais un accès — `backend/middleware/authorization.js:8-33`.
- `optionalAuthenticate` n'ouvre l'accès que si l'en-tête `Authorization` est totalement absent ; un en-tête invalide est rejeté — `backend/middleware/authorization.js:41-43`.
- `canAccessMedia` initialise `accessible = isPrivileged(user)` puis n'ouvre que sur vérification positive — `backend/routes/storyPlatform.js:639-670`.
- Les médias sans rattachement (ni livre, ni histoire, ni partie) restent inaccessibles aux non-privilégiés.
- Les erreurs 5xx sont remplacées par un message générique (`backend/utils/apiErrors.js`, branche `status >= 500`).
- Le webhook renvoie 500 en cas d'échec pour déclencher le rejeu Stripe, sans laisser de transaction ouverte (`backend/routes/payments.js:1362-1375`).
- Timeouts explicites côté Stripe : `timeout: 10000`, `maxNetworkRetries: 2` — `backend/utils/stripe.js:9`.
- Schedulers protégés par un drapeau `running` et un `try/catch/finally` — `backend/index.js:154-243`.

---

## 4. Ce qui est correctement protégé (synthèse)

1. **Autorisation par propriété systématique** : chaque ressource personnelle est filtrée par `userId` dans la requête SQL, pas après coup — commandes, retours, achats Mystery Box, certificats, tentatives de quiz, progression, bibliothèque. Aucun IDOR trouvé.
2. **Séparation stricte des audiences** : `aud: 'client' | 'admin'`, plus `tokenVersion` et `status` comparés à la base à chaque requête (`backend/middleware/authorization.js:12-24`). Un jeton volé devient inutile après changement de mot de passe ou suspension.
3. **Contenus payants réellement protégés** : le détail d'une histoire ne renvoie jamais le contenu d'une partie verrouillée (`storyPlatform.js:920-928`, commentaire explicite et code conforme) ; les clés de stockage sont retirées de toutes les réponses publiques (`:1186`, `:1216`) ; les PDF passent par des URL signées de 300 s ou des jetons à usage unique.
4. **Double facteur de fait sur l'administration** : mot de passe + code e-mail, verrouillage temporaire, invitations nominatives, mot de passe initial à changer.
5. **Cryptographie saine** : PBKDF2 310 000 itérations, bcrypt 12 pour les comptes privilégiés, comparaisons à temps constant, CSPRNG partout (`randomInt`, `randomBytes`), OTP hachés en HMAC, jetons de téléchargement hachés en SHA-256.
6. **Webhook Stripe exemplaire** : corps brut, vérification de signature avant tout parsing, idempotence par identifiant d'événement, vérification du montant et de la devise, événement de sécurité critique en cas de signature invalide.
7. **Validation d'entrée rigoureuse** : zod avec `.strict()` sur les paiements et le panier, refus des champs inconnus, bornes sur les quantités et les montants, validation de l'appartenance des entités liées (campagne/offre/article).
8. **Anti-abus de base solide** : limitateurs dédiés sur l'authentification, l'envoi de codes, les paiements, le panier, les dons et les téléchargements, en plus de la limite globale.
9. **Traçabilité des actions sensibles** : `AuditLog` + `SecurityEvent` + alerte e-mail sur les événements `high`/`critical`.
10. **Hygiène de configuration** : `helmet`, `x-powered-by` désactivé, secrets à longueur minimale vérifiée, `.env` et `private_uploads/` ignorés par Git, pas de compte ni de mot de passe par défaut.

---

## 5. Ce que je n'ai pas pu vérifier

| Sujet | Raison | Ce qu'il faudrait |
|---|---|---|
| `trust proxy` et exposition réelle | Le manifeste de déploiement (nginx, Caddy, Vercel, Docker) n'est pas dans le dépôt | Confirmer l'architecture réseau, puis tester `req.ip` derrière le proxy |
| TLS / HSTS / redirection HTTPS | Idem : aucune configuration d'hébergement versionnée | Vérifier les en-têtes sur l'environnement réel |
| CSP et en-têtes du SPA | Servis par l'hébergeur statique, hors dépôt | Contrôler les en-têtes de réponse de l'origine publique |
| Valeurs réelles des secrets | `backend/.env` existe mais n'a pas été lu (bonne pratique) | Vérifier rotation, entropie, séparation `JWT_SECRET` / `OTP_HASH_SECRET` |
| Droits de la base | Aucune configuration IaC dans le dépôt | Auditer les `GRANT` MySQL |
| Secrets Stripe | Tableau de bord Stripe | Vérifier l'endpoint webhook, les événements autorisés, les clés par environnement |
| SMTP | Configuration non versionnée | Vérifier STARTTLS/TLS et le compte d'envoi |
| Rôles et statuts réels des comptes | Nécessite la base de production | Requête de contrôle : comptes `SUPER_ADMIN`, comptes `PENDING` anciens, comptes `SUSPENDED` avec jetons actifs |
| Exploitabilité réelle des avis `npm audit` | Analyse statique seule, pas de test d'intrusion | Dynamic Application Security Testing sur un environnement de recette |
| `routes/storyPlatform.js` et `routes/payments.js` intégralement | Lus par extraits ciblés (7 135 lignes à eux deux), pas ligne à ligne | Relecture complète des deux fichiers si le budget le permet |
| Tests existants | Non exécutés (phase 1, pas de modification) | Lancer `node --test` dans `backend/` et `vitest run` à la racine pour vérifier que la suite couvre les invariants cités |

---

## 6. Ordre de correction proposé (après relecture)

1. **F-03-1 + F-02-1** — `npm audit fix` sur `backend/`, puis `app.set('trust proxy', 1)` correctement cadré. À traiter ensemble : l'avis `proxy-addr` devient réellement exploitable une fois le proxy de confiance activé.
2. **F-03-2 à F-03-5** — montée des dépendances (dont `nodemailer` en majeure), avec `path-to-regexp` en priorité car plusieurs routes ont deux paramètres.
3. **F-05-1 / F-05-2** — neutralisation des formules CSV dans les deux exports, en réutilisant l'implémentation déjà correcte de `donationPlans.js`.
4. **F-10-1** — `.catch()` sur les deux `releaseDownload` (un rejet non géré peut tuer le processus).
5. **F-02-2, F-04-1, F-07-1, F-07-2, F-09-1, F-09-2** — durcissement (doc non publique, jeton en cookie `HttpOnly` ou révocation, verrouillage par compte, réponses génériques, journalisation des échecs, logs sans objet brut).
6. **F-06-1, F-06-2, F-05-3** — limites et anti-abus sur les points d'entrée publics.
7. **Le reste (faible)** — hygiène, à traiter au fil de l'eau.

Chaque correction devra être accompagnée d'un test de non-régression ciblé, dans l'esprit des suites existantes (`backend/tests/authorization.test.js`, `backend/tests/stripe-webhook.test.js`, `backend/tests/content-access.test.js`).
