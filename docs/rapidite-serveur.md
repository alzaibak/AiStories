# Rapidité côté serveur — حكايات إسلامية (Histoires Islamiques)

Date des mesures : 7 décembre 2026. Ce document ne contient que des mesures réelles
(méthode donnée pour chaque chiffre). Les optimisations O1 à O11 sont d'abord proposées
avec leur gain attendu (§ 7) ; **le lot A (O7, O4, O1) a ensuite été appliqué et remesuré**,
résultats au § 11. Les lots B, C et D restent à valider.

---

## 1. Contexte et méthode

| Élément | Valeur |
|---|---|
| API | Node.js 24, Express 4, Sequelize 6, MySQL 8 (`aistories`) |
| Instance mesurée | `backend/index.js`, `PORT=5020`, `TRUST_PROXY=1`, `NODE_ENV` non production |
| Instrumentation | `backend/scripts/perf/api-bench-preload.js`, chargée par `node -r` |
| Générateur de charge | `backend/scripts/perf/api-bench.js` (fetch Node, keep-alive) |
| Volume de la base | 5 histoires, 7 parties, 3 livres, 4 collections, 2 campagnes, 8 dons, 8 abonnements, 6 droits, 5 progressions, 0 événement |
| Auth | jeton signé pour le compte `READER` n° 2 (mêmes clés et mêmes contrôles que la production) |
| Repos avant mesure | process redémarré, 5 requêtes de chauffe par route (ignorées) |
| Mesure | 60 requêtes par route, concurrence 5 ; puis 120 requêtes, concurrence 20 (§ 3) |

**Ce qui est mesuré.** La durée est relevée **dans le processus serveur**, de l'événement
`request` à `finish` : elle exclut le réseau et le client, donc elle isole le temps serveur.
Le nombre de requêtes SQL par appel vient du journal de l'instance Sequelize
(`config/database`), compté par requête HTTP via `AsyncLocalStorage` — pas d'estimation.

Le limiteur global (`300 requêtes / 15 min`) plafonnerait un relevé de 960 requêtes :
chaque requête de mesure porte donc un `X-Forwarded-For` distinct, ce qui exige
`TRUST_PROXY=1` sur l'instance de mesure. **Ce réglage est réservé à la mesure** ; il ne
doit jamais partir en production (IP falsifiable, limiteurs contournables).

**Limites.** La machine est un poste de développement occupé (l'agent, l'antivirus, un
second serveur API du projet tournaient). Les valeurs absolues sont donc gonflées par
rapport à un serveur dédié : `/health` devrait coûter ~1 ms, il en coûte 1,7 à 3.
Les chiffres sont valables **en comparaison interne** (même machine, même passe) et
comme illustration des rapports entre routes, pas comme SLA.

---

## 2. Mesures avant — temps de réponse par route

60 requêtes par route, concurrence 5, côté serveur, en millisecondes.

| Route | p50 | p95 | p99 | SQL / appel | Octets (brut, brotli) | `Cache-Control` |
|---|---:|---:|---:|---:|---:|---|
| `GET /health` | **1,7** | **2,6** | 3,3 | 0 | 47 | — |
| `GET /plans?lang=fr` | 14,6 | 42,5 | 74,0 | 1 | 171 | **absent** |
| `GET /collections?lang=fr` | 40,5 | 70,0 | 79,7 | 1 | 2 217 (703) | **absent** |
| `GET /stories?lang=fr&limit=50` | 48,4 | 118,1 | 132,4 | 1 | 5 423 (1 310) | **absent** |
| `GET /stories/:slug?lang=fr` (invité) | 97,5 | 177,7 | 196,1 | 2 | 2 262 | **absent** |
| `GET /stories/:slug?lang=fr` (connecté) | **276,1** | **348,7** | 356,2 | **19** | 2 288 | **absent** |
| `GET /stories/:slug/parts/1` (connecté, 403) | 119,1 | 139,7 | 145,2 | 7 | 135 | `private, no-store` |
| `GET /books?lang=fr&limit=50` | 25,7 | 51,5 | 62,1 | 1 | 1 274 (655) | **absent** |
| `GET /books/:slug?lang=fr` | 18,6 | 29,9 | 33,1 | 1 | 778 | **absent** |
| `GET /collections/:slug?lang=fr` | 22,6 | 44,5 | 66,8 | 1 | 364 | **absent** |
| `GET /donation-campaigns?lang=fr` | 79,0 | 104,9 | 130,5 | **6** | 826 | `public, max-age=30` |
| `GET /events?lang=fr` | 12,9 | 30,2 | 52,6 | 1 | 180 | **absent** |
| `GET /mystery-box/active` | 16,0 | 27,0 | 33,0 | 1 | 52 | `no-store` |
| `GET /returns/policy` | 34,7 | 69,8 | 75,9 | **3** | 3 577 (1 614) | `public, max-age=300` |
| `GET /me/library` (connecté) | 52,5 | 93,5 | 103,8 | 4 | 559 | `private, no-store` |
| `GET /auth/me` (connecté) | 33,5 | 46,2 | 50,5 | 2 | 1 139 | — |

Les valeurs entre parenthèses sont la taille compressée (brotli) réellement transférée.
La vue client mesurée en parallèle donne un p50 supérieur de 10 à 25 ms : c'est le coût
du client Node et de la boucle locale, pas du serveur.

**Lecture.**

- Le détail d'histoire est la route la plus lente : **276 ms** p50 pour un lecteur
  connecté contre 97,5 ms pour un invité, avec **19 requêtes SQL contre 2**. Ce n'est pas
  le contenu qui coûte, c'est le nombre d'allers-retours MySQL.
- `/donation-campaigns` (79 ms) exécute 6 requêtes pour une seule campagne : il y en a
  une par relation, donc 5 × N pour N campagnes.
- `/returns/policy` exécute 3 requêtes pour une lecture : `START TRANSACTION`,
  `SELECT`, `COMMIT` (la lecture des réglages est enveloppée dans une transaction).
- Les listes (`/stories`, `/collections`, `/books`) tiennent en **une** requête : leur
  coût est le rendu JSON et la sérialisation, pas la base.

---

## 3. Mesures sous charge — concurrence 20

120 requêtes par route, concurrence 20. À comparer avec la ligne « concurrence 5 » du § 2.

