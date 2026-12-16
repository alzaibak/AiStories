# Rapport — corrections sécurité P1

**Date :** 16 décembre 2026
**Branche :** `main`
**Périmètre :** points P1 restants des audits `docs/api-securite.md`, `docs/securite-owasp-2025.md` et `docs/secrets-dependances.md`.

## Synthèse

| # | Point | Réf. audit | Correction | Test de non-régression |
|---|---|---|---|---|
| 1 | Fuite de champs internes et staff des retours côté lecteur | API3 E1 (élevé) | `serializeReturn()` en liste blanche dans `backend/utils/returns/service.js`, appliqué à toutes les réponses lecteur (`POST /me/returns`, `GET /me/returns`, `GET /me/returns/:id`, suivi, annulation). Supprime `internalNotes`, `inspectionNotes`, `inspectionResult`, `createdByAdminId`, `returnsBlocked`/`returnsBlockedReason`, les identifiants staff, les métadonnées d’événements, les événements internes et les identifiants de paiement/remboursement. Les routes admin gardent le modèle complet. | `returns-routes.integration.test.js` — « les réponses lecteur des retours masquent les champs internes et staff » (lecteur + admin). |
| 2 | Champs commerciaux d’histoire modifiables par un `EDITOR` | API3 M1 (moyen) | `isFree`, `publishAt` et `isStoryOfTheWeek` sont refusés (`403 ADMIN_ROLE_REQUIRED`) à la création et à la modification par un `EDITOR` dans `backend/routes/storyPlatform.js`. Une valeur inchangée reste acceptée pour ne pas casser les formulaires ; les administrateurs gardent le contrôle. | `editor-content-guards.integration.test.js` — refus EDITOR (PATCH et POST), contrôle positif EDITOR sur un champ éditorial, contrôle positif ADMIN. |
| 3 | Injection de formules CSV (retours + Mystery Box) | A05 F-05-1 / F-05-2 (moyen) | Nouveau helper `backend/utils/csv.js` : préfixe `'` sur les cellules commençant par `=`, `+`, `-`, `@`, tabulation ou CR (espaces initiaux compris), normalisation des retours ligne. Utilisé par `toCsv()` des retours et `csvCell()` de l’export Mystery Box. | `csv-injection.test.js` — helper, `toCsv` des retours, handler réel de l’export Mystery Box ; plus test HTTP dans `returns-routes.integration.test.js` avec prénom et numéro de suivi malveillants. |
| 4 | Rejets non gérés de `releaseDownload()` | A10 F-10-1 (moyen) | Les deux appels dans les callbacks `close` de `backend/routes/storyPlatform.js` (`local-download` et `sample-download`) absorbent désormais leur rejet avec `.catch(() => {})`. | `download-release-rejection.test.js` — simule une panne SQL de `releaseDownload` pendant deux transferts interrompus et vérifie l’absence de `unhandledRejection`. |
| 5 | Échecs d’authentification non journalisés | A09 F-09-1 (moyen) | `backend/routes/roleAuthentication.js` écrit un `SecurityEvent` `reader_login_failed` / `admin_login_failed` sur compte inconnu, mauvais rôle, compte inactif, compte verrouillé, mauvais mot de passe et e-mail non vérifié. Le déclenchement du verrouillage passe en sévérité `high` (alerte admin si `SECURITY_ALERT_EMAIL` est configuré). Aucun mot de passe ni e-mail n’est stocké dans les métadonnées. | `role-authentication.integration.test.js` — journalisation lecteur et admin, sévérité du verrouillage, absence de secret dans `metadata`. |
| 6 | Dépendances vulnérables en production | A03 F-03-7 + audit npm prod | `react-router-dom` 6.30.6 → 7.18.7 (`react-router` 7.18.7), `@capacitor/cli` 9.1.1, `cross-spawn` 7.1.2, override `tar` 8.1.6. `react-router-dom` 7.18.8 et `@capacitor/cli` 9.2.0, publiés depuis moins de 7 jours, sont différés par `.npmrc` (`min-release-age=7`) ; 7.18.7 contient déjà les correctifs visés (≥ 7.18.3). | `npm audit --omit=dev` = 0 vulnérabilité ; `npx tsc --noEmit` OK ; 3 fichiers de tests front de routage (8 tests) OK ; builds public et admin OK. |

## Vérifications exécutées

- Backend ciblé : `npm test -- tests/csv-injection.test.js tests/download-release-rejection.test.js tests/editor-content-guards.integration.test.js tests/returns-routes.integration.test.js tests/role-authentication.integration.test.js` — premier passage 56/57, puis 22/22 sur `returns-routes.integration.test.js` après correction de l’assertion CSV ; `csv-injection.test.js` 3/3.
- Front : `npx tsc --noEmit` OK ; `npx vitest run src/test/use-language.test.tsx src/test/story-detail-journey.test.tsx src/test/password-reset-form.test.tsx` — 8/8.
- Builds : `npm run build` et `npm run build:admin` OK (avec `VITE_API_URL` et `VITE_ADMIN_API_URL` locaux).
- Dépendances : `npm audit --omit=dev` — 0 vulnérabilité.

## Reste hors P1

`npm audit` complet (avec l’outillage de développement) conserve des avis `vitest`/`tinypool` (critique, dev), `@vitest/mocker`, `minimatch`, `typescript-eslint` et `@capacitor/assets` ; la montée `vitest@5` est un lot de rupture séparé.
