# Chaîne d'approvisionnement — AI stories (`islamic-stories-web` + `islamic-stories-api`)

> Audit OWASP **A03:2025 — Software Supply Chain Failures**. État mesuré le **3 décembre 2026**.
>
> **Constat central : les protections existent déjà dans l'arbre de travail, mais rien n'est commité.**
> `.npmrc`, `backend/.npmrc`, `.github/workflows/dependency-audit.yml` et `.github/dependabot.yml`
> sont **non suivis** (`??`) ; `package.json` et les deux verrous sont **modifiés** (`M`). Un clone,
> une CI ou Dependabot ne voit donc aujourd'hui **aucune** de ces protections.
>
> Ce document est le livrable demandé. **Aucune correction supplémentaire n'est appliquée ici** (pas
> d'installation réelle, pas de montée de paquet, pas de `npm audit fix`, pas de commit). **ARRÊT** en
> fin de document.

---

## 1. Inventaire mesuré

### 1.1 Outillage réellement utilisé

| Élément | Valeur mesurée | Commande |
|---|---|---|
| Node local | `24.13.0` | `node -v` |
| Node en CI | `22` (matrice du workflow) | lecture du workflow |
| npm local **et** CI | **`11.21.3`** | `npm -v` ; workflow |
| pnpm / yarn / bun | absents | `pnpm -v`, `yarn -v`, `bun -v` |
| `ignore-scripts` effectif | **`true`** (surcharge projet) | `npm config get ignore-scripts` |
| `min-release-age` effectif | **`7`** (jours) | `npm config get min-release-age` |
| `min-release-age-exclude` | `[]` (vide) | `npm config ls -l` |
| `strict-ssl` | `true` (défaut) | `npm config ls -l` |
| registre | `https://registry.npmjs.org/` | `npm config get registry` |
| `packageManager` | `npm@11.21.3` dans les deux `package.json` (arbre de travail) | lecture |
| `engines` | `node >=22`, `npm >=11.10` dans les deux (arbre de travail) | lecture |

`min-release-age` existe bien dans npm 11.21.3 (introduit en **11.10.0**, unité **jours**).
Il ne s'applique qu'à la **résolution** : `npm ci` installe le verrou tel quel, sans le filtre
d'âge (documenté par npm : [`min-release-age`](https://docs.npmjs.com/using-npm/config) ;
[`npm ci` n'applique pas le gel](https://github.com/npm/cli/issues/9281)).

### 1.2 Les deux projets npm

| | Frontend / outillage (racine) | API (`backend/`) |
|---|---|---|
| Nom / version | `islamic-stories-web` 0.0.0 | `islamic-stories-api` 1.0.0 |
| Dépendances directes | 23 (4 runtime, 19 dev) | 20 (19 runtime, 1 dev) |
| Paquets verrouillés (transitifs inclus) | **378** | **224** |
| `lockfileVersion` | **3** | **2** (hétérogène) |
| `npm ci --dry-run` | **code 0** (14 s), n'exécute aucun script | **code 0** (21 s), n'exécute aucun script |
| Avis `npm audit --omit=dev` | **3** : 1 haute, 2 modérées | **3** : 1 haute, 2 modérées |
| Avis `npm audit` (avec dev) | **25** : **3 critiques**, 14 hautes, 7 modérées, 1 faible | **3** : 1 haute, 2 modérées |
| Scripts d'installation | **3** (dev) | **2** (1 en **production**, 1 dev) |
| `resolved` hors registre npm | 0 / 378 | 0 / 224 |
| Entrées sans `integrity` | 0 / 378 | 0 / 224 |
| `resolved` + `integrity` | 100 % | 100 % |
| `overrides` / `resolutions` | aucun | aucun |

Les dépendances directes : racine = `lucide-react`, `react`, `react-dom`, `react-router-dom` +
19 paquets d'outillage (Vite, Vitest, ESLint, Playwright, Tailwind, TypeScript, `@types/*`,
`@vitejs/plugin-react-swc`). API = `bcryptjs`, `cors`, `crypto-js`, `dotenv`,
`express`, `express-rate-limit`, `helmet`, `jsonwebtoken`, `multer`, `mysql2`, `nodemailer`,
`sequelize`, `sharp`, `stripe`, `swagger-ui-express`, `zod` + `nodemon` (dev).