| Route | p50 (C=5) | p50 (C=20) | p95 (C=5) | p95 (C=20) | p99 (C=20) | SQL / appel |
|---|---:|---:|---:|---:|---:|---:|
| `GET /stories?limit=50` | 48,4 | **280,0** | 118,1 | **382,5** | 436,3 | 1 |
| `GET /donation-campaigns` | 79,0 | **457,2** | 104,9 | **599,4** | 636,8 | 6 |
| `GET /stories/:slug` (connecté) | 276,1 | **1 359,1** | 348,7 | **1 575,4** | 1 636,8 | 19 |

La dégradation est bien plus forte que la croissance de la concurrence : une route qui ne
fait **qu'une** requête SQL (`/stories`) quintuple son p50. Le facteur commun est le pool
MySQL réglé à **`max: 5`** (`backend/config/database.js`) : au-delà de 5 requêtes
simultanées, toutes les autres attendent une connexion, y compris pour une requête unique
et triviale. `/stories/:slug` cumule les deux problèmes (19 allers-retours × file d'attente).

---

## 4. Requêtes SQL par route (détail mesuré)

| Route | Requêtes | Détail |
|---|---:|---|
| `/stories/:slug` invité | 2 | histoire + parties + vidéos (1), blocs de parties (1) |
| `/stories/:slug` connecté | **19** | 1 jeton (`User`), 1 histoire, 1 blocs, 1 progression, puis **3 requêtes par partie et par vidéo** : 10 `Entitlement` + 5 `Subscription` pour 4 parties et 1 vidéo (vérifié requête par requête sur un appel tracé) |
| `/stories/:slug/parts/1` connecté (403) | 7 | 4 requêtes de contexte + les 3 requêtes d'accès de la partie demandée |
| `/donation-campaigns` | 6 | 1 liste + `paidDonations`, `DonationTier`, `CampaignItem`, `DistributionPlace`, `CampaignUpdate` par campagne |
| `/me/library` | 4 | droits, commandes, livres |
| `/returns/policy` | 3 | `START TRANSACTION` + `SELECT` + `COMMIT` |
| `/auth/me` | 2 | `User.findByPk` + profil |

Les index utilisés par ces requêtes sont corrects (`story_parts(storyId, partNumber)`,
`reading_progress(userId, storyId)`, `entitlements(userId, resourceType, resourceId,
expiresAt)`, `subscriptions(userId, status)`) : c'est **le nombre d'allers-retours** qui
coûte, pas un plan d'exécution.

---

## 5. Plans d'exécution et index

`EXPLAIN` des requêtes de liste publiques :

| Requête | type | clé utilisée | lignes | Extra |
|---|---|---|---:|---|
| Livres publiés, tri `createdAt` | **ALL** | **aucune** | 3 | **Using filesort** |
| Campagnes actives/terminées, tri `createdAt` | **ALL** | **aucune** | 2 | **Using filesort** |
| Événements publiés, tri `startsAt` | **ALL** | **aucune** | 0 | **Using filesort** |
| Histoires publiées, tri semaine/`publishAt` | ref | `stories_status_publish_at` | 3 | Using filesort |

Index existants (extraits) : `books(slug)`, `books(collectionId)`, `books(storyId)`,
`donation_campaigns(slug)`, `community_events(slug)`, `stories(slug)`,
`stories(collectionId, status)`, `stories(status, publishAt)`.

Il manque, sur `books` et `donation_campaigns`, un index couvrant
`(statut, date de tri)` : à 3 lignes le scan complet est invisible, mais il devient
linéaire avec le catalogue, et le `filesort` croît avec le nombre de lignes publiées.

---

## 6. Ce qui est déjà en place (à ne pas « ré-optimiser »)

- **Compression** : middleware `compression` (brotli qualité 4, puis gzip), seuil 1 kB,
  `Vary: Accept-Encoding` posé même sur les 304. Mesuré : 5 423 → **1 310 o** sur
  `/stories` (−76 %), 2 217 → **703 o** sur `/collections` (−68 %), 1 274 → **655 o** sur
  `/books` (−49 %), 3 577 → **1 614 o** sur `/returns/policy` (−55 %).
- **ETag** : présent sur toutes les réponses JSON (`W/"…"`), donc 304 gratuits après la
  première visite — la brique manquante est le `Cache-Control` qui autorise le client à
  les réutiliser sans revalider (§ 7, O4).
- **Fichiers statiques** : `/uploads/public` en `max-age=30d, immutable` + variantes WebP.
- **Keep-alive** HTTP serveur réglé (`KEEP_ALIVE_TIMEOUT_MS = 0`, corrige les ECONNRESET).
- **Sécurité des réponses personnalisées** : `private, no-store` déjà posé sur les routes
  de compte, panier, téléchargements, progression.
- **Limiteurs** par route (auth, dons, panier, webhooks exemptés) : déjà en place ; ils
  coûtent quelques dizaines de µs et ne sont pas un goulot.

---

## 7. Optimisations proposées, par impact

Chaque proposition indique le constat **mesuré**, la correction, le gain **attendu** et le
risque. Le coût marginal d'un aller-retour SQL mesuré sur cette instance est de
**≈ 10,5 ms par requête** (`(276,1 − 97,5) / (19 − 2)`), valeur utilisée pour les
estimations.

### O1 — Supprimer les requêtes en boucle de `/stories/:slug` (impact fort)

**Constat** : 19 requêtes SQL pour 4 parties publiées, 276 ms p50, 1 359 ms à C=20.
L'appel tracé montre 3 requêtes d'accès **par partie et par vidéo** :
`findActiveEntitlement`, puis `hasActiveSubscription`, puis `hasPremiumEntitlement` —
soit 15 requêtes pour 4 parties et 1 vidéo, alors que la réponse est identique pour
toutes les parties (aucun droit, aucun abonnement actif dans ce compte).

**Correction** :
1. une requête d'entitlements pour toutes les parties et l'histoire
   (`resourceId IN (…)` + `resourceType`), une requête d'abonnements, une de progression ;
2. décision d'accès calculée en mémoire à partir de ces ensembles (même règle, mêmes
   statuts `completed/current/available/locked_*`) ;
3. les blocs sont déjà chargés en une seule requête (mesuré), rien à changer de ce côté.

**Gain attendu** : 19 → **6 requêtes**, soit ≈ −135 ms de p50 (276 → ~140 ms) et ≈ −60 %
sous charge à C=20 (1 359 → ~500 ms). Le gain croît avec le nombre de parties : une
histoire de 20 parties passerait d'environ 64 requêtes à 6. **Mesuré au § 11** : −57 % de
p50, −69 % de p95, 19 → 6 requêtes.

