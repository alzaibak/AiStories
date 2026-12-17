# Sauvegardes

Carte complète du dispositif (chaîne, dossiers, fichiers, variables) :
[`archivage.md`](archivage.md). Cette page détaille les procédures.

Une migration peut supprimer des données. `npm run migrate` prend donc une copie
**avant** toute migration en attente, et refuse de continuer si la copie échoue :

```powershell
npm run db:backup --prefix backend          # copie locale de la base (--db-only)
npm run migrate --prefix backend            # copie locale, puis migration
```

La copie avant migration est **locale** : un `aiStories-<date>.sql` dans
`~/ai-stories-secrets/aistories-backups/`. Elle n'attend ni rclone ni le réseau.
La copie hors site du jour reste faite par `npm run db:backup:all` à 03:00.

## 1. Réglages

| Réglage | Fichier | Défaut |
| --- | --- | --- |
| Dossier des copies | `backend/.env` : `BACKUP_DIRECTORY` | `~/ai-stories-secrets/aistories-backups/` |
| Chemin de `mysqldump` | `backend/.env` : `MYSQLDUMP_PATH` | `PATH`, sinon `C:\Program Files\MySQL\<version>\bin` |
| Durée des dumps | `BACKUP_RETENTION_DAYS` | 14 jours |
| Durée des archives | `BACKUP_FILES_RETENTION_DAYS` | 56 jours |
| Copie hors site | `BACKUP_RCLONE_REMOTE` | vide = pas de copie distante |

- Sans réglage, les fichiers vont dans `~/ai-stories-secrets/aistories-backups/`,
  hors du projet.
- Le mot de passe MySQL passe par un fichier d'options temporaire, jamais par la
  ligne de commande.
- Ne pas laisser `BACKUP_SKIP_FILES=true` dans un `.env` de production : cela
  supprime l'archive des documents.

## 2. Base MySQL

- Fichier : `~/ai-stories-secrets/aistories-backups/aiStories-AAAAMMJJ-HHMMSS.sql`
  (`mysqldump`, une instruction par table, caractères utf8mb4).
- Le dump ne contient pas de `CREATE DATABASE` : il peut viser n'importe quel nom.

Restaurer dans une base jetable d'abord (Windows, depuis la racine) :

```powershell
mysql --host localhost --port 3306 --user root --password --execute "CREATE DATABASE essai_restauration"
cmd /c "mysql --host localhost --port 3306 --user root --password essai_restauration < C:\Users\<vous>\ai-stories-secrets\aistories-backups\aiStories-AAAAMMJJ-HHMMSS.sql"
```

Vérifier ensuite avec `mysql` : nombre de tables (`SHOW TABLES`) et, table par
table, nombre de lignes. Puis `DROP DATABASE essai_restauration;`.

Restaurer sur la base de production **remplace** les données actuelles : arrêter
l'API, prendre une copie de l'état actuel, puis importer.

## 3. Sur un VPS Linux

Les chemins Windows n'existent pas. Renseigner les dossiers dans `.env` :

```dotenv
# backend/.env
BACKUP_DIRECTORY=/var/backups/aistories
MYSQLDUMP_PATH=/usr/bin/mysqldump
```

```bash
sudo mkdir -p /var/backups/aistories
sudo chown aistories:aistories /var/backups/aistories
sudo chmod 700 /var/backups/aistories
```

Un fichier sur le VPS ne protège pas d'une perte du VPS (disque, suppression du
serveur). `npm run db:backup:all` fait déjà la copie hors site et la purge des deux
côtés : ne pas ajouter un second `rclone copy` en cron, les deux se contrediraient.

Sur le VPS, le remote se crée une seule fois, sous l'utilisateur qui lance le cron :

```bash
rclone config create b2backup b2 account <keyID> key <applicationKey>
rclone config create b2crypt crypt remote b2backup:<bucket> \
  filename_encryption standard directory_name_encryption true \
  password "$(rclone obscure '<mot de passe>')" \
  password2 "$(rclone obscure '<sel>')"
```

Le fichier va dans `~/.config/rclone/rclone.conf`. Garder aussi le mot de passe du
chiffrement dans un gestionnaire de mots de passe, sinon les copies du bucket ne se
relisent pas après une perte du VPS.

## 4. Copie quotidienne automatique

`npm run db:backup:all` fait trois choses :

1. copie la **base** (`mysqldump`), **chaque jour** ;
2. archive les **documents et les secrets** : `fichiers-<date>.tar.gz` avec
   `backend/private_uploads/`, `backend/public_uploads/`, `backend/data/`,
   `backend/.env` et `.env.local`, **une fois par semaine** (dimanche par défaut) ;
