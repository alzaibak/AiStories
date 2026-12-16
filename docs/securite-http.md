# Sécurité HTTP — audit et configuration proposée (OWASP A02:2025 / A05:2021)

- **Projet** : Hakayat Islamiya / Islamic Stories — site `www.dipahnt.fr`, admin `admin.dipahnt.fr`,
  API `api.dipahnt.fr`.
- **Périmètre** : API Express (`backend/`), SPA publique et SPA d'administration (`src/`, `index.html`,
  `index.admin.html`, `dist/`, `dist-admin/`), fichiers servis (`public/`), configuration versionnée.
- **Date** : 3 décembre 2026 (mis à jour le 16 décembre 2026 : CSP appliquée).
- **Mode** : lecture du code **et mesure des en-têtes réellement émis** par une instance locale de l'API
  (`helmet@8.3.0`) et par les fichiers statiques versionnés. Aucune requête vers la pré-production ni la
  production.
- **Statut** : audit et proposition initiale ; les correctifs marqués **Appliqué** dans ce document ont été
  intégrés au dépôt. Les correctifs restants s'appliquent en pré-production d'abord.

---

## 1. Réglages actuels, mesurés

### 1.1 API — en-têtes réellement émis

Mesure locale : `require('./index')`, `GET /api/v1/health`, `app.use(helmet())` **sans options**
(`backend/index.js:42`).

```
content-security-policy: default-src 'self';base-uri 'self';font-src 'self' https: data:;
  form-action 'self';frame-ancestors 'self';img-src 'self' data:;object-src 'none';
  script-src 'self';script-src-attr 'none';style-src 'self' https: 'unsafe-inline';
  upgrade-insecure-requests
cross-origin-opener-policy: same-origin
cross-origin-resource-policy: same-origin
origin-agent-cluster: ?1
referrer-policy: no-referrer
strict-transport-security: max-age=31536000; includeSubDomains
vary: Origin
x-content-type-options: nosniff
x-dns-prefetch-control: off
x-download-options: noopen
x-frame-options: SAMEORIGIN
x-permitted-cross-domain-policies: none
x-xss-protection: 0
```

