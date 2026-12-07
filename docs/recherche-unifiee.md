# Chantier #2 — Recherche unifiée et normalisation arabe

**Statut** : plan prêt à appliquer · **Aucun code modifié** · **Date** : 7 décembre 2026
**Dépend de** : `docs/ux.md` (lot 1 appliqué, lots 2–5 en attente) et de la règle « une page de parcours par type d'objet » (§ 2 de `docs/ux.md`).

Ce document est le plan détaillé du chantier classé #2 dans la proposition de suites. Il ne modifie rien : il fixe le périmètre, la normalisation, le classement, les états vides et la journalisation des requêtes sans résultat, de façon à pouvoir être appliqué en un ou plusieurs lots sans toucher à l'architecture.

---

## 1. Objectif et valeur

**Problème actuel.** La recherche publique n'existe que sur la bibliothèque d'histoires (`src/pages/stories/StoriesPages.tsx`, filtre client-side sur titre + résumé + titre de collection). Les livres, les événements, les campagnes de dons, les collections et les pages de politique ne sont cherchables nulle part. Le champ de recherche de l'en-tête (`StoryPlatform.tsx`, `submitSearch`) redirige systématiquement vers `/stories?q=…`, même si l'utilisateur cherche un livre. Côté administration, chaque écran a son propre champ (`q`/`search`) avec une logique légèrement différente (minuscules + `includes`), et aucune normalisation arabe : « أبو » ne trouve pas « ابو », « أمة » ne trouve pas « امة ».

