#!/usr/bin/env node
'use strict';

/**
 * Copie quotidienne de la base MySQL + purge des vieux fichiers.
 *
 *   npm run db:backup:all
 *
 * - Base : réglages de `backend/.env` (`MYSQL_*`, `BACKUP_DIRECTORY`,
 *   `MYSQLDUMP_PATH`).
 * - Fichiers : une fois par semaine (`BACKUP_FILES_WEEKDAY`, dimanche par défaut),
 *   archive `fichiers-<date>.tar.gz` avec `backend/private_uploads/` (PDF vendus,
 *   médias privés), `backend/public_uploads/` (couvertures), `backend/data/`
 *   (nom de la boutique, mentions légales, pages légales) et les `.env`
 *   (secrets), pour qu'une restauration soit complète. La base reste
 *   quotidienne : le site est moins ralenti par la lecture des fichiers.
 *   `--files` force l'archive, `BACKUP_SKIP_FILES=true` la saute ; `tar` doit être
 *   dans le PATH (Windows 10+ et Linux en ont un).
 * - `--db-only` : dump local seul, sans archive ni envoi hors site. C'est la copie
 *   prise avant une migration (`npm run migrate`), qui reste sur le poste.
 * - Purge : `*.sql` au-delà de `BACKUP_RETENTION_DAYS` (14 par défaut), `*.tar.gz`
 *   au-delà de `BACKUP_FILES_RETENTION_DAYS` (56 par défaut), en local et sur le
 *   distant.
 * - Code de sortie 1 si une copie échoue : la tâche planifiée apparaît alors en
 *   échec. Chaque échec écrit une ligne `[ALERTE]` dans le journal et le fichier
 *   `~/ai-stories-secrets/backup-status.json`, lu le matin par
 *   `npm run db:backup:status`. Un e-mail part si `BACKUP_ALERT_EMAIL` et un SMTP
 *   sont configurés.
 *
 * Ce script ne remplace pas la copie prise avant migration : il ajoute une copie
 * régulière, pour les erreurs humaines et les pannes de disque.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const BACKEND = path.join(ROOT, 'backend');
const SECRETS = path.join(os.homedir(), 'ai-stories-secrets');
const REMOTE_FOLDER = 'aistories';
const DAY_NAMES = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];

const { findMysqlBinary } = require(path.join(BACKEND, 'utils', 'backupArchive'));

function log(message) {
  console.info(`[${new Date().toISOString()}] ${message}`);
}

function warn(message) {
  console.error(`[${new Date().toISOString()}] ${message}`);
}

/** Problèmes bloquants de cette exécution, écrits dans le fichier de statut. */
const problems = [];

/** Avertissement qui compte comme un échec : ligne `[ALERTE]` dans le journal. */
function problem(message) {
  console.error(`[${new Date().toISOString()}] [ALERTE] ${message}`);
  problems.push(String(message).replace(/\s+/g, ' ').trim().slice(0, 300));
}

// `BACKUP_STATUS_FILE` permet à une tâche qui tourne sous un autre compte
// (SYSTEM, par exemple) d'écrire le statut dans le dossier de l'utilisateur.
const STATUS_FILE = String(process.env.BACKUP_STATUS_FILE || '').trim()
  || path.join(SECRETS, 'backup-status.json');
const LOG_FILE = String(process.env.BACKUP_LOG_FILE || '').trim()
  || path.join(path.dirname(STATUS_FILE), 'backup.log');

/**
 * Valeur d'un réglage : variable d'environnement d'abord, puis `backend/.env`.
 * Une valeur vide est ignorée, sinon un `X=` vide masquerait la vraie valeur.
 */
