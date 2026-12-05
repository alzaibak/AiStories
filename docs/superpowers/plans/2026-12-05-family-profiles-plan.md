# Plan d'implémentation — espace famille (profils enfants)

**Accompagne** : `docs/superpowers/specs/2026-12-05-family-profiles-design.md`
**Statut** : prêt à exécuter **après approbation du design**. Aucune étape ci-dessous n'est commencée avant cet accord.
**Principe** : une tâche = un test rouge d'abord, un changement borné, la vérification de la tâche, un commit. Aucune tâche ne touche les fichiers d'une autre.

Commandes de référence (documentées dans `README.md`) :

```
npm test --prefix backend      # node:test, API
npm test                       # vitest, front
npx tsc --noEmit -p tsconfig.app.json
npm run lint
npm run build
npm run dev --prefix backend   # API 5000
npm run dev                    # site 8080
```

---

## Phase 0 — socle

### Tâche 0.1 — Ligne de base et sauvegarde

**Objectif** : savoir ce qui passe avant de toucher quoi que ce soit, et pouvoir revenir.
**Étapes**
1. Relever l'état de la base : `npm test --prefix backend`, `npm test`, `npx tsc --noEmit -p tsconfig.app.json`, `npm run lint` — noter les échecs déjà présents, ne pas les corriger ici.
2. Sauvegarde MySQL selon `docs/sauvegarde-restauration.md` si une base réelle est visée.
3. Créer la branche `feat/family-profiles`.
**Vérification** : les quatre commandes ont été lancées et leurs résultats sont notés (aucun test modifié).

### Tâche 0.2 — Décisions à confirmer

**Objectif** : figer les six points de la section 17 du design avant d'écrire du code (plafond, accès premium, noms publics, certificats, fin d'abonnement, suppression). Les valeurs par défaut du design s'appliquent si tu ne tranches pas.

---

## Phase 1 — modèle, session, API

### Tâche 1 — Migration 059 et modèle `User`

**Fichiers** : `backend/migrations/059-family-profiles.js` (nouveau), `backend/models/User.js`, `backend/tests/family-profiles.test.js` (nouveau).
**Étapes**
1. Migration idempotente sur le modèle de `058` : `profileKind` ENUM(`account`,`child`) défaut `account`, `guardianUserId` INT NULL + FK `ON DELETE CASCADE` + index, `ageGroup` ENUM(`kids`,`teens`) NULL, `email` et `passwordHash` nullables. `down` supprime d'abord les lignes enfants, puis restaure.
2. `User.js` : mêmes champs, associations `profiles`/`guardian`.
3. Test : une ligne enfant sans e-mail ni mot de passe est acceptée ; deux comptes sans e-mail ne se heurtent pas ; supprimer le parent supprime l'enfant.
**Vérification** : `node --test backend/tests/family-profiles.test.js` et `npm test --prefix backend`.

### Tâche 2 — Jeton de profil et résolution d'authentification

**Fichiers** : `backend/utils/sessionToken.js`, `backend/middleware/authorization.js`, tests.
**Étapes**
1. `createProfileSessionToken({ guardian, profile })` : `id` = parent, `profileId` = enfant, `aud: 'client'`, `tokenVersion` du parent, 12 h.
2. `authenticate` : si `claims.profileId`, charger le parent (ACTIVE, vérifié, `tokenVersion`), charger l'enfant (`profileKind='child'`, `guardianUserId`, ACTIVE), poser `req.user = enfant`, `req.account = parent`, `req.isChildProfile = true`. Sinon comportement actuel avec `req.account = user`.
3. `requireAccountSession` : `403 PROFILE_SESSION_NOT_ALLOWED` si `req.isChildProfile`.
4. Tests : jeton accepté/refusé (parent suspendu, `tokenVersion` incrémenté, profil supprimé, mauvais parent), jeton de profil jamais `aud: 'admin'`.
**Vérification** : `npm test --prefix backend`.

### Tâche 3 — Domaine famille

**Fichiers** : `backend/utils/familyProfiles.js` (nouveau), `backend/tests/family-profiles.test.js`.
**Étapes**
1. `familyEligibility(userId)` : abonnement actif dont `plan.isFamily` (`subscriptionIsActive` réutilisé) → `{ eligible, maxProfiles, used }` avec `FAMILY_PROFILE_LIMIT` (défaut 3).
2. `assertOwnedProfile(guardianId, profileId)` → 404 si absent ou d'un autre foyer.
3. `storyVisibleForAge(ageGroup, profileAgeGroup)` : `all` toujours, `kids` pour `kids`/`teens`, `teens` pour `teens`, `adults` jamais.
4. Tests purs, sans base, pour ces trois fonctions.
**Vérification** : `node --test backend/tests/family-profiles.test.js`.

### Tâche 4 — Routes `/me/profiles`

