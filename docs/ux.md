# Audit d'expérience utilisateur — plateforme « حكايات إسلامية »

**Date** : 7 décembre 2026 · **Périmètre** : site public + portail d'administration (React/Vite) · **Code applicatif modifié** : aucun.
Ce document est le livrable de la phase d'audit. **Les lots ci-dessous ne sont pas appliqués** : ils attendent votre validation (§ 10).

---

## 1. Méthode et mesures

- Lecture statique des deux routeurs (`src/App.tsx`, `src/AdminApp.tsx`), du menu et des gardes de rôle (`src/pages/stories/AdminLayout.tsx`), des pages publiques et du compte lecteur (`ProfilePage.tsx`), et du fichier de libellés (`src/lib/localization.ts`).
- Mesure automatique des chaînes arabes présentes dans `src/pages/stories/*.tsx` mais **absentes du dictionnaire** (donc affichées en arabe sur `/fr` et `/en`, car `translateTree` retombe sur la clé) :

| Zone | Chaînes arabes | Sans entrée EN/FR (approx.) |
|---|---:|---:|
| Pages publiques (accueil, histoires, livres, panier, dons, événements, connexion, compte, checkout, boîte mystère) | ~380 | **≈ 388** |
| Back-office (contenu, boîte mystère, retours, badges, opérations, comptes…) | ~1 100 | **≈ 980** |
| **Total** | — | **≈ 1 369** |

  La mesure est littérale (elle inclut quelques faux positifs de mise en forme) ; l'ordre de grandeur est fiable : `localization.ts` contient 1 911 clés, mais les écrans récents (campagne de dons, politique de retour, éditeur de boîte mystère, profil) n'ont pas été alimentés.
- Contrôle de cohérence des routes : toutes les adresses déclarées, les alias et les redirections existantes (`/workspace` → `/account`).
- **Vérification en interface** le 7 décembre 2026, en lecture seule, sur l'application locale : site public `http://127.0.0.1:8080`, admin `http://127.0.0.1:8083` (8081 et 8082 étaient occupés par d'autres applications locales), API `http://127.0.0.1:5000`, MySQL actif. Aucun build ni test automatisé lancé, aucune écriture en base.
  La connexion admin étant protégée par mot de passe + code e-mail, le **menu et les titres de pages admin** ont été rendus avec une session simulée : seule la réponse `/auth/me` (et les listes de données) a été neutralisée ; le menu, les routes et les titres observés sont ceux de l'application réelle.

### 1.1 Résultat de la vérification en interface

| Constat | Vérification | Résultat |
|---|---|---|
| `/fr/pricing` et `/fr/membership` sont le même écran (D1) | Les deux URL chargées en `/fr` | **Confirmé** : titre et sous-titre strictement identiques (« Choisissez l'offre de lecture qui vous convient ») |
| Événements sans phrase sous le titre | `/fr/events` | **Confirmé** : `h1` = « Concours et événements », aucun paragraphe d'explication |
| Arabe visible en `/fr` | `/fr/cart`, `/fr/donations`, `/fr/policy/returns` | **Confirmé** : titres et phrases en arabe sur les trois pages |
| Panier : simple accroche, pas de phrase | `/fr/cart` | **Infirmé** : une phrase existe (« سجّل الدخول لعرض سلتك… »), mais elle n'est pas traduite |
| Compte sans titre ni sous-titre | `/fr/account` | **Confirmé** : le `h1` est le nom de l'utilisateur (« Qa Lecteur »), aucune phrase d'explication ; seule la ligne « عضو منذ janvier 2025 » suit le titre |
| Onglets du compte en français | `/fr/account` | **Confirmé** : 8 onglets, dont 5 libellés encore en arabe (الشارات، الشهادات، إرجاعاتي، الاشتراك، الإعدادات) |
| Deux entrées de menu pour le même écran commandes (D5) | Admin `/fr/admin`, `/fr/admin/orders`, `/fr/admin/money/payments` | **Confirmé** : le menu contient « Commandes » (`/fr/admin/orders`) et « Paiements Stripe » (`/fr/admin/money/payments`) ; les deux URL affichent le même titre « Commandes de livres imprimés » et le même sous-titre |
| Trois libellés pour la page abonnements (D7) | Menu, fil d'Ariane et titre de `/fr/admin/subscriptions` | **Confirmé** : « Offres et abonnés » (menu), « Abonnés et abonnements » (fil d'Ariane), « Abonnements et offres » (titre) |
| Entrée « Paramètres système » factice (D13) | `/fr/admin/system` | **Confirmé** : titre « Paramètres système » et texte « Cette page n'est pas encore active… » |
| Libellés arabes visibles dans l'admin en français | Menu `/fr/admin` | **Confirmé** : « المرتجعات والاستردادات » et « سجل الأمان » restent en arabe |
| Menu du REVIEWER limité à deux entrées | `/fr/admin` avec rôle REVIEWER | **Confirmé** : « Vue d'ensemble » et « File de révision » uniquement |

> Ce document ne remplace pas `docs/audit.md` (dette technique, sécurité, dépendances) ni `docs/i18n-audit.md` (traductions). Il traite uniquement l'expérience utilisateur : navigation, doublons, vocabulaire, formulaires, états, aide.

---

## 2. Rôles réels de la plateforme

