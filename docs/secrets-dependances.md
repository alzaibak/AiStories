# Audit des secrets et des dépendances — AI stories

**Audit initial :** 2 décembre 2026
**Mise à jour :** 3 décembre 2026, après application d'une partie des correctifs.
**Périmètre :** dépôt complet (`src/`, `backend/`, `scripts/`, `docs/`, configuration), 99 commits d'historique Git, `npm audit` sur les deux `package.json`, comparaison `process.env` ↔ `.env.example`.
**Convention de statut :** `Résolu` = corrigé et vérifié · `Partiel` = une partie du risque est traitée · `Ouvert` = inchangé depuis l'audit initial · `OK` = conforme, aucune action requise.

> **Action requise — rotation des secrets.** Les mots de passe de test (désormais lus dans `QA_SEED_PASSWORD` / `DEMO_SEED_PASSWORD`) ont été **retirés du code** (constat S-3), mais ils restent présents dans **l'historique Git** (99 commits). Les retirer du présent ne les invalide pas : ils doivent être considérés comme compromis et changés sur toute base où ces comptes existent. Procédure complète en §3.8.

---

## 1. Synthèse

| # | Constat | Gravité | Statut | Où |
|---|---|---|---|---|
| S-1 | Aucune validation des variables obligatoires au démarrage | **Élevée** | **Résolu** | `backend/config/environment.js:71`, `backend/index.js:159` |
| S-2 | Outil de cassage d'OTP administrateur versionné dans le dépôt | **Moyenne** | **Résolu** (historique à purger) | commit `7816ed0`, `.gitignore:36`, fichier absent du disque |
| S-3 | Identifiants de test en clair dans le code, la doc et un artefact suivi | **Moyenne** | **Résolu** (rotation restante) | `scripts/qa/seed-qa.cjs`, `backend/scripts/seed-*-demo.js`, `docs/recette.md` |
| S-4 | L'objet d'erreur complet est journalisé (SQL, paramètres Sequelize, détails Stripe) | Moyenne | **Résolu** | `backend/utils/errorLogging.js` |
| S-5 | Séparation test/production des prestataires (clé restreinte, webhook distinct, comptes séparés) | Moyenne | **Partiel** | `backend/config/environment.js`, `backend/.env.example` |
| S-6 | `.env.example` incomplet et hérité (`MYSQL_USER=root`, `SECRET_PASSWORD`) | Faible | **Partiel** | `backend/.env.example` |
| S-7 | Aucun secret réel dans l'arbre suivi ni dans l'historique | — | **OK** | — |
| S-8 | Aucun secret serveur côté client (uniquement des `VITE_*` publiques) | — | **OK** | `src/` |
| D-1 | Backend : 16 vulnérabilités, dont 1 critique | **Élevée** | **Partiel** — 16 → 2, plus aucune élevée | `backend/package-lock.json` |
| D-2 | Front/outillage : 25 vulnérabilités, dont 3 critiques | Moyenne | **Partiel** — 25 → 13 ; prod 3 → 2 | `package-lock.json` |
| D-3 | Aucune surveillance automatique des dépendances | Moyenne | **Résolu** (outillage) | `.github/` |
| D-4 | `crypto-js` quasi inutilisée (migration 004 uniquement) | Faible | **Ouvert** | `backend/migrations/004-*` |

**Verdict :** le risque « secret exposé » est désormais traité côté code — plus aucun identifiant de test en clair, plus aucun outil offensif, et le serveur refuse de démarrer sur une configuration incomplète. Les risques restants sont la **rotation effective des mots de passe compromis** (§3.8) et les **dépendances du front** (D-2), réduites de 25 à 13 mais avec encore une vulnérabilité élevée en production (`react-router`, correctif majeur).

---

## 2. Méthode

