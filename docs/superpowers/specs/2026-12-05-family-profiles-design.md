# Espace famille : profils enfants sous l'abonnement familial — design

**Date** : 5 décembre 2026 · **Statut** : proposition à approuver · **Portée** : conception seulement. Aucun code produit n'est écrit avant ton approbation de ce document ; le plan d'implémentation l'accompagne (`docs/superpowers/plans/2026-12-05-family-profiles-plan.md`).

---

## 1. Intention

Un parent abonné à une formule famille crée un ou deux profils enfants. Chaque enfant lit avec sa propre progression, ses propres séries, ses propres badges et ses propres certificats, sans jamais avoir d'adresse e-mail, de mot de passe ni de moyen de paiement. Le parent garde la main : il voit les profils, entre et sort de chacun, les renomme et les supprime.

La raison : c'est la promesse écrite du projet (« une bibliothèque de livres pour toute la famille »), et c'est le seul moyen de rendre la formule famille honnête. Aujourd'hui `Plan.isFamily` existe, se propage jusqu'aux écrans Tarifs et Compte (« باقة عائلية / باقة فردية ») et n'accorde rien de plus qu'une formule individuelle. Un foyer paie pour un lecteur.

## 2. Pour qui

- **Le parent** : titulaire du compte, de l'abonnement, des achats, de la facturation et de la suppression des profils.
- **L'enfant** : lit, progresse, gagne des badges, obtient des certificats. Il ne voit ni boutique, ni panier, ni dons, ni abonnement, ni commandes, ni paramètres du compte.
- **L'éditeur et l'administrateur** : ne voient pas les profils enfants comme des comptes lecteurs dans la gestion des utilisateurs, et n'ont aucune raison de les contacter par e-mail.

## 3. Objectifs, non-objectifs, anti-objectifs

**Objectifs**

1. Créer, renommer, supprimer des profils enfants, avec un plafond lié à la formule famille.
2. Basculer d'un profil à l'autre sans mot de passe, en conservant la session du parent.
3. Donner à chaque profil sa progression, ses badges et ses certificats, sans dupliquer le moteur existant.
4. Faire payer l'accès premium d'un profil par l'abonnement famille du parent, et par lui seul.
5. Empêcher un profil enfant de dépenser, de s'inscrire, de se connecter seul ou de recevoir un e-mail.
6. Border le catalogue visible d'un profil selon sa tranche d'âge (`kids`, `teens`).

**Non-objectifs (v1)**

