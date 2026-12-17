'use strict';

const fs = require('fs');
const path = require('path');
// Les modèles, le stockage et la file de suppression sont chargés à l'appel de
// `createUploadSweep`, pas à l'import : la CLI peut refuser un `--json` invalide
// sans ouvrir de connexion à la base.

const DEFAULT_MAX_AGE_HOURS = 24;
const DEFAULT_LIMIT = 200;
// Dossiers de structure créés au démarrage de l'API : les retirer casserait
// l'envoi local (multer écrit dans `uploads/`).
const STRUCTURAL_DIRECTORIES = new Set(['uploads', 'private-story-media', 'private-story-media-uploads', 'private-documents']);
// Dossier des fichiers temporaires de multer : `local/uploads/<uuid>` est écrit
// pendant la requête, avant que la fiche MediaAsset ne soit créée. Un fichier
// sans référence y est donc normal, pas orphelin ; le balayer supprimerait un
// envoi en cours.
const IN_PROGRESS_DIRECTORY = 'local/uploads';

function isUploadInProgress(key) {
  return key === IN_PROGRESS_DIRECTORY || key.startsWith(`${IN_PROGRESS_DIRECTORY}/`);
}

/**
 * Refuse d'écrire le rapport JSON dans le dossier scruté : il n'y serait
 * référencé par aucune ligne et le balayage suivant le supprimerait.
 * Renvoie le chemin absolu du rapport.
 */
function resolveReportPath(reportPath, storageDirectory) {
  const target = path.resolve(reportPath);
  if (!storageDirectory) return target; // stockage distant : aucun listing local
  const normalize = (value) => (process.platform === 'win32'
    ? path.resolve(value).toLowerCase()
    : path.resolve(value));
  const relative = path.relative(normalize(storageDirectory), normalize(target));
  const inside = relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
  if (inside) {
    const error = new Error(
      `Le rapport --json ne peut pas être écrit dans le dossier de stockage surveillé (${path.resolve(storageDirectory)}) : ` +
      'le balayage suivant le prendrait pour un orphelin et le supprimerait. ' +
      'Choisissez un chemin hors de ce dossier, par exemple docs/rapports/.'
    );
    error.code = 'REPORT_INSIDE_STORAGE';
    throw error;
  }
  return target;
}

function isDeletableKey(key) {
  return Boolean(key) && typeof key === 'string' && !key.startsWith('builtin:');
}

function metadataOf(row) {
  const value = row?.metadata;
  if (!value) return {};
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) || {};
    } catch {
      return {};
    }
  }
  return value;
}

function bookDocumentKeys(book) {
  const keys = [book?.fileStorageKey, book?.previewFileKey].filter(isDeletableKey);
  const files = book?.bookFiles;
  if (files && typeof files === 'object') {
    for (const entry of Object.values(files)) {
      if (isDeletableKey(entry?.key)) keys.push(entry.key);
    }
  }
  return keys;
}

/**
 * Balayage du stockage privé. Le service est injectable (modèles, système de
 * fichiers, stockage) pour être testé sans base ni vrai disque, et le script
 * `scripts/sweep-uploads.js` n'est qu'une enveloppe CLI.
 */
