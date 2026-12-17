#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');

require('../config/environment').loadEnvironment();

const {
  sha256File,
  listFiles,
  findMysqlBinary,
  writeMysqlDefaultsFile,
  resolveInside
} = require('../utils/backupArchive');
const { getLocalStorageDirectory } = require('../utils/documentStorage');

const BACKEND_ROOT = path.join(__dirname, '..');
const DEFAULT_DATA_TARGET = path.join(BACKEND_ROOT, 'data');

function usage() {
  return [
    'Usage : node scripts/restore-private-data.js --backup <dossier> [options]',
    '',
    'Options :',
    '  --backup <dossier>   Dossier daté produit par backup-private-data.js (obligatoire)',
    '  --target <dossier>   Destination des fichiers privés (défaut : stockage privé configuré)',
    '  --data-target <dossier> Destination de backend/data (défaut : backend/data)',
    '  --skip-files         Ne restaure pas les fichiers (privés et données locales), seulement la base (avec --database)',
    '  --database <nom>     Importe database.sql dans cette base MySQL',
    '  --create-database    Crée la base si elle n’existe pas (avec --database)',
    '  --yes                Confirme l’écrasement des fichiers et/ou l’import en base',
    '  --help               Affiche cette aide',
    '',
    'Sans --database, le script vérifie l’intégrité de la sauvegarde et restaure les fichiers.',
    ''
  ].join('\n');
}

function parseArguments(argv) {
  const options = {
    backup: null,
    target: null,
    dataTarget: null,
    skipFiles: false,
    database: null,
    createDatabase: false,
    yes: false
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--help' || argument === '-h') {
      process.stdout.write(usage());
      process.exit(0);
    } else if (argument === '--backup') {
      options.backup = argv[index + 1];
      index += 1;
    } else if (argument === '--target') {
      options.target = argv[index + 1];
      index += 1;
    } else if (argument === '--data-target') {
      options.dataTarget = argv[index + 1];
      index += 1;
    } else if (argument === '--database') {
      options.database = argv[index + 1];
      index += 1;
    } else if (argument === '--skip-files') {
      options.skipFiles = true;
    } else if (argument === '--create-database') {
      options.createDatabase = true;
    } else if (argument === '--yes') {
      options.yes = true;
    } else {
      throw new Error(`Argument inconnu : ${argument}`);
    }
  }

  if (!options.backup) throw new Error('--backup est obligatoire (dossier daté de la sauvegarde).');
  if (options.createDatabase && !options.database) throw new Error('--create-database exige --database <nom>.');
  if (options.database && !/^[A-Za-z0-9_]+$/.test(options.database)) {
    throw new Error('--database n’accepte que des lettres, chiffres et tirets bas.');
  }
  return options;
}

function databaseSettings() {
  return {
    host: process.env.MYSQL_HOST || 'localhost',
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER,
    password: process.env.MYSQL_PASSWORD || ''
  };
}

async function readManifest(backupDirectory) {
  const manifestPath = path.join(backupDirectory, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`manifest.json absent de ${backupDirectory} : ce n’est pas une sauvegarde valide.`);
  }
  const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
  if (manifest.formatVersion !== 1) {
    throw new Error(`Version de sauvegarde non prise en charge : ${manifest.formatVersion}.`);
  }
  return manifest;
}