3. purge : `*.sql` au-delà de `BACKUP_RETENTION_DAYS` (14 jours), `*.tar.gz`
   au-delà de `BACKUP_FILES_RETENTION_DAYS` (56 jours, soit 8 archives).

Le code de sortie vaut 1 si une copie échoue.

### Documents et `.env`

- `--files` force l'archive : `node scripts/backup-all.cjs --files`.
- `BACKUP_SKIP_FILES=true` la saute (déconseillé).
- Un `.env` modifié après l'archive met jusqu'à 7 jours à être protégé : forcer
  `--files` après un changement de secret.

### Alerte en cas d'échec

Trois signaux, du plus fin au plus visible :

1. ligne `[ALERTE]` dans `~/ai-stories-secrets/backup.log` ;
2. `backup-status.json` : `ok: false` et la liste des problèmes ;
3. `npm run db:backup:status` (code 1) et `GET /api/v1/health/backup` (503 ; session `ADMIN` ou `SUPER_ADMIN` requise, 401/403 sinon).

`GET /api/v1/health/backup` est réservé aux rôles `ADMIN` et `SUPER_ADMIN` (`authenticate` + `allowRoles`) et répond avec `Cache-Control: private, no-store` : 200 si la copie est fraîche, 503 sinon. `GET /api/v1/health` reste public.

E-mail facultatif : `BACKUP_ALERT_EMAIL` et un SMTP (`SMTP_HOST`, `SMTP_PORT`,
`SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`). Un échec d'envoi ne change pas le code
de sortie. Gmail refuse au-delà du quota quotidien (`550 5.4.5`) : le journal, le
statut et l'API restent les signaux fiables.

### Copie hors site (rclone)

```dotenv
BACKUP_RCLONE_REMOTE=b2crypt:
```

Le script ajoute `aistories/` : les fichiers arrivent dans `b2crypt:aistories/`.
Il envoie `*.sql` et `*.tar.gz`, puis supprime sur le distant ce qui dépasse les
durées locales, puis lance `rclone cleanup` **sur `b2crypt:aistories` seulement**
pour effacer les versions cachées B2 (facturées). Les versions cachées de
`b2crypt:etendering` et `b2crypt:dons` ne sont pas touchées. Si le remote n'est pas de type `crypt`, un avertissement le signale :
les `.env` de l'archive seraient lisibles chez le fournisseur.

### Changer de bucket ou de clé

1. Créer le nouveau bucket et la nouvelle clé B2.
2. Recréer `b2backup` puis `b2crypt` (`rclone config`).
3. Modifier `BACKUP_RCLONE_REMOTE` si le nom du remote change.
4. Lancer `node scripts/backup-all.cjs --files` et vérifier `ok: true`.
5. Supprimer l'ancien bucket seulement après une restauration d'essai réussie.

### Chiffrement des copies hors site

Le remote `crypt` chiffre le contenu **et** les noms de fichiers. Le mot de passe et
le sel (`password`, `password2`) ne vont ni dans le dépôt, ni dans l'archive, ni
dans `backend/.env`. Perdus, les copies du bucket sont illisibles.

### Restaurer depuis le bucket chiffré

C'est la preuve qui compte : le disque local peut brûler.

```bash
rclone copy b2crypt:aistories ./restauration --include "*.sql" --include "*.tar.gz"
```

1. Importer le `.sql` dans une base jetable, comparer tables et lignes.
2. Extraire l'archive : `tar -xzf fichiers-<date>.tar.gz -C restauration`.
3. Comparer les documents : `diff -r backend/private_uploads restauration/backend/private_uploads`.
4. Comparer les données locales : `diff -r backend/data restauration/backend/data`.
5. Comparer les `.env` par SHA-256, jamais à l'œil :
   `sha256sum backend/.env restauration/backend/.env`.
6. `rclone md5sum` ne marche pas à travers un remote `crypt` : comparer taille,
   contenu restauré et SHA-256 des fichiers extraits.
7. Supprimer la base jetable et le dossier de restauration.

## 5. Ce que la copie ne couvre pas

- Le code et les dépendances : ils viennent de Git et de `npm ci`.
- `rclone.conf` : sans lui, les copies du bucket ne se lisent pas.
- Les versions cachées du fournisseur au-delà de `rclone cleanup` : vérifier la
  taille du bucket de temps en temps.