- Pas de compte enfant autonome, pas de future « conversion » d'un profil en compte réel.
- Pas de gestion de classe, d'école ou d'établissement (c'est la proposition « institutions », distincte).
- Pas de contrôle parental sur les achats de livres : un profil n'accède à aucun livre acheté.
- Pas de surveillance du contenu lu par l'enfant au-delà de ce que la page Compte montre déjà (progression, badges, certificats).
- Pas de profils partagés entre deux foyers.

**Anti-objectifs** — ces résultats rendraient la fonctionnalité ratée même si elle marche techniquement :

- un parent qui doit créer une adresse e-mail pour son enfant ;
- un enfant qui peut acheter, s'abonner ou écrire au nom du foyer ;
- un profil enfant visible dans la liste des utilisateurs ou dans un classement public ;
- une donnée d'enfant conservée après la suppression du profil ;
- un accès premium accordé à un enfant alors que l'abonnement famille est éteint.

## 4. Contraintes existantes (vérifiées dans le code)

| Élément | État | Conséquence |
|---|---|---|
| `User` (`backend/models/User.js`) | `email` `allowNull: false` + `unique`, `passwordHash` `allowNull: false`, `role` ENUM, `status`, `tokenVersion` | Un profil enfant doit relâcher `email` et `passwordHash` ; `role` reste `READER`. |
| `backend/utils/sessionToken.js` | JWT `{id, role, status, isAdmin, aud, tokenVersion, jti}`, 3 j (client) / 3 h (admin) | Une session de profil doit porter le parent comme sujet et le profil comme cible. |
| `backend/middleware/authorization.js` | `authenticate` recharge l'utilisateur et compare `role`, `status`, `tokenVersion` ; refuse `!emailVerifiedAt` | La vérification d'un jeton de profil doit s'appuyer sur le parent, pas sur l'enfant. |
| `backend/utils/contentAccess.js` | `canAccessPart({userId, role, story, part})` interroge `Subscription` et `Entitlement` par `userId` | Un profil doit emprunter l'abonnement du parent, sinon il ne lit rien. |
| `ReadingProgress`, `QuizAttempt`, `BadgeAward`, `Certificate`, `Notification` | tous indexés par `userId` | Si le profil est une ligne `users`, **aucun** de ces modèles ne change. |
| `backend/utils/badges/engine.js` | `collectStats(userId)`, `profileSummary(userId)`, `evaluateUserBadges(userId)` | Le moteur fonctionne tel quel pour un profil, sans paramètre supplémentaire. |
| `Story.ageGroup` (`kids`, `teens`, `adults`, `all`) | présent dans le modèle, la validation, le seed, les attributs de `GET /stories`, jamais utilisé pour filtrer | La borne d'âge des profils donne enfin un usage à ce champ. |
| `GET /auth/me` | renvoie `publicUser` + abonnements actifs | Doit aussi renvoyer le profil actif, la liste des profils et l'éligibilité famille. |
| `POST /auth/login` | exige `role === 'READER'`, `ACTIVE`, e-mail vérifié et mot de passe | Un profil n'a pas de mot de passe : la connexion doit explicitement le refuser. |
| `GET /admin/users` | réservé `SUPER_ADMIN` | Les profils doivent en être exclus, sinon les admins voient des « lecteurs » sans e-mail. |
| `backend/tests/openapi.test.js` | fige 122 opérations documentées et exige que chacune existe | Documenter 6 opérations de plus impose de passer à 128. |
| Tests backend | `node:test` ; certains tests HTTP ont besoin de MySQL (`backend/tests/support/prepare-test-database.js`) | Les tests de domaine restent purs ; les tests de routes suivent le harnais existant. |

## 5. Approches envisagées

**A — Le profil est une ligne `users` gérée par un parent (retenue).**
`profileKind='child'`, `guardianUserId`, `email` et `passwordHash` nuls. Toute la plateforme continue de raisonner par `userId` : progression, séries, badges, certificats, notifications. Une session de profil porte le parent comme sujet et le profil comme identité d'action ; `authenticate` résout `req.user` vers l'enfant et `req.account` vers le parent.
*Ce qu'elle coûte* : une migration sur `users`, une résolution de jeton plus fine, une liste de routes interdites aux profils, la vigilance sur tout code qui suppose `user.email` non nul. *Ce qu'elle épargne* : aucune modification de `reading_progress`, `quiz_attempts`, `badge_awards`, `certificates`, du moteur de badges ni de l'admin du contenu. C'est la seule approche où la progression et les badges « marchent déjà ».

**B — Table `reader_profiles` séparée, `profileId` ajouté à chaque table par lecteur.**
Séparation de domaine plus nette, mais il faut ajouter `profileId` et une clé étrangère à `reading_progress`, `quiz_attempts`, `badge_awards`, `certificates`, `notifications`, `story_reviews`, `entitlements`, puis reprendre chaque requête, chaque agrégat du moteur de badges, chaque écran d'administration et chaque export. Coût très supérieur, risque de régression élevé pour le même résultat visible. Rejetée pour v1.

**C — Profil unique par foyer, sans liste : le parent choisit « enfant » ou « adulte » et la progression est indexée par un champ `profileKey` dans les tables existantes.**
Moins de lignes, mais deux enfants ne peuvent pas coexister, et `profileKey` demande exactement les mêmes changements de schéma que B. Rejetée : elle coûte B et ne rend pas le service demandé.

**Pourquoi A** : le produit est déjà entièrement construit autour de `userId`. La seule chose qui manque, c'est qu'un `userId` puisse être un enfant sans être un compte. A ajoute cette notion sans toucher au moteur de lecture.

## 6. Décisions

| # | Décision | Raison |
|---|---|---|
| D1 | Le profil enfant est une ligne `users` (`profileKind='child'`, `guardianUserId`). | Réutilise progression, badges, certificats, notifications sans changement de schéma. |
| D2 | `email` et `passwordHash` deviennent nullables en base et dans le modèle ; un enfant a `email = NULL`, `passwordHash = NULL`. | MySQL autorise plusieurs `NULL` sur un index unique ; aucune adresse inventée pour un enfant. |
| D3 | `role` reste `READER`, `status` reste `ACTIVE` : le rôle ne distingue pas un enfant, `profileKind` le fait. | Ajouter une valeur d'ENUM `role` casserait les `allowRoles('READER')` de dizaines de routes. |
| D4 | La session d'un profil est un JWT distinct : sujet = parent, `profileId` = enfant, émis par un changement de profil authentifié. | Aucun mot de passe enfant, aucune bascule côté client seule, et `tokenVersion` du parent continue d'invalider toutes les sessions. |
| D5 | `authenticate` résout `req.user` vers l'enfant et `req.account` vers le parent ; `req.isChildProfile` indique le mode. | Toutes les routes existantes continuent de lire `req.user.id` pour la progression et les badges. |
| D6 | L'accès premium d'un profil vient de l'abonnement du **parent uniquement** ; les `Entitlement` de livres ne sont pas prêtés. | Un enfant ne peut pas acheter ; prêter un livre acheté par le parent ouvrirait un accès non voulu. |
| D7 | Une liste explicite de routes est interdite à une session de profil (argent, compte, e-mail, événements) via un middleware `requireAccountSession`. | `allowRoles('READER')` laisserait un enfant payer, s'abonner ou changer les préférences du foyer. |
| D8 | Le plafond de profils est `FAMILY_PROFILE_LIMIT` (défaut 3), et l'éligibilité exige un abonnement actif sur une formule `isFamily`. | Aucun écran d'administration n'édite les formules ; une colonne de plus serait inéditable. |
| D9 | Un enfant ne voit que `ageGroup` `all` + sa tranche et la précédente (`kids` ; `kids` + `teens`), jamais `adults`. Filtre appliqué côté serveur, pas seulement masqué. | `Story.ageGroup` existe et n'est pas utilisé ; une borne côté client seule laisserait l'API servir du contenu adulte. |
| D10 | Un profil n'a ni boutique, ni panier, ni dons, ni commandes, ni retours, ni abonnement, ni réglages du compte, ni bibliothèque d'achats ; il peut consulter la boutique publique en lecture seule. | Le périmètre v1 est la lecture ; les achats restent ceux du parent. |
| D11 | Aucun e-mail n'est envoyé à un profil : les envois qui ciblent un profil sont ignorés (le parent voit la réussite dans Compte). | Un enfant n'a pas d'adresse ; envoyer au parent pour chaque badge serait du bruit. |
| D12 | Les profils sont exclus de `GET /admin/users` et de la participation aux événements/classements en v1. | Un nom d'enfant n'a pas à apparaître dans un classement public ni dans une liste d'administration. |
| D13 | Supprimer un profil supprime sa progression, ses badges, ses certificats et ses notifications par cascade. | La suppression doit être réelle, pas un masquage. |
| D14 | Si l'abonnement famille s'éteint, les profils deviennent dormants (données conservées, session refusée `403 FAMILY_PLAN_REQUIRED`) et le parent peut toujours les supprimer. | Ne pas détruire les données d'un enfant à la fin d'un abonnement, sans les laisser lire indéfiniment. |
| D15 | L'avatar d'un profil est choisi dans un jeu prédéfini ; aucun envoi d'image par un enfant. | Évite l'hébergement d'images d'enfants et une file d'upload à modérer. |
| D16 | Le parent peut toujours entrer dans un profil et en sortir sans ressaisir son mot de passe, tant que sa session est valide. | C'est l'usage réel d'un foyer sur une tablette partagée. |

## 7. Modèle de données

Migration `059-family-profiles.js` (idempotente, style de `058-paypal-store-refunded-amount.js` : `tableExists`/`columnExists`), sur `users` :

| Colonne | Type | Règle |
|---|---|---|
| `profileKind` | ENUM `account`, `child` | `NOT NULL`, défaut `account` — aucune reprise de données nécessaire. |
| `guardianUserId` | INT | `NULL`, `REFERENCES users(id) ON DELETE CASCADE`, index `guardianUserId`. |
| `ageGroup` | ENUM `kids`, `teens` | `NULL` pour un compte ; obligatoire en validation pour un enfant. |
| `email` | STRING(255) | passe à `NULL` autorisé (index unique conservé). |
| `passwordHash` | STRING(255) | passe à `NULL` autorisé. |

Modèle `User` : mêmes champs, plus les associations `User.hasMany(User, { as: 'profiles', foreignKey: 'guardianUserId' })` et `User.belongsTo(User, { as: 'guardian', foreignKey: 'guardianUserId' })`.

Aucune autre table ne change : `reading_progress` (unique `userId, storyId`), `quiz_attempts`, `badge_awards`, `certificates`, `notifications` fonctionnent par `userId`.

`down` : supprime explicitement les lignes `profileKind='child'` avant de restaurer `NOT NULL` — documenté comme destructif, comme les migrations précédentes de ce type.

## 8. Session

```
parent connecté (JWT client, 3 j)
        │  POST /me/profiles/:id/session
        ▼
jeton de profil : { id: parent.id, profileId: enfant.id, role: 'READER',
                    status: 'ACTIVE', aud: 'client',
                    tokenVersion: parent.tokenVersion, jti } — 12 h
        │  chaque requête
        ▼
authenticate : parent ACTIVE + VÉRIFIÉ + tokenVersion à jour + plan famille actif
               enfant existant, profileKind='child', guardianUserId=parent.id, ACTIVE
               req.user = enfant · req.account = parent · req.isChildProfile = true
```

- `POST /me/profiles/:id/session` et `POST /me/profiles/exit` exigent une session de **compte** (`requireAccountSession`) ; `exit` rend un jeton de compte neuf.
- Un jeton de profil ne peut jamais porter `aud: 'admin'`, ni ouvrir `/auth/*` (sauf `/auth/me`), ni `/cart`, `/payments`, `/donations`, `/me/orders`, `/me/returns`, `/me/library`, `/me/mystery-boxes`, `/account/email-preferences`, `POST /story-requests`, `POST /events/:id/join`.
- Erreurs : `403 PROFILE_SESSION_NOT_ALLOWED` (route de compte), `403 FAMILY_PLAN_REQUIRED` (abonnement éteint), `401` (parent suspendu, `tokenVersion` changé, profil supprimé).
- Le client garde deux jetons : `storiesAccountToken` (parent) et `storiesToken` (session active) ; `exit` restaure le jeton de compte sans nouvelle saisie, sauf s'il a expiré.

## 9. Accès au contenu

`canAccessPart` reçoit aujourd'hui `userId`. Les appels de `partAccess` dans `backend/routes/storyPlatform.js` passeront l'identifiant du **parent** pour un profil (`req.account.id`) et enregistreront la progression sur l'enfant (`req.user.id`). `Entitlement` reste cherché sur le parent mais n'est pas prêté : seule la `Subscription` compte (D6). Un profil sans abonnement famille actif ne lit que les parties gratuites, comme un visiteur connecté.

## 10. Bornes d'âge

`kids` : `story.ageGroup` ∈ {`all`, `kids`}. `teens` : ∈ {`all`, `kids`, `teens`}. Jamais `adults`.
Application : `GET /stories`, `GET /collections/:slug`, `GET /stories/:slug` (404 hors borne, pas 403, pour ne pas révéler l'existence), `GET /stories/:slug/parts/:n`, quiz associé, et le héros « histoire de la semaine » de la page d'accueil. Le filtre est un **confort de foyer**, pas une barrière de sécurité face à un adulte : il empêche un enfant de tomber sur du contenu adulte par un lien, et rien de plus.

## 11. API (`/api/v1`, session de compte sauf mention)

| Méthode | Chemin | Rôle |
|---|---|---|
| `GET` | `/me/profiles` | Liste des profils du parent + éligibilité (`eligible`, `maxProfiles`, `used`) + profil actif. |
| `POST` | `/me/profiles` | Crée un profil `{firstName, avatarKey, ageGroup, language}` ; refus si non éligible (`403 FAMILY_PLAN_REQUIRED`) ou plafond atteint (`409 PROFILE_LIMIT_REACHED`). |
| `PATCH` | `/me/profiles/:id` | Renomme, change avatar, tranche d'âge, langue ; 404 si le profil n'appartient pas au parent. |
| `DELETE` | `/me/profiles/:id` | Supprime le profil et ses données (cascade) ; 404 hors foyer. |
| `POST` | `/me/profiles/:id/session` | Ouvre une session de profil (12 h). |
| `POST` | `/me/profiles/exit` | Rouvre une session de compte (session de profil requise). |

`GET /auth/me` s'enrichit de `profileKind`, `activeProfile`, `profiles`, `family { eligible, maxProfiles, used }`. `GET /admin/users` exclut `profileKind='child'` ; `PATCH /admin/users/:id/role` refuse une ligne enfant (`409 MANAGED_PROFILE`). Documentation : `backend/openapi.js` passe de 122 à 128 opérations, `docs/api-securite.md` reçoit les six lignes, `PROGRESS.md` une section « Espace famille ».

## 12. Interface

- **Sélecteur « من يقرأ؟ »** dans l'en-tête (`src/components/family/ProfileSwitcher.tsx`) : parent + profils, « إدارة الملفات » ; visible seulement pour un compte éligible ou un profil actif.
- **Compte → Famille** (`src/pages/stories/ProfilePage.tsx`) : carte par profil (avatar, prénom, tranche d'âge, progression, badges, certificats), création, renommage, suppression confirmée, « الدخول باسم هذا الملف ».
- **Vue enfant** : en-tête réduit (avatar, prénom, sortie), onglets Compte limités à `overview`, `badges`, `certificates` ; boutique, panier, dons, abonnement, commandes, retours, réglages masqués ; liste d'histoires filtrée ; message doux quand une histoire est hors borne.
- **Contexte** : `StoryAuthContext` gagne `profiles`, `activeProfile`, `switchProfile`, `exitProfile`, `createProfile`, `updateProfile`, `deleteProfile`, `isChildProfile` ; `PlatformUser` gagne `profileKind`, `activeProfile`, `profiles`, `family`.
- Aucune nouvelle page publique ; le design system (`docs/design-system.md`) s'applique : cibles ≥ 44 px, anneau de focus, RTL miroir, thèmes papier/sépia/nuit.

## 13. Traductions

Nouvelles clés dans `src/lib/localization.ts`, arabe comme référence, plus EN/FR : « من يقرأ؟ », « الملفات », « إضافة ملف طفل », « اسم الطفل », « الفئة العمرية », « أطفال », « يافعون », « الدخول باسم هذا الملف », « الخروج إلى حساب الوالد », « حذف الملف », « سيُحذف تقدّم هذا الملف وشاراته وشهاداته », « هذه القصة ليست لملفك », « باقة عائلية », « ملف الطفل », « ملفات الأطفال », « لا يمكن لهذا الملف إتمام عملية شراء ». Chaque clé est ajoutée aux deux dictionnaires ; le contrôle de couverture proposé ailleurs dans la feuille de route peut attendre.

## 14. Données personnelles et consentement

- Données d'un profil : prénom, initiale/nom facultatif, avatar prédéfini, tranche d'âge, langue, progression, badges, certificats, notifications internes. Pas d'e-mail, pas de mot de passe, pas d'adresse, pas d'achat, pas de téléphone, pas d'avatar envoyé.
- Le parent crée le profil après une mention explicite : « Ce profil est destiné à un enfant ; il ne peut pas acheter, recevoir d'e-mail ni se connecter seul. »
- Le parent peut supprimer un profil à tout moment (D13), et la suppression est réelle.
- Aucun profil n'est contacté par e-mail (D11), aucun nom d'enfant n'est publié (D12).
- Ce document ne remplace pas un avis juridique : la conservation après résiliation (D14) et l'absence d'e-mail sont des choix produit à faire valider si le service est commercialisé dans l'UE.

## 15. Tests

| Niveau | Ce qui est couvert |
|---|---|
| Domaine (pur) | éligibilité famille, plafond, bornes d'âge (`storyVisibleForAge`), résolution d'accès au parent, refus des routes de compte. |
| Routes (`node:test` + harnais MySQL existant) | création/renommage/suppression, isolation entre deux foyers (404), session de profil (sujet parent, `profileKind`), refus de connexion d'un profil, cascade de suppression, `/admin/users` sans enfants. |
| Frontend (`vitest`) | sélecteur, bascule et restauration des jetons, onglets masqués en vue enfant, message hors borne. |
| Recette manuelle | `docs/family-profiles-manual-checklist.md` : création, lecture, badge, certificat, suppression, résiliation, deux foyers, mobile 390 px, AR/EN/FR, RTL. |
| Contrat | `backend/tests/openapi.test.js` à 128, `npm test --prefix backend`, `npm test`, `npx tsc --noEmit -p tsconfig.app.json`, `npm run lint`, `npm run build`. |

## 16. Migration et déploiement

1. Sauvegarde MySQL (procédure `docs/sauvegarde-restauration.md`).
2. `npm run migrate --prefix backend` avant tout déploiement d'API (les migrations tournent aussi au démarrage).
3. Aucune donnée à reprendre : `profileKind` par défaut `account`, `guardianUserId` nul.
4. Plan famille de démonstration : `isFamily: true` dans le seed/QA existant, plus un profil QA ; aucun changement de seed de production.
5. Retour arrière : `down` supprime les profils enfants (destructif, documenté).

## 17. À confirmer par toi (décisions que je ne peux pas prendre seul)

1. **Plafond** : 3 profils (ma proposition) ou 2, ou lié à la formule ?
2. **Accès premium d'un enfant** : par l'abonnement famille du parent (ma proposition), ou lecture gratuite uniquement ?
3. **Noms d'enfants** : exclus des événements et classements en v1 (ma proposition), ou affichés (prénom seul, initiale) ?
4. **Certificats** : au nom de l'enfant (ma proposition, c'est ce qui donne de la valeur au certificat) ou au nom du foyer ?
5. **Fin d'abonnement** : profils dormants avec données conservées (ma proposition) ou suppression après un délai ?
6. **Suppression** : immédiate et définitive (ma proposition) ou corbeille de 30 jours ?

## 18. Ce qui reste au builder

- Le jeu d'avatars prédéfini (8 visuels géométriques, sans visage) et leur nommage.
- La copie exacte des écrans famille (titres, aides, confirmations) au-delà des clés listées.
- Le placement du sélecteur dans l'en-tête mobile et son comportement RTL.
- La forme exacte du bloc « famille » dans `/auth/me` une fois les besoins de l'écran Compte arrêtés.
- Le découpage des tests HTTP selon le harnais MySQL disponible localement (certains peuvent rester des tests de domaine si la base de test n'est pas provisionnée).