**Fichiers** : `backend/routes/familyProfiles.js` (nouveau), `backend/middleware/validation.js` (schémas `familyProfileCreateSchema`, `familyProfileUpdateSchema`), `backend/index.js` (montage), `backend/openapi.js` plus tard (tâche 9), tests.
**Étapes**
1. `GET /me/profiles`, `POST`, `PATCH /:id`, `DELETE /:id`, `POST /:id/session`, `POST /exit` selon le design §11 ; tous derrière `authenticate` + `requireAccountSession` (sauf rien : `exit` exige un profil, voir 2).
2. `POST /me/profiles` : éligibilité, plafond, champs validés, `email`/`passwordHash` nuls, `role='READER'`, `status='ACTIVE'`, `profileKind='child'`.
3. `DELETE` : cascade attendue ; refus si ce n'est pas son profil.
4. `POST /:id/session` renvoie `{ token, profile }` ; `POST /exit` renvoie `{ token }` de compte.
5. Tests HTTP : deux foyers (404 croisé), plafond (`409`), non-éligible (`403 FAMILY_PLAN_REQUIRED`), bascule, sortie, suppression.
**Vérification** : `npm test --prefix backend`.

### Tâche 5 — `/auth/me` et connexion

**Fichiers** : `backend/routes/roleAuthentication.js`, tests.
**Étapes**
1. `/auth/me` renvoie `profileKind`, `activeProfile`, `profiles`, `family { eligible, maxProfiles, used }` ; autorisé pour une session de profil.
2. `POST /auth/login` refuse explicitement une ligne enfant (`401`, même message générique que les autres échecs).
3. Réinitialisation de mot de passe : aucune fuite d'existence pour une ligne enfant.
**Vérification** : `npm test --prefix backend`.

### Tâche 6 — Accès au contenu par le parent, bornes d'âge

**Fichiers** : `backend/routes/storyPlatform.js`, `backend/utils/contentAccess.js` (si un paramètre `accessUserId` est nécessaire), tests.
**Étapes**
1. Les appels `partAccess` utilisent `req.account?.id || req.user.id` pour l'abonnement, et `req.user.id` pour la progression et les badges.
2. `GET /stories`, `GET /collections/:slug`, `GET /stories/:slug`, `/parts/:n`, quiz : filtrer par borne d'âge pour un profil ; hors borne → 404.
3. Tests : un profil d'un parent abonné lit une partie premium ; le même profil sans abonnement ne lit que le gratuit ; `adults` → 404 ; le parent lit toujours tout.
**Vérification** : `npm test --prefix backend`.

### Tâche 7 — Routes interdites aux profils

**Fichiers** : `backend/index.js` ou les routeurs concernés, tests.
**Étapes**
1. Poser `requireAccountSession` sur : `cart`, `payments`, `donation-campaigns/:id/checkout`, `donations/*`, `gift-codes/redeem`, `/mystery-box/:slug/checkout`, `/mystery-box/:slug/notify`, `/me/mystery-boxes`, `/me/orders`, `/me/returns*`, `/me/library`, `/me/shipping-address`, `/account/email-preferences`, `POST /story-requests`, `POST /events/:id/join`.
2. Laisser ouverts : lecture, progression, quiz, badges, certificats, `/auth/me`, `/me/profiles/*`.
3. Tests : pour chaque famille de routes, un jeton de profil reçoit 403 et un jeton de compte passe.
**Vérification** : `npm test --prefix backend`.

### Tâche 8 — E-mails et administration

**Fichiers** : `backend/utils/email.js` ou la file (`024-email-notification-queue`), `backend/routes/roleAuthentication.js` (`/admin/users`), tests.
**Étapes**
1. Les envois qui ciblent un profil sont ignorés (journalisés, pas envoyés) ; aucun envoi au parent pour un badge.
2. `GET /admin/users` exclut `profileKind='child'` ; `PATCH /admin/users/:id/role` refuse une ligne enfant (`409 MANAGED_PROFILE`).
3. Tests correspondants.
**Vérification** : `npm test --prefix backend`.

### Tâche 9 — Contrat et documentation

**Fichiers** : `backend/openapi.js`, `backend/tests/openapi.test.js`, `docs/api-securite.md`, `PROGRESS.md`.
**Étapes**
1. Documenter les six opérations ; passer le compte figé de 122 à 128.
2. Ajouter les six lignes au tableau de `docs/api-securite.md`, avec `JWT` + rôle « compte (profil enfant interdit) ».
3. Ajouter une section « Espace famille » à `PROGRESS.md` avec l'état réel.
**Vérification** : `npm test --prefix backend`.

---

## Phase 2 — interface

### Tâche 10 — Types et contexte d'authentification

