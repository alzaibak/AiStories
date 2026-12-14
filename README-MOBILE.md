# Application Android et iOS

Guide de construction, de test et de publication de l'application mobile de
حكايات إسلامية.

---

## 1. Ce que fait l'application

- Un seul code : le site React existant, emballé avec **Capacitor 9**.
- Android et iOS.
- Le catalogue, les histoires déjà lues et les PDF achetés restent lisibles
  **sans connexion**.
- Un abonnement acheté **sur le site** donne l'accès dans l'application, avec
  le même compte. L'application ne demande jamais de payer deux fois.
- Le backend ne change pas, sauf une ligne de configuration CORS (déjà ajoutée).

## 2. Comment ça marche

| Partie | Rôle |
|---|---|
| `src/` | Le site et l'application : même bundle, même interface. |
| `android/` | Coquille native Android (Gradle), générée par Capacitor. |
| `ios/` | Coquille native iOS (Xcode), générée par Capacitor. |
| `dist/` | Le bundle web copié dans les deux coquilles. |
| `src/lib/offline/` | Cache local : JSON dans IndexedDB, PDF en fichiers. |

Le WebView natif charge le bundle depuis `https://localhost` (Android) ou
`capacitor://localhost` (iOS). Ce ne sont pas des adresses web publiques :
personne ne peut ouvrir l'application dans un navigateur avec ces adresses.

## 3. Ce qui fonctionne hors ligne

| Fonction | Hors ligne ? | Détail |
|---|---|---|
| Ouvrir l'application | Oui | Démarrage depuis le bundle local. |
| Catalogue, histoires, parties | Oui | Si l'écran a été ouvert au moins une fois. |
| Lire une histoire déjà chargée | Oui | 30 jours de conservation. |
| PDF acheté | Oui | Dès que le téléchargement initial est terminé. |
| Session et profil | Oui | Dernier profil gardé sur l'appareil. |
| Statut d'abonnement | Oui | Dernier statut connu, avec date d'expiration. |
| Acheter, s'abonner, payer | Non | Le paiement demande le réseau, comme sur le site. |
| Faire un don par carte dans l'app | Non | Le formulaire Stripe intégré n'est pas fiable dans le WebView. Le don reste possible sur le site, dans un navigateur. |
| Envoyer un avis, un quiz | Non | Les réponses doivent atteindre le serveur. |
| Sauver la progression de lecture | Non | Le texte reste lisible, la progression repart au retour du réseau. |

Le bandeau en haut de l'écran indique « hors ligne » puis « connexion
rétablie ». Il ne bloque jamais la lecture.

Au premier lancement avec réseau, l'application précharge une fois par jour le
catalogue (histoires, livres, formules), pour qu'il s'ouvre ensuite sans
connexion. Les parties d'histoire se gardent à la première lecture.

## 4. Prérequis

| Outil | Version | Pour |
|---|---|---|
| Node.js | 22 ou plus | Construire le bundle. |
| JDK | 21 (version exacte) | Construire Android. Un JDK 25 seul ne suffit pas : Capacitor 9 demande la chaîne 21. |
| Android Studio | récente | Compiler et signer Android. |
| SDK Android | 37 ou plus | Compiler Android (Capacitor 9). |
| macOS + Xcode | Xcode 26 ou plus (macOS 15.6+ ; 26.2+ dès Xcode 26.4 ; 26.6+ pour Xcode 27) | Compiler iOS (obligatoire). Depuis le 28 avril 2026, l'App Store accepte seulement les builds faits avec Xcode 26 ou plus, et le SDK iOS 26 ou plus. |
| Compte Google Play | payant, une fois | Publier Android. |
| Compte Apple Developer | payant, chaque année | Publier iOS. |

Sur Windows, on ne peut pas compiler iOS. Le dossier `ios/` se crée sur
Windows, mais son archive se construit seulement sur un Mac avec Xcode 26 ou
plus.

## 5. Configurer l'adresse de l'API

L'adresse de l'API est **figée dans le bundle** au moment du build. Dans
l'application, une adresse relative (`/api/v1`) ne marche pas : le WebView
n'a pas de serveur local qui la proxyfie.

Définissez une adresse absolue en HTTPS :

