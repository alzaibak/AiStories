# Archivage : carte complète

Tout ce que produit la copie automatique, où cela va, et quelle variable change
quoi. Les procédures détaillées (restauration, B2, alerte) sont dans
[`sauvegardes.md`](sauvegardes.md).

## 1. Chaîne d'exécution

```
Planificateur de tâches Windows — « AI stories - copie des bases », 03:00, compte SYSTEM
└─ deploy/windows/backup-task.cmd        chemins absolus : node, rclone, MySQL, dossiers
    └─ scripts/backup-all.cjs            une exécution = un jeu de copies
        ├─ mysqldump  base aiStories  → aistories-backups/aiStories-<date>.sql
        ├─ tar        dimanche        → aistories-backups/fichiers-<date>.tar.gz
        │                                 backend/private_uploads/
        │                                 backend/public_uploads/
        │                                 backend/data/
        │                                 backend/.env, .env.local
        ├─ purge locale                .sql > 14 j, .tar.gz > 56 j
        ├─ rclone copy                 → b2crypt:aistories
        ├─ rclone delete + cleanup     âge sur le distant, versions cachées B2
        ├─ backup-status.json          résultat de l'exécution
        └─ e-mail                      seulement si une étape échoue
```

Contrôle, sans lire le journal :

```
npm run db:backup:status            code 0 / 1 / 2
GET /api/v1/health/backup           200 / 503 (session ADMIN/SUPER_ADMIN ; 401/403 sinon)
schtasks /Query /TN "AI stories - copie des bases" /FO LIST
```

`GET /api/v1/health/backup` exige une session `ADMIN` ou `SUPER_ADMIN` (`authenticate` + `allowRoles`) : **401** sans jeton, **403** pour les autres rôles. La réponse est envoyée avec `Cache-Control: private, no-store` ; `GET /api/v1/health` reste public.

## 2. Dossiers et fichiers

### Sur le poste, hors du projet

Dossier de base : `~/ai-stories-secrets` (`C:\Users\<vous>\ai-stories-secrets`).

| Chemin | Contenu | Durée |
| --- | --- | --- |
| `backup.log` | journal de chaque exécution, lignes `[ALERTE]` en cas d'échec | grossit, à vider de temps en temps |
| `backup-status.json` | dernier résultat : `ok`, heure, remote, problèmes | écrasé à chaque exécution |
| `aistories-backups/aiStories-<date>.sql` | base MySQL (≈ 550 Ko) | 14 jours |
| `aistories-backups/fichiers-<date>.tar.gz` | documents, `backend/data/` et `.env` (≈ 4,8 Mo) | 56 jours |

### Sur Backblaze B2

Bucket privé partagé avec les autres projets, atteint seulement à travers le
remote chiffré `b2crypt`. Backblaze voit des noms illisibles.

| Chemin déchiffré | Contenu | Durée |
| --- | --- | --- |
| `b2crypt:aistories/*.sql` | copies des dumps | 14 jours |
| `b2crypt:aistories/fichiers-*.tar.gz` | copies des archives | 56 jours |
| `b2crypt:etendering/…`, `b2crypt:dons/…` | autres projets : jamais touchés | — |

Chaque suppression laisse une version cachée chez B2 ; `rclone cleanup` les efface
à chaque exécution, sur `b2crypt:aistories` seulement.

### Dans le dépôt

| Fichier | Rôle |
| --- | --- |
| `scripts/backup-all.cjs` | dump, archive, purge, envoi, statut, e-mail |
| `scripts/backup-status.cjs` | contrôle du matin (`npm run db:backup:status`) |
| `deploy/windows/backup-task.cmd` | lanceur de la tâche SYSTEM (chemins absolus) |
| `deploy/windows/install-backup-task.cmd` | enregistre la tâche, à lancer en administrateur |
| `backend/services/backupHealth.js` | lit le statut pour l'API |
| `backend/index.js` | route `GET /api/v1/health/backup`, réservée à `ADMIN`/`SUPER_ADMIN` (`Cache-Control: private, no-store`) |
| `docs/sauvegardes.md` | procédures : B2, chiffrement, restauration, alerte |
| `docs/archivage.md` | cette carte |

## 3. Variables

Une variable vide est ignorée : la valeur de `backend/.env` s'applique alors.

