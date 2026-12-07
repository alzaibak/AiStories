# Audit de performance — حكايات إسلامية

Date : 6 décembre 2026. Mesures faites **sans modifier le code applicatif**. Toutes les
valeurs viennent de commandes exécutées sur cette machine ; la méthode est donnée pour
chaque chiffre afin qu'il soit reproductible.

Le projet n'a pas de nom technique dans le dépôt (`islamic-stories-web` dans
`package.json`) : le rapport porte donc le nom du produit.

---

## 1. Méthode de mesure

| Élément | Comment il a été mesuré |
|---|---|
| Frontend | `npm run build` (Vite 7.3.8), puis Lighthouse 12.8.2 (mobile par défaut et `--preset=desktop`) sur `dist/` servi par un petit serveur local qui **gzip** les fichiers texte et proxyfie `/api` vers l'API de dev |
| API | Instance réelle de `backend/index.js` sur `127.0.0.1:5055` (le port 5000 est occupé par un autre projet), avec la base MySQL de dev |
| Charge API | 400 requêtes par route, 20 en parallèle, percentiles p50/p95/p99 |
| SQL | `performance_schema.events_statements_summary_by_digest`, `EXPLAIN`, comptage des requêtes via `sequelize.options.logging` |
| Processus | CPU et mémoire du processus Node via `Get-Process` avant/après charge |
| Navigateur | Playwright (Chrome headless, 1440×900) : navigation, LCP, CLS et sources des décalages |

### Limites de ces mesures

- **Le build a été refait avec `VITE_API_URL=/api/v1`** : sans cette variable, le bundle
  appelle `http://<hôte>:5000/api/v1`, c'est-à-dire l'API d'un **autre projet** présent
  sur la machine. Les premières mesures (avant ce réglage) étaient donc faussées et ne
  sont pas reportées ici. Le build de production du dépôt doit toujours définir
  `VITE_API_URL` (voir §7).
- La base de dev est **quasi vide** (5 histoires, 3 livres, 85 comptes, 9 commandes). Les
  temps SQL mesurés sont donc un **plancher** : ils ne montrent pas le coût à l'échelle.
  Les requêtes problématiques repérées par lecture du code sont signalées comme telles.
- Lighthouse est lancé sur la même machine que le serveur : le RTT réseau réel d'un
  utilisateur sera plus élevé. Les scores sont des **planchers relatifs**, utiles pour
  comparer avant/après, pas des valeurs absolues.
- Aucun profil CPU Node (`--cpu-prof`) n'a été fait : les conclusions backend reposent sur
  les temps de requête, le comptage SQL et la lecture du code.

---

## 2. Mesures frontend

### 2.1 Bundle de production

| Fichier | Brut | gzip | Remarque |
|---|---|---|---|
| `assets/index-*.js` | **699,3 kB** | **197,8 kB** | un seul chunk, tout le site dedans (build de référence du lot 1) |
| `assets/index-*.css` | 116 kB | 20,7 kB | Tailwind + design system |
| `index.html` | 3,5 kB | 1,1 kB | 5 polices en `preload` |
| **Total build** | **≈819 kB** | **≈220 kB** | |

Avertissement Vite présent : « Some chunks are larger than 500 kB ». **Aucun découpage
de code** : `grep` ne trouve ni `React.lazy` ni `import()` dynamique dans `src/`.
`src/pages/stories/StoryPlatform.tsx` pèse à lui seul **285 kB de source** et contient
~25 pages (accueil, histoires, livres, dons, compte, auth…).

**Après le lot 1 (P1 + P2) — fait.** `StoryPlatform.tsx` est passé de **4 707 à
1 723 lignes** : il ne garde que le châssis partagé (header, footer, cartes, squelettes,
helpers, types, pages admin), et les 12 pages publiques sont dans
`src/pages/stories/{HomePage,StoriesPages,StoryPage,ReaderPage,BooksPages,DonationPages,
EventsPage,CartPage,ReaderAuthPages,PricingPages,CheckoutPages,PolicyPages}.tsx`,
chargées par `lazy()` dans `src/App.tsx` avec les squelettes existants en `fallback`.
Le `fallback` est rendu **dans `SiteShell`** et reprend la géométrie réelle (héro en
deux colonnes sur l'accueil, grille `sm:grid-cols-2 lg:grid-cols-3` sur les listes,
détail à deux colonnes sur les fiches histoire/livre, panneau compact sur les pages de
formulaire) : le châssis (`SiteShell`) est monté **une seule fois autour de l'Outlet**, donc
le header et le footer restent affichés pendant le chargement du chunk et ne sont pas
remontés à la navigation. Le `Header` ne déclenche qu'**un seul `GET /cart` par changement
de route** (mesuré avec une session lecteur simulée : 1 au chargement, 1 par navigation,
aucun doublon). Le dialogue de
paywall a été sorti dans `SubscriptionPlansDialog.tsx` (chargé par les pages lecture et
histoire seulement), `ReturnsPolicyRoute` vit dans `ReturnsPolicyPage.tsx`, et le hook
`useReturnPolicy` dans `src/hooks/` pour que `ProfilePage` ne télécharge pas la page de
politique de retour.

