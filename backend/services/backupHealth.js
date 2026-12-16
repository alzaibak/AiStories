'use strict';

/**
 * Santé de la sauvegarde, lue depuis le fichier de statut.
 *
 * `scripts/backup-all.cjs` écrit ce fichier à chaque exécution (tâche de 03:00).
 * L'API le lit à la demande : une sonde de supervision voit un échec sans ouvrir
 * `backup.log`.
 *
 *   BACKUP_STATUS_FILE          chemin du fichier (défaut ~/ai-stories-secrets/backup-status.json)
 *   BACKUP_STATUS_MAX_AGE_HOURS au-delà, la copie est considérée comme absente (défaut 26)
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DEFAULT_STATUS_FILE = path.join(os.homedir(), 'ai-stories-secrets', 'backup-status.json');
const DEFAULT_MAX_AGE_HOURS = 26;

function statusFile() {
  return process.env.BACKUP_STATUS_FILE || DEFAULT_STATUS_FILE;
}

function maxAgeHours() {
  const value = Number(process.env.BACKUP_STATUS_MAX_AGE_HOURS);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_MAX_AGE_HOURS;
}

/**
 * Résultat : { ok, reason, lastBackup, ageHours }.
 * `reason` vaut null, 'missing', 'unreadable', 'failed' ou 'stale'.
 * Aucun problème interne (chemins, messages rclone) n'est renvoyé : la route est
 * réservée aux administrateurs.
 */
function readBackupHealth(now = Date.now()) {
  const file = statusFile();

  let record;
  try {
    record = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    const missing = error.code === 'ENOENT';
    return {
      ok: false,
      reason: missing ? 'missing' : 'unreadable',
      lastBackup: null,
      ageHours: null
    };
  }

  const at = new Date(record?.at);
  if (!record || Number.isNaN(at.getTime())) {
    return { ok: false, reason: 'unreadable', lastBackup: null, ageHours: null };
  }

  const ageHours = Math.round(((now - at.getTime()) / 3_600_000) * 10) / 10;
  const base = { lastBackup: at.toISOString(), ageHours };

  if (record.ok !== true) return { ok: false, reason: 'failed', ...base };
  if (ageHours > maxAgeHours()) return { ok: false, reason: 'stale', ...base };
  return { ok: true, reason: null, ...base };
}

module.exports = { readBackupHealth, statusFile, maxAgeHours, DEFAULT_STATUS_FILE, DEFAULT_MAX_AGE_HOURS };