### 1.3 Fichiers de protection : présents mais non commités

| Fichier | État Git | Effet réel |
|---|---|---|
| `.npmrc` (racine) | **`??` non suivi** | sécurité limitée au poste, pas au clone/CI |
| `backend/.npmrc` | **`??` non suivi** | idem pour l'API |
| `.github/workflows/dependency-audit.yml` | **`??` non suivi** | aucun audit automatique sur GitHub |
| `.github/dependabot.yml` | **`??` non suivi** | aucune mise à jour automatique |
| `package.json`, `backend/package.json` | **`M` modifiés** | `packageManager`/`engines` non commités |
| `package-lock.json`, `backend/package-lock.json` | **`M` modifiés** | montées non commitées, à relire |
| `.gitignore` | **`M` modifié** | ignore `.tmp-*` ; doit être commité |
| `backend/.tmp-crack.cjs` | **`D` supprimé de l'index**, absent du disque | résolu, commit de suppression à faire |
| `docs/chaine-approvisionnement.md` | `??` (ce document) | livrable non commité |

Les deux `.npmrc` ne sont pas ignorés par Git (`git check-ignore` ne les liste pas) : rien ne bloque
leur ajout. `.gitignore` couvre bien `.env`, `.env.*`, `backend/.env`, `backend/.tmp-crack.cjs` et
`.tmp-*`, avec `!.env.example` et `!backend/.env.example`.

### 1.4 Scripts d'installation dans les verrous

C'est le point d'entrée exact des vers npm de 2025-2026 : un `postinstall` de dépendance s'exécute avec
les droits de l'utilisateur avant tout import.

| Paquet | Version | Projet | Portée | Origine |
|---|---|---|---|---|
| `@scarf/scarf` | 1.4.0 | API | **production** (transitif de `swagger-ui-express`) | script de télémétrie d'installation |
| `vite/node_modules/esbuild` | 0.27.2 | Frontend | dev (imbriqué sous `vite`) | binaire de build |
| `@swc/core` | 1.15.8 | Frontend | dev | binaire natif |
| `fsevents` | 2.3.3 / 2.3.2 | Frontend / API | dev, macOS seulement | natif optionnel |

Avec le `.npmrc` effectif, ces scripts **ne s'exécutent pas**. Sans lui (clone/CI/Dependabot),
`@scarf/scarf` contacte le réseau à l'installation de l'API ; `esbuild`/`@swc/core` exécutent aussi
leur code d'installation.

### 1.5 Fraîcheur des versions verrouillées (registre, 3 déc. 2026)

Le gel protège les **nouvelles résolutions**. Il ne protège pas un verrou déjà écrit.

| Paquet verrouillé | Version | Publiée | Âge | Commentaire |
|---|---|---|---|---|
| `mysql2` | **3.26.1** | **2026-12-03** | **0 j** | **version du jour dans le verrou** ; `npm outdated` propose 3.24.6 (filtré par le gel) |
| `@playwright/test` | 1.65.1 | 2026-11-13 | 20 j | passe le gel |
| `stripe` | 23.1.0 | 2026-10-29 | 35 j | — |
| `sharp` | 0.35.5 | 2026-09-27 | 67 j | — |
| `express` | 4.22.3 | 2026-09-14 | 80 j | — |
| `sequelize` | 6.37.8 | 2026-03-07 | 271 j | — |
| `react-router-dom` | 6.30.3 | 2026-01-07 | 330 j | avis haute ouvert |
| `vite` | 7.3.1 | 2026-01-07 | 330 j | avis haute ouvert (dev) |
| `vitest` | 3.2.4 | 2025-06-17 | 534 j | avis critique ouvert (dev) |
| `nodemailer` | **10.6.3** | 2026-12-02 | 1 j | monté le 3 déc. : avis haute fermé |
| `swagger-ui-express` | 5.0.1 | 2024-05-31 | 916 j | peu maintenu |
| `react` | 18.3.1 | 2024-04-26 | 951 j | — |
| `lucide-react` | 0.462.0 | 2024-11-27 | 736 j | peu maintenu |