```bash
export VITE_API_URL="https://api.dipahnt.fr/api/v1"
```

```powershell
$env:VITE_API_URL = "https://api.dipahnt.fr/api/v1"
```

Sans cette variable, `npm run mobile:build` s'arrête avec une erreur. C'est
volontaire : un bundle sans adresse d'API ne doit pas partir en magasin.

### CORS

L'API doit accepter les deux origines de l'application. Elles sont déjà dans
`backend/index.js` :

```js
const nativeAppOrigins = ['https://localhost', 'capacitor://localhost'];
```

Redéployez le backend après cette mise à jour. Sans cela, chaque appel renvoie
une erreur CORS, alors que le site continue de fonctionner.

## 6. Construire le bundle et synchroniser

```bash
npm ci
npm run mobile:build          # produit dist/
npx cap sync                  # copie dist/ dans android/ et ios/
```

Après chaque modification du site :

```bash
npm run mobile:sync           # build + sync
```

## 7. Android

### 7.1 Ouvrir le projet

```bash
npx cap open android
```

Android Studio s'ouvre. Laissez Gradle télécharger ses dépendances la première
fois.

Vérifiez le JDK utilisé : **Settings → Build, Execution, Deployment → Build
Tools → Gradle → Gradle JDK**. Choisissez « jbr-21 » ou téléchargez un JDK 21.
Un JDK 25 seul fait échouer la compilation avec
`Cannot find a Java installation ... languageVersion=21`.

### 7.2 Tester avec une API locale

Le WebView bloque le HTTP en clair, et le CORS de l'API autorise seulement
`https://localhost` et `capacitor://localhost` (pas `http://localhost`). Une
API locale en HTTP ne répond donc pas dans l'application.

Utilisez une API de test accessible en **HTTPS** : un tunnel (ngrok,
Cloudflare Tunnel) ou un serveur de préproduction. Ne passez pas le WebView en
HTTP et n'ajoutez pas `http://localhost` au CORS pour contourner : ces
réglages ne doivent pas partir en production.

Sur l'émulateur Android, l'ordinateur est `10.0.2.2`, pas `localhost`.

### 7.3 Tester sur un téléphone

1. Sur le téléphone : Paramètres → À propos → toucher « Numéro de build »
   sept fois pour activer les options développeur.
2. Activer le débogage USB.
3. Brancher le téléphone, accepter la clé d'ordinateur.
4. Dans Android Studio : Run ▶.

Installation directe d'un APK de test :

```bash
cd android
./gradlew assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

Le fichier est aussi dans `android/app/build/outputs/apk/debug/`.

### 7.4 Créer la clé de signature

La clé est unique et ne doit **jamais** être perdue : sans elle, plus aucune
mise à jour n'est possible sur Google Play.

```bash
keytool -genkeypair -v \
  -keystore android/app/hikayat-release.keystore \
  -alias hikayat \
  -keyalg RSA -keysize 2048 -validity 10000