**Valeur attendue.**
1. Un seul champ de recherche dans l'en-tête qui trouve tout le contenu publié (histoires, livres, collections, événements, campagnes de dons, pages de politique et d'aide).
2. Une recherche qui fonctionne pour l'arabe tel qu'il est tapé (avec ou sans diacritiques, avec les variantes d'alif, ta marbuta, alif maqsura, kashida).
3. Des résultats classés par pertinence, groupés par type, avec un état vide utile.
4. Un journal des requêtes sans résultat pour piloter le contenu (quoi écrire ensuite).

**Hors périmètre explicite.** Pas de moteur externe (Algolia, Meilisearch, Elasticsearch) dans ce chantier : on reste sur MySQL + Sequelize, pour ne pas ajouter d'infrastructure ni de coût. Pas de recherche sémantique/IA. Pas de recherche dans le texte intégral des parties (trop lourd, à évaluer séparément). Pas de recherche dans le back-office unifié au-delà de l'application de la même normalisation aux filtres existants.

---

## 2. Inventaire de l'état actuel

### 2.1 Surfaces publiques

| Fichier | Comportement actuel |
|---|---|
| `src/pages/stories/StoryPlatform.tsx` (`Header`, `submitSearch`) | Ouvre un modal, puis `navigate('/stories?q=…')`. Champ unique de l'en-tête. |
| `src/pages/stories/StoriesPages.tsx` (`StoriesPage`) | Lit `?q`, filtre client-side sur `title + summary + collection.title` via `toLocaleLowerCase('ar').includes`. |
| `src/pages/stories/BooksPages.tsx` | Aucune recherche. |
| `src/pages/stories/EventsPage.tsx` | Aucune recherche. |
| `src/pages/stories/DonationPages.tsx` | Aucune recherche. |

### 2.2 Surfaces d'administration

| Fichier | Champ | Cible |
|---|---|---|
| `src/pages/stories/AdminLayout.tsx` (`submitSearch`) | `search` | `/admin/content/stories?q=…` |
| `src/pages/stories/AdminDashboardPages.tsx` | `q` (URL) | filtre titre/slug/collection |
| `src/pages/stories/AdminMediaPages.tsx` | `search` | filtre nom de fichier / titre de vidéo |
| `src/pages/stories/AdminMysteryBoxPages.tsx` | `search` | filtre titre/slug/saison |
| `src/pages/stories/AdminBadgesPage.tsx` | `search` | filtre nom/code |
| `src/pages/stories/AdminOperationsPages.tsx` | `q` | filtre nom d'équipe / RMA / code |
| `src/pages/stories/AdminQuizPages.tsx` | `search` | filtre titre/slug |
| `src/pages/stories/AdminReturnsPages.tsx` | `filters.q` | filtre RMA / numéro de commande |

### 2.3 Backend

| Route | Recherche |
|---|---|
| `GET /api/v1/stories` (`backend/routes/storyPlatform.js`) | Aucun paramètre `q`. Le filtrage se fait côté client après chargement de 100 histoires. |
| `GET /api/v1/books` | Aucun paramètre `q`. |
| Autres (`/collections`, `/events` via `CommunityEvent`, campagnes de dons) | Aucun. |

**Conclusion.** Il n'y a pas de recherche côté serveur. Tout repose sur le chargement complet puis `includes`. C'est acceptable tant que le catalogue reste petit, mais ça ne scale pas et ça empêche la recherche unifiée.

---

## 3. Normalisation arabe

### 3.1 Fonction de normalisation (shared)

Créer une fonction pure `normalizeSearchText(value)` utilisée **à la fois** côté serveur (filtrage SQL et indexation) et côté client (pour les filtres locaux qui restent). Emplacement proposé : `backend/utils/searchNormalization.js` et miroir `src/lib/searchNormalization.ts` (ou un seul module partagé si le dépôt l'autorise plus tard).

Étapes, dans cet ordre :

1. `String(value ?? '')`.
2. `trim()`.
3. Remplacer toute séquence d'espaces (y compris `\u00A0`, `\u200B`, `\u200C`, `\u200D`, `\uFEFF`) par un espace simple, puis `replace(/\s+/g, ' ')`.
4. Supprimer les diacritiques arabes : tashkeel (`\u064B-\u065F`, `\u0670`), tatweel (`\u0640`), et les signes de contrôle (`\u0610-\u061A`, `\u06D6-\u06ED`).
5. Normaliser les variantes d'alif : `أ إ آ ٱ` → `ا`.
6. Normaliser ta marbuta : `ة` → `ه`.
7. Normaliser alif maqsura : `ى` → `ي`.
8. Normaliser les hamza sur waw/yaa : `ؤ` → `ء`, `ئ` → `ء` (optionnel : garder `ء` tel quel).
9. Normaliser les chiffres arabes-indiens `٠-٩` et persans `۰-۹` vers `0-9` (utile pour les numéros de commande/RMA).
10. `toLowerCase()` pour les caractères latins (pour les titres EN/FR et les slugs).
11. Supprimer les accents latins (NFD + suppression des combining marks) pour que « récit » trouve « recit ».
12. Normaliser la ponctuation : remplacer `. , ; : ! ? ( ) [ ] { } « » “ ” ‘ ’ — – -` par espace, puis recoller les espaces.
13. Retourner la chaîne.

**Règle importante.** La normalisation est appliquée au **texte source** au moment de l'indexation/stockage ET à la **requête** au moment de la recherche. On ne normalise jamais l'affichage : le titre affiché reste le titre original.

### 3.2 Où normaliser

- **Backend** : dans la route de recherche, normaliser la requête puis filtrer sur des colonnes normalisées pré-calculées (voir § 4.2). Pour les filtres admin existants, appliquer `normalizeSearchText` aux deux côtés avant `includes`.
- **Frontend** : `StoriesPages.tsx` et les filtres admin utilisent la même fonction pour garder la cohérence quand le filtrage reste client-side (petits catalogues).

### 3.3 Tests de la normalisation (à ajouter)

Cas minimaux pour `normalizeSearchText` :
- `"أُمَّة"` → `"امه"`
- `"القرآن"` → `"القران"`
- `"كِتَابٌ"` → `"كتاب"`
- `"مُحَمَّد"` → `"محمد"`
- `"أبو"` → `"ابو"`
- `"كاشidaـtest"` (avec tatweel) → `"كاشida test"` puis `"كاشida test"` (ou `"كاشida test"` après ponctuation) — vérifier le comportement attendu pour le tatweel.
- `"١٢٣"` → `"123"`.
- `"  "` (espaces multiples) → `""`.
- Requête vide → `""` (la route renvoie un résultat « suggestions » plutôt qu'une erreur).

---

## 4. Architecture de la recherche

### 4.1 Route API unifiée (publique)

Nouvelle route : `GET /api/v1/search`.

Paramètres (query) :
- `q` (string, max 120 caractères, requis pour une recherche ; si absent/vide, renvoie les suggestions).
- `lang` (`ar` | `en` | `fr`, défaut dérivé de l'en-tête / `ar`).
- `types` (liste séparée par virgules parmi `stories`, `books`, `collections`, `events`, `donations`, `policies`, `help` ; défaut = tous).
- `limit` (par type, défaut 5, max 20).
- `cursor` (réservé pour la pagination future ; non utilisé dans le premier lot).

Réponse :

```json
{
  "query": "أمة",
  "normalized": "امه",
  "total": 12,
  "tookMs": 18,
  "groups": [
    {
      "type": "stories",
      "label": "قصص",
      "count": 4,
      "hasMore": true,
      "items": [
        {
          "id": 42,
          "type": "stories",
          "title": "…",
          "slug": "…",
          "url": "/stories/…",
          "snippet": "…",
          "cover": "…",
          "publishedAt": "2026-…",
          "score": 0.92
        }
      ]
    }
  ],
  "suggestions": []
}
```

`snippet` : extrait de ~120 caractères autour du premier match dans le titre ou le résumé, avec le terme mis en évidence via des balises `<mark>` (échappées côté serveur pour éviter l'injection). Si pas de match textuel (résultat remonté par collection), snippet = résumé tronqué.

### 4.2 Indexation / colonnes normalisées

Pour éviter de normaliser à chaque requête sur de grandes tables, ajouter une colonne générée `search_text` (MySQL `GENERATED ALWAYS AS (...) STORED` ou colonne maintenue par le backend) sur les entités cherchables, avec un index `FULLTEXT` (MySQL InnoDB) ou un index simple selon la taille.

**Option retenue pour le premier lot (simple, sans migration lourde) :** colonne nullable `searchText` maintenue par les hooks Sequelize `beforeSave`/`beforeCreate`/`beforeUpdate` de chaque modèle, recalculée à partir des champs sources. Migration additive (`addColumn searchText TEXT` + index `FULLTEXT` optionnel). Les enregistrements existants sont backfillés par un script `scripts/backfill-search-text.js` (idempotent).

Champs sources par entité :

| Entité | Champs concaténés dans `searchText` |
|---|---|
| Story | `title`, `summary`, `hook`, `collection.title`, `sourceBadge`, `tags`, `ageGroup` |
| Collection | `title`, `description` |
| Book | `title`, `description`, `format`, `sourceBadge` (si présent) |
| CommunityEvent | `title`, `description`, `location` |
| DonationCampaign | `title`, `summary`, `description` |
| PolicyPage | `title`, `content` (tronqué à 4 000 car.) |
| Page d'aide (statique) | tableau codé en dur dans le backend (`helpPages.js`) |

**Alternative à évaluer plus tard.** Si le catalogue dépasse ~5 000 enregistrements par entité, passer à un index `FULLTEXT` MySQL et à `MATCH ... AGAINST` au lieu de `LIKE`. Le plan prévoit cette bascule comme une optimisation, pas comme un prérequis.

### 4.3 Requête SQL

Pour chaque type demandé, exécuter une requête du type :

```sql
SELECT id, title, slug, summary, cover, publishedAt, ...
FROM stories
WHERE status = 'published'
  AND search_text LIKE :pattern
ORDER BY <ranking>
LIMIT :limit
```

où `:pattern = '%' + normalizedQuery + '%'`. Pour les requêtes courtes (< 3 caractères), on garde le `LIKE` mais on limite à 20 résultats par type pour éviter les scans massifs. Pour les requêtes vides, on ne filtre pas : on renvoie les suggestions (§ 6).

**Performance.** Ajouter un cache HTTP court (60 s) sur `/api/v1/search` pour les mêmes `q+lang+types` (clé de cache incluant la requête normalisée). Le cache est invalidé implicitement par le TTL ; pas de purge manuelle nécessaire pour le premier lot.

### 4.4 Filtres admin existants

Appliquer `normalizeSearchText` des deux côtés dans :
- `AdminDashboardPages.tsx` (filtre histoires),
- `AdminMediaPages.tsx`,
- `AdminMysteryBoxPages.tsx`,
- `AdminBadgesPage.tsx`,
- `AdminOperationsPages.tsx`,
- `AdminQuizPages.tsx`,
- `AdminReturnsPages.tsx`.

Côté backend, les routes admin qui acceptent `q`/`search` (médias, quiz, retours, opérations, badges, boîtes) appliquent la même normalisation avant le `WHERE ... LIKE`. Pas de nouvelle route admin pour le premier lot.

---

## 5. Classement des résultats

### 5.1 Score par item

Calculé en JavaScript après récupération (catalogue petit) ou en SQL via `CASE` (catalogue grand). Formule :

| Règle | Poids |
|---|---:|
| Titre normalisé == requête normalisée | +100 |
| Titre normalisé commence par la requête | +60 |
| Titre normalisé contient la requête comme mot entier (délimité par espace ou ponctuation) | +40 |
| Titre normalisé contient la requête en sous-chaîne | +20 |
| Résumé contient la requête | +10 |
| Collection/titre parent contient la requête | +5 |
| Story of the week | +8 |
| Publié dans les 30 derniers jours | +5 |
| Publié dans les 90 derniers jours | +2 |

Score final = somme, plafonné à 100 pour l'affichage. Les items à score 0 sont exclus (sauf si la requête est vide, auquel cas on n'utilise pas le score).

### 5.2 Ordre dans chaque groupe

1. Score décroissant.
2. `publishedAt` décroissant (récence).
3. Titre croissant (alphabétique normalisé) pour stabiliser.

### 5.3 Ordre des groupes

Ordre fixe dans l'UI : **Histoires → Livres → Collections → Événements → Campagnes de dons → Pages (politique/aide)**. Ce sont les contenus les plus fréquemment cherchés. Le groupe sans résultat est omis (pas de section vide), sauf si tous les groupes sont vides (§ 6).

### 5.4 Limite et « voir tout »

- 5 résultats par groupe par défaut, 20 maximum (`limit`).
- Si un groupe dépasse la limite, afficher un lien « Voir les N résultats dans les histoires » qui navigue vers `/stories?q=…` (pour les histoires) ou vers la page de liste filtrée correspondante pour les autres types (livres, événements, campagnes). La page de liste conserve le filtre `?q=` et l'applique côté client/serveur.

---

## 6. États vides

### 6.1 Recherche avec résultats

Afficher les groupes dans l'ordre § 5.3, avec un compteur total (« 12 résultats pour « ameh » »). Le terme affiché est la requête originale de l'utilisateur, pas la forme normalisée.

### 6.2 Recherche sans résultat

Écran dédié (composant `SearchEmptyState`) :
- Titre : « لا توجد نتائج لـ « {requête} » ».
- Sous-titre : « جرّب كلمة أخرى، أو تصفّح المجموعات. »
- Suggestions automatiques :
  1. Les 3 collections les plus peuplées (liens).
  2. Les 3 histoires les plus récentes.
  3. Un lien « كل القصص » vers `/stories`.
- Si la requête est très courte (< 2 caractères) ou vide : ne pas lancer la recherche ; afficher plutôt la vue « suggestions » (§ 6.3).

### 6.3 Requête vide / suggestions

Quand le champ est vide (ou `?q=` absent), la page `/search` affiche :
- Une phrase d'intro (« ابحث في الحكايات، الكتب، الفعاليات والحملات »).
- Les recherches récentes de l'utilisateur (stockées en `localStorage`, max 5, dédupliquées, avec bouton « effacer »).
- Les collections populaires et les histoires de la semaine.

### 6.4 Erreur réseau / serveur

- Message : « تعذّر إجراء البحث. أعد المحاولة. » + bouton « Réessayer ».
- Ne pas afficher la requête comme « sans résultat » dans le journal (§ 7) tant que l'échec est technique (on ne veut pas polluer les statistiques de contenu).

### 6.5 Accessibilité

- Le champ de recherche a `role="search"`, `aria-label`.
- Les résultats sont dans une liste avec `role="list"`, chaque item est un lien.
- Navigation clavier : `↑`/`↓` dans la liste, `Enter` pour ouvrir, `Esc` pour fermer.
- Le terme recherché est mis en évidence avec `<mark>` (style distinct).
- Annonce du nombre de résultats via `aria-live="polite"`.

---

## 7. Journalisation des requêtes sans résultat

### 7.1 Objectif

Savoir quelles requêtes ne renvoient rien, pour décider du contenu à créer ou des synonymes à ajouter. C'est une mesure produit, pas une mesure marketing.

### 7.2 Modèle de données

Nouvelle table `search_queries` (migration additive) :

| Colonne | Type | Notes |
|---|---|---|
| `id` | BIGINT PK auto | |
| `query_raw` | VARCHAR(120) | requête telle que saisie (tronquée à 120) |
| `query_normalized` | VARCHAR(120) | forme normalisée |
| `locale` | ENUM('ar','en','fr') | |
| `user_id` | INT NULL | si connecté ; sinon NULL (pas de cookie/fingerprint) |
| `result_count` | INT NOT NULL | nombre total de résultats |
| `zero_result` | BOOLEAN NOT NULL | `result_count = 0` |
| `source` | ENUM('header','search_page','api') | |
| `created_at` | DATETIME | indexé |

Index : `(zero_result, created_at)`, `(query_normalized, created_at)`.

### 7.3 Règles de journalisation

- On journalise **toute** requête de recherche (pas seulement les zéros), mais on ne conserve les lignes à `result_count > 0` que **7 jours** (agrégation quotidienne possible plus tard), et les lignes à `zero_result = true` pendant **90 jours**.
- Purge automatique : job quotidien (cron existant ou ajout d'un script `scripts/purge-search-queries.js` lancé par le planificateur de l'hébergeur) qui supprime les lignes selon la règle ci-dessus.
- **Vie privée.** Pas de stockage d'IP, pas de fingerprinting, pas de requête brute au-delà de 120 caractères. Les requêtes sont considérées comme du contenu utilisateur : pas de logs dans la console serveur. Respecter la préférence « ne pas tracer » si elle existe (aucune aujourd'hui : on stocke donc toujours, mais de façon minimale).
- **Déduplication anti-spam.** Si le même utilisateur (ou la même session anonyme approximée par un hash d'IP+UA non stocké, uniquement pour le rate-limit) lance la même requête normalisée plus de 3 fois en 10 minutes, on ne journalise qu'une fois. Sinon la table explose avec des bots.

### 7.4 Agrégation et lecture

Endpoint admin (SUPER_ADMIN / ADMIN) : `GET /api/v1/admin/search-queries/zero-results?from=&to=&limit=` renvoyant les requêtes sans résultat groupées par `query_normalized`, avec `count`, `firstSeen`, `lastSeen`, `locales`, et un lien « créer une histoire sur ce sujet » (vers le formulaire d'histoire pré-rempli avec le titre).

Page admin : nouvelle sous-section dans la vue d'ensemble ou dans « Contenu » : « Recherches sans résultat » (tableau triable par fréquence). Pas de nouvelle entrée de menu dédiée pour le premier lot : accès via la vue d'ensemble (bloc « À faire maintenant » peut inclure « N recherches sans résultat cette semaine »).

### 7.5 Ce qu'on ne fait pas

- Pas d'A/B testing sur les résultats.
- Pas de personnalisation par utilisateur (l'historique local suffit).
- Pas d'export CSV dans le premier lot.

---

## 8. Interface utilisateur

### 8.1 Composant `SearchBox` (en-tête)

Remplacer le modal actuel par un composant réutilisable `SearchBox` :
- Champ avec icône, placeholder « ابحث عن قصة، كتاب، فعالية… ».
- Raccourci clavier `/` pour ouvrir (sauf si un champ est déjà focus).
- En tapant, déclencher la recherche avec un debounce de 250 ms (minimum 2 caractères).
- Afficher un panneau de résultats sous le champ (popover) avec les groupes, max 5 par groupe, et un pied « Voir tous les résultats » → `/search?q=…`.
- Fermeture au clic extérieur ou `Esc`.
- Sur mobile, le champ s'ouvre en plein écran (comme le modal actuel).

### 8.2 Page `/search`

Nouvelle route `/:locale/search` (canonique), avec :
- Champ de recherche en haut (même composant, en mode page).
- Résultats groupés (§ 5.3) avec pagination « charger plus » par groupe.
- États vides et suggestions (§ 6).
- Titre de page + sous-titre via `PageHeader`.

### 8.3 Conservations / redirections

- `/stories?q=…` continue de fonctionner : la page `StoriesPage` applique le filtre local (normalisé) sur les histoires. On n'y ajoute pas les autres types pour ne pas casser le comportement attendu (« bibliothèque d'histoires »).
- L'alias historique n'existe pas pour `/search` ; on ajoute `/search` directement (pas de redirection nécessaire, c'est une nouvelle adresse). Si on veut conserver la compatibilité avec d'éventuels liens d'e-mails futurs, on pourra ajouter `/recherche` plus tard.

### 8.4 Administration

- Le champ de recherche de `AdminLayout` continue de naviguer vers `/admin/content/stories?q=…` pour le premier lot (pas de recherche admin globale). On applique seulement la normalisation (§ 4.4).
- La sous-section « Recherches sans résultat » est ajoutée à la vue d'ensemble (bloc d'action), pas au menu.

---

## 9. Performance et cache

- Debounce 250 ms côté client ; pas de requête sous 2 caractères.
- Cache HTTP 60 s sur `/api/v1/search` (clé = requête normalisée + lang + types + limit).
- `LIMIT` par type côté SQL ; pas de `SELECT *` (colonnes minimales pour la carte de résultat).
- Index sur `search_text` (ou `FULLTEXT` si on bascule).
- Backfill des colonnes `searchText` en un script idempotent, exécuté une fois en déploiement.
- Pas de pagination profonde dans le premier lot (max 20 par type).

---

## 10. Plan d'application (lots internes au chantier)

Le chantier #2 se découpe en 4 sous-lots, chacun vérifiable indépendamment. Aucun ne change l'architecture.

### Sous-lot 2a — Normalisation (1 jour, risque faible)

- Créer `backend/utils/searchNormalization.js` et `src/lib/searchNormalization.ts`.
- Appliquer la normalisation dans les 8 filtres admin listés en § 4.4.
- Appliquer la normalisation dans `StoriesPages.tsx`.
- Tests unitaires de la fonction (cas § 3.3).
- Vérification : `tsc`, `lint`, tests existants.

### Sous-lot 2b — Recherche serveur stories + livres (1,5 jour, risque moyen)

- Migration additive : colonne `searchText` sur `Story` et `Book` + backfill script.
- Route `GET /api/v1/search` limitée aux types `stories` et `books` (plus `collections`).
- `SearchBox` + page `/search` (résultats pour ces types).
- Tests : route (paramètres, normalisation, limite, cache), composant (debounce, clavier).
- Vérification : `tsc`, `lint`, `build`, tests.

### Sous-lot 2c — Élargissement aux autres types (1 jour, risque faible)

- Extension de `searchText` et de la route aux types `events`, `donations`, `policies`, `help`.
- Page d'aide statique indexée (`helpPages.js`).
- États vides et suggestions (§ 6).
- Vérification : idem.

### Sous-lot 2d — Journalisation (1 jour, risque faible)

- Migration `search_queries` + purge script.
- Endpoint admin + sous-section de la vue d'ensemble.
- Bloc « À faire maintenant » : ligne « recherches sans résultat ».
- Vérification : idem + test d'insertion/purge.

**Effort total indicatif : 4,5 jours.**

---

## 11. Tests à ajouter

1. `backend/tests/search-normalization.test.js` : cas § 3.3.
2. `backend/tests/search-route.test.js` :
   - `q` vide → 200 avec `suggestions`, pas d'insertion dans `search_queries` si erreur technique.
   - `q` = "أمة" trouve une histoire titrée "أمة" et une titrée "امة".
   - `types=books` n'inclut pas les histoires.
   - `limit=2` respecté par groupe.
   - cache : deuxième appel identique renvoie le même `tookMs`? (au moins même contenu).
3. `src/test/search-box.test.tsx` :
   - debounce 250 ms,
   - navigation clavier ↑/↓/Enter/Esc,
   - état vide affiché sous 2 caractères,
   - terme mis en évidence.
4. `src/test/search-page.test.tsx` : états vides et suggestions.
5. `src/test/ux-navigation.test.tsx` : ajouter le cas « le champ de recherche de l'en-tête est présent pour tous les rôles ».

---

## 12. Risques et points d'attention

- **Performance MySQL.** `LIKE '%…%'` sur une colonne `TEXT` sans index FULLTEXT fait un scan complet. Acceptable jusqu'à ~2 000 enregistrements par table ; au-delà, basculer sur FULLTEXT (§ 4.2). À surveiller via le `tookMs` remonté par la route.
- **Diacritiques dans les slugs.** Les slugs sont déjà ASCII (contrainte `slugPattern`), donc la normalisation ne les affecte pas. On ne normalise pas les slugs, on les compare tels quels.
- **Cohérence front/back.** La fonction de normalisation doit être strictement identique des deux côtés. Un test de parité (même entrée → même sortie) est recommandé.
- **Cache et données fraîches.** Un contenu publié apparaît dans la recherche avec au plus 60 s de retard (TTL du cache). Acceptable.
- **Vie privée.** Pas d'IP stockée ; la purge automatique doit être vérifiée en déploiement (sinon la table croît indéfiniment).
- **Régression UX.** Le modal actuel est remplacé ; vérifier que le raccourci `/` ne casse pas la saisie dans les formulaires (ne déclencher que si `document.activeElement` n'est pas un champ).

---

## 13. Décisions à valider avant application

1. **Portée du premier lot.** Commencer par les histoires + livres + collections (sous-lot 2b) ou attendre d'avoir tous les types (2c) ? Recommandation : livrer 2b d'abord, mesurer, puis 2c.
2. **Page `/search` dédiée** ou réutiliser `/stories?q=` pour tout ? Recommandation : page dédiée, pour ne pas mélanger « bibliothèque d'histoires » et « recherche globale ».
3. **Journalisation : tout stocker ou seulement les zéros ?** Recommandation : tout stocker avec TTL différencié (7 j pour les non-zéros, 90 j pour les zéros), pour pouvoir mesurer le volume total sans polluer.
4. **Normalisation des chiffres arabes.** Utile pour les RMA/commandes, mais peut surprendre (« ١ » → « 1 »). Recommandation : l'activer, car les utilisateurs arabophones tapent souvent les chiffres arabes.
5. **Cache 60 s.** Trop court / trop long ? Recommandation : 60 s pour la recherche, 300 s pour les suggestions.

**Arrêt demandé ici.** Dès validation de ces 5 points (et accord sur le sous-lot à démarrer), j'applique le sous-lot 2a seul, je vérifie, puis j'enchaîne.

---

*Document de planification. Aucun fichier de code n'a été modifié pour produire ce document.*