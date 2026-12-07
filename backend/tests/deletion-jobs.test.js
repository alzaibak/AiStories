const test = require('node:test');
const assert = require('node:assert/strict');

const {
  BASE_DELAY_MS,
  MAX_DELAY_MS,
  MAX_ATTEMPTS,
  delayForAttempt,
  enqueueDeletionJob,
  dueDeletionJobs,
  recordJobFailure,
  removeDeletionJob
} = require('../utils/deletionJobs');
const { fakeModel } = require('./support/fakeStore');

const NOW = new Date('2026-12-03T10:00:00Z');
const KEY = 'local/private-story-media/locked-file';

function setup() {
  const rows = [];
  const StorageDeletionJob = fakeModel(rows);
  return { rows, StorageDeletionJob, models: { StorageDeletionJob } };
}

test('le backoff double à chaque tentative jusqu’au plafond de 24 h', () => {
  assert.equal(delayForAttempt(1), BASE_DELAY_MS);
  assert.equal(delayForAttempt(2), 2 * BASE_DELAY_MS);
  assert.equal(delayForAttempt(3), 4 * BASE_DELAY_MS);
  assert.equal(delayForAttempt(9), 256 * BASE_DELAY_MS);
  assert.equal(delayForAttempt(10), MAX_DELAY_MS);
  assert.equal(delayForAttempt(99), MAX_DELAY_MS);
});

test('une suppression en échec entre dans la file avec sa clé et son erreur', async () => {
  const { rows, models } = setup();
  const job = await enqueueDeletionJob({
    storageKey: KEY,
    error: new Error('EBUSY: resource busy'),
    models,
    now: NOW
  });

  assert.equal(rows.length, 1);
  assert.equal(job.storageKey, KEY);
  assert.equal(job.attempts, 0);
  assert.equal(job.source, 'media-cleanup');
  assert.equal(job.lastError, 'EBUSY: resource busy');
  assert.deepEqual(job.nextAttemptAt, NOW);
});

test('une nouvelle panne met à jour la tâche sans remettre les tentatives à zéro', async () => {
  const { rows, models } = setup();
  const job = await enqueueDeletionJob({ storageKey: KEY, error: new Error('première'), models, now: NOW });
  await job.update({ attempts: 4 });
  const later = new Date(NOW.getTime() + 60_000);

  const again = await enqueueDeletionJob({ storageKey: KEY, error: new Error('seconde'), models, now: later });

  assert.equal(rows.length, 1);
  assert.equal(again.attempts, 4);
  assert.equal(again.lastError, 'seconde');
  assert.deepEqual(again.nextAttemptAt, later);
});

test('une tâche abandonnée le reste si la panne se reproduit', async () => {
  const { models } = setup();
  const job = await enqueueDeletionJob({ storageKey: KEY, error: new Error('panne'), models, now: NOW });
  await job.update({ attempts: MAX_ATTEMPTS, nextAttemptAt: null });

  const again = await enqueueDeletionJob({ storageKey: KEY, error: new Error('encore'), models, now: NOW });

  assert.equal(again.attempts, MAX_ATTEMPTS);
  assert.equal(again.nextAttemptAt, null);
});

test('un échec repousse la tentative suivante puis abandonne après dix essais', async () => {
  const { models } = setup();
  const job = await enqueueDeletionJob({ storageKey: KEY, error: new Error('panne'), models, now: NOW });

  const first = await recordJobFailure({ job, error: new Error('EBUSY'), now: NOW });
  assert.equal(first.attempts, 1);
  assert.equal(first.exhausted, false);
  assert.deepEqual(first.nextAttemptAt, new Date(NOW.getTime() + BASE_DELAY_MS));
  assert.equal(job.lastError, 'EBUSY');

  await job.update({ attempts: 9, nextAttemptAt: NOW });
  const last = await recordJobFailure({ job, error: new Error('toujours bloqué'), now: NOW });

  assert.equal(last.attempts, MAX_ATTEMPTS);
  assert.equal(last.exhausted, true);
  assert.equal(last.nextAttemptAt, null);
  assert.equal(job.nextAttemptAt, null);
});

test('seules les tâches dues et non abandonnées sont rejouées', async () => {
  const { rows, StorageDeletionJob, models } = setup();
  StorageDeletionJob.seed({ storageKey: 'due', attempts: 0, nextAttemptAt: new Date(NOW.getTime() - 60_000) });
  StorageDeletionJob.seed({ storageKey: 'future', attempts: 0, nextAttemptAt: new Date(NOW.getTime() + 60_000) });
  StorageDeletionJob.seed({ storageKey: 'abandonnée', attempts: MAX_ATTEMPTS, nextAttemptAt: null });
  StorageDeletionJob.seed({ storageKey: 'due-2', attempts: 2, nextAttemptAt: new Date(NOW.getTime() - 120_000) });

  const due = await dueDeletionJobs({ models, now: NOW });
  assert.deepEqual(due.map((job) => job.storageKey).sort(), ['due', 'due-2']);

  const limited = await dueDeletionJobs({ models, now: NOW, limit: 1 });
  assert.equal(limited.length, 1);
  assert.equal(rows.length, 4);
});

test('une suppression réussie retire la tâche de la file', async () => {
  const { rows, models } = setup();
  const job = await enqueueDeletionJob({ storageKey: KEY, error: new Error('panne'), models, now: NOW });

  await removeDeletionJob(job);

  assert.equal(rows.length, 0);
  assert.deepEqual(await dueDeletionJobs({ models, now: NOW }), []);
});