**Risque : élevé.** C'est la fonction qui décide de l'accès au contenu payant. La
réécriture doit conserver à l'identique les cas « partie déverrouillée par droit »,
« abonnement expiré », « accès anticipé », « invité » et les codes d'erreur
(`LOGIN_REQUIRED`, `SEQUENCE_LOCKED`, `CONTENT_LOCKED`). Garde-fou : suites d'autorisation
existantes (`backend/tests`) relancées avant/après, plus un test comparant, pour un même
utilisateur, la liste `parts[].status` avant et après refonte.

### O2 — Supprimer le 5 × N de `/donation-campaigns` (impact fort)

**Constat** : 6 requêtes pour 1 campagne (1 liste + 5 relations), 79 ms p50, 457 ms à C=20.

**Correction** : après la liste, charger les 5 relations en une passe avec
`campaignId IN (…)` (5 requêtes au total, indépendantes du nombre de campagnes), puis
répartir en mémoire avant d'appeler `campaignDto`.

**Gain attendu** : le coût devient **6 requêtes quel que soit N** (1 liste + 5 relations)
au lieu de 5N+1. Sur la base actuelle (1 campagne active), le total reste 6 : **aucun
gain mesurable aujourd'hui**. Dès 2 campagnes : 11 → 6 ; à 5 campagnes : 26 → 6, soit
≈ −200 ms de p50 (≈ +10,5 ms par requête évitée). À C=20, la file d'attente du pool
amplifie ce gain (457 ms mesurés pour 6 requêtes : la même route à 26 requêtes n'aurait
pas tenu la charge).

**Risque : moyen** (agrégats financiers). Garde-fou : comparer les octets et les valeurs
(`raisedAmount`, `sponsoredUnits`, `donorCount`, `amountPercent`) avant/après sur la même
base ; tests des campagnes.

### O3 — Dimensionner le pool MySQL (impact fort sous charge)

**Constat** : `pool.max = 5` ; à concurrence 20, `/stories` (une seule requête SQL par
appel) passe de 48 à **280 ms** p50 et de 118 à **382 ms** p95. C'est de l'attente de
connexion, pas du travail.

**Correction** : rendre le pool réglable (`MYSQL_POOL_MAX`, défaut 10, `min: 2`), et
vérifier `max_connections` côté MySQL avant de monter plus haut. Le pool est partagé par
tout le processus : 10 connexions suffisent tant que les requêtes restent courtes.

**Gain attendu** : à C=20, p95 de `/stories` ramené vers le niveau mesuré à C=5
(~120–150 ms) ; aucun changement mesurable à charge faible.

**Risque : faible.** Une valeur trop haute déplace la file d'attente de Node vers MySQL ;
plafonner selon `max_connections`.

### O4 — En-têtes de cache HTTP sur les routes publiques (impact moyen, effort faible)

**Constat** : aucun `Cache-Control` sur `plans`, `collections`, `stories`, `books`,
`events`, ni sur le détail d'histoire. Chaque navigation refait donc tous les `SELECT`,
alors que l'`ETag` permettrait déjà un 304.

**Correction** :
- listes publiques : `public, max-age=30, stale-while-revalidate=120` ;
- détail d'histoire : `public` **uniquement sans `Authorization`**, `private, no-store`
  dès qu'un lecteur est identifié (la réponse contient sa progression) ; idem pour
  `/stories/:slug/parts/*` ;
- conserver `private, no-store` sur tout ce qui est personnalisé (déjà le cas).

**Gain attendu** : sur une visite dans la fenêtre de 30 s, **0 requête serveur** (cache
navigateur) et un 304 au-delà ; pour un CDN, la même chose à l'échelle de tous les
utilisateurs. Aucun gain sur la première visite : c'est un gain de charge, pas de latence
initiale.

**Risque : moyen si mal appliqué.** Marquer `public` une réponse personnalisée
exposerait la progression d'un lecteur à un autre : la règle « `Authorization` présente →
`private` » doit être posée dans le handler, pas seulement par route.

### O5 — Cache mémoire à durée de vie pour les données de référence (impact moyen)

**Constat** : aucun cache dans le backend (`grep` : aucun utilitaire de cache). `plans`,
`collections`, `books`, `events` sont relus à chaque visite alors qu'ils changent surtout
lors des publications admin.

**Correction** : petit cache en processus (`Map` + horodatage), clé `${ressource}:${lang}`
— **jamais** de clé utilisateur ni de données personnelles —, TTL 30 à 60 s, taille
bornée, vidé sur les mutations admin concernées (publication d'histoire, création de
collection, mise à jour de livre) pour ne pas dépendre du seul TTL.

**Gain attendu** : hit ≈ **2 à 5 ms** (sérialisation seule) contre 14 à 40 ms mesurés, et
−1 requête SQL par hit ; le contenu reste correct à 30–60 s près.

**Risque : moyen.** Un cache partagé mal clé (sans la langue) servirait du français à un
lecteur arabe ; une invalidation oubliée figerait une publication. À faire après O1/O2,
qui réduisent déjà la charge.

### O6 — Index manquants sur `books`, `donation_campaigns`, `community_events` (impact à l'échelle)

**Constat** : `EXPLAIN` → `type: ALL`, aucune clé, `Using filesort` sur les trois listes
publiques (§ 5).

**Correction** (migration additive, avec `down`) :
`books(status, isPublished, createdAt)` (ou `(status, createdAt)`),
`donation_campaigns(status, createdAt)`, `community_events(status, startsAt)`.

**Gain attendu** : **nul à la taille actuelle** (2 à 3 lignes) ; à 1 000 livres, on
remplace un scan complet + tri en mémoire par un parcours d'index borné par le `LIMIT`.
C'est une assurance contre la dégradation linéaire, pas un gain immédiat.

**Risque : faible.** Index additifs, coût d'écriture négligeable à ce volume. À appliquer
sur une base sauvegardée (le serveur exécute les migrations au démarrage).

### O7 — Sortir la lecture de `/returns/policy` de sa transaction (impact moyen, effort faible)

**Constat** : 3 requêtes mesurées — `START TRANSACTION`, `SELECT`, `COMMIT` — pour une
lecture de réglages, 34,7 ms p50. La cause est `ReturnPolicySettings.findOrCreate()`
(`backend/utils/returns/policy.js`) : `findOrCreate` ouvre une transaction même quand la
ligne existe, ce qui est le cas normal.

**Correction** : `findOne` d'abord, `create` uniquement si la ligne manque (ou garantir la
ligne par migration/seed) ; aucune écriture dans ce chemin.