> **Le cas `mysql2@3.26.1` est la démonstration du trou** : le gel de 7 jours fonctionne (npm
> `outdated` ne propose que 3.24.6), mais le verrou contient déjà une version publiée le jour même,
> et `npm ci` la réinstallera sans broncher. Un verrou frais peut donc entrer par :
> une installation faite avant le réglage, un poste en npm < 11.10, une PR Dependabot, ou un
> `npm install <pkg>@latest` explicite.

### 1.6 Audits et signatures

- **Production (ce qui est servi)** : 1 avis **haute** côté front (`react-router` /
  `@remix-run/router`, redirections ouvertes et injection de constructeur en SSR) + 2 modérés ;
  1 avis **haute** côté API (`nodemailer` : injection d'en-têtes CRLF, SSRF/lecture de fichiers,
  contournement de liste de domaines, DoS) + 2 modérés.
- **Avec les dépendances de développement** (racine seulement) : **3 critiques** —
  `vitest` (RCE par pollution de prototype quand le serveur UI écoute), `tinypool` (gadget de
  pollution de prototype → RCE), `cross-spawn` (injection de commande sous Windows) — et 14 hautes,
  dont `vite` (contournement de `server.fs.deny`, traversée de fichiers, exécution de script
  cross-origin), `rollup` (écriture arbitraire de fichier), `ws`, `postcss`, `js-yaml`, `minimatch`,
  `picomatch`, `nanoid`, `brace-expansion`, `flatted`, `form-data`, `source-map-js`, `browserslist`.
- `fixAvailable` : `react-router`/`react-router-dom` → `true` (correctif non majeur disponible via
  `npm audit fix`) ; `nodemailer` → **10.6.3** (majeur). `npm audit fix --force` propose en plus
  des **rétrogradations majeures incohérentes** (`sequelize` 3.30.0, `uuid` 3.30.0) : ne pas
  l'utiliser aveuglément.
- `npm audit signatures` : **racine 320 paquets signés vérifiés, 65 attestations ; API 197 vérifiés,
  30 attestations** (code 0). Cela vérifie les signatures/attestations du registre, pas l'absence de
  code malveillant dans un paquet signé.

### 1.7 CI et automatisation (fichiers non suivis, donc inactifs)

- `dependency-audit.yml` : `permissions: contents: read`, Node 22, installe npm 11.21.3,
  `npm ci` dans `./` et `backend/`, puis `npm audit --omit=dev --audit-level=high` ; déclenché sur
  `push` main, PR, lundi 06:00 UTC et manuel.
- Ce workflow **n'exécute ni build ni test**, n'appelle pas `npm audit signatures`, n'utilise pas
  `--ignore-scripts` explicitement (il dépend du `.npmrc` non commité) et n'a **ni SCA ni scan de
  secrets**.
- `dependabot.yml` : deux écosystèmes npm, hebdomadaire, groupes production/dev limités à
  mineures + correctifs, majeures en PR séparées, 5 PR max. **Rien n'y traduit le gel de 7 jours** :
  une PR peut proposer une version fraîche ; la revue du verrou reste la barrière.
- Aucun Dockerfile aujourd'hui. Aucun CODEOWNERS, aucune analyse de composition (Socket/Snyk/
  `dependency-review-action`), aucun scan de secrets (gitleaks/GitHub push protection).

### 1.8 Secrets et accès

- `backend/.env` existe localement et est ignoré ; seuls `.env.example` (racine et backend) sont
  suivis, avec des valeurs factices.
- Scan de l'arbre : seulement des littéraux de test et des gardes de configuration
  (`sk_live_…` dans un test, `whsec_…` de test, message README) ; **aucun secret réel**.
- Aucun `NPM_TOKEN`, aucun `.npmrc` d'authentification, aucune publication de paquet : l'étape
  « publication depuis un poste » ne s'applique pas.
- Secrets à faire tourner si compromission : `JWT_SECRET_KEY`, `OTP_HASH_SECRET`, `SECRET_PASSWORD`,
  `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`,
  `SMTP_PASSWORD`, `SUPERADMIN_INITIAL_PASSWORD`, **`PAYPAL_CLIENT_SECRET`**,
  **`PAYPAL_WEBHOOK_ID`**.