function createUploadSweep({
  models = null,
  fileSystem = fs,
  storageDirectory = null,
  deleteDocumentObject = null,
  queueDeletionJob = null,
  now = () => new Date(),
  logger = console
} = {}) {
  const activeModels = models || require('../models');
  const { MediaAsset, Book, StorageDeletionJob, PrivateDocument } = activeModels;
  const removeDocumentObject = deleteDocumentObject || require('./documentStorage').deleteDocumentObject;
  const deletionJobs = require('./deletionJobs');
  const queueDeletionJobFn = queueDeletionJob || deletionJobs.enqueueDeletionJob;

  function fail(report, context, error) {
    const message = `${context} : ${error?.message || error}`;
    report.errors.push(message);
    logger.warn(`[sweep-uploads] ${message}`);
  }

  /** Clés encore référencées par une ligne : jamais supprimées. */
  async function referenceIndex(report) {
    const keys = new Set();
    if (MediaAsset) {
      const assets = await MediaAsset.findAll({});
      for (const asset of assets) {
        if (isDeletableKey(asset.storageKey)) keys.add(asset.storageKey);
        const uploadKey = metadataOf(asset).uploadKey;
        if (isDeletableKey(uploadKey)) keys.add(uploadKey);
      }
    }
    if (Book) {
      const books = await Book.findAll({});
      for (const book of books) {
        for (const key of bookDocumentKeys(book)) keys.add(key);
      }
    }
    if (PrivateDocument) {
      const documents = await PrivateDocument.findAll({});
      for (const document of documents) {
        if (isDeletableKey(document.storageKey)) keys.add(document.storageKey);
      }
    }
    return keys;
  }

  async function scheduledJobKeys(report) {
    const keys = new Set();
    if (!StorageDeletionJob) return keys;
    try {
      const jobs = await StorageDeletionJob.findAll({});
      for (const job of jobs) {
        if (job.storageKey) keys.add(job.storageKey);
      }
    } catch (error) {
      fail(report, 'file de suppression', error);
    }
    return keys;
  }

  async function abandonedUploads(maxAgeHours) {
    if (!MediaAsset) return [];
    const cutoff = now().getTime() - maxAgeHours * 60 * 60 * 1000;
    const rows = await MediaAsset.findAll({});
    return rows.filter((row) => {
      if (!metadataOf(row).uploadPending) return false;
      const reference = row.updatedAt || row.createdAt;
      const timestamp = reference ? new Date(reference).getTime() : NaN;
      return Number.isFinite(timestamp) && timestamp <= cutoff;
    });
  }

  async function sweepPendingUploads(report, { dryRun, maxAgeHours }) {
    let rows;
    try {
      rows = await abandonedUploads(maxAgeHours);
    } catch (error) {
      fail(report, 'envois abandonnés', error);
      return;
    }
    report.scanned.pendingUploads = rows.length;
    for (const row of rows) {
      const key = metadataOf(row).uploadKey;
      if (!isDeletableKey(key)) {
        report.pendingUploads.skipped.push({ id: row.id, reason: 'aucune clé de dépôt' });
        continue;
      }
      if (dryRun) {
        report.pendingUploads.planned.push({ id: row.id, key });
        continue;
      }
      try {
        await removeDocumentObject(key);
        await row.destroy();
        report.pendingUploads.deleted.push({ id: row.id, key });
      } catch (error) {
        fail(report, `envoi abandonné ${key}`, error);
        report.pendingUploads.failed.push({ id: row.id, key });
        try {
          await queueDeletionJobFn({ storageKey: key, error, source: 'sweep-pending', models: activeModels, now: now() });
        } catch (queueError) {
          fail(report, `file de suppression (${key})`, queueError);
        }
      }
    }
  }

  async function sweepDeletionJobs(report, { dryRun, references, limit }) {
    let jobs;
    try {
      jobs = await deletionJobs.dueDeletionJobs({ models: activeModels, now: now(), limit });
    } catch (error) {
      fail(report, 'file de suppression', error);
      return;
    }
    report.scanned.deletionJobs = jobs.length;
    report.deletionJobs.due = jobs.length;

    for (const job of jobs) {
      const key = job.storageKey;
      const attempts = Number(job.attempts || 0);
      if (attempts >= deletionJobs.MAX_ATTEMPTS || job.nextAttemptAt === null) {
        report.deletionJobs.exhausted.push({ key, attempts });
        continue;
      }
      if (references.has(key)) {
        // Le fichier est de nouveau référencé : la tâche n'a plus lieu d'être.
        report.deletionJobs.skipped.push({ key, reason: 'référencé' });
        if (!dryRun) {
          try {
            await job.destroy();
          } catch (error) {
            fail(report, `tâche ${key}`, error);
          }
        }
        continue;
      }
      if (dryRun) {
        report.deletionJobs.planned.push({ key, attempts });
        continue;
      }
      try {
        await removeDocumentObject(key);
        await job.destroy();
        report.deletionJobs.succeeded.push({ key, attempts });
      } catch (error) {
        fail(report, `rejeu de la suppression ${key}`, error);
        try {
          const state = await deletionJobs.recordJobFailure({ job, error, now: now() });
          if (state.exhausted) {
            report.deletionJobs.exhausted.push({ key, attempts: state.attempts });
          } else {
            report.deletionJobs.failed.push({ key, attempts: state.attempts, nextAttemptAt: state.nextAttemptAt });
          }
        } catch (failureError) {
          fail(report, `report de la tâche ${key}`, failureError);
        }
      }
    }
  }

  async function listStoredFiles(root) {
    const files = [];
    async function walk(directory, prefix) {
      let entries;
      try {
        entries = await fileSystem.promises.readdir(directory, { withFileTypes: true });
      } catch (error) {
        if (error.code === 'ENOENT') return;
        throw error;
      }
      for (const entry of entries) {
        const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          await walk(path.join(directory, entry.name), relative);
        } else if (entry.isFile()) {
          files.push({ key: `local/${relative}`, filePath: path.join(directory, entry.name) });
        }
      }
    }
    await walk(root, '');
    return files;
  }

  async function sweepOrphans(report, { dryRun, references, jobKeys }) {
    if (!storageDirectory) {
      report.storageScanned = false;
      return;
    }
    let files;
    try {
      files = await listStoredFiles(storageDirectory);
    } catch (error) {
      report.storageScanned = false;
      fail(report, 'lecture du stockage', error);
      return;
    }
    report.scanned.files = files.length;
    for (const file of files) {
      if (isUploadInProgress(file.key)) continue;
      if (references.has(file.key) || jobKeys.has(file.key)) continue;
      report.orphans.detected.push(file.key);
      if (dryRun) continue;
      try {
        await removeDocumentObject(file.key);
        report.orphans.deleted.push(file.key);
      } catch (error) {
        fail(report, `orphelin ${file.key}`, error);
        report.orphans.failed.push(file.key);
        try {
          await queueDeletionJobFn({ storageKey: file.key, error, source: 'sweep-orphan', models: activeModels, now: now() });
        } catch (queueError) {
          fail(report, `file de suppression (${file.key})`, queueError);
        }
      }
    }
  }

  /** Retire les dossiers devenus vides, du plus profond au plus haut. */
  async function sweepDirectories(report, { dryRun }) {
    if (!storageDirectory) return;
    async function visit(directory, relative) {
      let entries;
      try {
        entries = await fileSystem.promises.readdir(directory, { withFileTypes: true });
      } catch (error) {
        if (error.code === 'ENOENT') return;
        throw error;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        await visit(path.join(directory, entry.name), relative ? `${relative}/${entry.name}` : entry.name);
      }
      if (!relative) return; // la racine du stockage reste toujours en place
      if (STRUCTURAL_DIRECTORIES.has(relative)) return;
      const remaining = await fileSystem.promises.readdir(directory);
      if (remaining.length) return;
      report.directories.removed.push(`local/${relative}`);
      if (!dryRun) await fileSystem.promises.rmdir(directory);
    }
    try {
      await visit(storageDirectory, '');
    } catch (error) {
      fail(report, 'dossiers vides', error);
    }
  }

  async function run({ dryRun = true, maxAgeHours = DEFAULT_MAX_AGE_HOURS, limit = DEFAULT_LIMIT } = {}) {
    const report = {
      dryRun: Boolean(dryRun),
      startedAt: now().toISOString(),
      finishedAt: null,
      storageScanned: Boolean(storageDirectory),
      scanned: { files: 0, pendingUploads: 0, deletionJobs: 0 },
      pendingUploads: { planned: [], deleted: [], failed: [], skipped: [] },
      orphans: { detected: [], deleted: [], failed: [] },
      directories: { removed: [] },
      deletionJobs: { due: 0, planned: [], succeeded: [], failed: [], exhausted: [], skipped: [] },
      errors: []
    };

    await sweepPendingUploads(report, { dryRun: report.dryRun, maxAgeHours });

    let references = new Set();
    try {
      references = await referenceIndex(report);
    } catch (error) {
      fail(report, 'références en base', error);
    }

    const jobKeys = await scheduledJobKeys(report);
    await sweepDeletionJobs(report, { dryRun: report.dryRun, references, limit: Number(limit) || DEFAULT_LIMIT });
    await sweepOrphans(report, { dryRun: report.dryRun, references, jobKeys });
    await sweepDirectories(report, { dryRun: report.dryRun });

    report.finishedAt = now().toISOString();
    return report;
  }

  return { run };
}