**Gain attendu** : 3 → **1 requête**, ≈ −20 ms de p50 (34,7 → ~15–20 ms), deux
allers-retours en moins par affichage de la politique de retour.

**Risque : faible.** Chemin en lecture seule ; vérifier que `getReturnPolicy()` n'écrit
pas de valeur par défaut.

### O8 — Réponses de liste allégées (impact moyen à l'échelle)

**Constat** : `/stories` renvoie pour chaque élément `translations`, `sourceReferences`,
`tags`, `coverVariants`, `heroImage`, `socialImage`, `focalPoint`, `reviewer` — alors que
la carte n'affiche que titre, résumé, couverture (5 423 o pour 3 histoires aujourd'hui).

**Correction** : réduire `attributes` au strict nécessaire dans la liste, garder le
détail complet dans `/stories/:slug` ; retirer `reviewer` de la liste publique (le nom du
relecteur n'a d'usage que côté admin).

**Gain attendu** : **−30 à −50 %** de taille de réponse dès que les traductions sont
remplies (100 histoires × 3 langues), donc moins de sérialisation et moins de réseau.

**Risque : faible**, à condition de ne pas casser le contrat du front (vérifier les
champs lus par `StoryCard` et la page catalogue).

### O9 — Pagination côté serveur (impact moyen à l'échelle)

**Constat** : `/stories` et `/books` acceptent `limit` (1–100) mais **aucun `offset`** ;
`/admin/users` plafonne à 500 en dur ; `/my-donations` à 100.

**Correction** : `offset`/`limit` + total (comme `promo-codes`, qui utilise déjà
`findAndCountAll`), puis pagination ou virtualisation côté front.

**Gain attendu** : temps et taille de réponse **bornés** indépendamment de la croissance
du catalogue ; supprime le chargement de 100 cartes d'un coup sur `/books`.

**Risque : faible** (paramètre optionnel, comportement par défaut inchangé).

### O10 — Infrastructure : HTTP/2 ou HTTP/3 et CDN des images (impact faible en local)

**Constat** : serveur `http.createServer` (HTTP/1.1) ; les images publiques sont déjà en
`immutable` + variantes WebP.

**Correction** : terminer TLS en HTTP/2 (ou HTTP/3) au niveau du reverse proxy/CDN, servir
`/uploads/public` et les assets versionnés par CDN.

**Gain attendu** : multiplexage et latence perçue pour les clients éloignés ; nul sur une
boucle locale — non mesurable ici, à valider en préproduction.

### O11 — Traitements longs hors du chemin de réponse (impact ponctuel)

**Constat** : les envois d'e-mails de règlement sont attendus dans le handler
(`backend/routes/payments.js`, `await sendRequiredTemplateEmail(...)` aux lignes 134, 177,
231, 3382) ; un SMTP lent allonge directement la réponse du checkout et des webhooks.

**Correction** : s'appuyer sur la file d'e-mails déjà présente (migration
`024-email-notification-queue`) ou publier après la réponse, avec réessais et suivi.