| Rôle | Accès | Ce qu'il « parcourt » (contenu des autres) | Ce qu'il « gère » (ce qui lui appartient) |
|---|---|---|---|
| **Visiteur** | Site public | Histoires, livres, événements, dons, politiques | Rien (panier local, puis compte à la connexion) |
| **Lecteur** (`READER`) | Site public + `/account` | Histoires, livres, événements, dons | Progression, bibliothèque e-books, commandes, retours, abonnement, dons récurrents, badges, profil |
| **REVIEWER** | Admin | File de relecture | Ses décisions de relecture (rien d'autre) |
| **EDITOR** | Admin | Contenus éditoriaux, catalogue livres | Brouillons, parties, quiz, vidéos, médias |
| **ADMIN** | Admin | Contenus, commandes, retours, communauté, argent | Commandes, retours, campagnes, codes, utilisateurs (partiel) |
| **SUPER_ADMIN** | Admin | Tout sauf la file de relecture | Utilisateurs, réglages système, son mot de passe |

Règle d'organisation appliquée à ce projet :

- **Lecteur** : une page de parcours par type d'objet (`/stories`, `/books`, `/events`, `/donations`) et **une seule page de gestion, `/account`**. Aucun contenu personnel ne doit apparaître dans les pages de parcours (le seul écart est le bouton « Télécharger » de la fiche livre, § 4 D12).
- **Back-office** : le « parcours » est une **file de travail** (relecture, demandes, retours, commandes) ; la « gestion » est le **catalogue** (histoires, livres, boîtes). Conséquence directe : une même page ne doit pas être accessible par deux entrées de menu (§ 4 D5).

---

## 3. Tableau « page × onglet × rôle »

### 3.1 Site public

Légende « Sous-titre » : phrase d'explication courte sous le titre (§ 7.2).

| Page | Route canonique | Onglets / sections | Rôles | Sous-titre | Page jumelle / doublon |
|---|---|---|---|---|---|
| Accueil | `/:locale` | héros, « 3 étapes », sélection | Tous | oui (marketing) | — |
| Bibliothèque | `/:locale/stories` | recherche, filtre accès, filtres collections | Tous | oui | `/collections/:slug` (sous-vue) |
| Collection | `/:locale/collections/:slug` | liste | Tous | oui (description éditoriale) | Bibliothèque |
| Fiche histoire | `/:locale/stories/:slug` | résumé, parcours des parties, sources, quiz | Tous | oui | alias `/histoires/:slug` |
| Lecteur | `/:locale/stories/:slug/read/:n` | barre de progression, réglages lecture, quiz | Lecteur | — (mode lecture) | alias `/histoires/.../read/...` |
| Boutique | `/:locale/books` | grille | Tous | oui | alias `/livres` |
| Fiche livre | `/:locale/books/:slug` | format, langue PDF, pays de livraison, achat, **téléchargement** | Tous / Lecteur | oui | alias `/livres/:slug`, doublon avec `/account` (D12) |
| Panier | `/:locale/cart` | lignes, adresse, récapitulatif | Lecteur | oui, mais **en arabe** sur `/fr` | — |
| Dons | `/:locale/donations` | campagnes, montant, récurrent | Tous (paiement : Lecteur) | oui, mais **en arabe** sur `/fr` | alias `/donate` |
| Campagne | `/:locale/donation-campaigns/:slug` | objectif, paliers, lieux, actus, formulaire | Tous | oui (résumé) | Dons |
| Événements | `/:locale/events` | cartes, participation, classement | Tous (participer : Lecteur) | **non** (confirmé en interface) | — |
| Connexion | `/:locale/login` | formulaire, mot de passe oublié | Visiteur | oui | — |
| Inscription | `/:locale/register` | formulaire + code e-mail | Visiteur | oui | — |
| Compte | `/:locale/account` | **8 onglets** (voir 3.2) | Lecteur | **non** (nom + « membre depuis ») — confirmé en interface | `/pricing` (D9) |
| Suivi de retour | `/:locale/account/returns/:id` | détail | Lecteur | oui | onglet « Retours » |
| Boîte mystère (entrée) | `/:locale/mystery-box` | liste des drops | Tous | oui | — |
| Boîte mystère (fiche) | `/:locale/mystery-box/:slug` | contenu, pays, compte à rebours, achat | Tous | oui | — |
| Succès boîte | `/:locale/mystery-box/success` | confirmation | Lecteur | oui | — |
| Abonnements | `/:locale/pricing` | comparaison des offres, code promo, paiement | Tous / Lecteur | oui | **doublon `/membership`** (D1) |
| Mon abonnement (alias) | `/:locale/membership` | rend le **même composant** | Tous | oui | D1 |
| Demande d'histoire | `/:locale/story-request` | formulaire | Tous | oui | alias `/story-requests`, libellé D3/D17 |
| Résultat paiement | `/:locale/checkout/result` | polling, succès/échec | Lecteur | oui | `orders/:id/thank-you` |
| Remerciement commande | `/:locale/orders/:id/thank-you` | téléchargements | Lecteur | oui | résultat paiement (deux écrans proches) |
| Politique | `/:locale/policy` + `/sources` + `/depiction` + `/returns` | 4 sous-pages | Tous | oui | — |
| Design system | `/:locale/design` | vitrine interne | Tous | — | lien en pied de page (D14) |
| 404 | `*` | — | Tous | oui | — |

### 3.2 Onglets du compte lecteur (état actuel)

| # | Onglet | Contenu | Problème |
|---|---|---|---|
| 1 | `overview` « نظرة عامة » | reprise de lecture, chiffres, plan, activité récente | doublons avec 5, 6, 7 (même plan, même activité) |
| 2 | `badges` « الشارات » | badges + filtres | — |
| 3 | `certificates` « الشهادات » | certificats PDF | fonction proche des badges, pourrait être une section |
| 4 | `library` « المكتبة » | e-books achetés + **téléchargement** | téléchargement aussi sur la fiche livre (D12) |
| 5 | `orders` « الطلبات » | commandes, suivi, **actions de retour** | « طلب » = aussi « demande d'histoire » (D17) ; retour aussi dans l'onglet 6 (D11) |
| 6 | `returns` « إرجاعاتي » | liste des retours | chevauche 5 |
| 7 | `subscription` « الاشتراك » | plan, code cadeau, **grille d'offres + paiement**, **dons mensuels** | duplique `/pricing` (D9) ; les dons n'ont pas de home (D10) |
| 8 | `settings` « الإعدادات » | thème, préférences e-mail, mot de passe | thème déjà dans l'en-tête et le pied de page |

> Vérifié en interface sur `/fr/account` : **8 onglets**, dont 5 libellés restés en arabe (الشارات، الشهادات، إرجاعاتي، الاشتراك، الإعدادات) ; seuls « Vue d'ensemble », « Bibliothèque » et « Commandes » sont traduits.

### 3.3 Portail d'administration

Légende rôles : **S** = SUPER_ADMIN, **A** = ADMIN, **E** = EDITOR, **R** = REVIEWER. « Menu » = libellé réel du menu latéral (`AdminLayout.tsx:28-96`).

| Page | Route `/:locale/admin/…` | Menu | Titre affiché | Rôles | Sous-titre |
|---|---|---|---|---|---|
| Vue d'ensemble | `` | نظرة عامة | نظرة عامة | S A E R | oui |
| Histoires | `content/stories` | القصص | القصص | S A E | oui |
| Éditeur histoire / parties | `content/stories/new`, `:id/edit`, `:id/parts/new` | (via liste) | — | S A E | — |
| Collections | `content/collections` + éditeur | المجموعات | المجموعات | S A E | oui |
| Quiz | `content/quizzes` + éditeur | الاختبارات | الاختبارات | S A E | oui |
| Vidéos | `content/videos` | الفيديوهات | الفيديوهات | S A E | oui |
| Médiathèque | `content/media` | مكتبة الوسائط | مكتبة الوسائط | S A E | oui |
| File de relecture | `content/review-queue` | قائمة المراجعة | قائمة المراجعة | A R | oui |
| Demandes d'histoires | `content/requests` | طلبات القصص | طلبات القصص | S A E | oui |
| Livres | `shop/books` + éditeur | الكتب والكتب الإلكترونية | الكتب والكتب الإلكترونية | S A E | oui |
| Boîtes mystère | `shop/mystery-boxes` + éditeur + `:id/purchases` | صناديق الغموض | صناديق الغموض | S A | oui |
| Retours | `shop/returns`, `shop/returns/:id`, `shop/returns/settings` | المرتجعات والاستردادات | المرتجعات والاستردادات | S A | oui |
| **Commandes** | `orders` | **الطلبات** | **طلبات الكتب الورقية** | S A | oui |
| **Paiements Stripe** | `money/payments` | **مدفوعات Stripe** | **le même écran** | S A | oui |
| Dons / campagnes | `money/donations` | التبرعات والحملات | — | S A | oui |
| Codes promo / cadeaux | `money/promo-codes` | الرموز الترويجية والهدايا | — | S A | oui |
| Abonnements | `subscriptions` | الباقات والمشتركون | الاشتراكات والباقات | S A | oui |
| Événements | `community/events` | المسابقات والفعاليات | — | S A | oui |
| Équipes | `community/teams` | الفرق | — | S A | oui |
| Badges | `community/badges` | الشارات والشهادات | — | S A | oui |
| Modération avis | `community/reviews` | مراجعة التقييمات | — | S A | oui |
| Utilisateurs | `system/users` | المستخدمون والأدوار | — | S | oui |
| Mot de passe | `system/change-password` | *(absent du menu)* | تغيير كلمة المرور | S | oui |
| E-mails | `system/emails` | التذكيرات والقوالب | — | S A | oui |
| Journal sécurité | `system/security` | سجل الأمان | — | S A | oui |
| Politique | `system/policy` | سياسة التصوير والمراجعة | — | S A | oui |
| **Réglages système** | `system` | **إعدادات النظام** | **page « non activée »** | S A | — |
| Connexion admin | `admin/login` | — | — | public | oui |
| Inscription / reset | `admin/register`, `admin/reset-password` | — | — | public | oui |

> Le SUPER_ADMIN est **redirigé vers la vue d'ensemble** depuis la file de relecture (`AdminLayout.tsx:172`). C'est une séparation des devoirs assumée, à conserver, mais elle doit être écrite dans l'aide admin.

---

## 4. Doublons et incohérences

Chaque ligne est vérifiable dans le code cité. « Lot » renvoie au plan § 8.

| ID | Constat | Preuve | Correction proposée | Lot |
|---|---|---|---|---|
| **D1** | `/pricing` et `/membership` rendent le même composant (`MembershipPage` = `<PricingPage />`) — **confirmé en interface** : titres identiques sur les deux URL | `App.tsx:168`, `PricingPages.tsx:52-54` | Garder `/pricing` canonique, `/membership` → `<Navigate replace>` | 1 |
| **D2** | `/donations` et `/donate` sont deux adresses du même écran | `App.tsx:158` | Garder `/donations`, rediriger `/donate` | 1 |
| **D3** | `/story-request` et `/story-requests` idem | `App.tsx:166` | Garder `/story-request`, rediriger `/story-requests` | 1 |
| **D4** | Les alias français `/histoires`, `/livres` (et `/read`) rendent la page sans redirection | `App.tsx:148-161` | Conserver les URL comme redirections vers `/stories`, `/books` | 1 |
| **D5** | **Deux entrées de menu pour un seul écran** : « الطلبات » et « مدفوعات Stripe » ouvrent tous deux `AdminStoreOrdersPage` — **confirmé en interface** : « Commandes » et « Paiements Stripe » mènent à deux URL qui rendent le même titre (« Commandes de livres imprimés ») | `AdminApp.tsx:89-90`, `AdminLayout.tsx:72,88` | Une seule entrée « Commandes et paiements » ; `/admin/money/payments` → redirect vers `/admin/orders` | 1 |
| **D6** | Trois noms pour cet écran : menu « الطلبات » / « Commandes », menu « مدفوعات Stripe » / « Paiements Stripe », titre « طلبات الكتب الورقية » / « Commandes de livres imprimés » (alors qu'il liste aussi les e-books et les droits de téléchargement) — **titre confirmé en interface** | `StoryPlatform.tsx:1526` | Titre « Commandes » ; sous-titre « Commandes payées, e-books, expédition et droits de téléchargement. » | 1 |
| **D7** | Trois libellés pour les abonnements : menu « الباقات والمشتركون », fil d'Ariane « المشتركون والاشتراكات », titre « الاشتراكات والباقات » — **confirmé en français** : « Offres et abonnés », « Abonnés et abonnements », « Abonnements et offres » | `AdminLayout.tsx:87,127`, `StoryPlatform.tsx:1679` | Un seul terme : « الاشتراكات » / « Abonnements » | 1 |
| **D8** | Deux libellés pour les codes : « الرموز الترويجية والهدايا » (menu) et « رموز الخصم والهدايا » (fil d'Ariane) | `AdminLayout.tsx:90,126` | « رموز الخصم والهدايا » partout | 1 |
| **D9** | L'onglet « الاشتراك » du compte reproduit la grille d'offres **et** le paiement de `/pricing` | `ProfilePage.tsx:1355-1400` | Dans le compte : résumé du plan + un seul lien « Comparer les offres » ; l'achat reste sur `/pricing` | 2 |
| **D10** | Les dons mensuels (« تبرعاتي الشهرية ») sont enterrés dans l'onglet Abonnement, sans page ni entrée propre | `ProfilePage.tsx:1410-1435` | Section « Mon soutien » (abonnement + dons + code cadeau) dans le compte | 2 |
| **D11** | Les retours sont gérés à deux endroits : bouton « إرجاع كتاب » dans chaque commande **et** onglet « إرجاعاتي » | `ProfilePage.tsx:1235-1250,1259-1300` | Un onglet « Achats et retours » : la commande porte l'action, l'onglet liste les dossiers | 2 |
| **D12** | Le téléchargement d'un e-book acheté existe sur la fiche livre **et** dans « المكتبة » | `BooksPages.tsx:312`, `ProfilePage.tsx:1085-1105` | Fiche livre : si déjà acheté, lien discret « Dans ma bibliothèque » ; téléchargement uniquement dans le compte | 2 |
| **D13** | Entrée de menu « إعدادات النظام » / « Paramètres système » qui mène à une page factice « هذه الصفحة غير مفعلة بعد » — **confirmé en interface** (« Cette page n'est pas encore active ») | `AdminApp.tsx:99`, `AdminDashboardPages.tsx:684-690` | Supprimer l'entrée et la route (ou livrer les réglages) ; `/admin/system` redirige vers la vue d'ensemble | 1 |
| **D14** | En-tête et pied de page répètent les mêmes destinations avec des libellés différents (« الكتب » vs « المتجر », « ادعمنا » vs « التبرعات », « الاشتراكات » vs « الأسعار والباقات ») | `StoryPlatform.tsx:421-430, 735-780` | Garder les deux emplacements (usage standard) mais **un seul lexique** ; retirer le lien « دليل التصميم » du pied de page public | 1 |
| **D15** | Le pied de page expose la page interne « دليل التصميم » (`/design`) à tous les visiteurs | `StoryPlatform.tsx:801` | Retirer le lien public (la route peut rester interne) | 1 |
| **D16** | Deux fichiers de libellés : `localization.ts` **et** `journeyCopy.ts` ; et un troisième mini-dictionnaire local dans l'éditeur de boîtes (`refresh` en ar/en/fr) | `src/lib/journeyCopy.ts`, `AdminMysteryBoxPages.tsx:47,341,635` | Un seul fichier de libellés ; `journeyCopy` fusionné, dictionnaire local supprimé | 5 |
| **D17** | Le même objet s'appelle « طلب » et « اقتراح » : lien « اقتراح قصة », page titrée « اقتراح قصة أو موضوعًا جديدًا » avec sur-titre « طلبات القصص », admin « طلبات القصص » | `StoryPlatform.tsx:741`, `PricingPages.tsx:87-89`, `AdminLayout.tsx:62` | Lecteur : « اقتراح قصة » ; admin : « اقتراحات القصص » | 1 |
| **D18** | L'onglet « الطلبات » (commandes) et « طلبات القصص » (demandes) partagent le mot « طلب » | `ProfilePage.tsx:174`, `AdminLayout.tsx:62` | Onglet lecteur renommé « مشترياتي » (mes achats) | 2 |
| **D19** | La vue d'ensemble admin affiche 10 tuiles, dont **4 valent « — » par rôle** (« التبرعات », « المسابقة النشطة » non branchées ; « المشتركون »/« الإيرادات » pour EDITOR et REVIEWER) avec des notes trompeuses | `AdminDashboardPages.tsx:181-195` | Tuiles filtrées par rôle + bloc « À faire maintenant » cliquable (§ 7.1) | 1 |
| **D20** | Les boutons « Actualiser » existent sur presque chaque écran admin, mais aucun écran n'en a deux ; le problème est la **duplication d'écrans** (D5) qui donne l'impression de deux actualisations | `AdminDashboardPages.tsx:197`, `AdminReturnsPages.tsx:291`, `StoryPlatform.tsx:1524,1669` | Résolu par D5 (un seul écran) | 1 |
| **D21** | L'aperçu du compte n'a ni titre de page ni phrase d'explication (**confirmé en interface** : le `h1` est le nom) ; le panier possède un titre et une phrase, mais tous deux restent en arabe sur `/fr` (**confirmé**) | `ProfilePage.tsx:713-721`, `CartPage.tsx:251` | En-tête de page commun avec titre + sous-titre traduits | 2 |
| **D22** | `AdminStoreOrdersPage` renvoie un rôle non autorisé vers `/compte` **du site public** alors qu'il est hébergé sur l'origine admin | `StoryPlatform.tsx:1479` | Rediriger vers `/admin` (la garde du layout s'en charge déjà) | 1 |

---

## 5. Vocabulaire

Le fichier unique existe (`localization.ts`, 1 911 clés) mais il contient **plusieurs mots pour un même objet** et des doublons de clés. Terme à retenir = colonne de droite.

| Objet | Variantes trouvées | Terme retenu |
|---|---|---|
| Récit | **قصة** (pages, admin) / **حكاية** (marque, bibliothèque, lecteur) / **حكايات** | **قصة** pour l'objet ; « حكايات إسلامية » conservé comme nom de marque uniquement |
| Demande du lecteur | **طلب** / **اقتراح** | **اقتراح قصة** (lecteur), **اقتراحات القصص** (admin) |
| Commande | **طلب** / **طلبات** | **مشترياتي** (lecteur), **الطلبات** (admin) |
| Abonnement | **اشتراك** / **باقة** / **خطة** | **اشتراك** (l'objet), **الباقات** (les offres) |
| Offre d'abonnement | **باقة فردية / عائلية** / « خطة » | **باقة** |
| Don | **تبرع** / **دعم** / **مساهمة** | **تبرع** ; « ادعمنا » seulement comme libellé de menu |
| Boutique | **المتجر** / **الكتب** / **مكتبة الكتب** | **الكتب** (menu), « متجر الحكايات » interdit hors accueil |
| Boîte mystère | **صندوق الغموض** / **الصندوق الغامض** / **صندوق غامض** / **صناديق الغموض** | **صندوق الغموض** (public), **صناديق الغموض** (admin) |
| Retour / remboursement | **إرجاع** / **استرداد** / **مرتجع** | **إرجاع** (démarche), **استرداد** (argent) |
| Format livre | **ورقي** / **مطبوع** / **إلكتروني** / **رقمي** | **ورقي** / **إلكتروني** |
| Statut de publication | **منشورة** / **قيد المراجعة** / **مسترجع** / **مؤرشفة** / **مرفوضة** | **منشورة / قيد المراجعة / مؤرشفة / مرفوضة** ; « مسترجع » (remboursé) réservé aux commandes |

Points de méthode :

- Les libellés de rôle ne doivent pas fuir : la vue d'ensemble admin impose des notes métier au REVIEWER (D19). Chaque écran reçoit son propre sous-titre selon le rôle.
- Termes techniques à expliquer par une infobulle « ? » (aucune n'existe aujourd'hui) : **حق التحميل** (droit de téléchargement), **باقة** (ce que couvre l'abonnement), **رمز الهدية** (code cadeau), **تكلفة الوحدة** (coût unitaire d'une campagne), **بانتظار الدفع** (paiement en attente).

---

## 6. Textes en dur et couverture des langues

1. **Site public** : environ 388 chaînes arabes n'ont pas d'entrée EN/FR. **Confirmé en interface sur `/fr`** : `/fr/cart` affiche « سلة المشتريات » et sa phrase d'explication en arabe ; `/fr/donations` affiche « دعم نشر الحكايات الموثوقة » et son sous-titre en arabe ; `/fr/policy/returns` affiche « إرجاع الكتب المطبوعة » et son sous-titre en arabe. Autres zones concernées : la page campagne de dons (`DonationPages.tsx:74-180`), le compte (162 chaînes, dont 5 des 8 onglets restés en arabe sur `/fr/account`), le détail de commande (`StoryPlatform.tsx:1526-1560`).
2. **Back-office** : environ 980 chaînes non traduites ; l'interface est arabophone par défaut, mais le sélecteur AR/EN/FR promet une interface traduite. **Confirmé en interface** : dans le menu `/fr/admin`, deux entrées restent en arabe, « المرتجعات والاستردادات » (`/admin/shop/returns`) et « سجل الأمان » (`/admin/system/security`). Les libellés du fil d'Ariane (`AdminLayout.tsx:107-131`) ont 6 entrées manquantes, ce qui produit des fils d'Ariane mixtes.
3. **Erreurs API** : les messages serveur alternent français et anglais (`docs/audit.md` § 9 : 67 « not found » vs 101 « introuvable »). L'interface les affiche bruts (`ErrorState message={error}`), donc un lecteur arabophone peut voir « Could not load data ».
4. **Textes adaptés au rôle** : les menus sont correctement filtrés par rôle (`AdminLayout.tsx:207-232`), mais les **contenus** ne le sont pas toujours (D19). Aucun « Espace vendeur » de type fuite de rôle n'a été trouvé : le site public ne propose jamais de lien admin.
5. **Fichier unique** : `journeyCopy.ts` et le mini-dictionnaire de `AdminMysteryBoxPages.tsx` doivent rejoindre `localization.ts` (D16) pour tenir la promesse « un seul fichier de libellés ».

---

## 7. Exigences d'interface — état et corrections

### 7.1 Tableau de bord orienté action

**Actuel** : 10 tuiles de chiffres, 2 sections « dernières histoires / dernières commandes », un bloc retours. Les tuiles ne sont pas cliquables ; 4 valent « — » selon le rôle.

**Proposé** (même page, même architecture) :

1. Bloc « À faire maintenant » en tête, 4 lignes **cliquables**, filtrées par rôle :
   - ADMIN/SUPER_ADMIN : paiements en échec · commandes à expédier · retours ouverts · droits de téléchargement à accorder.
   - EDITOR : brouillons à finir · histoires rejetées à corriger · demandes d'histoires à qualifier.
   - REVIEWER : histoires à relire (une seule ligne, avec le compteur).
2. Puis 3 tuiles maximum par rôle, cliquables, sans valeur factice.
3. Les listes « dernières… » restent, avec un lien « Voir tout » unique.

### 7.2 Une phrase d'explication sous chaque titre

Présente sur la majorité des pages. **Manquante** : Événements (`EventsPage.tsx:44-46`) — **confirmé en interface** : titre traduit, aucun paragraphe ; Compte (`ProfilePage.tsx:713`) — **confirmé en interface** : le `h1` est le nom de l'utilisateur ; Réglages système (page factice, **confirmé**). Le Panier a une phrase, mais non traduite (constat corrigé après vérification). À ajouter avec un composant `PageHeader` commun (titre + sous-titre + action principale).

### 7.3 Un seul bouton principal par écran

Globalement respecté. Deux exceptions :

- Fiche livre possédant déjà l'e-book : « تنزيل الكتاب الإلكتروني » (primaire) et « اشترِ مرة أخرى » (primaire lui aussi) — `BooksPages.tsx:312,323`. Correction : le second devient un lien secondaire.
- Onglet Abonnement du compte : « الاشتراك الآمن » répété sur chaque carte d'offre, alors que la page `/pricing` fait déjà ce travail (D9).

### 7.4 Formulaires

| Exigence | État | Correction |
|---|---|---|
| Étapes courtes | Connexion/inscription en une étape + code ; retour en 2 étapes (`select` → `summary`) | conserver |
| Validation en direct | Admin : résumé d'erreurs global (`adminFormErrors.tsx`) ; public : `required` + message global | composant `Field` avec erreur sous le champ et `aria-describedby` |
| Erreurs à côté du champ | Non (message en haut de formulaire sur inscription, demande d'histoire, panier) | idem |
| Sauvegarde du brouillon | Admin histoire/livre : oui ; demande d'histoire : non | brouillon local (`localStorage`) pour la demande d'histoire |
| Libellés explicites | « délai » n'existe pas ; mais « مدة القراءة » / « دقائق القراءة » coexistent ; « بلد التوصيل » / « عنوان التوصيل » | un seul terme par champ, unités explicites (« livraison minimum / maximum » pour les frais par pays) |
| Champs obligatoires marqués | `required` HTML mais aucun astérisque ni mention | marquage visuel + légende « * obligatoire » |

### 7.5 États

| État | État actuel | À faire |
|---|---|---|
| Chargement | **Bon** : squelettes de route (`App.tsx:70-140`), `StoryGridSkeleton`, `BookGridSkeleton`, `PanelSkeleton`, `LoadingState` | conserver |
| Vide | Présent presque partout ; **sans action suivante** : bibliothèque filtrée (`StoriesPages.tsx:96`), événements (`EventsPage.tsx:52`), boutique (`BooksPages.tsx:18`) | ajouter un bouton de sortie (« Réinitialiser les filtres », « Revenir à la bibliothèque ») |
| Erreur | `ErrorState` partout, mais message brut du serveur | message adapté au rôle + action « Réessayer » |
| Succès | `role="status"` dans l'admin et sur les actions du compte | conserver |
| Confirmation destructrice | `window.confirm` natif (15 occurrences) et parfois absent du dictionnaire : « هل تريد حذف هذا الملف نهائيًا؟ » (`AdminMediaPages.tsx:333`) et « هل تريد ردّ هذا التبرع بالكامل؟ » (`AdminOperationsPages.tsx:311`) restent en arabe sur `/fr` et `/en` | `ConfirmDialog` traduit, une seule implémentation |

### 7.6 Frise de progression

- **Lecture** : existe et est de bonne qualité (parcours des parties avec états terminé/actuel/verrouillé, `StoryPage.tsx:216-280` ; barre de progression du lecteur).
- **Achat** : absente. Ajouter un composant `JourneySteps` (4 étapes : Panier → Paiement → Préparation → Livraison, ou → Téléchargement pour un e-book) réutilisé dans le remerciement de commande, la ligne de commande du compte et le détail admin. Aucune nouvelle route.

### 7.7 Aide et visite guidée

- **Aucune page d'aide publique** (`/help` n'existe pas) ; seule la boîte mystère a une FAQ locale.
- **Aucune visite guidée** au premier usage.
- Proposition : une page `/:locale/help` unique (3 blocs : lire, acheter, soutenir) + 3 infobulles « ? » (§ 5) + une visite de 3 étapes en `localStorage` (lecteur : compte ; admin : file de relecture). Aucune duplication avec les pages de politique.

---

## 8. Redirections à conserver

Toutes les anciennes adresses restent valides, en redirection côté client (`<Navigate replace>`), avec conservation de `search` et `hash`.

| Ancienne adresse | Destination | Aujourd'hui |
|---|---|---|
| `/:locale/membership` | `/:locale/pricing` | rend la page (D1) |
| `/:locale/donate` | `/:locale/donations` | rend la page (D2) |
| `/:locale/story-requests` | `/:locale/story-request` | rend la page (D3) |
| `/:locale/histoires/:slug` | `/:locale/stories/:slug` | rend la page (D4) |
| `/:locale/histoires/:slug/read/:n` | `/:locale/stories/:slug/read/:n` | rend la page (D4) |
| `/:locale/livres/:slug` | `/:locale/books/:slug` | rend la page (D4) |
| `/:locale/workspace` | `/:locale/account` | **déjà redirigé** |
| `/:locale/admin/money/payments` | `/:locale/admin/orders` | rend le même écran (D5) |
| `/:locale/admin/content` | `/:locale/admin/content/stories` | **déjà redirigé** |
| `/:locale/admin/system` | `/:locale/admin` | page factice (D13) |
| `/:locale/admin/orders` | conservée (canonique) | — |

Les liens d'e-mails, favoris et notifications pointent sur ces adresses : aucune ne doit renvoyer 404.

---

## 9. Matrice de navigation attendue après simplification

| Rôle | Menu (une entrée par fonction) |
|---|---|
| Visiteur | Histoires · Livres · Abonnements · Événements · Soutenir · Notre approche · (Boîte mystère si active) · Panier · Recherche · Langue · Thème · Connexion |
| Lecteur | idem + Compte (menu utilisateur : Compte · Déconnexion) |
| Lecteur — `/account` | **5 onglets** : Aperçu · Bibliothèque · Achats et retours · Récompenses · Mon soutien et mon profil |
| REVIEWER | Vue d'ensemble · File de relecture |
| EDITOR | Vue d'ensemble · Histoires · Collections · Quiz · Vidéos · Médias · Demandes · Livres |
| ADMIN | Vue d'ensemble · Contenu · Commandes · Retours · Boîtes · Communauté · Dons · Codes · Abonnements · Système (e-mails, sécurité, politique) |
| SUPER_ADMIN | idem ADMIN + Utilisateurs + Mon mot de passe ; **sans** file de relecture |

Chaque entrée ci-dessus correspond à **une** route et **un** écran.

---

## 10. Plan de modification par lots (à valider)

Aucun lot ne change l'architecture : mêmes routeurs, mêmes pages, mêmes appels API. Seuls des composants sont regroupés ou supprimés.

### Lot 1 — Navigation, libellés et tableau de bord (le plus visible)

**État : appliqué le 7 décembre 2026.** Vérifications : `tsc --noEmit -p tsconfig.app.json` OK, `npm run lint` 0 erreur (58 avertissements préexistants), `npm run build` et `npm run build:admin` OK, `vitest run src/test/ux-navigation.test.tsx src/test/auth-routing.test.tsx` 13 tests OK. Le build public exige toujours `VITE_API_URL` ; `.env.local` ne la contient pas (vérifié par le nom de la clé seulement), il a donc été lancé avec `VITE_API_URL=/api/v1`.

- Routes : redirections D1–D5, D13 (tableau § 8).
- Menu admin : une seule entrée « الطلبات » (commandes, e-books et droits de téléchargement) ; libellés D6–D8 unifiés ; suppression de « إعدادات النظام ».
- Vue d'ensemble : bloc « À faire maintenant » + tuiles filtrées par rôle (D19).
- `PageHeader` commun (titre, sous-titre, action principale) sur les pages qui n'en ont pas.
- Pied de page : retrait du lien « دليل التصميم », lexique D14.
- Fichiers : `App.tsx`, `AdminApp.tsx`, `AdminLayout.tsx`, `AdminDashboardPages.tsx`, `StoryPlatform.tsx`, `localization.ts`, nouveau `components/ui/PageHeader.tsx`.
- Suppressions : `AdminModulePage`, entrée de menu correspondante, branche `disabled` du menu (aucun lien désactivé), export `MembershipPage`.
- Risque : moyen (routes). Vérification : `tsc --noEmit -p tsconfig.app.json`, `npm run lint`, `npm run build`, `src/test/ux-navigation.test.tsx` (redirections et menus par rôle).

### Lot 2 — Compte lecteur

- Passer de 8 à 5 onglets : Aperçu · Bibliothèque · Achats et retours · Récompenses · Mon soutien et mon profil.
- Retirer la grille d'offres et le paiement de l'onglet Abonnement (D9) ; y laisser le résumé + un lien unique.
- Déplacer les dons mensuels dans « Mon soutien » (D10) ; fusionner retours et commandes (D11) ; badges + certificats dans « Récompenses ».
- Fiche livre : un seul point de téléchargement (D12).
- Fichiers : `ProfilePage.tsx` (extraction d'un composant par onglet, même fichier ou dossier `profile/`), `BooksPages.tsx`.
- Risque : moyen (page de 2 000 lignes). Aucun appel API modifié.

### Lot 3 — Formulaires et états

- `Field` (label, obligatoire, erreur inline, aide « ? »).
- `ConfirmDialog` traduit, remplace les 15 `window.confirm`.
- Messages d'erreur normalisés (ne plus afficher le message serveur brut) + action « Réessayer ».
- États vides avec action suivante.
- Brouillon local de la demande d'histoire.
- Risque : faible à moyen, purement présentationnel.

### Lot 4 — Frise, aide et visite guidée

- `JourneySteps` sur le remerciement de commande, la ligne de commande du compte et le détail admin.
- Page `/:locale/help` + 3 infobulles + visite guidée 3 étapes (`localStorage`).
- Risque : faible (ajout), mais nouvelle route à référencer dans le pied de page.

### Lot 5 — Fichier unique de libellés, code mort et tests

- Fusionner `journeyCopy.ts` et le mini-dictionnaire de `AdminMysteryBoxPages.tsx` dans `localization.ts` (D16).
- Compléter en priorité les ~388 chaînes publiques (FR/EN), puis les libellés du fil d'Ariane admin.
- Supprimer le code mort listé au lot 1 et les composants remplacés.
- **Tests de navigation par rôle** (`src/test/ux-navigation.test.tsx`) :
  1. visiteur : menu public, aucun lien admin, alias → redirections ;
  2. lecteur : 5 onglets, aucune grille d'offres dans le compte, un seul point de téléchargement ;
  3. REVIEWER : menu à 2 entrées, `/admin/orders` redirigé, aucune tuile « — » ;
  4. EDITOR : pas de sections Argent/Communauté/Système, `/admin/money/donations` redirigé ;
  5. ADMIN : une seule entrée Commandes, `/admin/money/payments` redirigé, pas de Réglages système ;
  6. SUPER_ADMIN : file de relecture redirigée, Utilisateurs et Mot de passe visibles ;
  7. aucun libellé du menu en double pour un même rôle ; chaque entrée de menu résout un écran réel (pas de placeholder) ;
  8. chaque page échantillonnée possède un `h1` et un sous-titre.
- Vérification finale : `npm test`, `tsc`, `lint`, `build` + `build:admin`.

### Ordre et effort indicatif

| Lot | Effort | Gain UX |
|---|---|---|
| 1 | 1 j | supprime les doublons de navigation, rend le dashboard actionnable |
| 2 | 1 j | compte lisible, plus de double achat de plan |
| 3 | 1 j | erreurs comprises, actions destructrices sûres |
| 4 | 0,5 j | parcours d'achat explicite, aide et familiarisation |
| 5 | 1–2 j | cohérence des langues, zéro code mort, non-régression par rôle |

---

## 11. Décisions à valider avant toute modification

1. **URL canoniques** : `/stories` et `/books` (anglais) restent canoniques, les alias français redirigent — ou l'inverse ?
2. **Compte lecteur** : validez-vous les 5 onglets (Aperçu · Bibliothèque · Achats et retours · Récompenses · Mon soutien et mon profil) ?
3. **Retours** : un seul onglet « Achats et retours » (recommandé) ou deux onglets séparés ?
4. **Offres d'abonnement** : un seul point d'achat sur `/pricing` (recommandé) ou achat conservé aussi dans le compte ?
5. **Réglages système** : suppression de l'entrée factice (recommandé) ou maintien en attendant l'implémentation ?
6. **Boîte mystère** : conserver l'entrée de menu conditionnelle (elle n'apparaît que si un drop est actif) ?
7. **Confirmations** : remplacement des `window.confirm` par une modale maison (changement visuel assumé) ?
8. **Aide et visite guidée** : lecteur + admin (recommandé), lecteur seulement, ou admin seulement ?
9. **Traductions** : traiter les ~388 chaînes publiques dans le lot 5, ou en faire un chantier séparé après les lots 1–4 ?

**Arrêt demandé ici.** Dès votre validation (et vos réponses aux 9 points), j'applique le lot 1 seul, je vérifie, puis j'enchaîne lot par lot.