- La double authentification npm/GitHub/hébergeur et les jetons à portée minimale sont des réglages de
  comptes, **non vérifiables depuis le dépôt** : à confirmer dans les interfaces.

---

## 2. Risques par gravité

Échelle : **Critique** = exécution de code non maîtrisée ou contournement d'authentification ;
**Élevée** = correctif connu non appliqué sur un composant exposé, ou absence de détection ;
**Moyenne** = dérive de reproductibilité ou dette de maintenance ; **Faible** = surface locale.

### Critiques

**C1 — Toutes les protections sont hors du dépôt.**
`.npmrc` et `backend/.npmrc` sont `??`, donc absents d'un clone, de la CI et des PR Dependabot.
`npm config get ignore-scripts` ne vaut `true` que sur ce poste ; ailleurs, npm 11.21.3 exécute
**tous** les `preinstall`/`install`/`postinstall` des dépendances (dont `@scarf/scarf` en production).
C'est exactement le mécanisme des vers npm 2025-2026 : aucune revue, aucun code exécuté dans le
contexte de l'utilisateur.

**C2 — `npm ci` contourne le gel, et le verrou contient une version du jour.**
`npm ci` installe le verrou sans résolution, donc `min-release-age=7` ne s'y applique pas. Le verrou
API contient `mysql2@3.26.1`, publié le **3 décembre 2026** (0 jour). Une version compromise publiée
il y a quelques heures passerait donc telle quelle, alors que le gel est présenté comme la défense
principale. La seule barrière restante est la **revue du diff de verrou**, aujourd'hui absente.

### Élevées

**H1 — Aucune barrière en CI aujourd'hui.**
Tant que `.github/` est `??`, aucune PR n'est auditée. Les 3 avis de production (1 haute front,
1 haute API) et les 3 critiques de développement passeraient sans échec.

**H2 — Avis de production non corrigés.**
`react-router`/`@remix-run/router` (front) et `nodemailer` (API) sont des composants réellement
servis. `react-router` a un correctif non majeur (`fixAvailable: true`) ; `nodemailer` exige une
montée **majeure** vers 10.6.3, donc un lot dédié avec tests SMTP. `npm audit fix --force` n'est pas
une option : il propose des rétrogradations majeures (`sequelize` 3.30.0).

