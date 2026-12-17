# Audit des envois de fichiers — AI stories

**Date :** 3 décembre 2026
**Mode :** lecture seule. Aucun fichier de code, aucune configuration ni aucun fichier stocké n'a été modifié par cet audit. Les corrections sont décrites en lots (§6) et attendent validation.
**Précédent audit :** 2 décembre 2026 (mêmes identifiants `U-1` à `U-11`, conservés ici pour ne pas casser les renvois depuis les autres documents).

---

## 1. Synthèse

| # | Exigence | État | Gravité |
|---|---|---|---|
| U-1 | Quota de stockage par utilisateur et limiteur sur `upload-url` | **Corrigé** le 3 décembre | — |
| U-2 | PDF : vérification de structure/lisibilité et compression | **Corrigé** le 3 décembre | — |
| U-3 | Antivirus optionnel (ClamAV) avec refus propre | **Manquant** | Moyenne |
| U-4 | Balayage des orphelins, envois abandonnés et dossiers vides (`--dry-run` + rapport) | **Corrigé** le 3 décembre | — |
| U-5 | File de réessai quand une suppression de fichier échoue | **Corrigé** le 3 décembre | — |
| U-6 | Sauvegarde du dossier de fichiers | **Résolu** le 3 décembre | — |
| U-7 | `Content-Disposition` adapté au type (PDF en `inline`) | **Corrigé** le 3 décembre | — |
| U-8 | Détection vidéo trop permissive (`ftyp`) | **Écart** | Faible |
| U-9 | Résidus de code/modèles d'un autre projet | **Partiellement corrigé** | Faible |
| U-10 | Photos de retour non purgées à la suppression | **Écart** | Faible |
| U-11 | Liste blanche, vrai type, noms générés, anti-`../`, hors public, liens courts, en-têtes, cascade | **Conforme** | — |
| U-12 | Couverture des tests d'attaque (accès croisé, PDF corrompu, cascade fichiers, quota) | **Corrigé** le 3 décembre | — |

### Corrections appliquées — lot 1 (3 décembre 2026)

- **U-7** : `utils/fileResponse.js` renvoie `inline` uniquement pour `image/*` et `video/*`, `attachment` pour tout le reste ; `GET /media-assets/:id/file` l'utilise.
- **U-2** : `utils/pdfDocument.js` (pdf-lib 1.17.1) refuse un PDF de moins de 1 Ko, sans en-tête `%PDF-`, sans `startxref`/`%%EOF` dans les 2 derniers Ko, ou illisible/chiffré (`422 INVALID_PDF`). Le document est réécrit quand la réécriture fait gagner plus de 5 %, puis **rechargé pour vérifier** qu'il reste lisible, sinon l'original est conservé. En local, le PDF est validé et réécrit **une seule fois**, à l'envoi (`/admin/content/media/:id/upload`) ; la finalisation (`/complete`) ne le rouvre plus.
- **U-1** : colonne `media_assets.size` (migration `055-media-asset-size`), renseignée à la finalisation. `STORAGE_USER_QUOTA_BYTES` (défaut 500 Mo, `0` désactive) est vérifié avant de délivrer une URL de dépôt, avant l'envoi local et à la finalisation ; refus `413 STORAGE_QUOTA_EXCEEDED` avec `quota { limitBytes, usedBytes, remainingBytes }` et message localisé. Limiteur de 60 dépôts par heure et par compte sur `upload-url`. Si le quota refuse la **finalisation**, l'objet déjà déposé est supprimé au lieu de rester orphelin (il n'est alors rattaché à aucune ligne terminée), et la fiche reste « en attente » : un nouvel envoi est possible une fois de l'espace libéré, tandis qu'une nouvelle finalisation sans renvoi répond `409 UPLOAD_MISSING` (au lieu d'une erreur 500).
- **Tests ajoutés** : `tests/pdf-document.test.js` (PDF valide, tronqué, faux en-tête, réécriture sûre, table des `Content-Disposition`), `tests/storage-quota.test.js` (défaut, valeur invalide, `0`, dépassement, limite exacte), `tests/media-quota-routes.test.js` (413 sur `upload-url` sans création de média, dépôt sous quota, 413 sur `/upload` sans écriture, PDF corrompu refusé en 422, 413 sur `/complete` avec suppression de l'objet déposé, PDF verbeux non réécrit une seconde fois en local), `tests/media-content-disposition.test.js` (en-têtes réels sur `/media-assets/:id/file`).
- **Limites du lot** : aucun PDF chiffré réel en fixture (le refus est couvert par le code, pas par un test) ; compression appliquée au stockage local seulement ; les fichiers déjà stockés n'ont pas de taille enregistrée, le quota ne les compte donc pas — prévoir une reprise si nécessaire. En local, `/complete` ne revalide plus la structure du PDF (déjà contrôlée à l'envoi) : un objet remplacé sur le disque entre les deux appels ne serait pas redétecté.