- `X-Powered-By` **absent** (`app.disable('x-powered-by')`, `backend/index.js:30`).
- En-tête `Server` **absent** (Node/Express n'en pose pas) ; l'hôte ou le reverse proxy peut en ajouter.
- `Permissions-Policy` **absent** de l'API (Helmet 8 ne le pose pas).
- La CSP de Helmet s'applique à **toutes** les réponses de l'API, y compris JSON et Swagger.
- 404 applicatif en JSON (`{ message: 'Route API introuvable.' }`), pas la page d'Express.

### 1.2 SPA publique — en-têtes versionnés, CSP appliquée

`public/_headers` est versionné et copié dans `dist/` (format Netlify / Cloudflare Pages) :

```
Strict-Transport-Security: max-age=31536000; includeSubDomains
X-Content-Type-Options: nosniff
Referrer-Policy: strict-origin-when-cross-origin
Permissions-Policy: camera=(), microphone=(), geolocation=(), usb=(), payment=(self), interest-cohort=()
Cross-Origin-Opener-Policy: same-origin
X-Frame-Options: DENY
Content-Security-Policy: default-src 'self'; base-uri 'self'; object-src 'none';
  script-src 'self' https://js.stripe.com https://*.js.stripe.com https://checkout.stripe.com;
  script-src-attr 'none'; style-src 'self' 'unsafe-inline';
  img-src 'self' data: blob: https://api.dipahnt.fr; font-src 'self';
  connect-src 'self' https://api.dipahnt.fr https://api.stripe.com https://checkout.stripe.com https://link.com https://*.link.com;
  media-src 'self' blob: https://api.dipahnt.fr;
  frame-src https://www.youtube-nocookie.com https://player.vimeo.com https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com https://checkout.stripe.com https://link.com https://*.link.com;
  form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests;
  report-uri https://api.dipahnt.fr/api/v1/csp-report
```

- **Appliquée depuis le 16 décembre 2026** : le navigateur bloque les sources hors politique.
- **Stripe embarqué** : les dons utilisent Checkout embarqué (`@stripe/stripe-js`), donc `js.stripe.com`,
  `*.js.stripe.com`, `hooks.stripe.com`, `checkout.stripe.com`, `api.stripe.com` et `link.com` sont
  autorisés. Les paiements de livres et d'abonnements restent des redirections.
- **Images et médias** : `img-src` et `media-src` n'autorisent plus tout `https:`. Les images et
  sous-titres externes sont validés côté serveur (`backend/utils/mediaOrigins.js`) contre les origines
  média autorisées : `https://api.dipahnt.fr`, `PUBLIC_MEDIA_BASE_URL`/`API_PUBLIC_URL` si configurées,
  et `MEDIA_ALLOWED_ORIGINS` pour un CDN éventuel. Les chemins téléversés restent servis par l'API
  (`'self'` et `https://api.dipahnt.fr`).
- **Collecte branchée** : `report-uri https://api.dipahnt.fr/api/v1/csp-report` dans les deux `_headers`,
  servi par `backend/routes/cspReports.js` (60 req/min, champs tronqués à 400 caractères, paramètres d'URL
  retirés). Voir §3.4.
- Cache : `index.html` en `max-age=0, must-revalidate`, `/assets/*` en `immutable` 1 an.

**`dist-admin/` reçoit désormais ses propres fichiers** : `public/_headers.admin` et `public/robots.admin.txt`
sont installés par `npm run build:admin` (plugin `admin-security-files` de `vite.admin.config.ts`) en
`dist-admin/_headers` et `dist-admin/robots.txt` (`Disallow: /`). Le build public retire ces deux sources de
`dist/` (plugin `remove-admin-only-sources`), pour ne pas les publier sur `www`.

Le même plugin applique une **liste blanche** à `dist-admin/` : seuls `_headers`, `robots.txt`,
`index.admin.html`, `assets/` et `brand/` survivent, tout le reste est supprimé après la copie. Une liste noire
aurait dû être maintenue à chaque ajout dans `public/` ; ici un fichier public ajouté demain ne peut pas
fuiter par oubli. Sont ainsi écartés `sitemap.xml`, `.well-known/security.txt` (dont le `Canonical` pointe
vers `www`), `theme-init.js`, `site.webmanifest` et `fonts/` (aucun `@font-face` dans le CSS de l'admin,
vérifié : 0 occurrence — 1,1 Mo évités). `brand/` reste indispensable : les icônes de `index.admin.html` y
pointent.

Chaque entrée supprimée est **journalisée** par le build (`this.warn`, ligne `[plugin admin-security-files]`,
avec la liste triée des noms) : une sortie inattendue — manifeste, service worker, chunk produit ailleurs —
apparaît dans le journal au lieu de disparaître en silence, et doit être soit ajoutée à la liste blanche, soit
traitée comme une fuite.

Vérifié après build : `diff` identique entre `public/_headers.admin` et `dist-admin/_headers`, `robots.txt` en
`Disallow: /`, les quatre icônes de `index.admin.html` présentes dans `dist-admin/brand/`, une sonde
`public/zz-allowlist-probe.txt` ajoutée avant build **absente** de `dist-admin/`, et `dist/` (site
public) inchangé — il conserve `sitemap.xml`, `.well-known/security.txt`, `theme-init.js`, `site.webmanifest`
et `fonts/`.

### 1.3 HTTPS

- Aucune redirection HTTP→HTTPS ni gestion de certificat dans le dépôt : tout repose sur l'hébergeur / le
  reverse proxy (documenté dans `README.md`, non versionné donc non auditable ici).
- `upgrade-insecure-requests` est présent dans les deux politiques (API et site).
- HSTS est posé **sur l'API** (1 an, `includeSubDomains`) et **sur le site** via `_headers` ; il n'a
  d'effet que si l'hôte sert réellement le site en HTTPS et propage les en-têtes.

### 1.4 CORS — mesuré

`backend/index.js` : liste explicite issue de `CLIENT_URL` + `ADMIN_URL`, origines admin distinctes
pour `/api/admin` et `/api/v1/admin`, `/api/v1/auth/me` et `/api/v1/auth/logout` acceptés pour les deux.

Mesures sur `GET /api/v1/health` :

| Origine envoyée | Résultat |
|---|---|
| `https://evil.example` | **aucun** `Access-Control-Allow-Origin` (bloqué) |
| `http://localhost:8080` | `Access-Control-Allow-Origin: http://localhost:8080` + `Access-Control-Allow-Credentials: true` + `Vary: Origin` |
| aucune | requête acceptée, aucun en-tête CORS `*` |

`credentials: true` n'est envoyé que pour une origine autorisée (liste stricte, jamais `*`). Les
**méthodes** et **en-têtes autorisés** sont explicites (dont `X-CSRF-Token`), avec `maxAge: 600`.

### 1.5 Cookies et CSRF

- **Cookie de session `stories_sid`** : JWT `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` en production
  (et `SameSite=None; Secure` pour les origines natives Capacitor), durée 3 jours lecteur / 3 h admin.
  Le JWT n'est plus renvoyé dans le JSON de connexion ni stocké dans `localStorage`.
- **Protection CSRF** : cookie `stories_csrf` + en-tête `X-CSRF-Token` (double soumission, comparaison à
  temps constant) obligatoire sur toute mutation authentifiée par cookie ; les requêtes `Bearer` en sont
  exemptées pour les clients API. Le jeton CSRF est renvoyé par la connexion, la vérification admin et
  `/auth/me`. `POST /auth/logout` efface les deux cookies ; le changement/réinitialisation de mot de passe
  les efface aussi.
- Le snapshot de profil hors ligne (`storiesUserSnapshot`) reste dans `localStorage` mais ne contient
  aucun jeton ; les anciennes clés `storiesToken`/`tenderingToken` sont purgées au chargement.

### 1.6 Contenu des pages

- **Aucun script inline** : le bloc de thème a été externalisé dans `public/theme-init.js`
  (`<script src="/theme-init.js">`, bloquant, sans `eval`), compatible `script-src 'self'`.
- **Aucune ressource tierce bloquante** : l'import Google Fonts a été retiré, les woff2 sont servis depuis
  `/fonts/` (`font-src 'self'` satisfait). Aucun script CDN → **SRI sans objet** pour l'instant.
- **Vidéos** : iframes `https://www.youtube-nocookie.com/embed/…` et `https://player.vimeo.com/video/…`.
- **Paiement** : Stripe Checkout par **redirection** (`checkoutUrl` renvoyé par l'API) ; aucun Stripe.js ni
  SDK PayPal dans le front. `js.stripe.com` **n'est pas nécessaire** aujourd'hui (voir §3.2).
- **Médias** : les images viennent de `https://api.dipahnt.fr` (`img-src` l'autorise) ; les vidéos servies
  par l'API utilisent la même origine mais `media-src` ne l'autorise pas encore.
- **Swagger** : `GET /api/v1/docs` est **public** et `swagger-ui-express` injecte un script inline ; avec la
  CSP par défaut de Helmet (`script-src 'self'`), la page est bloquée par le navigateur.

### 1.7 Erreurs et empreinte

- 4xx localisés et normalisés (`utils/apiErrors.js`), 5xx génériques (`SERVER_ERROR`), aucune pile, aucun
  chemin de fichier, aucun SQL dans la réponse. La journalisation serveur est assainie
  (`backend/utils/errorLogging.js`, voir `docs/secrets-dependances.md` S-4).
- Attention résiduelle : pour un statut 4xx, `apiErrorResponse` réutilise `error.message` ; un message
  technique porté par une erreur « 400 » fuiterait donc. À vérifier au cas par cas dans les routes.
- `/api/v1/openapi.json` expose `info.version` et **l'inventaire complet des routes**, sans authentification.

### 1.8 `robots.txt`, sitemap, `security.txt`

| Fichier | État mesuré |
|---|---|
| `public/robots.txt` | `Allow: /` + `Sitemap:`, **aucun `Disallow`** : les pages privées portent `X-Robots-Tag: noindex` (14 motifs dans `public/_headers`) |
| `public/sitemap.xml` | 33 URL, **aucune** URL privée (vérifié : 0 occurrence de `admin`, `cart`, `checkout`, `account`, `login`, `api/`) |
| `public/.well-known/security.txt` | `Contact: mailto:security@dipahnt.fr` — **adresse déclarée « à confirmer »**, boîte non vérifiée ; `Expires: 2027-12-31` ; `Policy:` pointe vers `/policy`, qui est la page de politique éditoriale, pas une politique de sécurité |
| `dist-admin/robots.txt` | `Allow: /` pour Googlebot, Bingbot, Twitterbot — hôte admin explorable |

---

## 2. Écarts, par gravité

### 2.1 Élevés

| # | Écart | État | Détail |
|---|---|---|---|
| H1 | **CSP non appliquée** | **Clos** | `public/_headers` et `public/_headers.admin` utilisent `Content-Security-Policy` depuis le 16 décembre 2026. Les origines légitimes (Stripe embarqué, API, vidéos, images externes) sont autorisées et vérifiées. |
| H2 | **En-têtes de l'admin non versionnés** | **Clos** | `public/_headers.admin` (HSTS 1 an, CSP appliquée, `nosniff`, `frame-ancestors 'none'`, `X-Frame-Options: DENY`) est installé dans `dist-admin/_headers` par `build:admin`, avec un `robots.txt` en `Disallow: /`. Reste à confirmer en préprod que l'hôte les sert réellement. |
| H3 | **Aucun rapport CSP collecté** | **Clos** | `report-uri` pointe vers `POST /api/v1/csp-report` (`backend/routes/cspReports.js`) : 60 req/min, corps ≤ 16 ko, champs tronqués à 400 caractères, query et fragment retirés, testé (204/204/413/400). |

### 2.2 Moyens

| # | Écart | État | Correction |
|---|---|---|---|
| H4 | Google Fonts chargé depuis un tiers | **Clos** | Import retiré, polices locales, `font-src 'self'`. |
| H5 | `Permissions-Policy` absent de l'API | **Ouvert** | Helmet ne le pose pas : l'ajouter (même valeur que le site). |
| H6 | CORP `same-origin` sur `/uploads/public` | **Corrigé le 3 décembre 2026** | `cross-origin-resource-policy: same-origin` s'appliquait aux médias publics : une image affichée depuis `www` ou l'admin pouvait être bloquée. Le montage `/uploads/public` envoie désormais `cross-origin`, le reste de l'API garde `same-origin` (`backend/index.js`, `tests/public-media-corp.test.js`). |
| H7 | CSP sans l'origine API dans `media-src` | **Clos** | `media-src` autorise `https://api.dipahnt.fr` sur le site public et l'admin, sans wildcard `https:`. Les sous-titres externes doivent pointer vers une origine média autorisée, contrôlée côté serveur (`backend/utils/mediaOrigins.js`). |
| H8 | CORS : méthodes et en-têtes non limités | **Ouvert** | Annoncer une liste fermée de méthodes et d'en-têtes + `maxAge: 600`. |
| H9 | Swagger public et cassé par la CSP | **Ouvert** | `/api/v1/docs` et `/openapi.json` publics ; le script inline de Swagger UI est bloqué. Réserver à `NODE_ENV !== 'production'` ou à un rôle `ADMIN`, ou CSP dédiée à nonce. |
| H10 | HSTS non prouvé sur le site | **Partiel** | Présent dans `_headers`, mais l'hôte doit réellement servir HTTPS et propager le fichier : à vérifier par `curl -sI` en préprod. Pas de `preload` (à décider). |

### 2.3 Faibles / hygiène

| # | Écart | Détail |
|---|---|---|
| H11 | `robots.txt` liste des chemins sensibles | **Corrigé** : plus aucun `Disallow`. Les pages privées (`/cart`, `/login`, `/register`, `/account`, `/membership`, `/checkout`, `/orders`, avec ou sans préfixe de langue) portent `X-Robots-Tag: noindex, nofollow`. |
| H12 | `security.txt` incomplet | Contact **non vérifié** (« à confirmer » dans le fichier) et `Policy:` pointant vers une page produit. Une boîte réellement relevée est obligatoire (RFC 9116) ; `Policy` doit désigner la politique de sécurité (`SECURITY.md` publié) ou être retiré. |
| H13 | `dist-admin/robots.txt` en `Allow: /` | **Corrigé** : `Disallow: /`, copié par `build:admin`. |
| H14 | `Referrer-Policy: no-referrer` sur l'API | Correct ; le site est en `strict-origin-when-cross-origin`, cohérent. |
| H15 | `X-Frame-Options: SAMEORIGIN` sur l'API vs `DENY` sur le site | Incohérence cosmétique ; `frame-ancestors` fait foi. |
| H16 | SRI | Sans objet aujourd'hui (aucun script CDN). Toute ajout futur (analytics, Stripe.js) doit porter `integrity` + `crossorigin` ou être auto-hébergé. |
| H17 | Redirection HTTPS et certificats | Hors dépôt : redirection 301 côté hôte/CDN, renouvellement automatique (Caddy/ACME ou Cloudflare), alerte d'expiration < 21 jours. |

---

## 3. Configuration proposée

> Domaines supposés : `https://www.dipahnt.fr`, `https://admin.dipahnt.fr`, `https://api.dipahnt.fr`.
> **Rien n'est appliqué** : ce sont les modifications à valider en pré-production.

### 3.1 SPA publique — CSP appliquée

**Appliqué le 16 décembre 2026.** `public/_headers` contient la politique finale :

1. `Content-Security-Policy` remplace `Content-Security-Policy-Report-Only` ;
2. `media-src 'self' blob: https://api.dipahnt.fr` couvre les vidéos servies par l'API et les sous-titres validés sur les origines autorisées ;
3. `report-uri https://api.dipahnt.fr/api/v1/csp-report` reste branché ;
4. `script-src`, `frame-src` et `connect-src` autorisent les origines Stripe nécessaires au Checkout embarqué ;
5. `img-src 'self' data: blob: https://api.dipahnt.fr` couvre les images téléversées ou validées sur les origines autorisées.

### 3.2 Stripe : origines du Checkout embarqué

**Appliqué le 16 décembre 2026.** Les dons utilisent désormais Checkout embarqué : Stripe.js se charge
depuis `js.stripe.com`, le formulaire s'affiche dans un cadre `checkout.stripe.com`, les redirections
3D Secure passent par `hooks.stripe.com`, et les appels réseau vont vers `api.stripe.com`. Link étant
actif par défaut dans Checkout, `link.com` et `*.link.com` sont aussi autorisés. Les paiements de livres
et d'abonnements restent des redirections et n'ajoutent rien.

```
script-src 'self' https://js.stripe.com https://*.js.stripe.com https://checkout.stripe.com;
frame-src  https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com https://checkout.stripe.com https://link.com https://*.link.com;
connect-src 'self' https://api.dipahnt.fr https://api.stripe.com https://checkout.stripe.com https://link.com https://*.link.com;
img-src 'self' data: blob: https://api.dipahnt.fr;
```

### 3.3 SPA d'administration — en-têtes dédiés

**Appliqué.** `public/_headers.admin` est la source ; le plugin `admin-security-files`
(`vite.admin.config.ts`) l'installe dans `dist-admin/_headers` et copie `public/robots.admin.txt` en
`dist-admin/robots.txt`. Contenu :

```
/*
  Strict-Transport-Security: max-age=31536000; includeSubDomains
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(), usb=(), payment=()
  Cross-Origin-Opener-Policy: same-origin
  X-Frame-Options: DENY
  Content-Security-Policy: default-src 'self'; base-uri 'self'; object-src 'none';
    script-src 'self'; script-src-attr 'none'; style-src 'self' 'unsafe-inline';
    img-src 'self' data: blob: https://api.dipahnt.fr; font-src 'self';
    connect-src 'self' https://api.dipahnt.fr; media-src 'self' blob: https://api.dipahnt.fr;
    form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests;
    report-uri https://api.dipahnt.fr/api/v1/csp-report
```

Et `dist-admin/robots.txt` :

```
User-agent: *
Disallow: /
```

### 3.4 Collecte des rapports CSP

**Appliqué.** `backend/routes/cspReports.js`, monté sur `/api/v1` (`backend/index.js:208`), déclenché par
`report-uri https://api.dipahnt.fr/api/v1/csp-report` dans les deux `_headers`.

Comportement mesuré localement :

| Envoi | Réponse |
|---|---|
| `application/csp-report` (format historique `{ "csp-report": … }`) | **204**, rapport journalisé |
| `application/reports+json` (tableau Reporting API, 20 entrées max) | **204** |
| Corps > 16 ko | **413**, sans pile remontée au journal |
| JSON invalide | **400** |

Assainissement vérifié : `document-uri`, `blocked-uri`, `violated-directive`, `source-file` et
`script-sample` sont **tronqués à 400 caractères** (120 pour `script-sample`), et l'URL de document perd sa
query et son fragment — un `?token=SECRET123#frag` n'apparaît jamais dans le journal. Route limitée à
**60 requêtes/min**, non authentifiée (un rapport CSP ne peut pas porter de jeton) et sans ouverture CORS
(un POST *no-cors* suffit). Couverte par `tests/csp-report.test.js` ; suite backend **384/384**.

### 3.5 API — Helmet configuré

```js
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      'default-src': ["'none'"], 'base-uri': ["'none'"],
      'frame-ancestors': ["'none'"], 'form-action': ["'none'"], sandbox: []
    }
  },
  crossOriginResourcePolicy: { policy: 'same-site' }, // 'cross-origin' sur /uploads/public seulement
  strictTransportSecurity: { maxAge: 31536000, includeSubDomains: true, preload: false },
  frameguard: { action: 'deny' }
}));
app.use((req, res, next) => {
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), usb=(), payment=(self), interest-cohort=()');
  next();
});
```

Swagger : le servir uniquement hors production (`if (process.env.NODE_ENV !== 'production')`) ou derrière un
rôle `ADMIN`, sinon la page reste cassée par `script-src 'self'`.

### 3.6 CORS durci

```js
methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
allowedHeaders: ['Authorization', 'Content-Type', 'Accept-Language', 'X-Request-Id'],
exposedHeaders: ['X-Request-Id', 'Retry-After'],
credentials: false,
maxAge: 600,
optionsSuccessStatus: 204
```

Conserver `Vary: Origin` (déjà émis). Ne jamais activer `credentials: true` tant que l'authentification est
par jeton.

### 3.7 HTTPS, redirection, certificats

1. **Redirection** `301 https://$host$request_uri` côté hôte/CDN (Cloudflare « Always Use HTTPS », Nginx
   `return 301 https://$host$request_uri`, Caddy `redir https://{host}{uri} permanent`), **pas dans
   Express** qui reste derrière le terminateur TLS.
2. **`trust proxy` — appliqué le 3 décembre 2026** (`backend/utils/trustProxy.js`, `utils/trustProxy` dans
   `index.js`) : `TRUST_PROXY` vide ou `0` → **aucun proxy de confiance** (défaut) : Express ignore
   `X-Forwarded-For`/`X-Forwarded-Proto`, `req.ip` est l'adresse TCP et `req.secure` vaut `false`.
   Derrière un proxy : `TRUST_PROXY=1` (un saut) ou une liste de plages (`loopback,10.0.0.0/8`), et alors
   `req.ip` reflète le client réel (limiteurs, journalisation) et `req.secure` le HTTPS terminé en amont.
   `TRUST_PROXY=true` est désormais **refusé au démarrage** quand `NODE_ENV=production` (erreur
   `TRUST_PROXY_PERMISSIVE` invitant à un nombre de sauts ou une liste de plages) : l'IP serait falsifiable via
   `X-Forwarded-For`, les limiteurs contournables et express-rate-limit signalerait un proxy permissif.
3. **Certificats** : Let's Encrypt via Caddy/`certbot renew` ou Cloudflare ; alerte d'expiration < 21 jours.
4. **HSTS progressif** (`HSTS_MAX_AGE`, en secondes) : `300` en préproduction le temps de valider toutes
   les ressources, puis `15552000` (180 j), puis `31536000` (défaut, valeur actuelle). `HSTS_INCLUDE_SUBDOMAINS=false`
   tant que `admin`, `api`, `mail` et les statiques ne sont pas tous servis en HTTPS ; `preload` seulement
   après vérification de **tous** les sous-domaines et inscription sur hstspreload.org (non activé ici).

### 3.8 Cookies et CSRF

La session navigateur est un cookie `stories_sid` (`HttpOnly`, `Secure` en production, `SameSite=Lax`,
`Path=/`, sans `Domain`), avec cookie CSRF double soumission `stories_csrf` et en-tête `X-CSRF-Token`
contrôlé sur les mutations authentifiées par cookie. Le CORS est passé à `credentials: true` **avec** une
liste d'origines stricte. Les clients API `Bearer` restent acceptés ; le jeton de session n'est plus
stocké dans `localStorage`. Durées : 3 jours lecteur, 3 h admin.

### 3.9 `robots.txt` et `security.txt`

`public/robots.txt` — **appliqué**, aucune surface privée annoncée :

```
User-agent: *
Allow: /

Sitemap: https://www.dipahnt.fr/sitemap.xml
```

Aucun `Disallow` ne subsiste : un chemin interdit n'est jamais exploré, donc un `noindex` n'y serait jamais
lu. Le signal est porté par l'en-tête, dans `public/_headers`, sur 14 motifs (chemins avec et sans préfixe de
langue) :

```
/cart*          et /*/cart*
/login*         et /*/login*
/register*      et /*/register*
/account*       et /*/account*
/membership*    et /*/membership*
/checkout*      et /*/checkout*
/orders*        et /*/orders*
  X-Robots-Tag: noindex, nofollow
```

Ces pages restent protégées côté serveur (authentification + rôles) : `robots.txt` et `X-Robots-Tag` ne sont
que des signaux d'indexation, jamais des contrôles d'accès.

`public/.well-known/security.txt` — à publier avec une boîte réellement relevée :

```
Contact: mailto:security@dipahnt.fr
Expires: 2027-12-31T23:59:59.000Z
Preferred-Languages: fr, en, ar
Canonical: https://www.dipahnt.fr/.well-known/security.txt
Policy: https://www.dipahnt.fr/security-policy
```

`Policy` doit désigner une page décrivant le **processus de signalement** (ou être retiré), pas la politique
éditoriale.

### 3.10 Intégrité des ressources externes

Aucun script CDN aujourd'hui : rien à signer. Tout ajout futur porte
`integrity="sha384-…" crossorigin="anonymous"` ou est auto-hébergé. Les iframes YouTube/Vimeo n'acceptent pas
`integrity` : conserver `youtube-nocookie.com`, ajouter `referrerpolicy="strict-origin-when-cross-origin"`,
`loading="lazy"` et `sandbox` si l'usage le permet.

---

## 4. Mise en œuvre

| Lot | Contenu | Fichiers | État |
|---|---|---|---|
| 0 | Google Fonts retirés, script de thème externalisé, `robots.txt` + sitemap + `security.txt` | `src/index.css`, `index.html`, `public/` | **Appliqué** (contact à confirmer) |
| 1 | En-têtes SPA versionnés, CSP **appliquée** | `public/_headers` | **Appliqué** (16 déc. 2026) |
| 1 bis | **En-têtes admin** + `Disallow: /` + CSP appliquée | `public/_headers.admin`, `public/robots.admin.txt`, `vite.admin.config.ts`, `vite.config.ts` | **Appliqué** (16 déc. 2026) |
| 2 | **Collecte des rapports CSP** — `POST /api/v1/csp-report` public, 16 ko, 60/min/IP, journalisé nettoyé ; `report-uri` branché | `backend/routes/cspReports.js`, `backend/index.js`, `public/_headers` | **Appliqué** (3 déc. 2026) |
| 3 | Helmet API (CSP `default-src 'none'`, HSTS, `frameguard DENY`, `Permissions-Policy`), CORS durci (méthodes/en-têtes/`maxAge`), Swagger fermé en production, CORP `cross-origin` sur les seuls médias publics (H6) | `backend/index.js` | **Appliqué** (3 déc. 2026) |
| 4 | HTTPS/HSTS : `trust proxy` (`TRUST_PROXY`, désactivé par défaut) et `max-age` pilotable (`HSTS_MAX_AGE`, `HSTS_INCLUDE_SUBDOMAINS`) **appliqués le 3 décembre 2026** ; restent côté hôte la redirection 80→443, les certificats et le renouvellement | conf. hôte, `backend/index.js`, `backend/utils/trustProxy.js` | **Partiel** |
| 5 | **Bascule CSP en enforce** (site + admin) | `public/_headers`, `public/_headers.admin` | **Appliqué** (16 déc. 2026) |
| 6 | `robots.txt` sans chemin privé + `X-Robots-Tag` sur les pages privées | `public/robots.txt`, `public/_headers` | **Appliqué** ; reste `security.txt` (contact à confirmer) |

### Tests obligatoires avant la production

1. **Outils externes** sur la **pré-production** : Mozilla Observatory et securityheaders.com sur `www`,
   `admin` et `api`. Viser A/A+ ; écarts attendus : `preload` désactivé et `style-src 'unsafe-inline'`.
2. `curl -sI` sur `/`, `/admin`, `/assets/*`, `/api/v1/health` : HSTS, CSP, `nosniff`, `frame-ancestors`,
   absence de `Server`/`X-Powered-By`.
3. Tests fonctionnels **après activation de la CSP**, dans les trois langues : connexion/inscription/
   réinitialisation ; panier → commande → **redirection Stripe** → retour ; don ponctuel et récurrent ;
   abonnement ; éditeur admin (création d'histoire, blocs, upload d'images), quiz ; lecture d'histoire
   (polices, thèmes, PDF, progression) ; **vidéos** YouTube nocookie et Vimeo ; téléchargement de livre et
   certificat ; images de couverture servies par l'API.
4. Console navigateur et rapports `report-uri` : **zéro violation** `script-src`/`frame-src`/`connect-src`/`media-src`
   en production après la bascule.

---

## 5. Limites de cet audit

- **L'hébergement n'est pas dans le dépôt** : impossible de vérifier ce qui est réellement servi sur `www`,
  `admin` et `api` en pré-production. Les constats sur `_headers` supposent que l'hôte le consomme
  (Netlify/Cloudflare Pages) et propage les valeurs.
- **Aucun outil externe n'a été exécuté** : pas d'URL de pré-production fournie ; l'audit est statique plus
  une mesure locale des en-têtes de l'API.
- **Vérification navigateur** : la politique finale a été contrôlée sur les builds public et admin avec les
  en-têtes de `_headers` : aucune violation pour les polices, styles, scripts, images de l'API, vidéos
  YouTube/Vimeo, sous-titres, images externes et origines Stripe. Les rapports réels restent collectés en
  production via `report-uri` (§3.4).
- Les domaines `www.dipahnt.fr` / `admin.dipahnt.fr` / `api.dipahnt.fr` proviennent de `README.md` et de
  `index.html` ; toute politique doit être régénérée avec les domaines réels, plus le domaine CDN éventuel si les médias publics en utilisent un.
- `security.txt` référence une adresse **non vérifiée** : tant qu'elle n'est pas créée, le fichier ne remplit
  pas sa fonction.