async function verifyBackup(backupDirectory, manifest) {
  const problems = [];

  for (const entry of manifest.privateStorage.files) {
    const backupFile = resolveInside(path.join(backupDirectory, 'private_uploads'), entry.path, 'fichier');
    if (!fs.existsSync(backupFile)) {
      problems.push(`fichier manquant : ${entry.path}`);
      continue;
    }
    const stat = await fsp.stat(backupFile);
    if (stat.size !== entry.bytes) problems.push(`taille différente : ${entry.path}`);
    const digest = await sha256File(backupFile);
    if (digest !== entry.sha256) problems.push(`empreinte différente : ${entry.path}`);
  }

  for (const entry of Array.isArray(manifest.data?.files) ? manifest.data.files : []) {
    const backupFile = resolveInside(path.join(backupDirectory, 'data'), entry.path, 'fichier');
    if (!fs.existsSync(backupFile)) {
      problems.push(`donnée locale manquante : ${entry.path}`);
      continue;
    }
    const stat = await fsp.stat(backupFile);
    if (stat.size !== entry.bytes) problems.push(`taille différente (donnée locale) : ${entry.path}`);
    const digest = await sha256File(backupFile);
    if (digest !== entry.sha256) problems.push(`empreinte différente (donnée locale) : ${entry.path}`);
  }

  if (manifest.database) {
    const dumpPath = path.join(backupDirectory, manifest.database.dump.file);
    if (!fs.existsSync(dumpPath)) {
      problems.push(`dump manquant : ${manifest.database.dump.file}`);
    } else {
      const stat = await fsp.stat(dumpPath);
      if (stat.size !== manifest.database.dump.bytes) problems.push('taille du dump différente');
      if (await sha256File(dumpPath) !== manifest.database.dump.sha256) problems.push('empreinte du dump différente');
    }
  }

  if (problems.length) {
    throw new Error(`Sauvegarde corrompue ou incomplète :\n - ${problems.join('\n - ')}`);
  }
}

async function targetIsWritable(targetDirectory) {
  if (!fs.existsSync(targetDirectory)) return true;
  const entries = await fsp.readdir(targetDirectory);
  return entries.length === 0;
}

async function restoreFiles({ backupDirectory, targetDirectory, manifest }) {
  await fsp.mkdir(targetDirectory, { recursive: true });
  await fsp.cp(path.join(backupDirectory, 'private_uploads'), targetDirectory, {
    recursive: true,
    preserveTimestamps: true,
    force: true
  });

  let restoredBytes = 0;
  for (const entry of manifest.privateStorage.files) {
    const destination = resolveInside(targetDirectory, entry.path, 'cible');
    const stat = await fsp.stat(destination);
    if (stat.size !== entry.bytes) {
      throw new Error(`Restauration incomplète : ${entry.path} (${stat.size} octet(s) au lieu de ${entry.bytes}).`);
    }
    if (await sha256File(destination) !== entry.sha256) {
      throw new Error(`Empreinte invalide après restauration : ${entry.path}`);
    }
    restoredBytes += stat.size;
  }

  const onDisk = await listFiles(targetDirectory);
  console.info(`Fichiers : ${manifest.privateStorage.fileCount} attendu(s), ${onDisk.length} présent(s), `
    + `${restoredBytes} octet(s) vérifiés par empreinte.`);
}

async function restoreDataFiles({ backupDirectory, targetDirectory, manifest }) {
  const entries = Array.isArray(manifest.data?.files) ? manifest.data.files : [];
  if (!entries.length) {
    console.info('Données locales : aucune dans la sauvegarde.');
    return;
  }
  await fsp.mkdir(targetDirectory, { recursive: true });
  await fsp.cp(path.join(backupDirectory, 'data'), targetDirectory, {
    recursive: true,
    preserveTimestamps: true,
    force: true
  });

  let restoredBytes = 0;
  for (const entry of entries) {
    const destination = resolveInside(targetDirectory, entry.path, 'cible');
    const stat = await fsp.stat(destination);
    if (stat.size !== entry.bytes) {
      throw new Error(`Restauration incomplète (données locales) : ${entry.path} (${stat.size} octet(s) au lieu de ${entry.bytes}).`);
    }
    if (await sha256File(destination) !== entry.sha256) {
      throw new Error(`Empreinte invalide après restauration (données locales) : ${entry.path}`);
    }
    restoredBytes += stat.size;
  }

  const onDisk = await listFiles(targetDirectory);
  console.info(`Données locales : ${entries.length} attendu(s), ${onDisk.length} présent(s), `
    + `${restoredBytes} octet(s) vérifiés par empreinte.`);
}

function runProcess(command, args, { inputFile } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: [inputFile ? 'pipe' : 'ignore', 'ignore', 'pipe'],
      windowsHide: true
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve({ stderr });
      else reject(new Error(`${path.basename(command)} a échoué (code ${code}) : ${stderr.trim() || 'sans message'}`));
    });
    if (inputFile) {
      const stream = fs.createReadStream(inputFile);
      stream.on('error', reject);
      stream.pipe(child.stdin);
    }
  });
}