**Gain attendu** : supprime la latence SMTP (jusqu'à plusieurs secondes) du temps de
réponse ; non mesuré ici (aucun SMTP réel pendant le relevé).

---

## 8. Ordre d'application proposé

| Lot | Contenu | Gain attendu | Risque |
|---|---|---|---|
| **A** | O1 (N+1 histoire), O7 (transaction de lecture), O4 (en-têtes) | **fait** — mesuré au § 11 | moyen (O1), faible (O7, O4) |
| **B** | O2 (N+1 campagnes), O3 (pool) | campagnes : coût constant au lieu de 5N+1 (gain à partir de 2 campagnes) ; p95 sous charge divisé par ~2 | moyen |
| **C** | O6 (index), O8 (payload), O9 (pagination) | neutralise la dégradation quand le catalogue grossit | faible |
| **D** | O5 (cache), O10 (HTTP/2, CDN), O11 (e-mails asynchrones) | charge base divisée sur les hits ; latence perçue | moyen (O5) |

Chaque lot sera remesuré avec **exactement** la même commande et les mêmes paramètres
(§ 1), puis les suites `npm test --prefix backend` serviront de garde-fou fonctionnel.

---

## 9. Garde-fous

- **Aucun changement de résultat** : à chaque lot, comparer les réponses avant/après route
  par route (corps JSON identique, à l'ordre près) et relancer les tests backend.
- **Aucune fuite entre utilisateurs** : le cache mémoire ne contient que des données
  publiques, avec la langue dans la clé ; toute réponse dépendant du lecteur reste
  `private, no-store` et n'est jamais mise en cache partagée.
- **Cache HTTP** : `public` seulement si la requête n'a pas d'`Authorization` ; un
  `Vary: Authorization` seul ne suffit pas à protéger une progression de lecture.
- **Migrations** : index additifs uniquement, avec `down`, appliqués après sauvegarde.
- **Mesure obligatoire** : chaque optimisation est mesurée avant/après sur les mêmes
  routes, la même base et la même concurrence ; une optimisation qui ne montre pas de
  gain est retirée.

---

## 10. Limites de cette étude

- Base de développement quasi vide (5 histoires, 3 livres) : les temps SQL sont un
  **plancher** et les gains liés au volume (O6, O8, O9) ne sont pas mesurables ici.
- Machine partagée et chargée : les valeurs absolues sont supérieures à celles d'un
  serveur dédié ; seules les comparaisons internes sont fiables.
- Routes admin non mesurées (elles exigent une session admin et des données de
  production réalistes) ; les agrégats du tableau de bord restent à instrumenter.
- Aucun profil CPU Node (`--cpu-prof`) : la répartition entre MySQL, sérialisation JSON et
  middleware n'est pas isolée au-delà des comptages de requêtes.
- Les gains annoncés pour O2, O3 et O5 sont des **estimations** fondées sur les comptages
  mesurés (10,5 ms par aller-retour) ; seul O1 (et O7) a été remesuré après application
  (§ 11).

---

## 11. Lot A — appliqué et mesuré

### 11.1 Ce qui a changé

| Point | Fichiers | Changement |
|---|---|---|
| O7 | `backend/utils/returns/policy.js` | `findOne` d'abord, `findOrCreate` seulement si la ligne manque : plus de transaction pour une lecture |
| O4 | `backend/utils/cacheHeaders.js` (nouveau), `backend/routes/storyPlatform.js`, `backend/routes/payments.js` | `public, max-age=30, stale-while-revalidate=120` sur les listes publiques, `private, no-store` dès qu'un `Authorization` est présent, `Vary: Authorization` sur les réponses lisibles par un invité |
| O1 | `backend/utils/contentAccess.js`, `backend/routes/storyPlatform.js` | `loadAccessContext()` charge droits et abonnements en 2 requêtes, réutilisées pour toutes les parties et vidéos ; `canAccessPart()` accepte ce contexte, `evaluatePartAccess()` applique les mêmes règles dans le même ordre |

### 11.2 Accès au contenu payant : identique (vérifié)

`backend/scripts/perf/parts-status.js` capture, pour un jeu de profils et d'histoires,
`parts[].status`, `accessible`, la progression et la disponibilité des vidéos. Deux
instantanés pris avant et après, puis comparés :

| Profil | `companionship-in-the-cave` | `honesty-in-the-library` | `gggg` |
|---|---|---|---|
| invité | `current` | `login_required` | `login_required` ×4 |
| user 2 (READER, abonnements expirés) | `completed` | `locked_subscription` | `locked_subscription` ×4 |
| user 12 (READER, abonnement actif) | `completed` | `completed` | `current, locked_sequence, locked_sequence, locked_sequence` |
| user 17 (REVIEWER) | `current` | `current` | `current, available, available, available` |

**`diff` des deux instantanés : seule la date de prise diffère** — statuts, drapeaux
`accessible`, progression (`completedParts`, `currentPartNumber`, `finished`,
`newPartAvailable`) et vidéos sont identiques au caractère près. Le cas « abonnement
actif mais séquence non terminée » (`locked_sequence`) et le cas « droit expiré »
(`locked_subscription`) sont donc bien couverts.

### 11.3 Temps de réponse avant / après

Même protocole que § 1 (instance instrumentée sur `5020`, mesure côté serveur, chauffe
ignorée). Les valeurs absolues diffèrent de § 2, prises lors d'une autre passe : la
comparaison ci-dessous a été faite dans la même session, à quelques minutes d'intervalle,
avec redémarrage du processus entre les deux.

**60 requêtes par route, concurrence 5** (deux passes « après » pour voir la variance) :

| Route | Avant p50 | Avant p95 | Après p50 | Après p95 | SQL / appel |
|---|---:|---:|---:|---:|---:|
| `/stories/:slug` (connecté) | 374,9 | 676,1 | **161,8 / 162,0** | 207,5 / 444,9 | **19 → 6** |
| `/stories/:slug` (invité) | 116,0 | 171,8 | 100,3 / 105,1 | 123,8 / 443,9 | 2 → 2 |
| `/returns/policy` | 38,9 | 60,5 | **22,0 / 21,6** | 43,2 / 64,8 | **3 → 1** |

**120 requêtes par route, concurrence 5** (après, pour stabiliser les centiles) :

| Route | p50 | p95 | p99 | SQL / appel |
|---|---:|---:|---:|---:|
| `/stories/:slug` (connecté) | **163,6** | 308,9 | 400,7 | 6 |
| `/stories/:slug` (invité) | 107,5 | 183,4 | 220,8 | 2 |
| `/returns/policy` | **21,9** | 31,2 | 42,8 | 1 |

**Concurrence 20, 120 requêtes** (`/stories/:slug` connecté) :

| Variante | p50 | p95 | p99 | SQL / appel |
|---|---:|---:|---:|---:|
| Boucle d'origine | 1 316,2 | 1 687,1 | 2 018,8 | 14\* |
| Après | **655,9** | 1 364,8 | 1 960,7 | 6 |

\* Mesure « avant » prise en rétablissant la boucle d'origine alors que le nouveau
`canAccessPart` était déjà en place : 14 requêtes au lieu des 19 du code initial, donc
**chiffre conservateur**. Sur le code réellement d'origine (19 requêtes), la même route
mesurait 1 359 ms p50 à concurrence 20 (§ 3).

**Lecture.**

- `/stories/:slug` connecté : **−57 % de p50** (374,9 → 161,8 ms) et **−69 % de p95**
  (676,1 → 207,5 ms) à concurrence 5, avec **19 → 6 requêtes**. À concurrence 20, le p50
  est divisé par deux ; le p95 reste haut parce que le pool MySQL (`max: 5`) est
  désormais le facteur limitant. Le lot B (O3) rend ce pool réglable ; la contre-mesure
  de § 12.4 ne permet pas, sur ce poste, d'attribuer au réglage un gain démontrable.
- `/returns/policy` : **−44 % de p50** et **3 → 1 requête**, sans autre changement.
- `/stories/:slug` invité : inchangé, comme attendu (2 requêtes avant et après, aucune
  boucle d'accès pour un invité) ; les écarts observés (100 à 107 ms p50) sont dans le
  bruit de la machine.
- Le p95 est sensible aux pics du poste avec 60 échantillons (une seule requête lente le
  fixe) : les deux passes « après » à N=60 le montrent (207,5 vs 444,9 ms) alors que le
  p50 est stable à 1 ms près. À N=120, p95 = 308,9 ms pour un p99 de 400,7 ms.

### 11.4 En-têtes observés après application

| Route | `Cache-Control` | `Vary` |
|---|---|---|
| `/stories`, `/books`, `/events`, `/plans`, `/collections`, `/collections/:slug` | `public, max-age=30, stale-while-revalidate=120` | `Origin, Accept-Encoding` |
| `/stories/:slug` (invité) | `public, max-age=30, stale-while-revalidate=120` | `Origin, Accept-Encoding, Authorization` |
| `/stories/:slug` (connecté) | `private, no-store` | `Origin, Accept-Encoding` |
| `/stories/:slug/parts/:n` | idem détail d'histoire (public invité, `private, no-store` connecté) | idem |
| `/returns/policy`, `/donation-campaigns` | inchangés (`public, max-age=300` / `30`) | inchangé |

L'`ETag` reste présent : dans la fenêtre de 30 s le navigateur réutilise la réponse, au-delà
il revalide et récupère un 304.

### 11.5 Garde-fou de non-régression

`node tests/support/run-tests.js` sur les suites touchées — `cache-headers` (nouveau),
`content-access`, `return-policy`, `returns-routes.integration`, `http`, `http-hardening`,
`api-compression`, `entitlements-library.integration`, `admin-story-parts` :
**66 tests, 66 passent, 0 échec** (code de sortie 0).

`backend/tests/cache-headers.test.js` fige la règle d'en-têtes du lot A :

| Cas | Attendu |
|---|---|
| `/collections`, `/books` (liste publique) | `public, max-age=30, stale-while-revalidate=120`, et **pas** de `Vary: Authorization` (une liste ne dépend pas du lecteur) |
| `/stories/:slug` sans jeton | même `public` + `Vary: Authorization` |
| `/stories/:slug` avec jeton | `private, no-store`, corps contenant `progress` |
| `/me/library` avec jeton | `private, no-store` (route personnalisée) |

Le test a été vérifié par mutation : en neutralisant la branche `Authorization` de
`setReaderAwareCache`, le cas « jeton présenté » échoue (3 pass / 1 fail) ; en retirant le
`setPublicCache` de `/books`, le cas « liste publique » échoue (3 pass / 1 fail).
Restaurations faites, la suite repasse à 4/4 puis 66/66.

Hors lot : `download-quota.integration.test.js` conservait **2 échecs** (message brut
`ENOENT` + chemin absolu au lieu d'un 404 propre quand un PDF a disparu du disque).
Ce comportement n'était pas touché par le lot A ; le défaut est corrigé depuis (404
propre avant consommation, et à l'envoi si le fichier disparaît entre-temps) — voir
§ 12.6, « Suite complète : 529/529 ».

## 12. Lot B — appliqué et mesuré

### 12.1 Ce qui a changé

| Point | Fichiers | Changement |
|---|---|---|
| O2 | `backend/routes/donationPlans.js` | `loadCampaignRelations(ids)` charge dons payés, paliers, livres, lieux de distribution et actualités de **toutes** les campagnes en 5 requêtes `campaignId IN (…)`, puis regroupe en mémoire ; `campaignDto(campagne, langue, relations)` devient synchrone. La liste ne fait plus 5 requêtes par campagne. |
| O3 | `backend/config/database.js`, `backend/.env.example` | `pool.max` lit `MYSQL_POOL_MAX` (défaut **10**, `min` porté à 2) ; `acquire` (30 s) et `idle` (10 s) inchangés. Variable documentée dans `.env.example`. |

Un détail qui aurait changé le résultat : le `limit: 20` des actualités est conservé,
mais appliqué **par campagne après regroupement** (`slice(0, 20)`). Un `LIMIT` global
dans la requête groupée aurait tronqué les campagnes suivantes dès qu'une première
campagne a beaucoup d'actualités.

### 12.2 Requêtes par campagne : 5N+1 → 6

La base de développement ne contient qu'**une** campagne active (`qa-campagne`,
4 dons mais 0 palier / item / lieu / actualité), pour laquelle le passage de 5N+1 à 6 ne
change rien. L'échelle a donc été mesurée avec un harnais jetable qui remplace
`DonationCampaign.findAll` par N campagnes factices et `Donation.findAll` par des dons
variés (montants, anonymat, même donateur deux fois) : **aucune ligne n'est écrite en
base**, et les 4 requêtes de relations restent réelles et comptées.

| Campagnes servies | Requêtes SQL (avant) | Requêtes SQL (après) |
|---:|---:|---:|
| 1 | 4 | **4** |
| 2 | 8 | **4** |
| 5 | 20 | **4** |

(4 = paliers + items + lieux + actualités ; la requête de dons est remplacée par le stub,
la requête de liste aussi, d'où 4 et non 6. Sur la route réelle à une campagne, le banc
compte **6 requêtes par appel avant comme après** : 1 liste + 4 relations + 1 dons.)

### 12.3 Montants identiques (vérifié)

Deux vérifications, avec `diff` des JSON :

- **Campagnes de test du harnais**, instantanés avant et après pour N = 1, 2 et 5 :

| Campagne | Levé / objectif | % | Donateurs |
|---|---|---:|---:|
| `campagne-1` (objectif en montant, 2 dons dont 1 anonyme) | 100,00 / 5 000,00 | 2 % | 2 |
| `campagne-2` (objectif en livres, don de 5 000,00) | 5 000,00 / 5 000,00 | 100 % | 1 |
| `campagne-3` (aucun don, objectif 100,00) | 0,00 / 100,00 | 0 % | 0 |
| `campagne-4` (don de 0,01) | 0,01 / 5 000,00 | 0 % | 1 |
| `campagne-5` (2 dons du **même** donateur) | 20,00 / 5 000,00 | 0,4 % | 1 |

  Les trois instantanés sont **identiques au caractère près** : `raisedAmount`,
  `amountPercent`, `unitsPercent`, `donorCount`, `sponsoredUnits`, `amountReached`,
  `totalCost`, `supporters`, `tiers`, `items`, `places`, `updates`. Le cas « objectif
  atteint » (100 %), le cas « même donateur deux fois » (1 donateur pour 2 dons) et le cas
  « objectif en livres » (`items_goal`) sont couverts.
- **Route réelle** (`/donation-campaigns` et `/donation-campaigns/qa-campagne`) : les deux
  réponses capturées avant et après sont **identiques octet pour octet** (826 octets pour
  la liste).

### 12.4 Temps de réponse : la première mesure ne se reproduit pas

Même protocole que § 11 : instance instrumentée sur `5020`, mesure côté serveur, chauffe
ignorée, redémarrage du processus à chaque changement de variante.

La **première** passe avant/après donnait 96,4 → 67,1 ms de p50 sur `/donation-campaigns`
(−30 %) et 217,3 → 128,9 ms sur `/stories` à concurrence 20 (−41 %). Ces deux écarts ne
survivent pas à la répétition. Toutes les passes réalisées ensuite, dans la même session :

**`/donation-campaigns`, 60 requêtes, concurrence 5, p50 serveur (ms)** :

| Variante | Passes | Médiane |
|---|---|---:|
| Ancien code, pool 5 | 58,6 · 42,2 · 46,5 | **46,5** |
| Nouveau code, pool 5 | 63,7 · 47,1 · 48,6 · 25,0 | **47,9** |
| Nouveau code, pool 10 | 67,1 · 141,7 · 92,1 · 37,3 · 30,5 · 21,7 | 62,2 |

**`/stories`, 120 requêtes, concurrence 20, p50 serveur (ms)** :

| Variante | Passes (alternées dans le temps) | Médiane |
|---|---|---:|
| Pool 5 | 85,5 · 86,3 · 63,1 · 101,0 | 85,9 |
| Pool 10 | 86,9 · 71,1 · 57,4 · 51,8 | 64,3 |

**Lecture honnête.**

- Sur `/donation-campaigns`, l'ancien code et le nouveau, **à pool identique (5)**, donnent
  la même chose : médiane 46,5 vs 47,9 ms, écarts par passe de 5 ms pour une dispersion
  interne de 25 à 64 ms. **O2 n'apporte aucun gain de latence mesurable** sur cette base :
  avec une seule campagne, il ne supprime qu'une attente en série sur deux round-trips.
  Le 96,4 → 67,1 ms du premier relevé venait de l'état de la machine, pas du code.
- Sur `/stories` à concurrence 20, pool 10 est **peut-être** un peu plus rapide (médiane
  64,3 vs 85,9 ms), mais les plages se recouvrent (52–87 contre 63–101 ms) et l'ordre des
  passes mélange l'effet du pool et la dérive de la machine. Ce n'est pas une preuve de
  −41 %.
- À pool 5, la même route a mesuré 85,5 puis 101,0 ms, contre **217,3 ms** lors de la passe
  « avant » du premier relevé : un facteur 2,5 sur un binaire identique et des données
  identiques.
- Ce qui reste solide, parce que cela ne dépend pas du temps : le **nombre de requêtes**
  (5N+1 → 6, mesuré à 4 / 8 / 20 contre 4 / 4 / 4 pour 1 / 2 / 5 campagnes), l'égalité des
  **montants** et des charges utiles (§ 12.3), et les **tests** (§ 12.6).
- Aucun en-tête de cache ne change : `/donation-campaigns` reste `public, max-age=30`
  (voir § 11.4).

### 12.5 Réglage du pool

| Réglage | Avant | Après |
|---|---|---|
| `pool.max` | 5 en dur | `MYSQL_POOL_MAX`, défaut **10** |
| `pool.min` | 0 | 2 |
| `pool.acquire` / `pool.idle` | 30 000 / 10 000 ms | inchangés |

Le serveur MySQL local accepte `max_connections = 151` et aucune limite par utilisateur :
10 connexions par processus d'API laissent de la marge pour les tests et les scripts.
La valeur doit rester **sous `max_connections`** si plusieurs processus d'API tournent sur
la même base (chaque processus ouvre son propre pool).

### 12.6 Garde-fous de non-régression

Suites touchées (dons, paiements, campagnes) et suites du lot A relancées :

| Suite | Tests | Résultat |
|---|---:|---|
| `payments.test.js` | 17 | 17 / 17 |
| `paymentsOrdersDonations.test.js` | 18 | 18 / 18 |
| `donation-checkout-embedded.test.js` | 5 | 5 / 5 |
| `donation-emails.test.js` | 7 | 7 / 7 |
| `payment-reconciliation.integration.test.js` | 4 | 4 / 4 |
| `payments-webhook-rate-limit.test.js` | 2 | 2 / 2 |
| `cache-headers.test.js` (lot A) | 4 | 4 / 4 |

**57 tests, 57 passent, 0 échec.**

Une particularité à connaître : `payments-webhook-rate-limit.test.js` laisse un handle
ouvert, donc `node --test` affiche ses résultats mais le processus ne rend pas la main
(il faut `--test-force-exit`, ou le laisser expirer). Le phénomène est **identique avec
`MYSQL_POOL_MAX=5`**, donc antérieur à O3 et sans rapport avec la taille du pool ; il
n'affecte pas le verdict des tests. Le script `npm test` (`backend/package.json`) passe
désormais `--test-force-exit` : la suite rend la main et `npm test` sort avec le code de
`node --test`.

#### Suite complète : le pool à 10 ne change rien (état au moment du lot B)

Le pool est global : la suite entière a donc été lancée deux fois, une fois avec le
défaut (10), une fois avec `MYSQL_POOL_MAX=5`.

| Exécution | Tests | Passent | Échouent |
|---|---:|---:|---:|
| `MYSQL_POOL_MAX` non défini (10) | 529 | 502 | 27 |
| `MYSQL_POOL_MAX=5` | 529 | 502 | 27 |

Les deux listes d'échecs sont **identiques** (`diff` vide) : le passage de 5 à 10
connexions ne casse aucune suite et ne répare rien non plus. Pendant l'exécution,
`Threads_connected` reste entre 9 et 20 (max_connections = 151) : la marge est large.

Les 27 échecs se répartissent en deux groupes.

1. **10 dans `paypal-books.e2e.test.js` (9 tests + l'échec de niveau fichier) : régression
   du lot A, corrigée.** Le bouchon `ReturnPolicySettings` de ce test n'exposait que
   `findOrCreate` ; depuis O7,
   `utils/returns/policy.js` appelle `findOne` d'abord, d'où
   `ReturnPolicySettings.findOne is not a function` et 500 sur la création de commande.
   La sous-suite de 57 tests du § 12.6 ne contenait pas ce fichier. Le bouchon a reçu un
   `findOne` qui rend `null` (aucune ligne en mémoire, donc même chemin qu'avant O7) :
   la suite repasse à **11/11**, et la suite complète à **529 tests, 512 passent, 17
   échouent** (les mêmes 17 qu'à l'identique).
2. **17 échecs préexistants, hors lot A et B** (même liste à pool 5, et reproduits en
   lançant les fichiers un par un, donc sans effet du parallélisme). Treize ont été
   corrigés (7 sur le quota, 6 sur les avis — voir plus bas). Quatre restaient, tous
   corrigés ensuite (§ « Suite complète : 529/529 ») :

| Fichier | Échecs | Défaut observé alors |
|---|---:|---|
| `download-quota.integration.test.js` | 2 | `ENOENT` brut + chemin absolu au lieu d'un 404 propre (déjà consigné § 11.5) |
| `public-image-upload-route.test.js` | 1 | image rangée hors de `covers/<entité>/<id>/` |
| `media-content-disposition.test.js` | 1 | PDF non servi en pièce jointe |

Ces trois fichiers portent sur le stockage ; le lot B n'y touchait pas.

Les **7 échecs de `media-quota-routes.test.js`** avaient la même cause que les schémas
non branchés : `utils/storageQuota.js` n'était appelé **que par son propre test unitaire**,
aucune route ne le consultait — d'où des 201 au lieu de 413. Les trois chemins d'envoi
l'appliquent maintenant : `upload-url` refuse (413 `STORAGE_QUOTA_EXCEEDED`) dès que le
restant est nul et renvoie `remainingBytes` ; `:id/upload` vérifie le quota sur la taille
réellement stockée, après vérification/compression du PDF à l'envoi (422 `INVALID_PDF`
pour un fichier illisible, plus de réécriture à la finalisation) ; `:id/complete` vérifie
avant promotion, supprime l'objet en attente en cas de refus, enregistre `media.size` et
répond 409 `UPLOAD_MISSING` quand le fichier en attente a disparu au lieu d'un 500. Le
fichier repasse à 7/7, et les suites stockage/PDF à 25/25.

Les **6 échecs de `write-route-guards.test.js`** relevaient d'un autre défaut et sont
corrigés : `POST /stories/:id/reviews` écrivait avant de vérifier l'histoire (violation
de clé étrangère sur `storyId = 999`), et les schémas `reviewSubmissionSchema`,
`storyRequestSchema` et `eventEntrySchema` existaient sans être branchés. Les routes
utilisent maintenant `validateBody(...)` (422 + `VALIDATION_FAILED` sur champ inconnu),
`allowRoles('READER')` (403 pour EDITOR/REVIEWER), vérifient l'histoire publiée (404),
refusent un second avis en 409 `REVIEW_ALREADY_SUBMITTED` (transaction avec verrou), et
le score d'une participation d'événement n'est plus jamais lu dans le corps de requête.
`write-route-guards` repasse à 8/8, et les suites d'avis (`badge-engine`,
`badge-secret`, `validation`, `validation-errors`) à 29/29 au total.

#### Suite complète : 529/529, `npm test` sort à 0

Les quatre derniers échecs ont été corrigés dans le code applicatif, sans toucher aux
assertions :

| Fichier | Correctif |
|---|---|
| `public-image-upload-route.test.js` | `POST /admin/content/images` appelait `processStoryImage` sans `entity`/`entityId` : `storageSegments` renvoyait `[]` et l'image était écrite à la racine de `covers/`. La route transmet maintenant `req.body.entity` et `req.body.entityId` ; une valeur non sûre retombe sur le rangement à plat, comme avant. |
| `media-content-disposition.test.js` | `GET /media-assets/:id/file` forçait `Content-Disposition: inline` pour tous les types. Elle utilise `contentDispositionFor(mimeType)` (`utils/fileResponse.js`) : images et vidéos en ligne, PDF et le reste en pièce jointe. |
| `download-quota.integration.test.js` (2) | Un PDF annoncé en base mais absent du disque partait en 500 avec `ENOENT` et le chemin absolu. La route vérifie désormais l'existence du fichier **avant** de consommer le quota (404 `Fichier ebook introuvable.`), et l'envoi local répond 404 `Fichier introuvable.` si le fichier disparaît entre la vérification et l'envoi, en rendant l'essai consommé. |

Exécution finale, sur la base de test préparée par `run-tests.js`, avec le script du
dépôt (`npm test`, donc `--test-force-exit`) :

| Exécution | Tests | Passent | Échouent | Code de sortie | Durée |
|---|---:|---:|---:|---:|---:|
| `npm test` (7 décembre 2026) | 529 | **529** | **0** | **0** | 221 s |
| `npm test` (7 décembre 2026, après le correctif du flux par jeton) | 529 | **529** | **0** | **0** | 165 s |
| `npm test` (7 décembre 2026, avec le test du PDF disparu par jeton) | 530 | **530** | **0** | **0** | 129 s |
| `npm test` (7 décembre 2026, avec le test de la course à l'envoi) | 531 | **531** | **0** | **0** | 125 s |
| `npm test` (7 décembre 2026, suite d'attaque intégrée) | 569 | **569** | **0** | **0** | 163 s |

Depuis, `npm test` enchaîne la suite principale et `tests/attack/api-attacks.attack.js`
dans deux processus successifs (531 + 38 = **569 tests**) ; la suite d'attaque crée sa
propre base jetable et la supprime. Un ciblage explicite de fichiers
(`node tests/support/run-tests.js <fichiers>`) n'exécute que les fichiers demandés.

Le flux de téléchargement par jeton suit désormais le même chemin que les autres
téléchargements : `GET /downloads/:token` relit le jeton sans le consommer, refuse un PDF
absent du disque en 404 `Fichier ebook introuvable.` avant tout débit, puis sert le fichier
via `sendLocalPdf` ; un `ENOENT` survenu entre la vérification et l'envoi rend l'essai au
lieu de remonter le chemin absolu de l'API : le journal de téléchargement est alors
supprimé et l'essai rendu. Deux tests d'intégration couvrent le refus avant consommation
(émission puis consommation, jeton et quota intacts) et la course à l'envoi (jeton
consommé, quota rendu, journal supprimé). `download-token`, `download-quota` et
`download-quota-routes` repassent à **14/14**.

Aucun test `cancelled`, `skipped` ou `todo` : aucune suite n'est neutralisée, et le
verdict ne dépend ni du chargement de la base ni du pool (mêmes résultats à 5 et à 10
connexions, § ci-dessus). **`npm test` rend 0 sur le dépôt actuel.**

### 12.7 Leçon de méthode : le bruit du poste dépasse l'effet cherché

La contre-mesure du lot B a été l'occasion de chiffrer le bruit. Sur un **binaire
identique**, des données identiques et le même protocole :

| Route | Minimum observé | Maximum observé | Facteur |
|---|---:|---:|---:|
| `/donation-campaigns`, C=5, p50 | 21,7 ms | 141,7 ms | 6,5× |
| `/stories`, C=20, p50 | 51,8 ms | 217,3 ms | 4,2× |

À cette échelle, **une passe avant / une passe après ne démontre rien** : un écart de
30 à 50 % peut venir de l'ordre des passes. Ce que cela change pour la suite :

1. ne conclure que sur des mesures insensibles au temps : nombre de requêtes par appel,
   égalité des charges utiles, EXPLAIN, octets transférés ;
2. pour une latence, alterner les variantes (A/B/A/B) dans une même fenêtre et publier
   la liste des passes, pas un couple de chiffres ;
3. les pourcentages de § 11.3 (lot A) ont été pris au même protocole et doivent être lus
   avec la même réserve ; leur socle solide reste 19 → 6 requêtes par appel.

## 13. Suite — lots à valider

Le lot B ne fournit pas de gain de latence démontrable (§ 12.4) : il fiabilise et
allège la route des campagnes (5N+1 → 6) et rend le pool réglable, sans effet mesurable
sur une base à une seule campagne et un poste aussi instable que celui-ci.

Restent, dans l'ordre proposé : **C** (O6 index, O8 payload, O9 pagination) et **D**
(O5 cache mémoire, O10 HTTP/2 + CDN, O11 e-mails asynchrones). Les prochains gains
expéctés sont l'indexation (§ 5), la réduction du payload de `/stories` (§ 2) et le cache
mémoire, qui suppriment des requêtes ou des octets — des effets mesurables autrement
qu'en comparant deux p50 dans le temps.