```

Conservez le mot de passe dans un coffre-fort, pas dans Git.

Créez `android/keystore.properties` :

```properties
storeFile=hikayat-release.keystore
storePassword=MOT_DE_PASSE
keyAlias=hikayat
keyPassword=MOT_DE_PASSE
```

Au-dessus du bloc `android {`, ajoutez la lecture des propriétés :

```gradle
def keystoreProperties = new Properties()
def keystorePropertiesFile = rootProject.file('keystore.properties')
if (keystorePropertiesFile.exists()) {
    keystoreProperties.load(new FileInputStream(keystorePropertiesFile))
}
```

Puis, dans `android { }`, ajoutez `signingConfigs` et **remplacez** le bloc
`buildTypes` existant. Capacitor 9 y met déjà `minifyEnabled true` : gardez-le,
sinon vous écrasez la configuration générée.

```gradle
signingConfigs {
    release {
        storeFile file(keystoreProperties['storeFile'])
        storePassword keystoreProperties['storePassword']
        keyAlias keystoreProperties['keyAlias']
        keyPassword keystoreProperties['keyPassword']
    }
}

buildTypes {
    release {
        minifyEnabled true
        proguardFiles getDefaultProguardFile('proguard-android-optimize.txt'), 'proguard-rules.pro'
        signingConfig signingConfigs.release
    }
}
```

Vérifiez que `.gitignore` contient :

```
android/keystore.properties
*.keystore
*.jks
```

### 7.5 Construire l'App Bundle

```bash
cd android
./gradlew bundleRelease
```

Fichier produit :
`android/app/build/outputs/bundle/release/app-release.aab`

C'est ce fichier que Google Play attend. Un APK signé sert seulement aux tests
hors magasin.

### 7.6 Publier sur Google Play

1. Créez l'application dans la Play Console.
2. Identifiant du paquet : `fr.dipahnt.hikayat` (ou celui de
   `capacitor.config.ts`, identique dans Play Console).
3. Remplissez : description, captures, icône, bannière.
4. Note de confidentialité : données lues, compte, paiements, PDF.
5. Classification du contenu.
6. Déclarez la politique de confidentialité (adresse publique obligatoire).
7. Téléversez l'AAB dans « Test interne ».
8. Testez avec des testeurs, puis promouvez en production.

Numéro de version : dans `android/app/build.gradle`, augmentez `versionCode`
de 1 à chaque envoi. `versionName` est le numéro visible par l'utilisateur.

```gradle
defaultConfig {
    applicationId "fr.dipahnt.hikayat"
    versionCode 2
    versionName "1.0.1"
}
```

Permissions : l'application n'a besoin que d'Internet. N'ajoutez ni caméra, ni
localisation, ni stockage externe.

## 8. iOS

### 8.1 Ouvrir le projet

Sur un Mac avec Xcode :

```bash
npm run mobile:sync
npx cap open ios
```

Le projet s'ouvre dans Xcode. En haut, choisissez le schéma **App**.

### 8.2 Signer

1. Dans Xcode, sélectionnez la cible **App** (pas le projet), puis l'onglet
   **Signing & Capabilities**.
2. Cochez **Automatically manage signing**.
3. Choisissez votre équipe (Team) de l'Apple Developer Program.
4. Vérifiez le **Bundle Identifier** : `fr.dipahnt.hikayat`. Il doit être
   identique à `appId` dans `capacitor.config.ts` et à la fiche App Store
   Connect. S'il appartient déjà à une autre équipe, prenez un identifiant
   qui vous appartient. Changez-le dans Xcode (cible **App** → Signing &
   Capabilities) **et** dans `capacitor.config.ts` ; `npx cap sync ios` ne
   modifie pas le projet Xcode.
5. Xcode crée le certificat développement et le profil de provisionnement.
   Attendez que **Signing Certificate** et **Provisioning Profile** soient
   verts, sans erreur rouge.
6. Un compte Apple gratuit suffit pour tester 7 jours sur votre propre
   iPhone. Pour TestFlight et l'App Store, il faut l'Apple Developer Program
   (payant, chaque année).
7. Laissez `MARKETING_VERSION` (1.0) et `CURRENT_PROJECT_VERSION` (1) pour le
   premier envoi. La règle d'incrément est en 8.4, étape 10.

### 8.3 Tester

Branchez un iPhone. Sélectionnez-le dans Xcode. Run ▶.

Si l'iPhone refuse l'app au premier lancement, allez dans Réglages → Général →
VPN et gestion de l'appareil, puis approuvez votre certificat de développeur.

Un compte gratuit suffit pour un test de 7 jours sur votre propre iPhone, mais
pas pour TestFlight ni l'App Store.

### 8.4 Archiver et envoyer sur TestFlight

1. Créez la fiche de l'app dans App Store Connect : **Mes apps → + → Nouvelle
   app**. Mettez la plateforme iOS, le nom, la langue principale, le Bundle ID
   `fr.dipahnt.hikayat` et un SKU interne (par exemple `hikayat-ios`). Xcode
   peut aussi créer la fiche au premier envoi, mais il faut la compléter avant
   d'inviter des testeurs. Si le Bundle ID n'apparaît pas, créez-le sur
   developer.apple.com → **Certificates, Identifiers & Profiles** →
   **Identifiers**.
2. Sur le Mac, lancez `npm run mobile:sync`, puis `npx cap open ios`.
3. Dans Xcode, choisissez le schéma **App** et la destination **Any iOS Device
   (arm64)**. Product → Archive.
4. Window → Organizer → Archives. Sélectionnez l'archive, cliquez **Validate
   App** (facultatif), puis **Distribute App**.
5. Choisissez **TestFlight & App Store** (ou **Custom → App Store Connect**),
   puis **Upload**. Gardez « Upload your app’s symbols » coché et laissez
   Xcode signer automatiquement.
6. Attendez l'e-mail « Your app was successfully uploaded ». Le build apparaît
   dans **App Store Connect → TestFlight** après le traitement d'Apple (souvent
   quelques minutes, parfois plus).
7. Dans **Test Information**, remplissez la description bêta, ce qu'il faut
   tester, l'adresse e-mail de retour et le contact. C'est obligatoire pour
   les testeurs externes.
8. **Testeurs internes** : jusqu'à 100 utilisateurs App Store Connect qui ont
   accès à l'app. Aucune revue Apple. Créez un groupe, ajoutez le build et
   invitez-les. Ils installent TestFlight, puis acceptent l'invitation.
9. **Testeurs externes** : jusqu'à 10 000 personnes. Le premier build passe
   par une revue bêta. Remplissez **Beta App Review Information** avec un
   compte de démonstration actif (e-mail, mot de passe et abonnement en cours)
   et des notes de test. Ensuite, invitez par e-mail ou par lien public.
10. Un build reste testable 90 jours après l'envoi. Pour un nouvel envoi,
    augmentez `CURRENT_PROJECT_VERSION` dans Xcode, puis Archive et Upload.
11. Pour publier : onglet **App Store**, remplissez la fiche (nom, description,
    mots-clés, **URL d'assistance**, politique de confidentialité), les captures
    iPhone et iPad (la cible accepte les deux), le contact **App Review**, le
    questionnaire **App Privacy** et la classification. Ajoutez le build, puis
    **Submit for Review**.

Dans **App Privacy**, cochez les catégories correspondant au manifeste :
coordonnées (e-mail, nom, téléphone, adresse), achats (historique),
identifiants (compte), contenu utilisateur (contenus et demandes de support),
utilisation (progression de lecture).

Points de validation Apple :

- **Manifeste de confidentialité** : `ios/App/App/PrivacyInfo.xcprivacy` est
  déjà membre de la cible **App** (phase **Copy Bundle Resources** du projet).
  Après un `npx cap sync ios`, vérifiez dans Xcode : sélectionnez le fichier,
  puis File Inspector → Target Membership → **App** coché. Vérifiez aussi dans
  l'archive : `App.xcarchive/Products/Applications/App.app/PrivacyInfo.xcprivacy`.
  Il déclare : e-mail, nom, téléphone, adresse postale, historique d'achat,
  identifiant de compte, contenus de l'utilisateur, demandes de support,
  interaction avec l'app, et horodatage de fichier (lecture des dates de
  fichiers locaux par le plugin Filesystem).
- **Chiffrement** : `ITSAppUsesNonExemptEncryption` vaut déjà `false` dans
  `Info.plist`. L'application n'utilise que HTTPS standard. Si App Store
  Connect pose la question, répondez « non » aux algorithmes non standard.
- **Compte de démonstration** : donnez un compte de test à Apple dans la fiche
  de validation, avec un abonnement actif, sinon la révision échoue.
- **Politique de confidentialité** : Apple demande un lien visible dans l'app,
  pas seulement dans App Store Connect. Cette version n'a pas de page
  « confidentialité ». Ajoutez une page publique et un lien dans le pied de
  page avant l'envoi.
- **Suppression de compte** : Apple demande qu'une app qui crée un compte
  permette de supprimer ce compte dans l'app. Cette version n'a pas ce
  bouton. Ajoutez-le avant l'envoi, sinon la révision peut refuser l'app.
- **Abonnement** : voir la section 9. L'application ne vend rien.

## 9. Abonnement déjà payé sur le site

C'est le cas important : un lecteur paie sur le site, puis installe
l'application.

1. Il se connecte avec **le même compte** (`/auth/login`).
2. L'application appelle `/auth/me`. Le serveur renvoie ses abonnements avec
   `accessActive` et `expiresAt`.
3. Ce statut est gardé sur le téléphone. Il s'affiche dans « Tarifs » avec la
   date de fin.
4. Hors ligne, ce dernier statut reste lisible.
5. S'il essaie de s'abonner encore, le serveur répond **409** : « لديك اشتراك
   نشط بالفعل ». Aucun second paiement n'est possible.
6. L'application propose « إدارة الاشتراك », qui ouvre son compte.

Donc : **non, il ne repaie pas**. Le statut du site et celui de l'application
sont la même ligne `subscriptions` en base.

### Règle des magasins d'applications

Ne mettez **aucun lien vers le paiement du site** dans l'application Android
ou iOS. Apple (règle 3.1.1) et Google (Play Payments) demandent leur propre
système d'achat pour un abonnement numérique vendu dans l'application.

Le modèle qui passe la validation est celui de l'application « lecteur » :

- l'application ouvre le contenu acheté ailleurs ;
- elle ne vend pas et ne renvoie pas vers une page de paiement ;
- elle permet de se connecter et de voir son statut.

C'est exactement ce que fait cette version : dans l'application native, les
boutons d'abonnement et le paiement du panier répondent « غير متاح » et
n'ouvrent jamais Stripe. Un lecteur achète sur le site, puis se connecte. Le
panier reste visible comme liste, mais aucun paiement ne part de l'application.

Si vous voulez vendre dans l'application plus tard, il faudra ajouter StoreKit
et Play Billing, puis valider les reçus côté serveur. Cela demande des
changements backend et une commission de 15 à 30 %.

### Dons dans l'application

Le formulaire de don Stripe (Embedded Checkout) n'est pas fiable dans le
WebView de l'application :

- après une vérification bancaire, Stripe renvoie vers la page de retour du
  site (`return_url`) ;
- iOS exécute le bundle sur `capacitor://localhost`, qui n'est pas une adresse
  web HTTPS.

Dans l'application, les champs et le bouton de don sont donc désactivés, avec
le message « التبرع عبر البطاقة غير متاح داخل التطبيق. تبرع من الموقع في
متصفحك. ». Un bouton « Ouvrir la page de don dans votre navigateur » ouvre la
page publique du site dans le navigateur système. Au retour, l'application
reste sur l'écran de don. Le don reste possible sur le site, dans un navigateur.
Stripe conseille aussi le navigateur externe pour un paiement depuis une
application iOS.

## 10. Ebooks et hors ligne

1. Le lecteur achète un ebook sur le site (les achats sont désactivés dans
   l'application native).
2. Le téléchargement passe par `/books/:slug/download`. Le serveur consomme le
   quota **une seule fois**.
3. L'application garde le PDF dans IndexedDB et dans le dossier privé de
   l'application.
4. Un nouvel appui ouvre la copie locale, sans réseau et sans nouveau quota.

Sur un téléphone, le PDF s'ouvre dans la feuille de partage du système (Fichiers,
Aperçu, Drive, une application PDF). C'est le chemin normal : un WebView ne
sait pas afficher un PDF seul.

Le PDF survit à une fermeture de l'application. Il disparaît si l'application
est désinstallée. Comme la politique est « un téléchargement par achat »,
notez ce point dans le support : une réinstallation peut demander une
intervention manuelle.

Les PDF restent sur l'appareil après une déconnexion, pour ne pas perdre un
achat à quota unique. Sur un appareil partagé, désinstallez l'application pour
les effacer.

## 11. Vérifier le mode hors ligne

À faire sur un vrai téléphone, en mode avion :

1. Ouvrir l'application une première fois **avec** réseau. Parcourir
   l'accueil, une histoire, une partie.
2. Activer le mode avion. Fermer complètement l'application. La rouvrir.
3. Vérifier : l'accueil s'affiche, le bandeau « hors ligne » apparaît.
4. Ouvrir une histoire déjà lue : le texte s'affiche.
5. Ouvrir un PDF acheté : il s'ouvre depuis la copie locale.
6. Ouvrir « Tarifs » : le statut d'abonnement reste visible, le bouton
   d'achat est désactivé.
7. Revenir en ligne : le bandeau « connexion rétablie » apparaît après
   quelques secondes.
8. Vérifier qu'un contenu **jamais ouvert** affiche un message clair, pas une
   page blanche.

## 12. Mettre à jour l'application

À chaque version :

1. Modifier le site.
2. `npm run mobile:sync`.
3. Android : augmenter `versionCode`, puis
   `./gradlew bundleRelease`.
4. iOS : pour une nouvelle version publique, augmentez `MARKETING_VERSION`.
   Pour chaque envoi, augmentez `CURRENT_PROJECT_VERSION`. Puis Archive et
   Upload.
5. Envoyer sur les deux consoles.

Les personnes qui ont déjà l'application ne la mettent pas à jour comme un
site : elles passent par le magasin. Prévoyez ce délai dans vos annonces.

## 13. Limites connues

- **Images distantes** : le WebView garde un cache, mais une image jamais vue
  peut manquer hors ligne.
- **Progression de lecture** : elle s'enregistre sur le serveur. Hors ligne, la
  lecture fonctionne, mais la progression peut repartir du dernier point
  enregistré.
- **Contenu payant hors ligne** : une partie déjà lue reste sur l'appareil même
  après la fin de l'abonnement. Elle est liée au compte, effacée à la
déconnexion et expirée du cache après 30 jours.
- **Jeton de session** : il expire un jour. Si l'application reste hors ligne
  très longtemps, une reconnexion sera demandée au retour du réseau.
- **Pas de synchronisation en arrière-plan** : l'application se met à jour à
  l'ouverture. C'est volontaire et suffisant pour un contenu de lecture.
- **iOS limite les tâches de fond** : ne comptez pas dessus.
- **Dons** : le formulaire Stripe intégré n'est pas fiable dans le WebView
  (Stripe peut renvoyer vers le site après une vérification bancaire). Dans
  l'application, il est désactivé ; les dons se font sur le site, dans un
  navigateur.

## 14. Dépannage

| Symptôme | Cause probable | Solution |
|---|---|---|
| Écran blanc au démarrage | `VITE_API_URL` absente ou relative | Reconstruire avec une URL HTTPS absolue. |
| Erreur CORS dans la console | Backend pas redéployé | Ajouter les origines natives, redémarrer l'API. |
| « Network Error » partout | HTTP au lieu de HTTPS | Le WebView bloque le contenu mixte. |
| Build : `VITE_API_URL est absente` | Variable non définie | La définir avant `npm run mobile:build`. |
| Gradle : version Java | Java 8 ou 11 | Utiliser le JDK 21+ d'Android Studio. |
| Icône ancienne | Assets non régénérés | `npm run mobile:assets` puis `npx cap sync`. |
| iOS : signature échoue | Mauvais Bundle ID ou équipe | Corriger dans Xcode, puis `npx cap sync ios`. |
| iOS : envoi refusé, SDK trop ancien | Xcode 15 ou 16 | Utiliser Xcode 26 ou plus, avec le SDK iOS 26. |
| iOS : `PrivacyInfo.xcprivacy` absent de l'archive | Fichier hors de la cible App | Cocher la cible App dans Target Membership, puis archiver de nouveau. |
| TestFlight : build bloqué en « Missing Compliance » | Réponse d'export absente | `ITSAppUsesNonExemptEncryption` vaut `false` ; répondre à la question si elle apparaît. |
| Le téléphone ne voit pas l'API en local | `localhost` = le téléphone | Utiliser l'IP du PC ou une URL publique HTTPS. |
| Gradle : téléchargement corrompu | Coupure réseau | Supprimer `~/.gradle/wrapper/dists/gradle-9.8.2-bin` et relancer. |
| `Cannot find a Java installation ... languageVersion=21` | JDK 25 seulement | Installer un JDK 21 et le choisir comme Gradle JDK. |

## 15. Modifier le cache hors ligne

La liste des pages gardées est dans `src/lib/offline/policy.ts`. Ajoutez une
règle seulement pour une réponse **lisible** (GET). Ne mettez jamais dans le
cache : panier, paiement, commande, administration.

Test rapide :

```bash
export VITE_API_URL="https://api.dipahnt.fr/api/v1"
npm run build
npm test
npx tsc --noEmit -p tsconfig.app.json
```

---

Identifiant de l'application : `fr.dipahnt.hikayat` — à changer dans
`capacitor.config.ts` **avant** le premier envoi en magasin, puis
`npx cap sync`.