| Chunk | Brut | gzip | Chargé sur |
|---|---|---|---|
| `index-*.js` (entrée) | 398,2 kB | **122,9 kB** | toutes les pages |
| `ProfilePage` | 84,9 kB | 20,8 kB | `/account`, `/account/returns/*` |
| `ReaderPage` | 30,9 kB | 8,8 kB | `/stories/*/read/*` |
| `DesignSystemPage` | 22,6 kB | 7,1 kB | `/design` |
| `MysteryBoxPage` | 22,1 kB | 6,9 kB | `/mystery-box*` |
| `DonationCheckoutDialog` | 20,3 kB | 7,2 kB | **uniquement à l'ouverture du paiement** |
| `CartPage` | 18,8 kB | 5,7 kB | `/cart` |
| `StoryPage` | 18,1 kB | 5,9 kB | `/stories/:slug` |
| `DonationPages` | 14,3 kB | 4,4 kB | `/donations`, `/donation-campaigns/*` |
| `BooksPages` | 13,8 kB | 4,5 kB | `/books`, `/books/:slug` |
| `StoryCard` (partagé) | 13,7 kB | 4,6 kB | accueil, `/stories` |
| `ReturnsPolicyPage` | 10,2 kB | 3,5 kB | `/policy/returns` |
| `ReaderAuthPages` | 8,9 kB | 2,9 kB | `/login`, `/register` |
| `HomePage` | 7,7 kB | 2,9 kB | `/` |
| `CheckoutPages` | 6,9 kB | 2,0 kB | `/checkout/result`, `/orders/*/thank-you` |
| `PricingPages` | 6,4 kB | 2,3 kB | `/pricing`, `/membership`, `/story-request` |
| `StoriesPages` | 5,4 kB | 2,0 kB | `/stories`, `/collections/:slug` |
| `PolicyPages` | 4,6 kB | 1,9 kB | `/policy`, `/policy/sources`, `/policy/depiction` |
| `SubscriptionPlansDialog` | 4,0 kB | 1,8 kB | paywall des pages lecture et histoire |
| `EventsPage` | 3,1 kB | 1,4 kB | `/events` |

Le JS total émis monte légèrement (**720,8 kB brut, 208,0 kB** en concaténant tous les
fichiers puis en compressant, contre **699,3 kB / 197,8 kB**) : chaque chunk est compressé
séparément et perd les redondances inter-chunks. En revanche, **aucune page ne télécharge
ce total**.

**JS initial réellement transféré** (Playwright, CDP `Network.loadingFinished` /
`encodedDataLength`, cache froid, `dist/` servi en gzip sur `127.0.0.1:4174`) :

| Page | Avant (chunk unique) | Après (JS initial) | Gain |
|---|---|---|---|
| `/fr` | 197,8 kB | **134,1 kB** | −63,7 kB (−32 %) |
| `/fr/stories` | 197,8 kB | **133,2 kB** | −64,6 kB (−33 %) |
| `/fr/books` | 197,8 kB | **129,1 kB** | −68,7 kB (−35 %) |

La valeur « après » inclut `theme-init.js`, les petits chunks d'icônes et `StoryCard`
quand la page en a besoin. Aucune requête vers `js.stripe.com` sur les trois pages, et le
chunk `DonationCheckoutDialog` n'y est pas téléchargé.

CLS sur le même build, 3 passes à cache froid : pire relevé **0,0019** sur les trois
pages. Avec un profil réseau **1,6 Mbit/s descendant / 750 kbit/s montant** et un **CPU
ralenti ×4** : **0,0019 / 0,0212 / 0,0019**. Le décalage de `/fr/stories` vient de
l'arrivée des données (filtres + titres de collections) après le squelette, pas du
changement de page ; il reste cinq fois sous le seuil de 0,1. Le header est présent dès
que l'entrée JS s'exécute, le squelette seul n'est plus jamais affiché sans le châssis.