### Corrections appliquées — lot 2 (3 décembre 2026)

- **U-4** : `utils/uploadSweep.js` (service injectable) et `scripts/sweep-uploads.js` (CLI). **Simulation par défaut**, suppression réelle uniquement avec `--apply`. Traite : envois en attente (`metadata.uploadPending`) de plus de 24 h (`--max-age-hours`), fichiers sans aucune référence, dossiers vides, puis rejeu de la file de suppression. Rapport JSON (`--json <fichier>`) et résumé console (`scanned`, `orphans`, `deleted`, `errors`) ; code de sortie `1` si une erreur est survenue.
- **U-5** : table `storage_deletion_jobs` (migration `056-storage-deletion-jobs`), `utils/deletionJobs.js`. `mediaCleanup.removeDocumentObjects` inscrit la clé quand la suppression échoue, sans faire échouer la suppression métier ; le balayage rejoue les tâches dues avec **backoff exponentiel 5 min → 24 h**, **10 tentatives**, puis abandon (`nextAttemptAt = null`). Une tâche dont le fichier est redevenu référencé est retirée sans rien supprimer.
- **Tests ajoutés** : `tests/deletion-jobs.test.js` (7 : backoff et plafond, entrée en file, pas de remise à zéro des tentatives, abandon à 10 essais, sélection des tâches dues, retrait après succès), `tests/upload-sweep.test.js` (4 : simulation sans effet, application complète, rejeu en échec repoussé, tâche abandonnée ou devenue référencée), et 2 cas dans `tests/media-cleanup.test.js` (échec → file de réessai, fichier partagé → ni suppression ni tâche).
- **Limites du lot** : le balayage des fichiers et des dossiers couvre le stockage **local**, seul supporté ; les trois dossiers de structure (`uploads/`, `private-story-media/`, `private-story-media-uploads/`) ne sont jamais retirés ; le dossier `uploads/` — où multer écrit `local/uploads/<uuid>` **pendant** la requête, avant toute fiche `MediaAsset` — est **exclu du balayage des orphelins** (un envoi en cours n'y est pas encore référencé et serait sinon supprimé), avec un test dédié ; la **planification quotidienne reste à installer** côté serveur (cron), voir §4 U-4.

**Ce qui a changé depuis le 2 décembre :** le stockage privé est **local uniquement, y compris en production** (`STORAGE_DRIVER=local` explicite, aucun stockage externe) ; les dossiers privés sont **créés au démarrage de l'API** ; les deux fabriques de clés mortes qui produisaient des clés hors `local/` ont été supprimées ; la **sauvegarde et la restauration** sont documentées et outillées (`docs/sauvegarde-restauration.md`).

---

## 2. Cartographie

**Points d'entrée (4)**

| Route | Middleware | Stockage |
|---|---|---|
| `POST /api/v1/admin/content/images` | `contentEditors`, `blockImageRateLimit` (30/min), `publicImageUpload` (multer mémoire, 8 Mo, 1 fichier, MIME `image/jpeg\|png\|webp`) | Public, dérivés WebP uniquement |
| `POST /api/v1/admin/content/media/upload-url` | `contentEditors`, `mediaUploadSchema` | Clé présignée (aucune limite de débit dédiée) |
| `POST /api/v1/admin/content/media/:id/upload` | `contentEditors`, `uploadLocalMedia` (multer disque, `getMaxDocumentBytes()`, 1 fichier) | Privé local |
| `POST /api/v1/admin/content/media/:id/complete` | `contentEditors` | Relecture serveur puis promotion de la clé |

**Points de lecture :** `/uploads/public/*` (statique, public uniquement), `/books/:slug/local-download`, `/books/:slug/sample-download`, `/downloads/:token` (jeton à usage unique), `/media-assets/:id/url`, `/media-assets/:id/file`.

**Suppression :** `DELETE /admin/content/media/:id`, plus les cascades d'histoire, livre, collection et Mystery Box (`utils/mediaCleanup.js`).

**Emplacements :** `backend/private_uploads/` (jamais statique), `backend/public_uploads/` (statique sous `/uploads/public`), `backend/assets/sample-ebook.pdf` (fixture du dépôt).

---

## 3. Ce qui est conforme (U-11)

### 3.1 À l'envoi

- **Liste blanche réelle** : images `jpeg/png/webp` uniquement (`routes/storyPlatform.js:4064`, `utils/publicImages.js:7`), **SVG exclu** ; médias restreints par `mediaUploadSchema` à `image/jpeg|png|webp`, `application/pdf`, `video/mp4|webm` (`middleware/storyValidation.js:376`), avec cohérence obligatoire entre `mediaType` et `mimeType`.
- **Vrai type vérifié sur le contenu** : `detectMimeType()` lit les octets d'en-tête (`%PDF-`, `ftyp`+`mp4`, WebM, PNG, JPEG, RIFF/WEBP) et `mediaUploadMatches()` exige l'égalité stricte avec le type déclaré **et** la cohérence avec `mediaType`. Un exécutable ou un script ne correspond à aucune signature → `400 INVALID_UPLOAD`.
- **Double contrôle** : à l'envoi local (`/upload`), puis de nouveau à la finalisation (`/complete` relit le fichier et recompare `ContentType`, `DetectedContentType` et la taille). La structure du PDF, elle, n'est vérifiée qu'une fois : à l'envoi (où il est aussi réécrit).
- **Limites** : 1 fichier par requête sur les deux envois multer, `STORAGE_MAX_UPLOAD_BYTES` = 20 Mo, 5 Mo par couverture / 8 Mo par illustration, 30 images par minute.
- **Noms générés** : `crypto.randomUUID()` pour multer, les variantes d'image et les clés de stockage (`local/private-story-media/<uuid>`). Le nom d'origine ne vit qu'en métadonnée d'affichage ou dans l'en-tête `Content-Disposition` assaini.
- **Aucun chemin utilisateur** : `localStoragePath()` résout la clé sous la racine et refuse `..`, les chemins absolus et la racine elle-même ; les clés viennent toujours du serveur.
- **Images** : `sharp` applique l'orientation EXIF (`rotate()`), redimensionne, convertit en WebP qualité 80, **ne recopie aucune métadonnée** (aucun `withMetadata()` : EXIF, GPS et profils sont perdus) et n'écrit jamais l'original. Placeholder flou et visuel social inclus.

### 3.2 Au stockage et à la lecture

- **Hors du dossier public** : un seul montage statique existe (`index.js:116`), il pointe sur `backend/public_uploads`. Vérifié en HTTP le 3 décembre sur l'app réelle : `../`, `%2f`, `%5c`, `/private_uploads/...`, `/uploads/private_uploads/...`, `/assets/...` renvoient tous **404** (une vraie couverture renvoie 200 pour servir de témoin).
- **Accès contrôlé** : `/media-assets/:id/file` exige une clé `local/`, la confirmation de politique de représentation et `canAccessMedia` ; `/media-assets/:id/url` applique les mêmes contrôles ; les PDF passent par `consumeDownloadToken` (jeton haché, verrou, usage unique, 300 s) ou `canAccessBook` + quota de téléchargement. `/downloads/:token` vérifie aussi que le livre est visible (non archivé et publié) avant de consommer le jeton : un lien valide pour une fiche archivée répond `404` sans débiter le quota, tandis qu’un lien invalide, expiré ou révoqué répond toujours `403` d’abord.
- **Liens courts** : les fichiers privés ne sortent jamais du serveur ; les routes renvoient une URL interne courte (`/books/:slug/local-download`, `/downloads/:token`, `/media-assets/:id/file`) et `res.download` force `attachment` et le type.
- **En-têtes** : `helmet()` global (`X-Content-Type-Options: nosniff`), `res.download` pose `Content-Disposition: attachment`, les réponses privées portent `Cache-Control: private, no-store`.

### 3.3 Cycle de vie et sauvegarde

- **Suppression physique** : `mediaCleanup` prend un instantané avant suppression, compte les références restantes (public et privé) et **ne supprime jamais un fichier dont il ne peut pas prouver qu'il est inutilisé**. Branché sur les suppressions d'histoire, de livre, de collection, de Mystery Box et sur `DELETE /admin/content/media/:id`. Un échec de suppression n'est plus perdu : la clé entre dans `storage_deletion_jobs` et le balayage la rejoue (backoff 5 min → 24 h, 10 tentatives).
- **Sauvegarde** : `docs/sauvegarde-restauration.md` + `scripts/backup-private-data.js` et `scripts/restore-private-data.js` (dossier daté, manifeste SHA-256, restauration vérifiée). Testé de bout en bout le 3 décembre.

---

## 4. Écarts détaillés

### U-1 — Aucun quota par utilisateur (élevée)

Seules des limites **par requête** existent. Aucun total n'est vérifié : un compte éditeur peut créer des médias en boucle et remplir le disque. `POST /admin/content/media/upload-url` n'a **aucun limiteur de débit** propre (contrairement à `/admin/content/images`, 30/min).

Point à noter : `MediaAsset` n'a **aucune colonne de taille** (`models/storyPlatform.js:400-414`) et la finalisation ne conserve pas la taille du fichier — elle n'apparaît que dans le journal d'audit. Un quota ne peut donc pas être calculé en l'état : il faut d'abord persister la taille.

**Correctif proposé** : persister `size` (migration ajoutant une colonne, ou `metadata.size` écrit à `/upload` depuis `req.file.size` et à `/complete` depuis `metadata.ContentLength`), puis `STORAGE_USER_QUOTA_BYTES` (défaut 500 Mo), somme des `MediaAsset` de l'utilisateur vérifiée **avant** de délivrer une URL présignée et avant chaque envoi local ; réponse `413 STORAGE_QUOTA_EXCEEDED` avec le restant ; limiteur sur `upload-url` (60/h par compte). Les fichiers déjà stockés n'ont pas de taille enregistrée : prévoir une reprise (lecture des métadonnées du fichier) ou un quota applicable aux seuls nouveaux envois.

**Tests à ajouter** : quota dépassé sur `/upload-url` et sur `/upload` → 413, aucun fichier écrit ; quota à la limite exacte → accepté.

### U-2 — PDF non validés structurellement, aucune compression (élevée)

`detectMimeType()` ne teste que les 5 premiers octets. Un fichier commençant par `%PDF-` mais tronqué, corrompu ou contenant du JavaScript embarqué est accepté, stocké et **servi tel quel** aux lecteurs. Aucune compression ni vérification de lisibilité, alors que la consigne les demande. Aucune dépendance PDF n'est installée (`pdf-lib` absent de `package.json`).

**Correctif proposé** :
1. Contrôle minimal sans dépendance : taille > 1 Ko, `startxref` et `%%EOF` présents dans les 2 derniers Ko.
2. Contrôle structurel : `pdf-lib` (`PDFDocument.load(buffer, { ignoreEncryption: false })`) ; refus des PDF illisibles ou chiffrés non supportés.
3. Compression : réécriture via `pdf-lib` quand le gain dépasse 5 %, sans perte de qualité.
4. Erreur claire `422 INVALID_PDF` (« PDF illisible ou corrompu. Réexportez le fichier. »).

**Tests à ajouter** : PDF tronqué refusé, PDF valide accepté, PDF chiffré refusé, gain de compression appliqué sur un PDF verbeux.

### U-3 — Antivirus absent (moyenne)

Aucune trace de `clamav`/`clamscan`. Les PDF et vidéos déposés par les éditeurs sont ensuite distribués aux lecteurs.

**Correctif proposé** : `CLAMAV_ENABLED=true` + `clamdscan --no-summary` sur le fichier temporaire, refus `422 FILE_INFECTED` avec message neutre, `503 SCAN_UNAVAILABLE` si le moteur est indisponible (jamais d'acceptation silencieuse). Désactivé par défaut.

**Tests à ajouter** : fichier EICAR refusé, moteur absent → 503, fonctionnalité désactivée → comportement inchangé.

### U-4 — Aucun balayage des orphelins (moyenne)

Deux fuites structurelles : les **envois abandonnés** (`private-story-media-uploads/<uuid>` créés par une URL présignée ou un `upload-url` jamais finalisé) et les **fichiers orphelins** (suppression de ligne hors routes prévues, comptage de références en échec). Aucune tâche planifiée, aucun mode simulation, aucun rapport.

**Appliqué le 3 décembre 2026** (`utils/uploadSweep.js`, `scripts/sweep-uploads.js`) :
1. **simulation par défaut** ; suppression réelle uniquement avec `--apply` ;
2. envois en attente (`metadata.uploadPending`) de plus de 24 h (`--max-age-hours`) : objet **et** fiche supprimés ;
3. fichiers du stockage sans aucune référence (`MediaAsset.storageKey`, `metadata.uploadKey`, `Book.fileStorageKey`, `Book.previewFileKey`, `Book.bookFiles[*].key`) : jamais supprimés si une référence existe ou si une tâche de suppression est déjà programmée ;
4. dossiers vides retirés, sauf les trois dossiers de structure recréés au démarrage ;
5. rapport JSON (`--json <fichier>`) et résumé console (`scanned`, `orphans`, `deleted`, `errors`), code de sortie `1` en cas d'erreur — le rapport doit être écrit **hors du dossier de stockage** : un `--json` qui pointerait dedans est **refusé** (`REPORT_INSIDE_STORAGE`, code de sortie `2`, message explicite) avant toute suppression, au lieu d'être simplement déconseillé ;
6. la planification quotidienne **reste à installer** : `node scripts/sweep-uploads.js --apply --json <fichier>` (cron, une fois par jour).

**Limite** : le listing des fichiers est implémenté pour le stockage local, seul supporté.

**Tests** : `tests/upload-sweep.test.js` (4 cas).

### U-5 — Pas de file de réessai des suppressions (moyenne)

`mediaCleanup.report()` journalise et continue : si le disque est verrouillé au moment de la purge, le fichier reste orphelin sans nouvelle tentative. Aucune table de travail n'existe.

**Appliqué le 3 décembre 2026** : table `storage_deletion_jobs` (`storageKey` unique, `attempts`, `nextAttemptAt`, `lastError`, `source`), `utils/deletionJobs.js`. `mediaCleanup.removeDocumentObjects` inscrit la clé à chaque échec, sans faire échouer la suppression métier ; le balayage rejoue les tâches dues avec backoff exponentiel 5 min → 24 h, 10 tentatives, puis `nextAttemptAt = null` (abandonnée, jamais rejouée). Une nouvelle panne met à jour la tâche sans remettre les tentatives à zéro.

**Tests** : `tests/deletion-jobs.test.js` (7 cas) et `tests/media-cleanup.test.js` (échec → file, fichier partagé → rien).

### U-6 — Sauvegarde (résolu)

Traité par `docs/sauvegarde-restauration.md`, `scripts/backup-private-data.js` et `scripts/restore-private-data.js`, avec test de restauration documenté. Reste à faire côté exploitation : **planifier** la tâche (commande fournie) et mettre en place la **copie hors site**.

### U-7 — `inline` pour tous les médias privés (moyenne)

`GET /media-assets/:id/file` renvoie `Content-Disposition: inline` **quel que soit le type** (`routes/storyPlatform.js:1488`). Un PDF contenant du JavaScript s'ouvre donc dans le lecteur du navigateur, sur l'origine de l'API. `nosniff` empêche l'interprétation HTML mais pas l'exécution dans le lecteur PDF.

**Correctif proposé** : `inline` uniquement pour `image/*` et `video/*`, `attachment` pour `application/pdf` et tout autre type.

**Tests à ajouter** : en-tête vérifié par type sur `/media-assets/:id/file`.

### U-8 — Détection vidéo permissive (faible)

`ftyp` à l'offset 4 suffit : n'importe quel conteneur ISO BMFF (audio, image HEIF, fichier arbitraire) est classé `video/mp4`. Pas de transcodage ni de validation du flux.

**Correctif proposé** : vérifier la marque (`isom`, `mp41`, `mp42`, `avc1`, `iso2`) et la présence d'une piste vidéo si `ffprobe` est disponible ; sinon documenter la limite.

**Tests à ajouter** : conteneur non-MP4 refusé, MP4 valide accepté.

### U-9 — Résidus d'un autre projet (faible, partiellement corrigé)

Les fabriques mortes `createDocumentKey()` et `createUploadKey()` (clés hors `local/`) ont été **supprimées** le 3 décembre. Restent `PUBLIC_REFERENCE_FIELDS` qui référence `Tender`, `Document`, `Product`, et les tables héritées `documents` / `tenders` (0 ligne constatée en base de dev).

**Correctif proposé** : retirer les entrées non utilisées et, après sauvegarde, supprimer les tables vides si aucun déploiement ne les utilise.

### U-10 — Photos de retour non purgées (faible)

`ReturnRequest.photos` contient des URLs publiques, mais aucune purge n'accompagne la suppression d'un retour (contrairement aux histoires et livres). À trancher : conservation (preuve) ou purge.

### Aucune suppression de compte n'existe

La consigne couvre la suppression d'un compte. Le dépôt n'expose **aucune route de suppression de compte** : il n'y a donc ni cascade de fichiers, ni purge à corriger aujourd'hui, mais ce point devra être prévu si la fonctionnalité est ajoutée.

### U-12 — Couverture des tests d'attaque (moyenne)

`tests/attack/api-attacks.attack.js` couvre l'essentiel des attaques d'envoi (fichier texte renommé, fichier géant, nom `../evil.png`). Depuis le 7 décembre 2026, `npm test` l'enchaîne après la suite principale (**531 + 38 = 569 tests**, exit 0) : la suite crée sa propre base jetable et la supprime. Elle reste aussi exécutable seule par **`npm run test:attack`** dans `backend/`.

**Comblé le 3 décembre (section 10)** :
- `10.1` accès croisé à `/media-assets/:id/file` : un lecteur sans droit et un visiteur reçoivent 403, le lecteur avec droit reçoit le PDF.
- `10.2` jeton de téléchargement rejoué : le second appel est refusé, un seul `DownloadLog` est écrit.
- `10.3` PDF corrompu : `422 INVALID_PDF`, dépôt non finalisé et aucun fichier écrit.
- `10.4` suppression en cascade vérifiée **sur disque** : le fichier privé et la ligne `MediaAsset` disparaissent avec l'histoire.

Le harnais isole désormais le stockage privé dans un dossier temporaire (plus aucun écrit dans `backend/private_uploads`). Le quota, lui, est couvert par `tests/media-quota-routes.test.js`.

---

## 5. Tests existants sur le périmètre

| Fichier | Couverture |
|---|---|
| `tests/attack/api-attacks.attack.js` | 38 attaques HTTP (auth, rôles, IDOR, panier/paiement, webhook, envois 8.1–8.3, fichiers privés 10.1–10.4, force brute, concurrence d'avis) — **38/38 le 7 décembre**, via `npm test` ou `npm run test:attack` |
| `tests/document-storage.test.js` | Clés `local/`, refus de tout pilote distant, formulaire local, cycle local, faux PDF, dossiers au démarrage — **6/6** |
| `tests/public-images.test.js` | Formats, métadonnées supprimées, tailles |
| `tests/media-cleanup.test.js` | Références partagées, non-suppression, mise en file des suppressions en échec |
| `tests/upload-sweep.test.js` | Envois abandonnés, orphelins, dossiers vides, rejeu des suppressions, exclusion du dossier `uploads/` (multer en cours), refus du rapport `--json` dans le stockage (fonction + CLI) — **7/7** |
| `tests/deletion-jobs.test.js` | Backoff 5 min → 24 h, entrée en file, abandon à 10 essais — **7/7** |
| `tests/media-reference-registry.test.js` | Registre des champs de référence |
| `tests/download-quota-routes.test.js` | Quota et routes de téléchargement |
| `tests/book-files.test.js` | Résolution des PDF par langue |
| `tests/write-route-guards.test.js` | Gardes d'écriture |

---

## 6. Plan de correction par lots (à valider)

| Lot | Contenu | Tests | Risque |
|---|---|---|---|
| **1 — Envoi** ✅ | `attachment` pour les PDF (U-7), validation PDF structurelle + compression (U-2), quota utilisateur + limiteur `upload-url` (U-1) | En-têtes par type, PDF tronqué/chiffré refusé, quota → 413 | Appliqué le 3 décembre |
| **2 — Cycle de vie** ✅ | `scripts/sweep-uploads.js` `--dry-run/--apply`, table `storage_deletion_jobs`, branchement dans `mediaCleanup` (U-4, U-5) | Dry-run sans effet, orphelin supprimé, échec rejoué | Appliqué le 3 décembre |
| **3 — Durcissement** | Restriction `ftyp` (U-8), RCP/tables héritées (U-9), décision sur les photos de retour (U-10) | Vidéo non-MP4 refusée, exports nettoyés | Faible |
| **4 — Optionnel** | ClamAV (U-3) | EICAR refusé, moteur absent → 503 | Faible |
| **5 — Tests** | Brancher la suite d'attaque (U-12) et ajouter les 6 cas manquants | Accès croisé 403/404, cascade fichiers absente du disque, jeton rejoué refusé | Nul |

**Ordre conseillé :** 1 puis 2 (les deux touchent le cycle de vie du fichier), 5 en continu, 3 et 4 ensuite.

---

## 7. Vérifications exécutées pour cet audit

- Suite d'attaque HTTP complète : **33/33** (`node --test --test-force-exit tests/attack/api-attacks.attack.js`), base jetable, aucune donnée du projet touchée.
- Tests du stockage privé : **6/6** (`node --test tests/document-storage.test.js`).
- Contrôles HTTP de non-exposition des dossiers privés et `assets` : 8/8 (traversées `../`, `%2f`, `%5c`, chemins directs).
- Inventaire des clés en base de dev : `books.fileStorageKey` (1), `books.previewFileKey` (0), `media_assets.storageKey` (4), `documents.storageKey` (0) — **aucune valeur hors de `local/` ou `builtin:`**.

## 8. Limites de cet audit

- Analyse **statique** complétée par les suites existantes : aucun fichier réel n'a été envoyé à un antivirus (il n'y en a pas), aucune mesure de performance sur des PDF de 20 Mo.
- Les contrôles d'exploitation (serveur de fichiers devant l'API, sauvegarde planifiée, copie hors site) ne sont pas dans le dépôt : à vérifier côté serveur.
- La suite d'attaque laisse parfois une base `aistories_attack_http_*` si elle est interrompue (aucune résiduelle après l'exécution du 3 décembre) ; à supprimer manuellement le cas échéant.
- Aucune correction de code n'a été appliquée dans ce lot : le plan du §6 attend validation.