| Variable | Réglée dans | Défaut | Effet |
| --- | --- | --- | --- |
| `MYSQL_DATABASE`, `MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_USER`, `MYSQL_PASSWORD` | `backend/.env` | — | base sauvegardée |
| `BACKUP_DIRECTORY` | `backend/.env` | `~/ai-stories-secrets/aistories-backups` | dossier des dumps et des archives |
| `MYSQLDUMP_PATH` | `backend/.env` | `mysqldump` du `PATH`, sinon `C:\Program Files\MySQL\<version>\bin` | binaire `mysqldump` |
| `BACKUP_RETENTION_DAYS` | `backend/.env` | `14` | âge des dumps avant purge, locale et distante |
| `BACKUP_FILES_RETENTION_DAYS` | `backend/.env` | `56` | âge des archives avant purge |
| `BACKUP_FILES_WEEKDAY` | `backend/.env` | `0` (dimanche) | jour de l'archive ; `--files` la force |
| `BACKUP_FILES_NOW` | environnement | vide | `true` = archive tout de suite |
| `BACKUP_SKIP_FILES` | `backend/.env` | vide | `true` = pas d'archive du tout |
| `STORAGE_LOCAL_DIRECTORY` | `backend/.env` | `backend/private_uploads` | dossier privé ajouté à l'archive |
| `BACKUP_RCLONE_REMOTE` | `backend/.env` | vide | copie hors site ; valeur attendue : `b2crypt:` |
| `BACKUP_ALERT_EMAIL` | `backend/.env` | vide | adresse prévenue en cas d'échec |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, `SMTP_SECURE` | `backend/.env` | — | envoi de l'alerte |
| `BACKUP_STATUS_FILE` | environnement | `~/ai-stories-secrets/backup-status.json` | fichier de statut, utile sous SYSTEM |
| `BACKUP_LOG_FILE` | environnement | dossier du statut + `backup.log` | chemin du journal cité dans l'e-mail |
| `BACKUP_STATUS_MAX_AGE_HOURS` | environnement | `26` | au-delà, la copie est jugée absente |
| `--db-only` (option) | ligne de commande | absente | dump local seul, sans archive ni envoi : copie avant migration (`npm run db:backup`, appelée par `npm run migrate`) |
| `RCLONE_CONFIG` | environnement | `%APPDATA%\rclone\rclone.conf` | configuration rclone (clé B2, remote chiffré) |

Dans `rclone.conf`, deux sections : `b2backup` (`account`, `key`) pour la clé B2,
et `b2crypt` (`remote`, `password`, `password2`) pour le chiffrement.

## 4. Contenu exact de l'archive

`fichiers-<date>.tar.gz` contient, à la racine du projet :

- `backend/private_uploads/` : PDF vendus et médias privés des histoires ;
- `backend/public_uploads/` : couvertures et images publiques ;
- `backend/data/` : nom de la boutique, mentions légales et pages légales ;
- `backend/.env` et `.env.local` : mots de passe de base, clés Stripe, secrets SMTP.

Mesure sur ce projet : 108 entrées, 4,8 Mo.

## 5. Ce qui n'est jamais copié

- Le code, `node_modules`, `dist` : ils viennent de Git et de `npm ci`.
- `rclone.conf` : hors archive, hors bucket. Sans lui, les copies chiffrées du
  bucket ne se lisent pas.
- `backend/backups/` : l'ancien dossier local, remplacé par `~/ai-stories-secrets`.

## 6. Codes et messages

| Signal | Sens |
| --- | --- |
| `[ALERTE]` dans `backup.log` | une étape a échoué |
| `backup-status.json` `"ok": false` | dernier échec, avec la liste des problèmes |
| `db:backup:status` code `0` | copie récente et réussie |
| `db:backup:status` code `1` | échec, ou aucune copie depuis plus de 26 h |
| `db:backup:status` code `2` | aucun statut : la tâche n'a jamais tourné |
| `GET /api/v1/health/backup` `200` | copie récente et réussie (session `ADMIN`/`SUPER_ADMIN`) |
| `GET /api/v1/health/backup` `503` | `failed`, `stale`, `missing` ou `unreadable` (session `ADMIN`/`SUPER_ADMIN`) |
| `GET /api/v1/health/backup` `401` / `403` | sans session / rôle non administrateur (`READER`, `EDITOR`) |
