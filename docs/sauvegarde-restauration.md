# Sauvegarde et restauration des données privées

**Date :** 3 décembre 2026
**Périmètre :** `backend/private_uploads` (PDF vendus, médias d'histoire privés), `backend/data` (nom de la boutique, mentions légales, pages légales) et la base MySQL, vers un disque local.
**Constats traités :** U-6 de [`docs/uploads.md`](./uploads.md) (aucune sauvegarde documentée) et la dépendance au stockage local actée dans [`README.md`](../README.md) (stockage local uniquement).

> Ce document décrit le script local `backend/scripts/backup-private-data.js`. La chaîne automatique (tâche 03:00, archive des secrets, copie hors site chiffrée, alerte) est décrite dans [`docs/archivage.md`](./archivage.md) et [`docs/sauvegardes.md`](./sauvegardes.md).

---

## 1. Pourquoi c'est critique

Depuis que le stockage privé est local par défaut, `backend/private_uploads` est le **seul** endroit où vivent les PDF achetés et les médias privés des histoires. Une perte de ce dossier ou de la base est irréversible : ni les fichiers ni les droits d'accès ne peuvent être reconstruits.

Ce que couvre la procédure :

| Élément | Contenu | Sauvegardé |
|---|---|---|
| `backend/private_uploads/` | PDF d'ebooks, images et vidéos privées | Oui, avec empreinte SHA-256 par fichier |
| `backend/data/` | Nom de la boutique, mentions légales et pages légales | Oui, avec empreinte SHA-256 par fichier |
| Base MySQL (`MYSQL_DATABASE`) | Comptes, droits de téléchargement, commandes, contenus | Oui, dump `mysqldump` |
| `backend/assets/sample-ebook.pdf` | Ebook de démonstration intégré | Non nécessaire (fichier du dépôt) |
| `backend/public_uploads/` | Couvertures et images publiques | **Non** — à copier séparément si les couvertures uploadeées sont importantes |
| Fichiers `.env` | Secrets (Stripe, SMTP, base) | **Non** — à conserver dans un coffre séparé |

> Le `.env` n'est volontairement jamais inclus : il contient les secrets. Conservez-en une copie chiffrée hors du serveur, sinon une restauration laissera l'application inutilisable (pas de mot de passe MySQL, pas de clés Stripe).

---

## 2. Prérequis

- Node.js (déjà requis par le backend).
- Le client MySQL `mysqldump` (et `mysql` pour restaurer). Le script le cherche dans l'ordre : variable d'environnement, `PATH`, puis emplacements Windows courants (MySQL Installer, XAMPP, WampServer).
- Un disque de destination **différent** du disque du stockage privé, avec au moins 3× la taille de `private_uploads` + celle de la base.
- Les dépendances du backend installées (`npm ci` dans `backend/`).

Sur cette machine, `mysqldump` est détecté automatiquement dans `C:\Program Files\MySQL\MySQL Server 8.0\bin`.

---

## 3. Configuration (`backend/.env`)

```dotenv
# Racine des dossiers datés. Par défaut : backend/backups (ignoré par git).
BACKUP_DIRECTORY=D:\sauvegardes\ai-stories

# Facultatif : clients MySQL hors du PATH.
# MYSQLDUMP_PATH=C:\Program Files\MySQL\MySQL Server 8.0\bin\mysqldump.exe
# MYSQL_CLIENT_PATH=C:\Program Files\MySQL\MySQL Server 8.0\bin\mysql.exe
```

La sauvegarde lit la base via `MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_DATABASE`, `MYSQL_USER`, `MYSQL_PASSWORD` et les fichiers via `STORAGE_LOCAL_DIRECTORY` (défaut `backend/private_uploads`). Le mot de passe n'apparaît jamais sur la ligne de commande : le script écrit un fichier d'options temporaire, supprimé à la fin.

---

## 4. Sauvegarde

### 4.1 Commande

```bash
cd backend
node scripts/backup-private-data.js
```

Chaque exécution crée un dossier daté `ai-stories-AAAAMMJJ-HHMMSS` :

```
D:\sauvegardes\ai-stories\ai-stories-20261203-100358\
├── database.sql          # dump mysqldump (CREATE TABLE + INSERT)
├── manifest.json         # inventaire + empreintes SHA-256
├── data\                 # copie exacte de backend/data (si présent)
└── private_uploads\      # copie exacte du stockage privé
    ├── private-story-media\<uuid>
    ├── private-story-media-uploads\
    └── uploads\
```

Ces trois sous-dossiers (`private-story-media`, `private-story-media-uploads`, `uploads`) sont créés automatiquement au démarrage de l'API, qui journalise `Stockage privé local prêt : <chemin>`. Si le disque n'est pas inscriptible, le serveur refuse de démarrer plutôt que d'accepter des envois qui échoueraient plus tard.

### 4.2 Options

| Option | Effet |
|---|---|
| `--out <dossier>` | Force la racine de destination (sinon `BACKUP_DIRECTORY`) |
| `--label <texte>` | Ajoute un suffixe lisible au nom du dossier (`avant-migration`…) |
| `--skip-database` | Copie seulement les fichiers, y compris `backend/data` (sauvegarde partielle, utile pour valider le script) |
| `--dry-run` | Affiche le plan (chemins, nombre de fichiers, binaire `mysqldump`) sans rien écrire |

### 4.3 Garanties du script

- La copie est **vérifiée** : chaque fichier copié est rehaché et sa taille comparée à la source ; toute différence interrompt la sauvegarde.
- Le dump est contrôlé : fichier non vide et en-tête `MySQL dump` présent, sinon la sauvegarde échoue (aucune sauvegarde « silencieusement vide »).
- `manifest.json` enregistre, pour chaque fichier privé et chaque fichier de `backend/data`, son chemin relatif, sa taille et son SHA-256, ainsi que la base, le nombre de tables, la version du serveur, la date et l'hôte.
- Le script **n'efface jamais** de sauvegarde existante : il refuse de réutiliser un nom de dossier déjà présent.

Exemple de résultat mesuré le 3 décembre 2026 sur cette machine :

```
Dossier privé : 5 fichier(s), 346010 octet(s) copiés et hachés.
Base aiStories : 80 table(s), dump de 336477 octet(s).
Terminé : ...\ai-stories-20261203-100358
```

### 4.4 Planification

**Windows** (Planificateur de tâches, quotidien à 3 h) :

```bat
schtasks /Create /SC DAILY /ST 03:00 /TN "AI stories - sauvegarde" ^
  /TR "cmd /c cd /d C:\chemin\vers\backend && node scripts\backup-private-data.js >> D:\sauvegardes\sauvegarde.log 2>&1"
```

**Linux / macOS** (crontab, quotidien à 3 h) :

```cron
0 3 * * * cd /chemin/backend && /usr/bin/node scripts/backup-private-data.js >> /var/log/ai-stories-backup.log 2>&1
```

Vérifiez le lendemain que le dossier daté existe **et** que le log ne contient pas `Sauvegarde impossible`.

### 4.5 Rétention et copie hors site

- Conservez au minimum : 7 sauvegardes quotidiennes, 4 hebdomadaires, 3 mensuelles.
- Supprimez les anciennes **manuellement** (aucune purge automatique n'est implémentée) : `rm -rf <dossier daté>` après avoir vérifié que la sauvegarde de la veille est lisible.
- Règle 3-2-1 : 3 copies, sur 2 supports, dont 1 hors du poste. Copiez le dossier daté sur un disque externe débranché ou un emplacement chiffré.
- Ne versionnez jamais les sauvegardes : `backend/backups/` est dans `.gitignore`, et `BACKUP_DIRECTORY` doit pointer hors du dépôt en production.

---

## 5. Restauration

> **Toujours** sauvegarder l'état actuel avant d'écraser quoi que ce soit : `node scripts/backup-private-data.js --label avant-restauration`.

### 5.1 Fichiers seuls

```bash
cd backend
# vers un dossier neuf (aucune confirmation nécessaire)
node scripts/restore-private-data.js --backup D:\sauvegardes\ai-stories\ai-stories-20261203-100358 --target D:\restauration\private_uploads

# vers le stockage réel (écrase le contenu existant)
node scripts/restore-private-data.js --backup D:\sauvegardes\ai-stories\ai-stories-20261203-100358 --yes
```

Sans `--target`, la destination est le stockage privé configuré. Sans `--data-target`, `backend/data` est restauré dans `backend/data`. Si un dossier de destination n'est pas vide, le script refuse sans `--yes`.

### 5.2 Base de données

```bash
# base existante (écrase son contenu)
node scripts/restore-private-data.js --backup <dossier> --skip-files --database aiStories --yes

# base neuve sur un serveur vierge
node scripts/restore-private-data.js --backup <dossier> --skip-files --database aiStories --create-database --yes
```

L'import se fait avec `mysql` (pas de `DROP DATABASE` : les tables du dump remplacent celles qui existent). Le script compare ensuite le nombre de tables avec celui du manifeste et avertit en cas d'écart.

### 5.3 Ordre recommandé en production

1. Arrêter l'API (aucun envoi ni téléchargement pendant l'opération).
2. Sauvegarder l'état courant (`--label avant-restauration`).
3. Restaurer la base (`--skip-files --database aiStories --yes`).
4. Restaurer les fichiers (`--yes`).
5. Redémarrer l'API, puis vérifier : connexion administrateur, fiche d'un livre avec PDF, téléchargement d'un ebook acheté, affichage d'une image privée d'histoire.

---

## 6. Test de restauration (à faire tous les trimestres)

Le test se fait **sans toucher aux données réelles** : fichiers dans un dossier temporaire, base dans une base jetable `aiStories_restore_test`, supprimée à la fin.

### 6.1 Procédure

```bash
cd backend

# 1. Sauvegarde fraîche (fichiers + base)
node scripts/backup-private-data.js --label test-restauration

# 2. Restauration dans une base jetable et un dossier temporaire
BACKUP="$(ls -d backups/ai-stories-*-test-restauration | tail -1)"
TMP_TARGET="$(node -p "require('path').join(require('os').tmpdir(),'restore-test')")"
node scripts/restore-private-data.js \
  --backup "$BACKUP" \
  --target "$TMP_TARGET" \
  --data-target "$TMP_TARGET-data" \
  --database aiStories_restore_test --create-database --yes
```

### 6.2 Résultats attendus

| Contrôle | Attendu | Mesuré le 3 décembre 2026 |
|---|---|---|
| Vérification des empreintes | `Sauvegarde intègre.` | OK |
| Fichiers restaurés | même nombre que la source, tailles identiques | 5 / 5, 346 010 octets |
| Empreintes source vs restauration | aucune différence (`diff` vide) | identiques |
| Tables importées | égal au nombre du manifeste | 80 / 80 (MySQL 8.0.44) |
| Sauvegarde altérée | refus, code de sortie 1 | refus, fichier et empreinte signalés |
| Restauration en base sans `--yes` | refus | refus, code 1 |

Vérification manuelle complémentaire des empreintes :

```bash
(cd private_uploads && find . -type f | sort | xargs sha256sum) > /tmp/source.sha
(cd "$TMP_TARGET" && find . -type f | sort | xargs sha256sum) > /tmp/restore.sha
diff /tmp/source.sha /tmp/restore.sha && echo "EMPREINTES IDENTIQUES"
```

### 6.3 Nettoyage

```bash
node -e "
require('./config/environment').loadEnvironment();
const mysql = require('mysql2/promise');
(async () => {
  const c = await mysql.createConnection({
    host: process.env.MYSQL_HOST || 'localhost',
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER,
    password: process.env.MYSQL_PASSWORD || ''
  });
  await c.query('DROP DATABASE IF EXISTS aiStories_restore_test');
  await c.end();
})();"
rm -rf "$TMP_TARGET"
```

### 6.4 Critères d'acceptation

Le test est réussi si : la sauvegarde se crée sans erreur, la vérification d'intégrité passe, les empreintes des fichiers restaurés sont identiques, le nombre de tables correspond, et une sauvegarde volontairement altérée est bien refusée. En cas d'échec, ne corrigez pas seulement le script : vérifiez que le disque de sauvegarde n'est pas défaillant.

### 6.5 Journal des tests

| Date | Opérateur | Sauvegarde testée | Résultat | Commentaire |
|---|---|---|---|---|
| 2026-12-03 | Agent (vérification d'implémentation) | `ai-stories-20261203-100358` | Réussi | 5 fichiers, 80 tables, empreintes identiques |
| 2026-12-17 | Agent (vérification d'implémentation) | Sauvegarde de test `backend/data` | Réussi | 2 fichiers restaurés à l'identique, empreintes SHA-256 identiques |

---

## 7. Limites connues

- **Pas de cohérence atomique** entre la base et les fichiers : le dump et la copie se suivent. Un envoi finalisé entre les deux peut exister en base sans fichier (ou l'inverse). Pour une restauration stricte, arrêtez l'API avant la sauvegarde.
- Aucune **purge automatique** ni vérification planifiée de l'intégrité des sauvegardes : la rétention et la surveillance du log sont manuelles.
- Le dump ne contient pas les `DEFINER` exécutables sans privilèges (`--routines`/`--triggers` peuvent échouer avec un compte restreint) ; utilisez le compte applicatif, ou un compte disposant des droits `SELECT`, `SHOW VIEW`, `TRIGGER`, `LOCK TABLES`.
- Les fichiers de `public_uploads` et le `.env` ne sont pas couverts (voir §1) : prévoyez une copie séparée des couvertures et un coffre pour les secrets.
- Le test de restauration écrit dans une base jetable du serveur MySQL local : ne le lancez pas sur un serveur où vous ne pouvez pas créer de base.
- Ce document décrit la procédure ; il ne remplace pas une sauvegarde hors site réelle, qui reste à mettre en place.