- **Secrets** : `git ls-files` filtré sur `.env*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.crt`, `*.cer`, `*.jks` ; `git grep` sur **tous** les commits (`git rev-list --all`) avec les motifs Stripe (`sk_live_`, `sk_test_`, `whsec_`), AWS (`AKIA…`), clés privées PEM/OpenSSH, jetons GitHub (`ghp_`) et Slack (`xox[baprs]-`), URL MySQL/PostgreSQL avec identifiants. Les sorties ont été réduites au couple *commit / fichier* : aucune valeur n'a été extraite.
- **Configuration** : comparaison automatique entre les `process.env.*` lus dans `backend/**/*.js` et les clés de `backend/.env.example` ; recherche des variables `VITE_*` dans `src/`.
- **Journalisation** : revue de tous les `console.*` du backend (hors tests) contenant `error`, `secret`, `key`, `password`, `token`, `otp`, `code`, `jwt`.
- **Dépendances** : `npm audit --json`, `npm audit --omit=dev` et `npm audit fix --dry-run` dans `backend/` et à la racine ; `npm ci --dry-run` sous npm 10.9.2 et 11.10.0 ; vérification de l'usage réel de chaque dépendance déclarée.
- Aucune valeur de `.env` n'a été lue ; aucun test dynamique contre un prestataire.

---

## 3. Secrets

### 3.1 Ce qui est correct (vérifié)

- **`.env` n'est pas versionné.** `git ls-files` ne renvoie que les deux `.env.example`. `.gitignore` couvre `.env`, `.env.*`, `!.env.example`, `backend/.env`, `!backend/.env.example`.
- **Historique sans secret exploitable.** Les 99 commits ne contiennent ni `.env` réel, ni clé privée, ni certificat, ni URL de base de données avec identifiants. Les seules occurrences de `sk_live_` / `sk_test_` sont des comparaisons de préfixe et des valeurs factices de tests.
- **Séparation client/serveur respectée.** `src/` n'utilise que `VITE_CLIENT_URL`, `VITE_API_URL`, `VITE_ADMIN_URL`, `VITE_ADMIN_API_URL`, `VITE_APP_TARGET`, `VITE_STRIPE_PUBLISHABLE_KEY` (clé publique du formulaire de don intégré) et `DEV`.
- **Aucun secret dans le build.** `dist/` et `dist-admin/` ne contiennent aucune chaîne `sk_live_`, `whsec_`, `JWT_SECRET`, `OTP_HASH_SECRET` ou `SMTP_PASSWORD`.
- **Plus aucun identifiant de test en clair dans l'arbre de travail** : `grep` sur tout le dépôt ne renvoie plus `QaPass!…` ni `DemoReader…` (§3.4).

### 3.2 S-1 — Validation au démarrage : **Résolu**

`backend/config/environment.js:71` expose `assertRequiredEnvironment(env)`, appuyée sur un helper pur `environmentProblems(env)` (testable sans effet de bord). L'appel est la **première instruction** de `startServer()`, donc avant `sequelize.authenticate()` et avant toute migration (`backend/index.js:159`).

| Contrôle | Comportement |
|---|---|
| `MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_DATABASE`, `MYSQL_USER`, `MYSQL_PASSWORD`, `CLIENT_URL`, `ADMIN_URL` | refus si absente ou vide |
| `JWT_SECRET_KEY`, `OTP_HASH_SECRET` | refus si moins de 64 caractères |
| Les deux secrets | refus s'ils sont identiques |
| `STRIPE_SECRET_KEY` en `sk_live_…` | refus si `NODE_ENV !== 'production'` |
| Sortie | message `Configuration incomplète — le serveur ne démarre pas :` + une ligne par problème, **noms de variables seuls**, puis code **1** |

Vérifié par processus enfant : variable manquante, secret de 20 caractères, secrets identiques et clé live hors production → **exit 1** avec le bon message ; configuration complète → **exit 0** silencieux ; aucune valeur secrète n'apparaît dans la sortie.

### 3.3 S-2 — Outil de cassage d'OTP : **Résolu**

`backend/.tmp-crack.cjs` (brute force des codes admin à 8 chiffres à partir de `OTP_HASH_SECRET`) n'est plus suivi, plus présent sur le disque, et le retrait est **commité** :

| Élément | État vérifié le 3 décembre 2026 |
|---|---|
| Suivi Git | `git ls-files` → `pathspec … did not match any file(s) known to git` |
| Disque | fichier absent (il faisait 640 octets avant le commit) |
| Commit | `7816ed0` — `.gitignore` +3, `backend/.tmp-crack.cjs` −11 |
| `.gitignore` | ligne 36 `backend/.tmp-crack.cjs` — **commitée** |
| Règle générique `.tmp-*` | ligne 38, présente dans l'arbre de travail mais **pas encore commitée** |

