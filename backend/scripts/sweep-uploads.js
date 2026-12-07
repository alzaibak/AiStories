#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

require('../config/environment').loadEnvironment();

const { getLocalStorageDirectory, getStorageDriver } = require('../utils/documentStorage');
const {
  createUploadSweep,
  resolveReportPath,
  summarize,
  DEFAULT_MAX_AGE_HOURS,
  DEFAULT_LIMIT
} = require('../utils/uploadSweep');

// Rempli dans main() seulement : un refus d'option ne doit ouvrir aucune connexion.
let connection = null;

function usage() {
  return [
    'Usage : node scripts/sweep-uploads.js [options]',
    '',
    'Par défaut le balayage est une simulation : aucun fichier n’est supprimé.',
    '',
    'Options :',
    '  --apply                 Supprime réellement (sans cette option : --dry-run)',
    '  --dry-run               Force la simulation',
    `  --max-age-hours <n>     Âge minimal d’un envoi abandonné (défaut : ${DEFAULT_MAX_AGE_HOURS})`,
    `  --limit <n>             Nombre maximal de tâches de suppression rejouées (défaut : ${DEFAULT_LIMIT})`,
    '  --json <fichier>        Écrit le rapport complet en JSON (hors du dossier de stockage)',
    '  --help                  Affiche cette aide',
    '',
    'Le balayage couvre : envois abandonnés, fichiers sans référence, dossiers vides',
    'et rejeu des suppressions en échec (backoff 5 min → 24 h, 10 tentatives).',
    ''
  ].join('\n');
}

function positiveInteger(value, label) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${label} doit être un entier positif.`);
  }
  return parsed;
}

function parseArguments(argv) {
  const options = {
    dryRun: true,
    maxAgeHours: DEFAULT_MAX_AGE_HOURS,
    limit: DEFAULT_LIMIT,
    json: null
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--help' || argument === '-h') {
      process.stdout.write(usage());
      process.exit(0);
    } else if (argument === '--apply') {
      options.dryRun = false;
    } else if (argument === '--dry-run') {
      options.dryRun = true;
    } else if (argument === '--max-age-hours') {
      options.maxAgeHours = positiveInteger(argv[index + 1], '--max-age-hours');
      index += 1;
    } else if (argument === '--limit') {
      options.limit = positiveInteger(argv[index + 1], '--limit');
      index += 1;
    } else if (argument === '--json') {
      options.json = argv[index + 1];
      index += 1;
      if (!options.json) throw new Error('--json attend un fichier.');
    } else {
      throw new Error(`Argument inconnu : ${argument}`);
    }
  }
  return options;
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  getStorageDriver();
  const storageDirectory = getLocalStorageDirectory();
  // Refus explicite avant toute suppression : un rapport écrit dans le stockage
  // serait repris comme orphelin au balayage suivant.
  if (options.json) options.json = resolveReportPath(options.json, storageDirectory);
  // Chargement de la base après validation des options.
  connection = require('../config/database');
  const models = require('../models');
  const sweep = createUploadSweep({ models, storageDirectory });

  const report = await sweep.run(options);
  report.storageDriver = driver;

  if (options.json) {
    const target = path.resolve(options.json);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `${JSON.stringify(report, null, 2)}\n`);
  }

  process.stdout.write(`${summarize(report)}\n`);
  if (!report.dryRun) {
    process.stdout.write('Rapport complet : relancez avec --json <fichier> pour l’archiver.\n');
  }

  await connection.close();
  // Une erreur pendant le balayage doit être visible par la planification.
  process.exitCode = report.errors.length ? 1 : 0;
}

main().catch(async (error) => {
  process.stderr.write(`Balayage impossible : ${error?.message || error}\n`);
  try {
    await connection?.close();
  } catch {
    // rien de plus à faire
  }
  process.exitCode = error?.code === 'REPORT_INSIDE_STORAGE' ? 2 : 1;
});