function configuredValue(key) {
  const fromEnv = String(process.env[key] || '').trim();
  if (fromEnv) return fromEnv;
  let text;
  try {
    text = fs.readFileSync(path.join(BACKEND, '.env'), 'utf8');
  } catch {
    return '';
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith(`${key}=`)) continue;
    const value = trimmed.slice(key.length + 1).trim().replace(/^["']|["']$/g, '');
    if (value) return value;
  }
  return '';
}

/**
 * Durée de conservation, lue au moment de la purge : une valeur placée dans
 * `backend/.env` est donc prise en compte. Défaut : 14 jours.
 */
function retentionDays() {
  const raw = configuredValue('BACKUP_RETENTION_DAYS');
  if (!raw) return 14;
  const days = Number(raw);
  if (!Number.isFinite(days) || days < 1) {
    warn(`BACKUP_RETENTION_DAYS="${raw}" invalide : 14 jours utilisés.`);
    return 14;
  }
  return Math.floor(days);
}

/** Conservation des archives de fichiers, en jours (56 = 8 archives hebdomadaires). */
function filesRetentionDays() {
  const raw = configuredValue('BACKUP_FILES_RETENTION_DAYS');
  if (!raw) return 56;
  const days = Number(raw);
  if (!Number.isFinite(days) || days < 1) {
    warn(`BACKUP_FILES_RETENTION_DAYS="${raw}" invalide : 56 jours utilisés.`);
    return 56;
  }
  return Math.floor(days);
}

function backupDirectory() {
  const configured = String(process.env.BACKUP_DIRECTORY || '').trim()
    || configuredValue('BACKUP_DIRECTORY');
  if (configured) return path.resolve(configured);
  return path.join(SECRETS, 'aistories-backups');
}

function stamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`
    + `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

/**
 * Écrit le résultat de l'exécution. `npm run db:backup:status` le lit le matin
 * et répond sans ouvrir le journal complet.
 */
function writeStatus({ ok, details = {} }) {
  const record = {
    ok,
    at: new Date().toISOString(),
    problems: [...problems],
    ...details
  };
  try {
    fs.mkdirSync(path.dirname(STATUS_FILE), { recursive: true });
    fs.writeFileSync(STATUS_FILE, `${JSON.stringify(record, null, 2)}\n`);
  } catch (error) {
    warn(`Statut non écrit (${error.message}).`);
  }
  return record;
}

/**
 * E-mail d'alerte si `BACKUP_ALERT_EMAIL` et un SMTP sont configurés.
 * Un échec d'envoi ne change pas le code de sortie : le journal et le statut
 * restent la source de vérité.
 */
function alertByEmail() {
  const to = configuredValue('BACKUP_ALERT_EMAIL');
  if (!to) return;
  const host = configuredValue('SMTP_HOST');
  const from = configuredValue('SMTP_FROM') || configuredValue('SMTP_USER');
  if (!host || !from) {
    warn('Alerte e-mail impossible : SMTP_HOST ou SMTP_FROM manquant.');
    return;
  }
  let nodemailer;
  try {
    nodemailer = require(path.join(BACKEND, 'node_modules', 'nodemailer'));
  } catch {
    warn('Alerte e-mail impossible : nodemailer absent (npm ci --prefix backend).');
    return;
  }
  const transport = nodemailer.createTransport({
    host,
    port: Number(configuredValue('SMTP_PORT') || 587),
    secure: String(configuredValue('SMTP_SECURE')).toLowerCase() === 'true',
    auth: configuredValue('SMTP_USER')
      ? { user: configuredValue('SMTP_USER'), pass: configuredValue('SMTP_PASSWORD') }
      : undefined
  });
  transport.sendMail({
    from,
    to,
    subject: 'AI stories : la copie de sauvegarde a échoué',
    text: [
      'La copie automatique de la base a échoué.',
      '',
      ...problems.map((entry) => `- ${entry}`),
      '',
      `Journal : ${LOG_FILE}`,
      'Statut : npm run db:backup:status'
    ].join('\n')
  }).then(
    () => log(`Alerte envoyée à ${to}.`),
    (error) => warn(`Alerte e-mail non envoyée (${error.message}).`)
  );
}

function quoteOptionValue(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function databaseSettings() {
  const name = configuredValue('MYSQL_DATABASE');
  const user = configuredValue('MYSQL_USER');
  if (!name) throw new Error('MYSQL_DATABASE absent de backend/.env');
  if (!user) throw new Error('MYSQL_USER absent de backend/.env');
  return {
    name,
    host: configuredValue('MYSQL_HOST') || 'localhost',
    port: Number(configuredValue('MYSQL_PORT') || 3306),
    user,
    password: configuredValue('MYSQL_PASSWORD')
  };
}

/** Dump `mysqldump` : le mot de passe passe par un fichier d'options temporaire. */
function backupDatabase(directory) {
  const settings = databaseSettings();
  const file = path.join(directory, `${settings.name}-${stamp()}.sql`);
  const mysqldump = findMysqlBinary('mysqldump', 'MYSQLDUMP_PATH');

  const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-stories-mysql-'));
  const defaults = path.join(tempDirectory, 'client.cnf');
  fs.writeFileSync(defaults, [
    '[client]',
    `host=${quoteOptionValue(settings.host)}`,
    `port=${settings.port}`,
    `user=${quoteOptionValue(settings.user)}`,
    `password=${quoteOptionValue(settings.password)}`,
    ''
  ].join('\n'), { mode: 0o600 });

  let result;
  try {
    result = spawnSync(mysqldump, [
      `--defaults-extra-file=${defaults}`,
      '--single-transaction',
      '--quick',
      '--routines',
      '--triggers',
      '--no-tablespaces',
      '--hex-blob',
      '--default-character-set=utf8mb4',
      `--result-file=${file}`,
      settings.name
    ], { encoding: 'utf8' });
  } finally {
    fs.rmSync(tempDirectory, { recursive: true, force: true });
  }

  if (result.error) throw new Error(result.error.message);
  if (result.status !== 0) {
    const detail = String(result.stderr || '').trim().split('\n').slice(-2).join(' ');
    throw new Error(detail || `mysqldump a échoué (code ${result.status})`);
  }
  if (result.stderr && result.stderr.trim()) warn(`[mysqldump] ${result.stderr.trim().split('\n').slice(-1)[0]}`);

  const stats = fs.statSync(file);
  if (!stats.size) throw new Error('le dump est vide');
  const head = fs.readFileSync(file, { encoding: 'utf8' }).slice(0, 64);
  if (!head.includes('MySQL dump')) {
    fs.rmSync(file, { force: true });
    throw new Error('le fichier produit n’est pas un dump MySQL');
  }
  return { database: settings.name, file: path.basename(file), bytes: stats.size };
}

/** Jour de la semaine de l'archive des fichiers (0 = dimanche). */
function filesWeekday() {
  const raw = configuredValue('BACKUP_FILES_WEEKDAY');
  if (!raw) return 0;
  const day = Number(raw);
  if (!Number.isInteger(day) || day < 0 || day > 6) {
    warn(`BACKUP_FILES_WEEKDAY="${raw}" invalide : dimanche utilisé.`);
    return 0;
  }
  return day;
}

/** L'archive des fichiers est hebdomadaire : un seul jour par semaine. */
function archiveDue(force) {
  if (force) return true;
  if (String(configuredValue('BACKUP_FILES_NOW') || '').toLowerCase() === 'true') return true;
  const today = new Date().getDay();
  if (today === filesWeekday()) return true;
  log(`Fichiers : pas aujourd'hui (${DAY_NAMES[today]}, prévu le ${DAY_NAMES[filesWeekday()]}). Forcer : node scripts/backup-all.cjs --files`);
  return false;
}

/**
 * Éléments à archiver : documents privés, documents publics et les `.env`.
 * Chaque entrée porte son dossier de départ.
 */
function archiveTargets() {
  const targets = [];
  const addUnderRoot = (relative) => {
    if (fs.existsSync(path.join(ROOT, relative))) targets.push({ cwd: ROOT, name: relative });
  };
  addUnderRoot('backend/private_uploads');
  addUnderRoot('backend/public_uploads');
  addUnderRoot('backend/data');
  addUnderRoot('backend/.env');
  addUnderRoot('.env.local');

  const configured = configuredValue('STORAGE_LOCAL_DIRECTORY');
  if (!configured) return targets;
  const storage = path.resolve(ROOT, configured);
  if (!fs.existsSync(storage)) return targets;
  const relative = path.relative(ROOT, storage);
  const inside = relative && !relative.startsWith('..') && !path.isAbsolute(relative);
  if (inside) targets.push({ cwd: ROOT, name: relative.replace(/\\/g, '/') });
  else targets.push({ cwd: path.dirname(storage), name: path.basename(storage) });
  return targets;
}

function archiveFiles(directory, { force = false } = {}) {
  if (String(configuredValue('BACKUP_SKIP_FILES') || '').toLowerCase() === 'true') {
    log('Fichiers : archivage ignoré (BACKUP_SKIP_FILES=true).');
    return true;
  }
  if (!archiveDue(force)) return true;
  const targets = archiveTargets();
  if (!targets.length) {
    warn('Fichiers : rien à archiver (documents, données locales et .env absents).');
    return true;
  }

  const file = path.join(directory, `fichiers-${stamp()}.tar.gz`);
  // GNU tar lit `C:/...` comme un hôte distant : `--force-local` l'en empêche.
  // bsdtar (tar de Windows) n'accepte pas cette option et n'en a pas besoin.
  const forward = (value) => value.replace(/\\/g, '/');
  const version = spawnSync('tar', ['--version'], { encoding: 'utf8' });
  const gnuTar = /GNU tar/i.test(String(version.stdout || ''));
  const args = ['-czf', forward(file), ...(gnuTar ? ['--force-local'] : [])];
  for (const target of targets) args.push('-C', forward(target.cwd), target.name);
  const result = spawnSync('tar', args, { encoding: 'utf8' });
  if (result.error || result.status !== 0) {
    const detail = String(result.stderr || result.error?.message || '').trim().split('\n').slice(-2).join(' ');
    problem(`Fichiers : archive impossible.${detail ? ` ${detail}` : ''}`);
    fs.rmSync(file, { force: true });
    return false;
  }

  const listed = targets.map((target) => target.name).join(', ');
  log(`Fichiers : ${file} (${Math.round(fs.statSync(file).size / 1024)} Ko, ${listed})`);
  return path.basename(file);
}

/** Supprime, par type de fichier, ce qui dépasse la durée de conservation. */
function purge(directory, label, { extensions = ['.sql'], days = retentionDays() } = {}) {
  if (!fs.existsSync(directory)) return 0;
  const limit = Date.now() - days * 24 * 60 * 60 * 1000;
  let removed = 0;
  for (const name of fs.readdirSync(directory)) {
    if (!extensions.some((extension) => name.endsWith(extension))) continue;
    const file = path.join(directory, name);
    let stats;
    try {
      stats = fs.statSync(file);
    } catch {
      continue;
    }
    if (stats.mtimeMs >= limit) continue;
    try {
      fs.rmSync(file);
      removed += 1;
      log(`${label} : purgé ${name}`);
    } catch (error) {
      warn(`${label} : purge impossible de ${name} (${error.message})`);
    }
  }
  return removed;
}

/** Chemin distant : `b2crypt:` + `aistories` donne `b2crypt:aistories`. */
function remotePath(base, folder) {
  return base.endsWith(':') ? `${base}${folder}` : `${base}/${folder}`;
}

/** Supprime sur le distant les fichiers plus vieux que la durée locale. */
function pruneOffsite(base, folder, pattern, days) {
  const destination = remotePath(base, folder);
  const result = spawnSync('rclone', [
    'delete', destination,
    '--include', pattern,
    '--min-age', `${days}d`
  ], { encoding: 'utf8' });
  if (result.error || result.status !== 0) {
    const detail = String(result.stderr || result.error?.message || '').trim().split('\n').slice(-2).join(' ');
    problem(`Purge hors site ${destination} (${pattern}, ${days} j) impossible.${detail ? ` ${detail}` : ''}`);
    return false;
  }
  log(`Purge hors site : ${destination} ${pattern} > ${days} jours`);
  return true;
}

/** Supprime les anciennes versions cachées du distant (B2, S3…). */
function cleanupOffsite(base) {
  const result = spawnSync('rclone', ['cleanup', base], { encoding: 'utf8' });
  if (result.error || result.status !== 0) {
    const detail = String(result.stderr || result.error?.message || '').trim().split('\n').slice(-2).join(' ');
    problem(`Nettoyage des versions hors site impossible.${detail ? ` ${detail}` : ''}`);
    return false;
  }
  log(`Nettoyage hors site : anciennes versions supprimées (${base})`);
  return true;
}

/**
 * Copie hors site des dumps locaux, avec rclone.
 *
 *   BACKUP_RCLONE_REMOTE=b2crypt:
 *
 * Envoie `<dossier>/*.sql` et `fichiers-*.tar.gz` vers `b2crypt:aistories/`.
 * Sans `BACKUP_RCLONE_REMOTE`, l'étape est ignorée : la copie locale reste la
 * seule protection. Un échec rclone met la tâche en échec (code 1).
 *
 * Le remote conseillé est un remote `crypt` posé sur le bucket : les fichiers
 * arrivent chiffrés chez Backblaze, y compris l'archive qui contient les .env.
 */
function copyOffsite(directory) {
  const remote = configuredValue('BACKUP_RCLONE_REMOTE');
  if (!remote) {
    log('Copie hors site : ignorée (BACKUP_RCLONE_REMOTE vide).');
    return true;
  }
  const version = spawnSync('rclone', ['version'], { stdio: 'ignore' });
  if (version.error) {
    problem('Copie hors site : rclone introuvable. Installer rclone (winget install Rclone.Rclone) puis ouvrir un nouveau terminal.');
    return false;
  }

  let ok = true;
  const base = remote.replace(/[\\/]+$/, '');

  // L'archive hebdomadaire contient les .env : sans remote crypt, le fournisseur
  // lit les mots de passe en clair.
  const remoteName = base.split(':')[0];
  const shown = spawnSync('rclone', ['config', 'show', remoteName], { encoding: 'utf8' });
  if (/^type\s*=\s*crypt$/m.test(String(shown.stdout || ''))) {
    log(`Copie hors site : remote chiffré (${remoteName}).`);
  } else {
    warn(`Copie hors site : le remote ${remoteName} n'est pas chiffré. Les .env de l'archive seront lisibles chez le fournisseur.`);
  }

  const destination = remotePath(base, REMOTE_FOLDER);
  const result = spawnSync('rclone', [
    'copy', directory, destination,
    '--include', '*.sql',
    '--include', '*.tar.gz',
    '--transfers', '2',
    '--stats-one-line', '--stats', '0'
  ], { encoding: 'utf8' });
  if (result.error || result.status !== 0) {
    const detail = String(result.stderr || result.error?.message || '').trim().split('\n').slice(-2).join(' ');
    problem(`Copie hors site impossible (${destination}).${detail ? ` ${detail}` : ''}`);
    ok = false;
  } else {
    log(`Copie hors site : ${destination}`);
  }

  // `rclone copy` n'efface rien : sans cette purge, le distant grandirait sans fin.
  ok = pruneOffsite(base, REMOTE_FOLDER, '*.sql', retentionDays()) && ok;
  ok = pruneOffsite(base, REMOTE_FOLDER, '*.tar.gz', filesRetentionDays()) && ok;

  // Chaque suppression laisse une « version cachée » chez B2 : elle compte dans
  // le stockage. `rclone cleanup` les supprime définitivement — sur le dossier de
  // ce projet seulement, sinon il toucherait aussi etendering et dons.
  ok = cleanupOffsite(destination) && ok;

  return ok;
}

function main() {
  const directory = backupDirectory();
  // `--db-only` : copie locale de la base avant une migration, sans archive ni envoi.
  const dbOnly = process.argv.includes('--db-only');
  fs.mkdirSync(directory, { recursive: true });
  log(`Copie : ${directory}`);

  let ok = true;
  const record = { remote: configuredValue('BACKUP_RCLONE_REMOTE') || null, dumps: [], archive: null };

  try {
    const dump = backupDatabase(directory);
    record.dumps.push(dump);
    log(`base ${dump.database} : ${dump.file} (${Math.round(dump.bytes / 1024)} Ko)`);
  } catch (error) {
    problem(`base : copie impossible — ${error.message}`);
    ok = false;
  }

  if (dbOnly) {
    log('Fichiers : ignorés (--db-only).');
  } else {
    const archived = archiveFiles(directory, { force: process.argv.includes('--files') });
    if (typeof archived === 'string') record.archive = archived;
    ok = archived !== false && ok;
  }

  const purged = purge(directory, 'dumps');
  log(`${purged} dump(s) de plus de ${retentionDays()} jours supprimé(s).`);

  const filesDays = filesRetentionDays();
  const purgedFiles = purge(directory, 'archives', { extensions: ['.tar.gz'], days: filesDays });
  log(`${purgedFiles} archive(s) de fichiers de plus de ${filesDays} jours supprimée(s).`);

  // Hors site après la purge : on n'envoie que ce qui reste en local.
  if (dbOnly) log('Copie hors site : ignorée (--db-only).');
  else ok = copyOffsite(directory) && ok;

  if (!ok) {
    problem('Au moins une copie a échoué : vérifier mysqldump, rclone et les .env.');
    writeStatus({ ok: false, details: record });
    alertByEmail();
    return 1;
  }
  writeStatus({ ok: true, details: record });
  return 0;
}

process.exitCode = main();