async function restoreDatabase({ backupDirectory, manifest, databaseName, createDatabase }) {
  const settings = databaseSettings();
  if (!settings.user) throw new Error('MYSQL_USER n’est pas défini : import impossible.');
  const mysql = findMysqlBinary('mysql', 'MYSQL_CLIENT_PATH');
  const defaults = await writeMysqlDefaultsFile(settings);

  try {
    if (createDatabase) {
      await runProcess(mysql, [
        `--defaults-extra-file=${defaults.file}`,
        '--default-character-set=utf8mb4',
        '-e',
        `CREATE DATABASE IF NOT EXISTS \`${databaseName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
      ]);
      console.info(`Base ${databaseName} : créée si absente.`);
    }

    await runProcess(mysql, [
      `--defaults-extra-file=${defaults.file}`,
      '--default-character-set=utf8mb4',
      `--database=${databaseName}`
    ], { inputFile: path.join(backupDirectory, manifest.database.dump.file) });
  } finally {
    await defaults.cleanup();
  }

  const connectionInfo = {
    host: settings.host,
    port: settings.port,
    user: settings.user,
    password: settings.password,
    database: databaseName
  };
  const mysql2 = require('mysql2/promise');
  const connection = await mysql2.createConnection(connectionInfo);
  try {
    const [rows] = await connection.query('SHOW TABLES');
    console.info(`Base ${databaseName} : ${rows.length} table(s) après import `
      + `(sauvegarde : ${manifest.database.tables}, serveur d’origine : ${manifest.database.serverVersion}).`);
    if (rows.length !== manifest.database.tables) {
      console.warn('Attention : le nombre de tables diffère de la sauvegarde, vérifiez les erreurs du client MySQL.');
    }
  } finally {
    await connection.end();
  }
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const backupDirectory = path.resolve(options.backup);
  if (!fs.existsSync(backupDirectory)) throw new Error(`Dossier de sauvegarde introuvable : ${backupDirectory}`);

  const manifest = await readManifest(backupDirectory);
  console.info(`Sauvegarde du ${manifest.createdAt} (${manifest.privateStorage.fileCount} fichier(s), `
    + `base ${manifest.source.database || 'non sauvegardée'}).`);
  console.info('Vérification des empreintes SHA-256…');
  await verifyBackup(backupDirectory, manifest);
  console.info('Sauvegarde intègre.');

  if (!options.skipFiles) {
    const targetDirectory = path.resolve(options.target || getLocalStorageDirectory());
    const dataTargetDirectory = path.resolve(options.dataTarget || DEFAULT_DATA_TARGET);
    const hasData = Array.isArray(manifest.data?.files) && manifest.data.files.length > 0;
    const empty = await targetIsWritable(targetDirectory);
    if (!empty && !options.yes) {
      throw new Error(`La destination ${targetDirectory} n’est pas vide. Ajoutez --yes pour écraser son contenu.`);
    }
    if (hasData) {
      const dataEmpty = await targetIsWritable(dataTargetDirectory);
      if (!dataEmpty && !options.yes) {
        throw new Error(`La destination des données locales ${dataTargetDirectory} n’est pas vide. Ajoutez --yes pour écraser son contenu.`);
      }
    }
    console.info(`Restauration des fichiers vers ${targetDirectory}…`);
    await restoreFiles({ backupDirectory, targetDirectory, manifest });
    if (hasData) {
      console.info(`Restauration des données locales vers ${dataTargetDirectory}…`);
      await restoreDataFiles({ backupDirectory, targetDirectory: dataTargetDirectory, manifest });
    } else {
      console.info('Données locales : aucune dans la sauvegarde.');
    }
  } else {
    console.info('Fichiers ignorés (--skip-files).');
  }

  if (options.database) {
    if (!manifest.database) throw new Error('Cette sauvegarde ne contient pas de base (--skip-database à la création).');
    if (!options.yes) throw new Error('L’import en base écrase les tables existantes : ajoutez --yes pour confirmer.');
    console.info(`Import de la base dans ${options.database}…`);
    await restoreDatabase({
      backupDirectory,
      manifest,
      databaseName: options.database,
      createDatabase: options.createDatabase
    });
  } else {
    console.info('Base non restaurée (aucun --database fourni).');
  }

  console.info('Restauration terminée.');
}

main().catch((error) => {
  console.error(`Restauration impossible : ${error.message}`);
  process.exitCode = 1;
});
