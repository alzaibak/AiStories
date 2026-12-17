#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

require('../config/environment').loadEnvironment();

const {
  formatTimestamp,
  slug,
  sha256File,
  listFiles,
  findMysqlBinary,
  writeMysqlDefaultsFile
} = require('../utils/backupArchive');
const { getLocalStorageDirectory } = require('../utils/documentStorage');

const BACKUP_FORMAT_VERSION = 1;
const BACKEND_ROOT = path.join(__dirname, '..');
const DATA_DIRECTORY = path.join(BACKEND_ROOT, 'data');
const execFileAsync = promisify(execFile);

function usage() {
  return [
    'Usage : node scripts/backup-private-data.js [options]',
    '',
    'Options :',
    '  --out <dossier>    Racine des sauvegardes (défaut : BACKUP_DIRECTORY, sinon backend/backups)',
    '  --label <texte>    Suffixe lisible ajouté au nom du dossier daté',
    '  --skip-database    Copie uniquement les fichiers (sauvegarde partielle)',
    '  --dry-run          Affiche le plan sans rien écrire',
    '  --help             Affiche cette aide',
    '',
    'Inclut aussi backend/data/ (nom de la boutique, mentions légales et pages légales).',
    ''
  ].join('\n');
}

function parseArguments(argv) {
  const options = { out: null, label: '', skipDatabase: false, dryRun: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--help' || argument === '-h') {
      process.stdout.write(usage());
      process.exit(0);
    } else if (argument === '--out') {
      options.out = argv[index + 1];
      index += 1;
      if (!options.out) throw new Error('--out attend un dossier.');
    } else if (argument === '--label') {
      options.label = argv[index + 1] || '';
      index += 1;
    } else if (argument === '--skip-database') {
      options.skipDatabase = true;
    } else if (argument === '--dry-run') {
      options.dryRun = true;
    } else {
      throw new Error(`Argument inconnu : ${argument}`);
    }
  }
  return options;
}

function databaseSettings() {
  const name = process.env.MYSQL_DATABASE;
  if (!name) throw new Error('MYSQL_DATABASE n’est pas défini : impossible de sauvegarder la base.');
  if (!process.env.MYSQL_USER) throw new Error('MYSQL_USER n’est pas défini : impossible de sauvegarder la base.');
  return {
    name,
    host: process.env.MYSQL_HOST || 'localhost',
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER,
    password: process.env.MYSQL_PASSWORD || ''
  };
}

async function countTables(settings) {
  const mysql = require('mysql2/promise');
  const connection = await mysql.createConnection({
    host: settings.host,
    port: settings.port,
    user: settings.user,
    password: settings.password,
    database: settings.name
  });
  try {
    const [rows] = await connection.query('SHOW TABLES');
    const [versionRows] = await connection.query('SELECT VERSION() AS version');
    return { tables: rows.length, serverVersion: versionRows[0].version };
  } finally {
    await connection.end();
  }
}

async function dumpDatabase({ settings, destinationFile }) {
  const mysqldump = findMysqlBinary('mysqldump', 'MYSQLDUMP_PATH');
  const defaults = await writeMysqlDefaultsFile(settings);
  try {
    const { stderr } = await execFileAsync(mysqldump, [
      `--defaults-extra-file=${defaults.file}`,
      '--single-transaction',
      '--quick',
      '--routines',
      '--triggers',
      '--no-tablespaces',
      '--hex-blob',
      '--default-character-set=utf8mb4',
      `--result-file=${destinationFile}`,
      settings.name
    ], { maxBuffer: 8 * 1024 * 1024, windowsHide: true });

    if (stderr && stderr.trim()) console.warn(`[mysqldump] ${stderr.trim()}`);
  } finally {
    await defaults.cleanup();
  }

  const stat = await fsp.stat(destinationFile);
  if (stat.size === 0) throw new Error('Le dump MySQL est vide : sauvegarde annulée.');

  const header = Buffer.alloc(64);
  const descriptor = await fsp.open(destinationFile, 'r');
  try {
    const { bytesRead } = await descriptor.read(header, 0, header.length, 0);
    const text = header.subarray(0, bytesRead).toString('utf8');
    if (!text.includes('MySQL dump')) {
      throw new Error('Le fichier produit ne ressemble pas à un dump MySQL : sauvegarde annulée.');
    }
  } finally {
    await descriptor.close();
  }

  return { mysqldump, bytes: stat.size, sha256: await sha256File(destinationFile) };
}