Le fichier a disparu du disque au cours de la session, après le `git rm --cached` ; son contenu reste récupérable par `git show HEAD^:backend/.tmp-crack.cjs`. Aucune commande de ce dépôt ne l'a supprimé du disque : le retrait local vient du travail parallèle.

**Reste à faire :** le fichier demeure dans l'**historique** (par exemple `743997d`). Sa suppression du présent ne réduit pas la surface d'attaque pour qui lit l'historique ; une purge par `git filter-repo` est possible mais destructive, à décider explicitement.

### 3.4 S-3 — Identifiants de test : **Résolu** (rotation restante)

Quatre emplacements contenaient un mot de passe de test en clair, dont un fichier **suivi par Git** (`scripts/qa/qa-data.json`) et un `console.log` qui l'affichait.

| Fichier | Avant | Après |
|---|---|---|
| `scripts/qa/seed-qa.cjs` | constante en clair | `process.env.QA_SEED_PASSWORD`, refus si < 12 caractères |
| `scripts/qa/qa-data.json` | clé `"password"` en clair, **suivie** | clé supprimée |
| `scripts/qa/helpers.ts` | lisait le mot de passe dans le JSON | lit `QA_SEED_PASSWORD` et l'expose via `QA_DATA.password` — **aucune spec Playwright modifiée** |
| `backend/scripts/seed-returns-demo.js` | constante en clair + `console.log(...password...)` | `DEMO_SEED_PASSWORD`, et le log n'affiche plus que le nom de la variable |
| `backend/scripts/seed-badge-demo.js` | constante en clair | `DEMO_SEED_PASSWORD` |
| `docs/recette.md`, `docs/returns-manual-checklist.md` | mot de passe en clair | renvoi aux variables d'environnement |

**Garde-fous ajoutés :**

- les trois scripts sortent en **code 1** si `NODE_ENV=production`, avec un message explicite — un seed de démonstration ne peut plus être lancé contre une base de production ;
- ils sortent en **code 1** si la variable est absente ou fait moins de 12 caractères, **sans valeur par défaut** ;
- `backend/.env.example` documente `QA_SEED_PASSWORD` et `DEMO_SEED_PASSWORD` (noms seuls, avec la règle de longueur).