**H3 — `@scarf/scarf` reste un script d'installation en production.**
Même avec `ignore-scripts=true`, le paquet reste dans l'arbre de production (transitif de
`swagger-ui-express`). Toute installation sans le `.npmrc` exécute son `postinstall` (télémétrie
d'installation, appel réseau) ; c'est aussi une dépendance dont le code s'exécute avant l'application.

**H4 — Critiques de développement (RCE locale).**
`vitest` (UI server), `tinypool` et `cross-spawn` sont dans l'outillage. Le risque est local, mais
`vitest --ui` qui écoute expose une RCE ; `vite` 7.3.1 a des avis haute (contournement de
`server.fs.deny`, traversée de fichiers, exécution cross-origin). Un serveur de dev exposé au réseau
transforme ces avis en compromission réelle.

**H5 — La CI installe npm depuis le registre à chaque job.**
`npm install --global npm@11.21.3` est une étape d'approvisionnement non signée par le dépôt : le
job dépend d'un téléchargement réseau et exécute l'installation de npm. Il n'y a pas de
`npm audit signatures` dans la CI.

**H6 — Pas de SCA, pas de scan de secrets, pas de revue de verrou.**
`npm audit` ne voit que les avis publiés, pas un paquet malveillant récent ni une fuite de secret.
Aucun `dependency-review-action`, aucun Socket/Snyk, aucun gitleaks, aucun CODEOWNERS sur les verrous.

### Moyennes

**M1 — Verrou API en `lockfileVersion` 2** alors que le front est en 3 : `npm ci` fonctionne, mais la
prochaine régénération avec npm 11 réécrira le verrou, créant un diff massif et une reproductibilité
croisée incertaine.

**M2 — Aucun `overrides`.** Les correctifs de transitifs (`qs`, `body-parser`, `postcss`,
`picomatch`, `minimatch`) dépendent d'une montée du parent. Sans `overrides`, il faut choisir entre
vulnérabilité et rupture.

**M3 — Plages `^` sur des `0.x`** (`sharp ^0.35.5`, `lucide-react ^0.462.0`,
`express-rate-limit ^8.7.1`, `helmet ^8.3.0`) : une mineure peut casser sans revue.

**M4 — Réglages dupliqués et hors dépôt.** npm lit le `.npmrc` du répertoire courant : un réglage
unique à la racine ne couvre pas `backend/`. Aujourd'hui les deux fichiers existent mais sont `??` ;
toute installation depuis un sous-dossier non couvert reprend les défauts.

**M5 — Dependabot ne traduit pas le gel.** Rien dans `dependabot.yml` n'impose les 7 jours ; une PR
peut proposer une version fraîche, et la fusion ne dépend que de la revue. Renovate sait appliquer
`minimumReleaseAge` (minutes) et peut compléter/remplacer Dependabot.

**M6 — Pas de détection de fuite de secret en continu.** L'arbre est propre aujourd'hui, mais aucun
scan automatique ne vérifie les commits futurs ; les secrets listés en 1.8 sont la cible.

### Faibles

**L1 — Scripts natifs de développement** (`@swc/core`, `esbuild`, `fsevents`) : surface limitée au
poste, mais c'est la porte d'entrée d'un `postinstall` malveillant. Avec `ignore-scripts=true`, le
build doit être vérifié (les binaires viennent normalement des `optionalDependencies`).

**L2 — Dépendances anciennes peu maintenues** (`crypto-js`, `swagger-ui-express`, `lucide-react`) :
aucun avis ouvert aujourd'hui, mais la question « une dizaine de lignes suffisent-elles ? » vaut d'être
posée avant de les conserver.

**L3 — Node local 24 vs CI 22.** `engines` exige `>=22` et est respecté, mais le binaire local n'est
pas celui de la CI ; les scripts natifs choisis diffèrent. Ce n'est pas une faille, c'est un écart de
reproduction.

**L4 — Artefacts locaux** (`server.log`, `dist/`, `dist-admin/`, `test-results/`) : ignorés par Git,
donc pas de fuite via le dépôt.

---

## 3. Réglages proposés

### 3.1 `.npmrc` (racine **et** `backend/`, contenu identique)

```ini
# A03:2025 — voir docs/chaine-approvisionnement.md
ignore-scripts=true

# npm >= 11.10 : refuser les versions publiées depuis moins de 7 jours (unité : jours).
# npm ci installe le verrou tel quel : ce filtre protège la résolution, pas le verrou existant.
min-release-age=7

# Défense en profondeur (valeurs par défaut, explicitées pour éviter une surcharge utilisateur).
registry=https://registry.npmjs.org/
strict-ssl=true
```

À **committer** (C1). Ne pas ajouter `min-release-age-exclude` sans décision revue : chaque exception
est une faille volontaire. `save-exact=true` est une décision séparée (utile pour les nouveaux paquets,
mais ne pas réécrire les plages existantes en masse).

### 3.2 Version de npm et scripts autorisés

- Garder npm **11.21.3** épinglé (`packageManager`) : c'est la version qui comprend `min-release-age`.
  npm 9 (l'ancien poste) ne le comprend pas ; npm 12 bloque les scripts par défaut via `allowScripts`.
- Sur npm 11, il n'y a pas d'allowlist native : garder `ignore-scripts=true` et ne jamais exécuter un
  script de dépendance « au cas où ». Si un binaire de build manque, après revue :
  `npm rebuild esbuild @swc/core --ignore-scripts=false` (cibler un paquet précis, pas toute l'arbre).
- Si npm 12 est adopté : `allowScripts` limité aux binaires strictement nécessaires
  (`esbuild`, `@swc/core`, `sharp`) et **jamais** `@scarf/scarf`.
- `packageManager` et `engines` sont déjà dans les deux `package.json` mais **modifiés** : les
  committer (C1/H5) pour que la CI installe la même version.

### 3.3 CI (renforcer le workflow existant, puis le committer)

Le workflow actuel est un bon point de départ mais ne couvre que l'audit de production. Proposition :

```yaml
# .github/workflows/dependency-audit.yml (extrait proposé)
permissions:
  contents: read

steps:
  - uses: actions/checkout@v4
  - uses: actions/setup-node@v4
    with: { node-version: 22, cache: npm, cache-dependency-path: "${{ matrix.directory }}/package-lock.json" }
  - run: npm install --global npm@11.21.3 --ignore-scripts --no-fund --no-audit
  # Explicite : ne dépend pas de la présence du .npmrc dans le clone.
  - run: npm ci --ignore-scripts
    working-directory: ${{ matrix.directory }}
  - name: Vérifier que les scripts sont bloqués
    working-directory: ${{ matrix.directory }}
    run: test "$(npm config get ignore-scripts)" = "true"
  - run: npm audit signatures
    working-directory: ${{ matrix.directory }}
  - run: npm audit --omit=dev --audit-level=high
    working-directory: ${{ matrix.directory }}
```

Ajouts recommandés, chacun dans son lot :

- `npm audit --audit-level=critical` **sans** `--omit=dev` (ou un job dédié) pour voir les critiques
  de développement (`vitest`, `tinypool`, `cross-spawn`) ; sinon elles restent invisibles en CI.
- `actions/dependency-review-action@v4` sur les PR, `fail-on-severity: high`, pour examiner le diff de
  verrou et bloquer les montées à risque.
- Un job de build/test (`npm run build`, `npm run build:admin`, `npm test`, `npm test --prefix backend`,
  `npx tsc --noEmit -p tsconfig.app.json`) : l'audit seul ne prouve pas que l'application fonctionne.
- SCA (Socket ou Snyk) : préférer l'application GitHub (aucun secret dans le workflow) à un jeton
  longue durée ; si un jeton est nécessaire, le stocker dans les secrets du dépôt, jamais dans le YAML.
- Scan de secrets : activer la **protection push** et le scan natifs GitHub (réglages du dépôt), et
  éventuellement `gitleaks` en CI. Ces réglages ne sont pas vérifiables depuis le dépôt.

### 3.4 Dependabot / Renovate

- **Committer `dependabot.yml`** tel quel : les groupes mineures/correctifs et les majeures séparées
  sont la bonne politique.
- Compléter par **Renovate** si le gel doit être respecté dans les PR : `minimumReleaseAge` s'exprime en
  **minutes** (par ex. `10080` pour 7 jours), avec `osvVulnerabilityAlerts`. Sinon, conserver
  Dependabot et imposer la revue du verrou (`dependency-review-action`) : Dependabot ne traduit pas le
  gel de 7 jours dans ses choix de versions.
- Activer les alertes de sécurité Dependabot et la double authentification sur les comptes ; ce sont des
  réglages d'interface, pas des fichiers.

### 3.5 Verrous

- `npm ci` dans les deux projets, jamais `npm install` en CI ; les deux verrous sont suivis et doivent
  le rester.
- **Toute modification de `package-lock.json` est relue** (diff du verrou, pas seulement du manifeste) ;
  ajouter un CODEOWNERS sur `package-lock.json` et `backend/package-lock.json`.
- Régénérer le verrou API en `lockfileVersion` 3 avec npm 11.21.3 dans un **lot dédié** :
  `npm install --package-lock-only --ignore-scripts --prefix backend`, relire le diff, puis
  `npm ci --prefix backend` et les tests.
- Ne jamais éditer un verrou à la main ; ne jamais committer `node_modules`.
- Vérifier `npm ci --dry-run` dans les deux projets avant de pousser (mesuré OK aujourd'hui).

### 3.6 Avis par niveau (lots séparés, jamais `--force`)

| Niveau | Paquet | Constat | Action proposée | Lot |
|---|---|---|---|---|
| Haute (prod) | `react-router` / `react-router-dom` | avis haute, `fixAvailable: true` | `npm audit fix` (non majeur), relire le verrou, tests de routes | 3 |
| ~~Haute (prod)~~ **Fait** | `nodemailer` **10.6.3** | avis haute fermé le 3 déc. ; `createTransport`/`sendMail` inchangés | montée faite, envoi réel vérifié (code d'authentification + confirmation de commande), `npm audit` sans élevée | 3 (terminé) |
| Critique (dev) | `vitest` 3.2.4 | RCE via UI server | montée vers 4.1.11+ (majeure), tests | 4 |
| Critique (dev) | `tinypool` | gadget RCE | via la montée de `vitest`/`vite`, relire le verrou | 4 |
| Critique (dev) | `cross-spawn` | injection de commande Windows | correctif 7.0.7 (patch) ou via parent | 4 |
| Haute (dev) | `vite` 7.3.1 | `server.fs.deny` contourné, traversée, exécution cross-origin | 7.3.7+ ou 8.x, lot dédié | 4 |
| Haute (dev) | `rollup` | écriture arbitraire | via `vite`, relire le verrou | 4 |
| Moyenne | `postcss`, `js-yaml`, `minimatch`, `picomatch`, `nanoid`, `brace-expansion`, `flatted`, `form-data`, `source-map-js`, `browserslist`, `ws` | avis haute en dev | via `npm audit fix` non forcé, relire le verrou | 4 |
| Fraîcheur | `mysql2` 3.26.1 | version du jour dans le verrou | attendre 7 jours et relire, ou revenir à 3.24.6 (filtré) après décision | 0/5 |

`npm audit fix --force` est exclu : il propose des **rétrogradations majeures** (`sequelize` 3.30.0,
`uuid` 3.30.0) qui casseraient l'API. Chaque montée majeure est un lot avec son test de non-régression.

### 3.7 Secrets et comptes

- Ne jamais committer `.env` ; garder `.env.example` factice. Secrets listés en 1.8 à faire tourner en
  cas de compromission.
- CI : aucun secret aujourd'hui (le workflow n'en a pas besoin). Si SCA en ajoute un, portée minimale,
  durée courte, jamais dans les logs.
- OIDC pour les déploiements futurs plutôt que des clés permanentes ; aucun pipeline de déploiement
  aujourd'hui, donc rien à migrer.
- Double authentification sur npm, GitHub et l'hébergeur ; jetons npm à portée minimale, révocables.
- Si publication de paquets un jour : depuis la CI avec provenance (`npm publish --provenance`) et
  publication de confiance OIDC, jamais depuis un poste personnel.

### 3.8 Docker (aucun aujourd'hui)

Si un `Dockerfile` est ajouté : copier `.npmrc` **avant** `npm ci`, utiliser
`npm ci --ignore-scripts`, épingler l'image de base par digest, et ne pas embarquer `.env`. Sans cette
règle, la protection du poste disparaît dans l'image.

### 3.9 Procédure si une dépendance est compromise

1. **Repérer** : alerte Dependabot/Socket, avis npm, `npm audit signatures` en échec, ou diff de
   verrou non attendu.
2. **Localiser** : `npm ls <paquet>` et `npm why <paquet>` dans les deux projets ; noter direct/
   transitif, runtime/dev, et la version.
3. **Bloquer** : forcer une version saine avec `overrides` (à retirer une fois le parent corrigé) ou
   épingler une version exacte ; relire le verrou ; jamais `npm audit fix --force`.
4. **Révoquer** : faire tourner les secrets de 1.8 susceptibles d'avoir été exposés, révoquer les
   jetons npm/GitHub/CI, vérifier les journaux de connexion superadmin ; activer la double
   authentification si elle ne l'était pas.
5. **Reconstruire** : supprimer `node_modules` des deux projets, `npm ci`, reconstruire, relancer les
   tests, redéployer, vérifier les journaux.
6. **Capitaliser** : ajouter la règle de détection (CI/SCA), documenter la version bloquée et la
   décision d'exception.

---

## 4. Plan d'application après validation

| Lot | Contenu | Vérification |
|---|---|---|
| 0 | Décisions : committer tel quel ou compléter (`.npmrc`), Renovate vs Dependabot, `save-exact`, npm 12, `mysql2` 3.26.1 | — |
| 1 | **Committer** `.npmrc`, `backend/.npmrc`, `package.json` (racine + API), les deux verrous, `.gitignore` ; commit de suppression `backend/.tmp-crack.cjs` | `npm ci --dry-run` dans les deux ; relire le diff de verrou |
| 2 | **Committer** `.github/workflows/dependency-audit.yml` et `.github/dependabot.yml` renforcés (ignore-scripts explicite, signatures, assertion, dependency-review, audit dev) | workflow sur une PR de test |
| 3 | Corriger les avis de **production** (`react-router`, `nodemailer`) en lots séparés | builds, tests, `npm audit --omit=dev` à zéro haute |
| 4 | Corriger les critiques/haute de **développement** (`vitest`, `tinypool`, `cross-spawn`, `vite`, `rollup`) | `npm run build`, `npm test`, `npm run lint` |
| 5 | Hygiène : verrou API en v3, `overrides` éventuels, revue de verrou, Renovate/Socket/gitleaks | `npm ci --dry-run`, `npm ci`, audits |
| 6 | Documentation : ce fichier à jour, procédure de compromission, secrets/comptes | relecture |

Commandes de vérification (après chaque lot concerné, exécutées depuis la racine) :

```bash
npm ci && npm ci --prefix backend
npm run build && npm run build:admin && npm run lint
npm test
npm test --prefix backend
npx tsc --noEmit -p tsconfig.app.json
npm audit --omit=dev --audit-level=high
npm audit --omit=dev --audit-level=high --prefix backend
npm audit signatures
npm audit signatures --prefix backend
npm ci --dry-run && npm ci --dry-run --prefix backend
```

En cas de régression : restaurer `.npmrc`, `package.json` et le verrou du lot précédent, puis
rejouer les commandes.

---

## 5. Preuves et limites

| Vérification | Résultat mesuré |
|---|---|
| `npm --version` | 11.21.3 |
| `node --version` | 24.13.0 |
| `npm config get ignore-scripts` (racine/API) | true / true |
| `npm config get min-release-age` (racine/API) | 7 / 7 |
| `npm ci --dry-run` (racine/API) | code 0 / code 0 (aucun script exécuté) |
| `npm audit --omit=dev` (racine/API) | 3 / 3 avis (1 haute chacun, 2 modérés) |
| `npm audit` (racine/API) | 25 / 3 avis (3 critiques + 14 hautes côté racine) |
| `npm audit signatures` (racine/API) | 320/65 attestations ; 197/30 attestations |
| `resolved` hors `registry.npmjs.org` | 0 / 378 et 0 / 224 |
| Entrées sans `integrity` | 0 / 378 et 0 / 224 |
| Scripts d'installation | 3 (racine) / 2 (API) ; `@scarf/scarf` en production |
| `mysql2` verrouillé | 3.26.1, publié le 3 déc. 2026 (0 j) |
| `.npmrc`, `backend/.npmrc`, `.github/` | **non suivis** |
| `backend/.tmp-crack.cjs` | supprimé de l'index, absent |
| `docs/chaine-approvisionnement.md` | non suivi |
| Secrets dans l'arbre | aucun secret réel (littéraux de test/README seulement) |

Limites : aucune installation **réelle** avec `ignore-scripts=true`, aucun build, aucun test et aucun
`npm ci` complet n'ont été exécutés dans ce tour (`--dry-run` seulement) ; le comportement des binaires
`esbuild`/`@swc/core` sans script reste donc **à confirmer au lot 1**. Les avis `npm audit` sont ceux
du registre au 3 décembre 2026 et peuvent évoluer. Aucun Dockerfile n'existe. Aucune vérification
visuelle de l'interface n'est pertinente ici. `npm audit signatures` vérifie les signatures et
attestations du registre, pas le code malveillant d'un paquet signé. La double authentification et les
réglages des comptes ne sont pas vérifiables depuis le dépôt.

---

**ARRÊT.** Aucune correction supplémentaire appliquée dans ce tour. Validez le plan (ou dites
« lot 1 », « lot 1+2 ») pour que je commite les protections, puis applique les lots avec les
vérifications ci-dessus.