async function copyDirectoryWithHashes({ sourceDirectory, destinationDirectory, label }) {
  const files = await listFiles(sourceDirectory);
  await fsp.cp(sourceDirectory, destinationDirectory, { recursive: true, preserveTimestamps: true });

  const entries = [];
  for (const file of files) {
    const copied = path.join(destinationDirectory, ...file.path.split('/'));
    const stat = await fsp.stat(copied);
    if (stat.size !== file.bytes) {
      throw new Error(`Copie incomplète pour ${label}/${file.path} (${stat.size} octets au lieu de ${file.bytes}).`);
    }
    entries.push({ path: file.path, bytes: stat.size, sha256: await sha256File(copied) });
  }

  const bytes = entries.reduce((total, entry) => total + entry.bytes, 0);
  return { entries, bytes };
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const outRoot = path.resolve(options.out || process.env.BACKUP_DIRECTORY || path.join(BACKEND_ROOT, 'backups'));
  const storageDirectory = getLocalStorageDirectory();
  const settings = options.skipDatabase ? null : databaseSettings();
  const folderName = `ai-stories-${formatTimestamp()}${options.label ? `-${slug(options.label)}` : ''}`;
  const destination = path.join(outRoot, folderName);

  if (!fs.existsSync(storageDirectory)) {
    throw new Error(`Dossier privé introuvable : ${storageDirectory}. Vérifiez STORAGE_LOCAL_DIRECTORY.`);
  }
  const files = await listFiles(storageDirectory);
  const filesBytes = files.reduce((total, file) => total + file.bytes, 0);
  const dataExists = fs.existsSync(DATA_DIRECTORY);
  const dataFiles = dataExists ? await listFiles(DATA_DIRECTORY) : [];
  const dataBytes = dataFiles.reduce((total, file) => total + file.bytes, 0);

  if (options.dryRun) {
    console.info(`[simulation] Sauvegarde prévue vers ${destination}`);
    console.info(`[simulation] Dossier privé : ${storageDirectory} — ${files.length} fichier(s), ${filesBytes} octet(s)`);
    console.info(`[simulation] Données locales : ${DATA_DIRECTORY} — ${dataFiles.length} fichier(s), ${dataBytes} octet(s)`);
    if (settings) {
      const mysqlDump = findMysqlBinary('mysqldump', 'MYSQLDUMP_PATH');
      console.info(`[simulation] Base : ${settings.name} sur ${settings.host}:${settings.port}`);
      console.info(`[simulation] mysqldump : ${mysqlDump}`);
    } else {
      console.info('[simulation] Base ignorée (--skip-database).');
    }
    console.info('[simulation] Aucun fichier n’a été écrit.');
    return;
  }

  await fsp.mkdir(outRoot, { recursive: true });
  await fsp.mkdir(destination);
  console.info(`Sauvegarde vers ${destination}`);

  const storageCopy = await copyDirectoryWithHashes({
    sourceDirectory: storageDirectory,
    destinationDirectory: path.join(destination, 'private_uploads'),
    label: 'private_uploads'
  });
  const { entries: fileEntries, bytes: filesBytesCopied } = storageCopy;
  console.info(`Dossier privé : ${fileEntries.length} fichier(s), ${filesBytesCopied} octet(s) copiés et hachés.`);

  let dataCopy = { entries: [], bytes: 0 };
  if (dataExists) {
    dataCopy = await copyDirectoryWithHashes({
      sourceDirectory: DATA_DIRECTORY,
      destinationDirectory: path.join(destination, 'data'),
      label: 'data'
    });
    console.info(`Données locales : ${dataCopy.entries.length} fichier(s), ${dataCopy.bytes} octet(s) copiés et hachés.`);
  } else {
    console.info('Données locales : dossier backend/data absent (0 fichier).');
  }

  let databaseRecord = null;
  if (settings) {
    const tableInfo = await countTables(settings);
    const dump = await dumpDatabase({ settings, destinationFile: path.join(destination, 'database.sql') });
    databaseRecord = {
      name: settings.name,
      serverVersion: tableInfo.serverVersion,
      tables: tableInfo.tables,
      dump: { file: 'database.sql', bytes: dump.bytes, sha256: dump.sha256 }
    };
    console.info(`Base ${settings.name} : ${tableInfo.tables} table(s), dump de ${dump.bytes} octet(s).`);
  } else {
    console.info('Base ignorée (--skip-database).');
  }

  const manifest = {
    formatVersion: BACKUP_FORMAT_VERSION,
    createdAt: new Date().toISOString(),
    host: os.hostname(),
    source: {
      privateStorage: storageDirectory,
      dataDirectory: DATA_DIRECTORY,
      database: settings ? settings.name : null
    },
    privateStorage: {
      fileCount: fileEntries.length,
      bytes: filesBytesCopied,
      files: fileEntries
    },
    data: {
      directory: DATA_DIRECTORY,
      fileCount: dataCopy.entries.length,
      bytes: dataCopy.bytes,
      files: dataCopy.entries
    },
    database: databaseRecord,
    tool: {
      node: process.version,
      platform: process.platform
    }
  };
  await fsp.writeFile(path.join(destination, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  console.info(`Terminé : ${destination}`);
  console.info('Restauration : node scripts/restore-private-data.js --backup <dossier> --target <dossier> [--data-target <dossier>]');
}

main().catch((error) => {
  console.error(`Sauvegarde impossible : ${error.message}`);
  process.exitCode = 1;
});