**Fichiers** : `src/lib/api.ts`, `src/contexts/StoryAuthContext.tsx`, tests.
**Étapes**
1. `PlatformUser` : `profileKind`, `activeProfile`, `profiles`, `family` ; type `FamilyProfile`.
2. Deux jetons : `storiesAccountToken` (parent) et `storiesToken` (session active) ; `switchProfile(id)` et `exitProfile()` échangent les jetons et rafraîchissent `/auth/me`.
3. Sur `401`, nettoyer les deux jetons et laisser l'événement `story-auth:expired` faire son travail.
4. Tests : bascule, sortie, restauration après rechargement de page.
**Vérification** : `npm test`.

### Tâche 11 — Sélecteur de profil

**Fichiers** : `src/components/family/ProfileSwitcher.tsx` (nouveau), `src/pages/stories/StoryPlatform.tsx` (en-tête), `src/test/family-profiles.test.tsx`.
**Étapes**
1. Menu « من يقرأ؟ » : parent, profils (avatar, prénom), « إدارة الملفات », « الخروج إلى حساب الوالد ».
2. Visible si éligible ou si un profil est actif ; cibles ≥ 44 px ; RTL miroir ; fermeture au clavier et au clic extérieur.
**Vérification** : `npm test` et `npx tsc --noEmit -p tsconfig.app.json`.

### Tâche 12 — Section Famille dans Compte

**Fichiers** : `src/pages/stories/ProfilePage.tsx`, `src/test/family-profiles.test.tsx`.
**Étapes**
1. Carte par profil avec progression, badges, certificats (données déjà fournies par `/me/profile-summary`).
2. Création (prénom, avatar prédéfini, tranche d'âge, langue), renommage, suppression avec confirmation explicite, « الدخول باسم هذا الملف ».
3. Plafond affiché ; message d'invitation à la formule famille si non éligible.
**Vérification** : `npm test` et `npx tsc --noEmit -p tsconfig.app.json`.

### Tâche 13 — Vue enfant

**Fichiers** : `src/pages/stories/ProfilePage.tsx`, `src/pages/stories/StoryPlatform.tsx`, `src/test/family-profiles.test.tsx`.
**Étapes**
1. Onglets limités à `overview`, `badges`, `certificates` ; lien de sortie visible.
2. En-tête réduit ; boutique, panier, dons masqués ; aucune invitation à s'abonner depuis ce profil.
3. Message doux « هذه القصة ليست لملفك » quand le serveur renvoie 404 hors borne.
**Vérification** : `npm test` et `npx tsc --noEmit -p tsconfig.app.json`.

### Tâche 14 — Traductions

**Fichiers** : `src/lib/localization.ts`, `src/test/family-profiles.test.tsx`.
**Étapes**
1. Toutes les clés AR de la section 13 du design, avec EN et FR.
2. Test : aucune clé utilisée dans les composants famille n'est absente des deux dictionnaires.
**Vérification** : `npm test`.

---

## Phase 3 — recette

### Tâche 15 — Données et parcours QA

**Fichiers** : `scripts/qa/seed-qa.cjs` (formule famille + profils), `scripts/qa/specs/07-family.spec.ts` (nouveau), `scripts/qa/playwright.config.ts` (projet).
**Étapes**
1. Seed idempotent : plan `qa-famille` (`isFamily: true`), parent abonné, un profil `kids`, un profil `teens` ; réinitialisable.
2. Spec Playwright : créer un profil, entrer, compléter une partie, voir la progression et le badge côté parent, tenter (par API) une route d'achat (403), supprimer le profil.
**Vérification** : `npx playwright test --config scripts/qa/playwright.config.ts` avec API et Vite lancés.

### Tâche 16 — Checklist manuelle

**Fichiers** : `docs/family-profiles-manual-checklist.md` (nouveau).
**Étapes** : création, lecture, badge, certificat, suppression, résiliation et recommencement, deux foyers, mobile 390 px, AR/EN/FR, RTL, thèmes papier/sépia/nuit, clavier.
**Vérification** : la checklist est exécutée sur une base de test ; ses résultats réels sont notés, pas supposés.

### Tâche 17 — Vérifications finales

**Étapes** : `npm test --prefix backend`, `npm test`, `npx tsc --noEmit -p tsconfig.app.json`, `npm run lint`, `npm run build`, `npm run build:admin` ; `PROGRESS.md` mis à jour avec ce qui passe et ce qui reste manuel.
**Vérification** : chaque commande avec son code de sortie, sans pipe qui masque l'échec.

---

## Ordre et dépendances

`0 → 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9 → 10 → 11 → 12 → 13 → 14 → 15 → 16 → 17`

- 1 bloque 2, 3, 4.
- 2 bloque 4, 5, 7.
- 3 bloque 4, 6.
- 6 doit passer avant 13 (sinon la vue enfant ment sur ce qui est autorisé).
- 15–17 ne commencent qu'après 9 et 14.

## Ce que tu dois valider avant la tâche 1

Les six points de `docs/superpowers/specs/2026-12-05-family-profiles-design.md` §17. Les valeurs proposées s'appliquent par défaut ; sans réponse, la tâche 1 peut commencer, mais les tâches 6 et 13 en dépendent directement.
