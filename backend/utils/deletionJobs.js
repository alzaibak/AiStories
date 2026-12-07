'use strict';

const { Op } = require('sequelize');
const defaultModels = require('../models');

/** Backoff exponentiel : 5 min, 10 min, 20 min… plafonné à 24 h. */
const BASE_DELAY_MS = 5 * 60 * 1000;
const MAX_DELAY_MS = 24 * 60 * 60 * 1000;
const MAX_ATTEMPTS = 10;

function delayForAttempt(attempts) {
  const exponent = Math.max(0, Number(attempts) - 1);
  return Math.min(BASE_DELAY_MS * 2 ** exponent, MAX_DELAY_MS);
}

function truncate(message) {
  return String(message || 'Suppression impossible.').slice(0, 2000);
}

/**
 * Entre une suppression de fichier en échec dans la file. Sans effet si le
 * modèle n'est pas disponible (base non migrée) : l'appelant doit pouvoir
 * continuer à supprimer la ligne métier.
 */
async function enqueueDeletionJob({
  storageKey,
  error,
  source = 'media-cleanup',
  models = defaultModels,
  now = new Date()
}) {
  if (!storageKey) return null;
  const Model = models.StorageDeletionJob;
  if (!Model) return null;
  const lastError = truncate(error?.message || error);
  const existing = await Model.findOne({ where: { storageKey } });
  if (existing) {
    // Une nouvelle panne ne remet pas le compteur à zéro, et ne réveille pas
    // une tâche abandonnée après le maximum de tentatives.
    const exhausted = Number(existing.attempts || 0) >= MAX_ATTEMPTS;
    await existing.update({ lastError, nextAttemptAt: exhausted ? null : now });
    return existing;
  }
  return Model.create({
    storageKey,
    attempts: 0,
    nextAttemptAt: now,
    lastError,
    source
  });
}

/** Tâches dues maintenant, les plus anciennes d'abord. */
async function dueDeletionJobs({ models = defaultModels, now = new Date(), limit = 200 } = {}) {
  const Model = models.StorageDeletionJob;
  if (!Model) return [];
  return Model.findAll({
    where: { nextAttemptAt: { [Op.ne]: null, [Op.lte]: now } },
    order: [['nextAttemptAt', 'ASC']],
    limit
  });
}

/** Enregistre un échec : compteur +1 et prochaine tentative repoussée. */
async function recordJobFailure({ job, error, now = new Date() } = {}) {
  if (!job) return null;
  const attempts = Number(job.attempts || 0) + 1;
  const exhausted = attempts >= MAX_ATTEMPTS;
  await job.update({
    attempts,
    nextAttemptAt: exhausted ? null : new Date(now.getTime() + delayForAttempt(attempts)),
    lastError: truncate(error?.message || error)
  });
  return {
    attempts,
    exhausted,
    nextAttemptAt: exhausted ? null : job.nextAttemptAt
  };
}

async function removeDeletionJob(job) {
  if (!job) return;
  await job.destroy();
}

module.exports = {
  BASE_DELAY_MS,
  MAX_DELAY_MS,
  MAX_ATTEMPTS,
  delayForAttempt,
  enqueueDeletionJob,
  dueDeletionJobs,
  recordJobFailure,
  removeDeletionJob
};
