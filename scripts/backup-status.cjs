#!/usr/bin/env node
'use strict';

/**
 * Contrôle du matin : lit le statut écrit par scripts/backup-all.cjs.
 *
 *   npm run db:backup:status
 *
 * Code de sortie :
 *   0  dernière copie réussie et récente
 *   1  dernière copie en échec, ou aucune exécution depuis trop longtemps
 *   2  aucun statut (la tâche n'a jamais tourné)
 *
 * `BACKUP_STATUS_MAX_AGE_HOURS` (défaut 26) : au-delà, on considère que la tâche
 * ne tourne plus. 26 heures laisse une marge après une exécution prévue à 03:00.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const STATUS_FILE = String(process.env.BACKUP_STATUS_FILE || '').trim()
  || path.join(os.homedir(), 'ai-stories-secrets', 'backup-status.json');
const MAX_AGE_HOURS = Number(process.env.BACKUP_STATUS_MAX_AGE_HOURS || 26);

if (!fs.existsSync(STATUS_FILE)) {
  console.error(`[ALERTE] Aucun statut de sauvegarde (${STATUS_FILE}).`);
  console.error('La tâche n’a jamais tourné : lancer « npm run db:backup:all ».');
  process.exit(2);
}

let record;
try {
  record = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8'));
} catch (error) {
  console.error(`[ALERTE] Statut illisible (${error.message}).`);
  process.exit(2);
}

const at = new Date(record.at);
const ageHours = (Date.now() - at.getTime()) / (60 * 60 * 1000);

console.info(`Dernière exécution : ${record.at} (il y a ${ageHours.toFixed(1)} h)`);
console.info(`Résultat : ${record.ok ? 'OK' : 'ÉCHEC'}`);
if (record.remote) console.info(`Copie hors site : ${record.remote}`);
if (Array.isArray(record.problems) && record.problems.length) {
  console.info('Problèmes :');
  for (const entry of record.problems) console.info(` - ${entry}`);
}

let code = record.ok ? 0 : 1;
if (!Number.isFinite(ageHours) || ageHours > MAX_AGE_HOURS) {
  console.error(`[ALERTE] Aucune exécution depuis plus de ${MAX_AGE_HOURS} h : la tâche planifiée ne tourne peut-être plus.`);
  code = 1;
}

process.exit(code);