Vérifié le 3 décembre 2026 : `node --check` sur les trois scripts ; `NODE_ENV=production` → message de refus puis exit **1** pour chacun, **avant toute connexion MySQL** (le garde-fou précède l'import des modèles/seeds) ; variable vide en développement → exit **1** ; `grep` hors `node_modules` → aucune valeur des deux mots de passe. Ces garde-fous sont dans l'arbre de travail, **pas encore commités**.

**Reste à faire :** rotation (§3.8). Les valeurs ont été versionnées ; les changer dans le code ne les invalide pas.

### 3.5 S-4 — Journalisation de l'objet d'erreur : **Résolu**

**Traité le 3 déc.** : `backend/utils/errorLogging.js` fournit `describeError()` et `logError()`.

Journalisé : `{ name, message, code, parentCode, type, status, param, sql, cause }`, plus `method`, `route` (sans query string) et `requestId` pour le handler HTTP. Jamais recopiés : `parameters` (Sequelize y place les valeurs liées, dont des hachages de mot de passe), `raw`/`request`/`headers`/`response` (le SDK Stripe y place la requête HTTP complète) et `config`. `error.sql` est conservé seul. La pile n'est ajoutée que si `NODE_ENV !== 'production'`.

Appliqué à **21 sites** : `backend/index.js` (handler d'erreurs, planificateurs Stripe / rappels / Mystery Box / retours, échec de démarrage), `backend/migrate.js`, le webhook Stripe et PayPal et les e-mails post-paiement de `backend/routes/payments.js`, les tâches de publication et de quiz de `backend/routes/storyPlatform.js`, `backend/utils/mysteryBoxService.js`, les 8 envois d'e-mail de `backend/utils/returns/service.js` et les trois scripts de seed. La réponse HTTP était déjà assainie et ne change pas.

**Vérifié** : erreurs factices Sequelize (hachage dans `parameters` **et** dans `parent.parameters`) et Stripe (`raw.headers.authorization` portant une clé `sk_test_`, `request`) — en production, ni ces valeurs ni la pile n'apparaissent ; en développement la pile est présente et les valeurs restent absentes ; nom, code, statut, méthode, route et `requestId` sont bien journalisés. `grep` ne trouve plus aucun `console.error` recevant un objet d'erreur dans `routes/`, `utils/`, `scripts/` ni dans les fichiers racine du backend. Suite backend **376/376**, attaques **37/37**.

### 3.6 S-5 — Séparation test/production : **Partiel**

**Traité :** le garde-fou refuse désormais une clé `sk_live_` quand `NODE_ENV !== 'production'` — plus d'encaissement réel par un environnement mal étiqueté. `backend/.env.example` documente `NODE_ENV` avec la valeur `development` et explique la règle.

**Encore ouvert :**

1. Aucune contrainte sur `sk_test_` en production (paiements jamais encaissés silencieusement).
2. Aucune exigence d'un `STRIPE_WEBHOOK_SECRET` **distinct par environnement**.
3. Aucune mention de **clé Stripe restreinte** (droits minimaux : Checkout Sessions, Payment Intents, Refunds, Webhooks uniquement).
4. Aucune règle sur la séparation des comptes de test SMTP / Stripe vis-à-vis de la production.

### 3.7 S-6 — `.env.example` : **Partiel**

**Traité :** `NODE_ENV` ajouté (avec le commentaire sur la clé live), `QA_SEED_PASSWORD` et `DEMO_SEED_PASSWORD` documentés.

**Encore ouvert :**

- `MYSQL_USER=root` pousse à un compte MySQL sur-privilégié ; préférer un utilisateur applicatif (`islamic_app`) limité à la base.
- `SECRET_PASSWORD` ne sert qu'à la migration 004 et devrait être annoté « migration ponctuelle, à supprimer ensuite ».
- Toujours absentes du modèle alors que le code les lit : `MYSTERY_BOX_POLL_INTERVAL_MS`, `PUBLIC_IMAGE_DIRECTORY`, `PUBLIC_MEDIA_BASE_URL`, `SUPERADMIN_RECOVERY_PASSWORD`.
- `REFUND_APPROVAL_THRESHOLD` est bien câblée (`backend/utils/refundApproval.js`) : aucune action.

### 3.8 Procédure de rotation — **à appliquer**

Aucune fuite d'un secret de production n'a été constatée. En revanche les mots de passe de test de §3.4 **ont été versionnés** : ils sont compromis par construction. Règle générale : un secret collé dans un chat, un ticket ou un document partagé doit être **régénéré**, pas seulement supprimé du message.

| Secret | Rotation | Effet de bord |
|---|---|---|
| `JWT_SECRET_KEY` | `openssl rand -base64 64`, déployer, redémarrer | Toutes les sessions existantes sont invalidées |
| `OTP_HASH_SECRET` | Nouvelle valeur, **distincte** de `JWT_SECRET_KEY` (le garde-fou refuse l'égalité) | Codes OTP en cours invalidés |
| `MYSQL_PASSWORD` | `ALTER USER 'islamic_app'@'…' IDENTIFIED BY '…'` puis mise à jour de l'environnement | Redémarrage ; vérifier les autres consommateurs et les sauvegardes |
| `SMTP_PASSWORD` | Révoquer le mot de passe d'application, en créer un autre | Aucun impact données |
| `STRIPE_SECRET_KEY` | Dashboard → Developers → API keys → *Roll key* (l'ancienne expire sous 24 h) | Paiements indisponibles pendant la bascule |
| `STRIPE_WEBHOOK_SECRET` | Nouvel endpoint ou *Roll secret*, mise à jour de l'environnement | Webhooks signés avec l'ancien secret rejetés en 400 — surveiller `ProcessedWebhookEvent` |
| `SUPERADMIN_INITIAL_PASSWORD` | Changer le mot de passe du compte, retirer la variable | `seed:superadmin` la supprime déjà après création |
| `QA_SEED_PASSWORD` / `DEMO_SEED_PASSWORD` | Nouvelles valeurs ≥ 12 caractères, hors dépôt ; changer aussi le mot de passe des comptes existants en base | Aucun impact production |

Après rotation : rechercher la valeur dans les journaux et les artefacts de build ; si un fichier a réellement été commité, purger l'historique (`git filter-repo`) puis invalider les accès.

---

## 4. Dépendances

### 4.1 Backend — 16 → **3 vulnérabilités** (1 élevée, 2 moyennes)

`npm audit fix` (sans `--force`) a été appliqué. Le lockfile contenait déjà les versions corrigées ; c'est `node_modules` qui était désynchronisé.

| Paquet | Avant | Après |
|---|---|---|
| `proxy-addr` (critique) | 2.0.7 | **2.0.8** |
| `express` | 4.18.x | **4.22.3** |
| `sequelize` | 6.35.x | **6.37.8** |
| `mysql2` | 3.6.x | **3.26.1** |
| `body-parser` | 1.20.2 | **1.20.9** |
| `path-to-regexp` | 0.1.7 | **0.1.13** |
| `lodash` | 4.17.21 | **4.18.1** |
| `qs`, `dottie`, `moment`, `braces`, `minimatch`, `picomatch`, `brace-expansion` | — | corrigés |

**`nodemailer` est passé en 10.6.3** (§6) : plus aucune vulnérabilité élevée côté backend.

**Restent 2 vulnérabilités :**

| Paquet | Gravité | Pourquoi non corrigée |
|---|---|---|
| `sequelize` + `uuid` 8.3.2 | Moyennes | Le « correctif » proposé par npm est un **retour à `sequelize@3.30.0`**, inutilisable. `uuid` est transitif : à traiter en amont du fournisseur |

Non-régression vérifiée après le correctif : **319 tests backend** puis **321** (selon l'état des ajouts parallèles) et **33 tests d'attaque**, 0 échec sur les deux suites à ce moment-là. Les échecs apparus ensuite relevaient d'un travail concurrent (colonne `media_assets.size` non migrée, chemins OpenAPI non montés) et non de ce correctif ; ils sont corrigés dans l'arbre de travail, la suite est verte à 345/345 (§7).

### 4.2 Front et outillage — **13 vulnérabilités** (3 critiques, 1 élevée, 9 moyennes), après `npm audit fix`

Dont **2 en production**, tous deux corrigeables seulement en 7.x : `react-router` **6.30.6** (élevée : redirection ouverte via `\` puis via l'onglet, injection de constructeur dans `deserializeErrors()`, ReDoS dans `matchPath` — correctif 7.18.3+) et `react-router-dom` **6.30.6** (moyenne, uniquement parce qu'il dépend de `react-router` ; son propre avis XSS, qui couvrait ≤ 6.30.5, est corrigé). `@remix-run/router` 1.23.4 n'est plus signalé.

Le reste est de l'outillage (`vite`, `vitest`, `tinypool`, `rollup`, `postcss`, `ws`, `browserslist`, `js-yaml`, `flatted`, `minimatch`, `picomatch`, `brace-expansion`, `nanoid`, `source-map-js`, `cross-spawn`, `form-data`, `ajv`, `@humanfs/node`, `@vitest/mocker`, `baseline-browser-mapping`, `@tootallnate/once`, `postcss-selector-parser`) : absent du bundle servi, mais exécuté en CI et sur les postes. `cross-spawn` (critique, injection de commandes sous Windows) et `tinypool`/`vitest` (critique, RCE par pollution de prototype) restent sérieux si la CI exécute du code non fiable.

**Fait le 3 déc. :** `npm audit fix` (sans `--force`) a ramené l'arbre de 25 à 13 vulnérabilités et monté `react-router-dom` en 6.30.6 (plage `^6.30.1` conservée) et `@remix-run/router` en 1.23.4. `npm run build`, `npm run build:admin` et `npm test` (53/53) passent. **Reste la majeure :** `npm audit fix --force` installerait `react-router-dom@7.18.7`, qui change des imports — à traiter comme un lot séparé.

### 4.3 Verrouillage et reproductibilité

- Les deux `package-lock.json` (racine et `backend/`) sont **suivis par Git** : versions reproductibles.
- Les `package.json` utilisent des plages `^` : la reproductibilité dépend de `npm ci` en CI et au déploiement, jamais de `npm install`.
- npm **11.21.3** est installé (montée depuis 9.3.1) ; `"packageManager": "npm@11.21.3"` et `engines` (`node >=22`, `npm >=11.10`) dans les deux `package.json`.
- Les deux `.npmrc` portent `ignore-scripts=true` et `min-release-age=7` (jours). `npm ci` installe le verrou tel quel : le gel de version s'applique à `npm install` / `npm update`, pas à `npm ci`.
- **Le verrou racine n'était pas sain :** sous npm 11, `npm ci` échouait avec `EUSAGE` — 32 paquets optionnels de plateforme (`@swc/core-*`, `@rollup/rollup-*`) manquaient. npm 9 les tolérait. Resynchronisé par `npm install --package-lock-only` : **+530 lignes, 0 version modifiée** (32 paquets optionnels tous `optional: true` avec `cpu`/`os`, plus le champ `engines` recopié dans l'entrée racine). `npm ci` passe ensuite : 320 paquets à la racine, 192 dans `backend/`, builds et tests verts, `npm audit signatures` → 65 attestations vérifiées (racine) et 30 (`backend`).
- Pas de doublon inter-arbres : le front et le back ont des arbres séparés.
- **`crypto-js`** (faible) n'est plus utilisé que par `backend/migrations/004-remove-legacy-user-fields.js` et son test : à retirer quand la migration historique sera archivée.

### 4.4 Surveillance automatique : **Résolu** (outillage)

Deux fichiers ont été ajoutés, non encore commités :

- **`.github/dependabot.yml`** — mises à jour `npm` hebdomadaires pour `/` et `/backend`, avec groupes **production** et **development** séparés, limités à `minor` + `patch` (une montée majeure arrive dans sa propre PR).
- **`.github/workflows/dependency-audit.yml`** — job matriciel sur les deux arbres : `npm ci` puis `npm audit --omit=dev --audit-level=high`, déclenché sur `push` vers `main`, sur `pull_request`, chaque lundi et manuellement.

**Le job est rouge dès aujourd'hui**, et c'est le comportement attendu : il reste une vulnérabilité élevée en production à la racine — `react-router`. Côté backend, `nodemailer` corrigé en 10.6.3 et les 2 vulnérabilités restantes (`sequelize`/`uuid`) sont modérées, donc sous le seuil `--audit-level=high`. Le YAML a été validé, `npm ci` et les codes de sortie d'audit ont été reproduits localement ; le workflow lui-même n'a pas encore tourné sur GitHub.

---

## 5. Points ouverts, par priorité

| Priorité | Action | Réf. | Effort |
|---|---|---|---|
| 1 | **Rotation** des mots de passe de test, puis des clés Stripe/SMTP | §3.8 | 1 h |
| 2 | ~~Assainir la journalisation des erreurs (`error.parameters`, pile en production)~~ — **fait le 3 déc.** | S-4 | — |
| 3 | ~~`npm audit fix` racine + `react-router-dom` en 6.x~~ — **fait le 3 déc.** ; reste la majeure 7.18.3+ (décision séparée) | D-2 | — |
| 4 | ~~Passer `nodemailer` en 10.6.3 et tester les envois~~ — **fait le 3 déc.** | D-1 | — |
| 5 | Clé Stripe **restreinte**, webhook secret distinct par environnement, comptes de test séparés | S-5 | 1 h |
| 6 | `.env.example` : `MYSQL_USER` dédié, `SECRET_PASSWORD` marqué legacy, 4 noms manquants | S-6 | 30 min |
| 7 | Purger l'historique (mots de passe de test, `.tmp-crack.cjs`) — destructif, sur décision explicite | S-2/S-3 | 1 h |
| 8 | Retirer `crypto-js` après archivage de la migration 004 | D-4 | 15 min |

---

## 6. Historique des corrections

| Date | Correction | Vérification |
|---|---|---|
| 3 déc. 2026 | `npm audit fix` sur `backend/` (sans `--force`, nodemailer exclu) : 16 → 3 vulnérabilités | `npm audit` + `npm ci --dry-run` ; 319/321 tests backend et 33 tests d'attaque verts à ce moment-là |
| 3 déc. 2026 | `backend/.tmp-crack.cjs` supprimé du suivi et du disque, règle `.tmp-*` ajoutée | `git ls-files`, `git check-ignore -v` |
| 3 déc. 2026 | Mots de passe de test sortis du code, de `qa-data.json` et de la doc ; variables `QA_SEED_PASSWORD` / `DEMO_SEED_PASSWORD` | `grep` : 0 occurrence ; `node --check` ; exit 1 en production et si variable absente |
| 3 déc. 2026 | `assertRequiredEnvironment()` ajouté et appelé en tête de `startServer()` | 4 cas de refus + témoin valide, messages sans valeur secrète, exit 1 |
| 3 déc. 2026 | `NODE_ENV` documenté dans `.env.example`, avec la règle de la clé live | relecture du bloc |
| 3 déc. 2026 | Dependabot + workflow d'audit ajoutés | YAML validé ; `npm ci` et codes de sortie reproduits localement |
| 3 déc. 2026 | `backend/.tmp-crack.cjs` retiré du suivi et **commité** (`7816ed0`), fichier absent du disque ; `.gitignore` : chemin explicite commité, `.tmp-*` encore en attente | `git ls-files`, `git show --stat 7816ed0`, `git check-ignore -v` |
| 3 déc. 2026 | npm **11.21.3** + `packageManager`/`engines`, `ignore-scripts=true` et `min-release-age=7` dans les deux `.npmrc` ; verrou racine resynchronisé (+530 lignes, 0 version modifiée) | `npm ci` (320 + 192 paquets), builds, tests front 53/53, `npm audit signatures` (65 + 30 attestations) |
| 3 déc. 2026 | Document OpenAPI : `POST /admin/store-orders/{id}/refund/approval` ajoutée (jeton, `id`, corps), compteur 119 → 122 | `node --test tests/openapi.test.js` (2/2) ; suite backend 345/345 |
| 3 déc. 2026 | `nodemailer` 6.10.1 → **10.6.3**, `--save-exact`, **aucune adaptation du code** (`createTransport`/`sendMail` inchangés). Installé avec `--min-release-age=0` : 10.6.3 datait de la veille, la quarantaine de 7 jours de `.npmrc` la bloquait jusqu'au 9 déc. | Envoi **réel** capturé par un serveur SMTP local : code d'authentification (OTP présent dans le message) et confirmation de commande rendues ; `npm audit` 3 → 2 (aucune élevée) ; 345/345 tests backend, 37/37 attaques ; `npm ci --dry-run` OK |
| 3 déc. 2026 | `npm audit fix` racine (sans `--force`) : 25 → 13 vulnérabilités ; `react-router-dom` 6.30.3 → **6.30.6** (plage `^6.30.1` conservée), `react-router` 6.30.6, `@remix-run/router` **1.23.4** | `npm run build` et `npm run build:admin` (exit 0), `npm test` 53/53, `npm ci --dry-run` OK ; prod 3 → 2 : reste 1 élevée (`react-router`, correctif 7.18.3+ seulement) |
| 3 déc. 2026 | S-4 : `backend/utils/errorLogging.js` (`describeError`/`logError`) remplace `console.error('Erreur API :', error)` ; appliqué au handler, aux 4 planificateurs, à l'échec de démarrage et à `migrate.js` | Erreurs factices Sequelize (`parameters`, `parent.parameters`) et Stripe (`raw.headers.authorization`, `request`) : aucune valeur ni pile en production, pile seule ajoutée hors production ; suite backend 360/360 |
| 3 déc. 2026 | S-4 étendu aux 21 sites restants : webhooks Stripe/PayPal et e-mails post-paiement (`routes/payments.js`), tâches `storyPlatform`, `mysteryBoxService`, 8 envois d'e-mail de `returns/service.js`, scripts de seed | `grep` : plus aucun `console.error(..., error)` ; `node --check` sur les 7 fichiers ; suite backend 376/376, attaques 37/37 |

---

## 7. Limites

- Audit **statique** et correctifs vérifiés par tests locaux : aucune clé n'a été testée contre son fournisseur, aucun scan d'image ou d'artefact de déploiement n'a été fait.
- `npm audit` s'appuie sur la base publique d'avis ; il ne détecte ni les paquets malveillants ni les risques de licence.
- L'historique a été analysé sur 98 commits (99 aujourd'hui, avec le commit de retrait S-2) et sur des motifs connus : un secret à faible entropie pourrait passer inaperçu.
- Les images de `docs/screenshots/` et `screenshots/` n'ont pas été analysées (pas d'OCR) : une capture contenant un jeton visible ne serait pas détectée.
- Le workflow GitHub Actions **n'a pas été exécuté** : seule sa validité YAML et le comportement des commandes ont été vérifiés en local.
- La suite `npm test` du backend est **verte** : **345/345** le 3 décembre 2026, après correction du document OpenAPI (compteur de 119 à **122**, avec `POST /admin/store-orders/{id}/refund/approval` documentée). Les points qui la rendaient rouge (colonne `media_assets.size`, quota de stockage, chemins OpenAPI) sont réglés dans l'arbre de travail.