function summarize(report) {
  const { MAX_ATTEMPTS } = require('./deletionJobs');
  const mode = report.dryRun ? 'simulation (aucune suppression)' : 'application';
  return [
    `Balayage du stockage privé — ${mode}`,
    `Fichiers examinés : ${report.scanned.files}${report.storageScanned ? '' : ' (stockage non balayé)'}`,
    `Envois abandonnés : ${report.pendingUploads.deleted.length} supprimé(s), ` +
      `${report.pendingUploads.planned.length} prévu(s), ${report.pendingUploads.failed.length} en échec`,
    `Orphelins : ${report.orphans.detected.length} détecté(s), ${report.orphans.deleted.length} supprimé(s)`,
    `Dossiers vides : ${report.directories.removed.length} retiré(s)`,
    `Tâches de suppression : ${report.deletionJobs.due} due(s), ` +
      `${report.deletionJobs.succeeded.length} réussie(s), ${report.deletionJobs.failed.length} échouée(s), ` +
      `${report.deletionJobs.exhausted.length} abandonnée(s) après ${MAX_ATTEMPTS} tentatives`,
    `Erreurs : ${report.errors.length}`
  ].join('\n');
}

module.exports = {
  DEFAULT_MAX_AGE_HOURS,
  DEFAULT_LIMIT,
  createUploadSweep,
  resolveReportPath,
  summarize,
  isDeletableKey,
  bookDocumentKeys,
  metadataOf
};