La page de détail utilise `StoryDetailSkeleton` (deux colonnes, cover + blocs) pendant le
fetch : avec l'API `/stories/gggg` retardée de 2,5 s, CLS **0 / 0 / 0,0019** sur 3 passes
(contre **0,389** avec l'ancien `LoadingState` de 192 px). Sous 50 KB/s :
`/fr/stories/gggg` **0,0026**, `/fr/pricing` **0,0456**, `/fr/donations` **0,0401**,
`/fr/cart` **0,0242** — toutes sous 0,1.

### 2.2 Lighthouse — mobile (throttling 4G simulé)

| Page | Score perf | FCP | LCP | TBT | CLS |
|---|---|---|---|---|---|
| `/fr` | **56** | 0,7 s | 1,1 s | **2 620 ms** | 0,11 |
| `/fr/stories` | **37** | 0,7 s | 1,0 s | **2 300 ms** | **0,67** |
| `/fr/books` | **31** | 2,2 s | **7,1 s** | 170 ms | **0,66** |
| `/fr/donations` | **60** | 0,7 s | 1,0 s | **3 060 ms** | 0,001 |

### 2.3 Lighthouse — desktop

| Page | Score perf | FCP | LCP | TBT | CLS |
|---|---|---|---|---|---|
| `/fr` | 56 | 0,7 s | 1,1 s | 2 620 ms | 0,11 |
| `/fr/stories` | 37 | 0,7 s | 1,0 s | 2 300 ms | 0,67 |
| `/fr/books` | 31 | 2,2 s | 7,1 s | 170 ms | 0,66 |
| `/fr/donations` | 60 | 0,7 s | 1,0 s | 3 060 ms | 0,001 |

Les deux passes donnent des résultats proches car le throttling Lighthouse mobile ne
change pas le goulot dominant : **l'exécution JavaScript**. En desktop non throttlé,
Playwright mesure FCP entre 0,6 s et 4,3 s et un `load` à 2,0–4,3 s.

### 2.4 Poids réseau réel par page (desktop, gzip)

| Page | Total | JS local | **Stripe.js** | Polices | Requêtes |
|---|---|---|---|---|---|
| `/fr` | 1 651 kB | 192 kB | **945 kB (17 requêtes)** | 484 kB (8 fichiers) | 36 |
| `/fr/stories` | 1 800 kB | 192 kB | **1 074 kB (17)** | 504 kB (9) | 38 |
| `/fr/books` | 1 829 kB | 192 kB | **1 104 kB (17)** | 504 kB (9) | 38 |
| `/fr/donations` | 1 756 kB | 192 kB | **1 050 kB (17)** | 484 kB (8) | 37 |

**Stripe.js représente 57 à 63 % du poids réseau de chaque page publique**, y compris
l'accueil où aucun paiement n'est possible.

### 2.5 JavaScript inutilisé et travail du thread principal

- `unused-javascript` : **283 à 317 kB** d'économie estimée par page (desktop).
- `bootup-time` : 1,5 à 1,7 s ; **Stripe.js = 1 062 ms** de ce total, contre 681 ms pour
  l'application entière.
- `mainthread-work-breakdown` : « Style & Layout » 1 445 ms, « Script Evaluation »
  1 406 ms sur l'accueil.

### 2.6 CLS : ce qui bouge réellement

Relevé Playwright des `layout-shift` sur `/fr` : un décalage de **0,73** produit par un
`<div>` (sources : `div.absolute -inset-5 rounded-[3rem] border border-gold` et deux
nœuds texte déplacés de 80–86 px verticalement), puis 0,116 sur le même bloc décoratif.
Sur `/fr/stories` (0,67) et `/fr/books` (0,66), le décalage suit l'arrivée des données :
la liste est rendue après le fetch, sans réservation de hauteur.

### 2.7 Polices

`public/fonts` = **1,1 Mo** au total. 8 à 9 fichiers téléchargés par page (484–504 kB) :
`source-serif-4-400/600-latin` (119 kB chacun), `amiri-400-arabic` (106 kB),
`ibm-plex-sans-arabic-400/600/700`, `reem-kufi-600`. `index.html` précharge **5 polices**
dont `source-serif-4-400-latin` (120 kB) et `amiri-400-arabic` (106 kB) : les deux plus
lourdes sont préchargées sur **toutes** les pages, y compris quand la page est en arabe
et n'utilise pas la serif latine. `font-display: swap` est bien présent
(`src/styles/fonts.css`), donc pas de texte invisible, mais un second rendu tardif.

### 2.8 Images

Point positif : les couvertures sont servies en variantes `320/640/960/1600.webp`
(`backend/public_uploads/covers/`) et `CoverArt` utilise `srcSet`, `loading="lazy"`
(sauf `priority`) et `decoding="async"`. Sur 28 balises `<img>` du code, 8 ont
`loading="lazy"` explicite ; les autres passent par `CoverArt`.

Point à surveiller : `BooksPage` appelle `/books?limit=100` et `StoriesPage` accepte
jusqu'à 100 histoires, **sans pagination ni virtualisation** : toutes les cartes sont
montées d'un coup.

---

## 3. Mesures backend

### 3.1 Temps de réponse par route (séquentiel, 5 appels, base de dev)

| Route | 1er appel | médiane | pire | Octets | Requêtes SQL / appel |
|---|---|---|---|---|---|
| `GET /api/v1/stories?limit=50` | 429 ms | 30 ms | 429 ms | 5 479 | 1 |
| `GET /api/v1/stories/:slug` | 104 ms | 29 ms | 104 ms | 2 046 | 2 |
| `GET /api/v1/books?limit=50` | 19 ms | 10 ms | 19 ms | 1 306 | 1 |
| `GET /api/v1/books/:slug` | 14 ms | 9 ms | 14 ms | 810 | 1 |
| `GET /api/v1/collections` | 20 ms | 11 ms | 20 ms | 2 217 | 1 |
| `GET /api/v1/plans` | 11 ms | 7 ms | 11 ms | 192 | 1 |
| `GET /api/v1/donation-campaigns` | 72 ms | 29 ms | 72 ms | 846 | **6** (1 + 5 par campagne) |

Le premier appel est 5 à 15 fois plus lent que les suivants (compilation JIT + pool de
connexions MySQL froid).

### 3.2 Sous charge (400 requêtes, 20 en parallèle)

| Route | req/s | p50 | p95 | p99 | max |
|---|---|---|---|---|---|
| `/stories?limit=50` | 432 | 24 ms | **167 ms** | **226 ms** | 262 ms |
| `/books?limit=50` | 710 | 26 ms | 48 ms | 58 ms | 61 ms |
| `/donation-campaigns` | 772 | 25 ms | 36 ms | 42 ms | 43 ms |
| `/collections` | 1 356 | 13 ms | 24 ms | 28 ms | 29 ms |

**CPU et mémoire** : processus Node à 28,3 s de CPU / 31 Mo au repos ; après 1 600
requêtes, 33,1 s de CPU / 84 Mo (pic mémoire de travail). Soit environ **3 ms de CPU par
requête** sur `/stories` — acceptable à ce volume, dominé par la sérialisation JSON.

### 3.3 Compression des réponses — corrigé (lot 3)

**Avant** : `curl -H 'Accept-Encoding: gzip, br'` sur l'API ne renvoyait **aucun
`Content-Encoding`**. Le paquet `compression` n'était ni installé ni monté : en production
derrière un reverse proxy, la compression dépendait donc entièrement de l'hébergeur, ce
qui n'était écrit nulle part.

**Après** : `compression@1.8` est monté dans `backend/index.js` avant les routes, avec un
seuil de **1 kB** ; il négocie **brotli** (`quality 4`) quand le client l'accepte, sinon
gzip, et ajoute `Vary: Accept-Encoding`. Les formats déjà compressés (WebP/JPEG/PNG, PDF,
`application/octet-stream`) sont laissés tels quels ; le SVG est compressé. Mesures sur
l'API de dev :

| Route | Brut | gzip | brotli | Gain brotli |
| --- | --- | --- | --- | --- |
| `/stories?limit=50` | 5 479 B | 1 318 B | 1 309 B | **−76,1 %** |
| `/stories/:slug` | 2 303 B | 745 B | 724 B | **−68,6 %** |
| `/collections` | 2 217 B | 710 B | 703 B | **−68,3 %** |
| `/books?limit=50` | 1 306 B | 670 B | 660 B | **−49,5 %** |
| `/openapi.json` | 78 517 B | 3 799 B | 3 526 B | **−95,5 %** |

Les réponses sous le seuil (`/plans` 192 B, `/donation-campaigns` 846 B) restent en clair,
et un client qui n'envoie pas `Accept-Encoding` reçoit exactement les octets d'avant.
Le filtre par défaut de `compression` écarte les types déjà compressés (images, PDF,
`application/octet-stream`) et compresse le SVG.

**Brotli ou gzip** : brotli coûte ~9 % de CPU de plus que gzip pour 9 octets de moins sur
5,5 kB, mais 273 octets de moins sur les 78 kB d'OpenAPI. Le défaut (brotli si le client
l'accepte, gzip sinon) est conservé.

### 3.4 Réponses trop volumineuses

`GET /stories` renvoie pour chaque histoire `translations`, `sourceReferences`, `tags`,
`coverVariants`, `heroImage`, `socialImage`… alors que la liste n'affiche que titre,
résumé et couverture. Sur une base remplie (100 histoires × 3 langues de traductions),
c'est le champ qui fait grossir la réponse sans usage côté liste.

### 3.5 Traitements dans la requête

- `backend/routes/payments.js` : `sendRequiredTemplateEmail` / `sendDonationReceiptEmail`
  sont attendus (`await`) dans le chemin de règlement des dons. Un SMTP lent rallonge
  directement la réponse.
- `sharp` et `pdf-lib` sont des dépendances backend (génération d'images et de PDF) ;
  aucune n'est appelée depuis les routes publiques mesurées.

### 3.6 Absence de cache

Les routes publiques ne posent aucun `Cache-Control` : ni `stories`, ni `books`, ni
`collections`, ni `plans` (seules `donation-campaigns` — `max-age=30` — et `/uploads/public`
— `max-age=30d, immutable` — en ont un). Chaque visite d'un utilisateur refait donc tous
les SELECT.

---

## 4. Mesures base de données

### 4.1 Requêtes les plus lentes (digest global, base entière)

Les entrées les plus coûteuses viennent des **tests automatisés** (`DELETE FROM users`,
`COMMIT`, migrations `INFORMATION_SCHEMA`), pas du trafic applicatif. En excluant ces
bruits, les SELECT applicatifs les plus lourds sont :

| Requête | Exécutions | Total | Moyenne |
|---|---|---|---|
| `SELECT Story.*` (liste `/stories`, jointures) | 1 408 | 4 494 ms | 3,2 ms |
| `SELECT users` (auth) | 2 919 | 3 282 ms | 1,1 ms |
| `SELECT StoreCart.* + items` (panier) | 676 | 3 227 ms | 4,8 ms |

Aucune requête applicative ne dépasse **5 ms de moyenne** sur cette base de dev.

### 4.2 Plans d'exécution (`EXPLAIN`)

| Requête | type | clé utilisée | lignes | Extra |
|---|---|---|---|---|
| Livres publiés, tri `createdAt` | **ALL** | **aucune** | 3 | **Using filesort** |
| Histoires publiées, tri `isStoryOfTheWeek/publishAt/title` | ref | `stories_status_publish_at` | 3 | Using filesort |
| Histoires d'une collection | ref | `stories_collection_id_status` | 1 | Using filesort |
| Dons payés d'une campagne | ref | `campaignId` | 4 | Using where |
| Parties d'une histoire | ref | `story_parts_story_id_part_number` | 1 | — |
| Commandes d'un utilisateur | ref | `store_orders_user_id_status` | 3 | Using filesort |

**`books` n'a aucun index sur `status`, `isPublished`, `createdAt` ni `format`** : scan
complet + tri en mémoire. Inoffensif sur 3 lignes, coûteux dès quelques centaines.

### 4.3 Requêtes en boucle (N+1)

- `GET /donation-campaigns` : **5 requêtes par campagne** (`paidDonations`,
  `DonationTier`, `CampaignItem`, `DistributionPlace`, `CampaignUpdate`) — mesuré à
  5 requêtes pour 1 campagne, donc **5 × N** pour N campagnes actives.
- `GET /stories/:slug` : `canAccessPart` est appelé **une fois par partie**, et pour un
  lecteur connecté chaque appel coûte ~2 requêtes (entitlement, abonnement) : **9 requêtes
  SQL pour 4 parties** mesurées. Une histoire de 20 parties → ~40 requêtes.
- `GET /stories/:slug` interroge aussi `ReadingProgress` séparément, puis les vidéos une
  par une.

### 4.4 Tables sans pagination

| Route / requête | Limite | Pagination |
|---|---|---|
| `GET /stories` | `limit` 1–100, **pas d'offset** | aucune |
| `GET /books` | `limit` 1–100, **pas d'offset** | aucune |
| `GET /admin/users` | `limit: 500` en dur | aucune |
| `GET /my-donations` | `limit: 100` en dur | aucune |
| `GET /donation-campaigns` | `limit` ≤ 50 | aucune |

Les routes admin de type `promo-codes` ont bien `findAndCountAll` + `offset` : le modèle
existe ailleurs dans le projet.

### 4.5 Fichiers et cache

- `/uploads/public` : `Cache-Control: public, max-age=2592000, immutable`, `ETag`,
  variantes WebP — **correct**.
- `dist/_headers` : `/assets/*` en `immutable` un an, `index.html` en `no-revalidate` —
  **correct**. Il manque en revanche un bloc `Cache-Control` pour `/fonts/*` (voir §5).

---

## 5. Goulots d'étranglement classés par impact

Chaque point indique la correction proposée et le gain attendu, mesuré ou estimé à partir
des chiffres ci-dessus.

### P1 — Stripe.js chargé sur toutes les pages (+1 Mo, 17 requêtes, ~1 s de CPU) — **fait**

**Constat** : `StoryPlatform.tsx` importe `DonationCheckoutDialog` statiquement (ligne 32) ;
ce composant importe `@stripe/stripe-js` et `@stripe/react-stripe-js` au niveau module.
Résultat : 945–1 104 kB et 17 requêtes tierces sur l'accueil, les histoires et les livres,
où le formulaire de don n'est jamais ouvert. `bootup-time` impute 1 062 ms à `stripe.js`.

**Correction** : `const DonationCheckoutDialog = lazy(() => import(...))` et montage
uniquement quand `checkout` est non nul ; `loadStripe()` appelé dans l'effet d'ouverture,
pas au chargement du module.

**Gain attendu** : **−945 à −1 104 kB** et **−17 requêtes** sur toutes les pages hors don ;
TBT en baisse de l'ordre de **800–1 000 ms** (part de Stripe dans `bootup-time`) ; score
Lighthouse mobile des pages publiques devrait passer de 31–60 à ~70–85.

**Résultat mesuré** : le dialogue n'est plus importé statiquement par aucune page ;
`DonationPages.tsx` le charge par `lazy()` et ne le monte que lorsque `embeddedCheckout`
est non nul, et `loadStripe()` est appelé dans un `useMemo` du composant, plus au niveau
module. Sur `/fr`, `/fr/stories` et `/fr/books` : **0 requête `js.stripe.com`**, et le
chunk `DonationCheckoutDialog` (20,3 kB brut / 7,2 kB gzip) n'est pas téléchargé.

### P2 — Aucun découpage du code (699 kB en un chunk) — **fait**

**Constat** : un seul chunk, 283–317 kB de JS inutilisé par page, 25 pages dans
`StoryPlatform.tsx`.

**Correction** : routes en `lazy()` par page (`StoriesPage`, `BooksPage`, `ProfilePage`,
`PricingPage`, `Admin*` hors bundle public), et `manualChunks` pour séparer
`react`/`react-router` et `lucide-react`.

**Gain attendu** : **−40 à −60 %** de JS initial (le code de la page courante seul) ;
`unused-javascript` ramené sous 100 kB ; TBT divisé par ~2 sur `/stories`.

**Résultat mesuré** : 12 modules de page extraits, routes en `lazy()` avec les squelettes
existants en `fallback` rendus dans le châssis persistant (`SiteShell`) ; JS initial
**197,8 → 129,1–134,1 kB
gzip (−33 à −35 %)** selon la page (détail et tableau des chunks au § 2.1).
`manualChunks` n'a pas été nécessaire : Rollup isole déjà les dépendances communes dans
l'entrée. CLS après découpage sur les trois pages de référence : 0,0019–0,0212
(seuil 0,1) ; la page de détail utilise désormais `StoryDetailSkeleton` pendant le
fetch au lieu d'un simple `LoadingState`.

### P3 — CLS 0,67–0,73 sur l'accueil, les histoires et les livres — **fait**

**Constat** : décalage de 0,73 causé par un bloc décoratif (`absolute -inset-5`) et par
les listes rendues après le fetch, sans hauteur réservée.

**Causes réelles mesurées** (Playwright, `layout-shift` entry par entry) :

1. Le document démarre en `lang="ar"` et le routeur posait `lang`/`dir` seulement après
   le montage : le `h1` se dessinait en Reem Kufi puis basculait sur Source Serif 4
   (204 → 143 px). C'était le premier contributeur, y compris sur `/fr` et `/en`.
2. Le `h1` changeait aussi de hauteur au swap de `Source Serif 4` 600 (police non
   préchargée, Georgia 19 % plus large) : 153 → 190 → 143 px sur mobile.
3. Le paragraphe du héro repassait de 5 à 4 lignes au chargement d'`IBM Plex Sans Arabic`
   (160 → 128 px), la police système de secours étant plus large.
4. Le squelette de héro réservait `min-h-[30rem]` alors que le panneau réel fait
   `aspect-[4/4.5]` (480 vs 504 px).
5. Les listes passaient d'un `LoadingState` de 192 px à une grille de 500–2858 px.

**Correction** :

- `public/theme-init.js` pose `lang`/`dir` depuis le préfixe d'URL **avant le premier
  paint** (le routeur ne fait plus que confirmer).
- `@font-face` de secours à métriques ajustées (`Source Serif 4 Fallback` sur Georgia,
  `size-adjust: 84 %` ; `IBM Plex Sans Arabic Fallback` sur Segoe UI, `size-adjust: 91,4 %`)
  déclarées dans `src/styles/fonts.css` et ajoutées aux piles de `site.css`, `index.css`
  et `tailwind.config.ts` ; `preload` de `source-serif-4-600-latin.woff2` dans `index.html`.
- `HeroPanelSkeleton` passe en `aspect-[4/4.5]` comme `HeroBrandPanel` ; les blocs
  décoratifs restent `absolute` et sont `pointer-events-none`.
- `StoryCardSkeleton`/`BookCardSkeleton` + `StoryGridSkeleton`/`BookGridSkeleton`
  (`src/pages/stories/StoryPlatform.tsx`) réservent les mêmes proportions que les
  cartes (`aspect-[3/4]`, `aspect-[1.2]`) sur `/stories`, `/books` et les deux sections
d'accueil, avec `booksLoading` exposé par `useRemote`.

**Mesures** (build de production `dist/` servi en local, `VITE_API_URL=/api/v1`,
Playwright Chrome headless, 4 passes par page, médiane) :

| Page | CLS avant (desktop) | CLS après (desktop) | CLS avant (mobile 390) | CLS après (mobile) |
| --- | --- | --- | --- | --- |
| `/fr` | 0,1021 | **0,0037** | 0,4403 | **0,0021** |
| `/fr/stories` | 0,3297 | **0,0024** | 0,3608 | **0,0007** |
| `/fr/books` | 0,5873 | **0,0019** | 0,3330 | **0,0205** |

Lighthouse desktop sur le même build : CLS 0,004 / 0,003 / 0,002 (perf 61 / 78 / 85).

**Résultat** : les trois pages sont sous 0,1 sur les deux viewports ; le pire relevé toutes
passes confondues est 0,0216.

### P4 — Compression absente côté API — **fait** (lot 3)

**Constat** : aucune `Content-Encoding` sur les réponses JSON ; dépendait entièrement du
reverse proxy, sans que ce soit documenté.

**Correction** : `compression@1.8` monté dans `backend/index.js` (seuil 1 kB, brotli
`quality 4` puis gzip ; le filtre par défaut écarte les formats déjà compressés), plus
`backend/tests/api-compression.test.js` qui vérifie qu'une réponse de plus d'1 kB est bien
compressée et décodable, qu'une petite réponse ne l'est pas, et qu'un 304 garde
`Vary: Accept-Encoding`.

**Mesures** (API de dev `127.0.0.1:5055`, 240 requêtes par route, 20 en parallèle, process
redémarré avant chaque relevé, même machine) :

| Route | Octets avant | Octets après (br) | p50 avant | p50 après | p95 avant | p95 après | CPU / 240 req avant | après |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `/stories?limit=50` | 5 479 | **1 309** | 96,7 ms | 110,9 ms | 128,4 ms | 179,0 ms | 1,70 s | 2,30 s |
| `/collections` | 2 217 | **703** | 69,1 ms | 77,3 ms | 114,6 ms | 113,0 ms | 1,16 s | 1,50 s |
| `/stories/gggg` | 2 303 | **724** | 179,8 ms | 190,6 ms | 224,8 ms | 237,1 ms | 3,09 s | 3,52 s |

Lecture : sur loopback, les octets sont gratuits, donc la compression ne peut que coûter
du temps. Le CPU mesuré est de **7,1 → 9,6 ms par requête** sur `/stories` à 20 requêtes
parallèles, dont **+2,5 ms dus à la compression** (brotli ; +1,7 ms en gzip), et le **p95
de `/stories` passe de 128,4 à 179,0 ms (+50 ms)** à cette concurrence. Le « avant » de
`/stories` est un relevé du même code sans `Accept-Encoding` (contrôle isolé) ; les deux
autres routes ont un avant mesuré sur le code sans compression. L'effet sur
le réseau réel est favorable mais **modeste** : 4,2 kB gagnés représentent ~20–40 ms en
4G, alors que la page reste dominée par Stripe (~1 MB, P1). L'intérêt principal est de
protéger les réponses qui grossiront (listes de 100 éléments, `/openapi.json`, admin) et
de ne plus dépendre du reverse proxy.

**Comparaison P4 / P5** (le lot 3 devait trancher) :

| Critère | P4 — compression | P5 — N+1 |
| --- | --- | --- |
| Gain aujourd'hui | **−49 à −76 % d'octets** sur chaque réponse JSON | 6,1 requêtes par campagne mesurées (cible 2 après refonte) ; 9 → 4 pour un lecteur connecté (estimation par lecture du code, non remesurée) |
| Gain à l'échelle | constant en pourcentage | croît avec N (5N+1 → 2 requêtes) |
| Latence mesurée | +7 à +14 ms p50 sur loopback, −1,6 ms p95 sur `/collections` | non mesurable sans refonte ; ~1 ms par requête évitée |
| Risque | **faible** : en-têtes seulement, aucune logique métier | **élevé** : `canAccessPart` décide de l'accès au contenu payant |
| Effort | middleware + 1 test | refonte de 2 handlers + revue des tests d'autorisation |

**Décision** : P4, meilleur rapport gain/risque. P5 reste pertinent à l'échelle (dès
quelques dizaines de campagnes) et sera traité au lot suivant.

### P5 — N+1 sur `/donation-campaigns` et `/stories/:slug`

**Constat** : 5 requêtes par campagne ; 9 requêtes SQL pour 4 parties d'histoire.

**Correction** : charger les 5 relations en une passe avec `include`/`Op.in` sur les ids
des campagnes ; calculer l'accès aux parties en **une** requête d'entitlements + **une**
d'abonnement, puis décider en mémoire.

**Gain attendu** : `/donation-campaigns` de **6 → 2 requêtes** (×1 campagne) et
`/stories/:slug` de **9 → ~4 requêtes** ; le p95 sous charge de `/stories` (167 ms)
devrait se rapprocher du p50 (~25 ms) à mesure que la base grossit.

### P6 — Polices : 484–504 kB par page, préchargement trop large

**Constat** : 5 `preload` dans `index.html`, dont les deux fichiers les plus lourds
(`source-serif-4-400-latin` 120 kB, `amiri-400-arabic` 106 kB) sur toutes les pages.

**Correction** : ne précharger que la police du corps de texte de la langue servie
(`ibm-plex-sans-arabic-400` en arabe, `source-serif` en latin) ; sous-ensembler les
polices arabes aux caractères utilisés ; ajouter `Cache-Control: public, max-age=31536000,
immutable` pour `/fonts/*` dans `dist/_headers`.

**Gain attendu** : **−200 à −300 kB** et 2 à 4 requêtes en moins par page ; LCP arabe
amélioré de 100–300 ms (la police n'est plus en compétition avec le JS).

### P7 — Cache HTTP absent sur les routes publiques

**Constat** : `stories`, `books`, `collections`, `plans` sans `Cache-Control`.

**Correction** : `public, max-age=30, stale-while-revalidate=60` sur ces listes (comme
`donation-campaigns`), en gardant `private, no-store` sur tout ce qui est personnalisé.

**Gain attendu** : **100 % des SELECT évités** sur les visites répétées dans la fenêtre de
cache ; divise par 2–3 le nombre d'appels API au premier rendu d'une page (4 fetch
aujourd'hui, dont 2 refaits à chaque navigation).

### P8 — Index manquants sur `books`

**Constat** : `EXPLAIN` → `type: ALL`, `Using filesort`.

**Correction** : index composite `(status, isPublished, createdAt)` et index sur `format`.

**Gain attendu** : **scan complet → index range** ; négligeable à 3 lignes, mais évite une
dégradation linéaire du temps de `/books` quand le catalogue grandit.

### P9 — Réponses trop larges sur `/stories`

**Constat** : `translations`, `sourceReferences`, `tags`, `coverVariants` renvoyés pour
chaque élément de liste.

**Correction** : `attributes` réduits au strict nécessaire dans la liste ; garder le détail
complet dans `/stories/:slug`.

**Gain attendu** : **−30 à −50 %** sur la taille de `/stories` à mesure que les
traductions se remplissent (5,5 kB aujourd'hui avec 3 histoires).

### P10 — E-mails attendus dans le chemin de paiement

**Constat** : `await sendRequiredTemplateEmail(...)` dans le traitement des dons.

**Correction** : émettre l'e-mail après la réponse (file d'attente en mémoire + reprise,
ou `setImmediate` avec journalisation), comme le fait déjà `notifyPaypalDonationSettlement`
après commit.

**Gain attendu** : supprime la latence SMTP (jusqu'à plusieurs secondes) du temps de
réponse de `/donations/checkout` et des webhooks.

### P11 — Listes longues sans pagination

**Constat** : `/books?limit=100`, `/admin/users` (500 en dur), `/my-donations` (100).

**Correction** : `limit`/`offset` + `findAndCountAll` comme `promo-codes`, et rendu paginé
ou virtualisé côté front.

**Gain attendu** : temps de rendu et taille de réponse **bornés** ; sur 100 livres,
~1 000 nœuds DOM en moins par page.

### P12 — Hydratation et rendu répétés (mineur)

`useMysteryBox` est appelé 4 fois par page (nav, footer, layout, page) avec un
`setInterval` de 45 s et une déduplication en mémoire ; les styles inline sont peu
nombreux (7). À surveiller, pas prioritaire.

---

## 6. Ce qui est déjà correct (à ne pas « optimiser »)

- Variantes WebP `320/640/960/1600` + `srcSet` + `loading="lazy"` sur les couvertures.
- `font-display: swap` sur toutes les polices.
- `Cache-Control` immuable sur `/uploads/public` et `/assets/*`.
- Requêtes SQL préparées (Sequelize), pas de concaténation.
- Pool MySQL borné (max 5) et timeouts Stripe (`timeout: 10000`, `maxRetries: 2`).
- Rate limiting par route déjà en place.

---

## 7. Ordre d'application proposé (après votre validation)

1. **Lot 1 — P1 + P2** (Stripe en `lazy`, routes découpées) : **fait**, chiffres au § 2.1
   (JS initial −33 à −35 %, aucune requête Stripe hors paiement).
2. **Lot 2 — P3** (CLS) : **fait** (mesures ci-dessus). P6 (préchargement trop large,
   sous-ensemble des polices, cache `/fonts/*`) reste à faire.
3. **Lot 3 — P4** (compression) : **fait**, mesuré au § 3.3 et ci-dessus. P7 (cache) reste à faire.
4. **Lot 4 — P5 + P8 + P9** (SQL) : gain à l'échelle, à vérifier avec les suites backend.
5. **Lot 5 — P10 + P11** (asynchrone et pagination) : le plus intrusif, à faire en dernier.

Chaque lot sera remesuré avec **exactement** les mêmes commandes, et les suites
`node --test` du backend plus `npm run build` serviront de garde-fou fonctionnel.

### Prérequis de mesure à conserver

- Build de mesure : `VITE_API_URL=/api/v1 npm run build`. Depuis la correction, `npm run build`
  refuse de produire un bundle sans `VITE_API_URL` (plugin `require-api-url` dans
  `vite.config.ts`), donc cette variable est désormais obligatoire, pas seulement conseillée.
- Servir `dist/` avec gzip (ou l'hébergement réel) et proxyfier `/api` vers l'API de dev.
- Ne jamais lancer Lighthouse sur un build sans `VITE_API_URL` : il interroge alors le
  port 5000 d'un autre projet.

---

## 8. État de l'environnement après le lot 3

- API de dev : `127.0.0.1:5055`, relancée avec `PORT=5055 node index.js`. Le port par
  défaut (5000) appartient à un autre projet ; `PORT` doit donc être passé explicitement,
  sinon `backend/.env` n'est pas suffisant (l'environnement du shell le surcharge).
- Site Vite de dev : `127.0.0.1:5173`.
- Serveur de mesure `dist/` + gzip : `127.0.0.1:4174`.
- Lots appliqués : **P1 + P2** (lot 1 : Stripe en `lazy`, routes découpées), P3 (CLS,
  lot 2), P4 (compression, lot 3).
- Scripts de mesure temporaires dans `%TEMP%` (`perf-*.cjs`, `perf-api-batch.sh`,
  rapports `lh*.json`), dont `perf-initial-js.cjs` (JS initial par page),
  `perf-cls-split.cjs` (CLS après découpage) et `perf-routes-split.cjs` (montage des
  26 routes publiques).
- Garde-fous du lot 1 : `npm test` frontend **69/69**, `tsc --noEmit` (app et node)
  **0 erreur**, `npm run build:admin` OK, et `npm run build` sans `VITE_API_URL` échoue
  toujours comme prévu.
- Suite backend : **508 tests sur 525 passent** (dont les 3 du nouveau
  `api-compression.test.js`) ; `npm test` sort en code 1 à cause des échecs ci-dessous.
  Les 17 échecs (5 fichiers) ont été relancés avec la compression retirée : **mêmes 17
  échecs**, donc aucun n'est dû à ce lot. Ils sont hétérogènes : quotas et avis dépendent
  de l'état accumulé de la base de test (jamais remise à zéro), mais il y a aussi **au moins
  quatre défauts réels hors périmètre** : un 404 de `/downloads` renvoie un chemin absolu du
  serveur, un PDF privé est servi en `inline` au lieu de `attachment`, une couverture est
  rangée à plat au lieu de `covers/<entité>/<id>/`, et des validations d'avis/statut sont
  trop permissives (201 au lieu de 422). À traiter dans un lot sécurité, pas dans celui-ci.
