const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { spawnSync } = require('node:child_process');
const { createUploadSweep, resolveReportPath } = require('../utils/uploadSweep');
const { BASE_DELAY_MS, MAX_ATTEMPTS } = require('../utils/deletionJobs');
const { fakeModel } = require('./support/fakeStore');

const NOW = new Date('2026-12-03T12:00:00Z');
const TWO_DAYS_AGO = new Date('2026-12-01T12:00:00Z');

const ABANDONED_KEY = 'local/private-story-media-uploads/abandoned';
const RECENT_KEY = 'local/private-story-media-uploads/recent';
const ORPHAN_KEY = 'local/private-story-media/orphan';
const REFERENCED_KEY = 'local/private-story-media/referenced';
const QUEUED_KEY = 'local/private-story-media/queued';

function writeFile(root, relative, content = 'contenu') {
  const target = path.join(root, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
  return target;
}

function relativePath(key) {
  return key.replace(/^local\//, '');
}

function setup() {
  const storageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sweep-uploads-'));
  process.env.STORAGE_DRIVER = 'local';
  process.env.STORAGE_LOCAL_DIRECTORY = storageRoot;

  writeFile(storageRoot, relativePath(ABANDONED_KEY));
  writeFile(storageRoot, relativePath(RECENT_KEY));
  writeFile(storageRoot, relativePath(ORPHAN_KEY));
  writeFile(storageRoot, relativePath(REFERENCED_KEY));
  writeFile(storageRoot, relativePath(QUEUED_KEY));
  fs.mkdirSync(path.join(storageRoot, 'private-story-media', 'empty'), { recursive: true });
  // Dossiers de structure, vides mais nécessaires à l'envoi local.
  fs.mkdirSync(path.join(storageRoot, 'uploads'), { recursive: true });

  const MediaAsset = fakeModel([]);
  const Book = fakeModel([]);
  const StorageDeletionJob = fakeModel([]);

  MediaAsset.seed({
    metadata: { uploadPending: true, uploadKey: ABANDONED_KEY },
    createdAt: TWO_DAYS_AGO,
    updatedAt: TWO_DAYS_AGO
  });
  MediaAsset.seed({
    metadata: { uploadPending: true, uploadKey: RECENT_KEY },
    createdAt: NOW,
    updatedAt: NOW
  });
  MediaAsset.seed({ metadata: {}, storageKey: REFERENCED_KEY });
  StorageDeletionJob.seed({ storageKey: QUEUED_KEY, attempts: 0, nextAttemptAt: TWO_DAYS_AGO });

  const models = { MediaAsset, Book, StorageDeletionJob };
  const sweep = createUploadSweep({
    models,
    storageDirectory: storageRoot,
    now: () => NOW,
    logger: { warn() {} }
  });

  return { storageRoot, MediaAsset, Book, StorageDeletionJob, models, sweep };
}

function exists(storageRoot, key) {
  return fs.existsSync(path.join(storageRoot, relativePath(key)));
}

function cleanup(storageRoot) {
  fs.rmSync(storageRoot, { recursive: true, force: true });
}

test('la simulation par défaut ne supprime rien et décrit le travail à faire', async () => {
  const { storageRoot, MediaAsset, StorageDeletionJob, sweep } = setup();
  try {
    const report = await sweep.run();

    assert.equal(report.dryRun, true);
    assert.deepEqual(report.pendingUploads.planned.map((entry) => entry.key), [ABANDONED_KEY]);
    assert.deepEqual(report.orphans.detected, [ORPHAN_KEY]);
    assert.deepEqual(report.deletionJobs.planned.map((entry) => entry.key), [QUEUED_KEY]);
    assert.ok(report.directories.removed.includes('local/private-story-media/empty'));
    assert.equal(report.errors.length, 0);

    for (const key of [ABANDONED_KEY, RECENT_KEY, ORPHAN_KEY, REFERENCED_KEY, QUEUED_KEY]) {
      assert.equal(exists(storageRoot, key), true, `${key} ne doit pas être supprimé en simulation`);
    }
    assert.equal(fs.existsSync(path.join(storageRoot, 'private-story-media', 'empty')), true);
    assert.equal(MediaAsset.rows.length, 3, 'aucune ligne ne doit disparaître');
    assert.equal(StorageDeletionJob.rows.length, 1);
  } finally {
    cleanup(storageRoot);
  }
});

test('l’application supprime envois abandonnés, orphelins, dossiers vides et rejoue les tâches', async () => {
  const { storageRoot, MediaAsset, StorageDeletionJob, sweep } = setup();
  try {
    const report = await sweep.run({ dryRun: false });

    assert.deepEqual(report.pendingUploads.deleted.map((entry) => entry.key), [ABANDONED_KEY]);
    assert.equal(exists(storageRoot, ABANDONED_KEY), false);
    assert.equal(MediaAsset.rows.length, 2, 'seule la fiche abandonnée disparaît');
    assert.equal(exists(storageRoot, RECENT_KEY), true, 'un dépôt récent est conservé');

    assert.deepEqual(report.orphans.deleted, [ORPHAN_KEY]);
    assert.equal(exists(storageRoot, ORPHAN_KEY), false);
    assert.equal(exists(storageRoot, REFERENCED_KEY), true, 'un fichier référencé est conservé');

    assert.deepEqual(report.deletionJobs.succeeded.map((entry) => entry.key), [QUEUED_KEY]);
    assert.equal(exists(storageRoot, QUEUED_KEY), false);
    assert.equal(StorageDeletionJob.rows.length, 0, 'la tâche réussie est retirée');

    assert.ok(report.directories.removed.includes('local/private-story-media/empty'));
    assert.equal(fs.existsSync(path.join(storageRoot, 'private-story-media', 'empty')), false);
    assert.equal(
      fs.existsSync(path.join(storageRoot, 'uploads')),
      true,
      'les dossiers de structure restent en place'
    );
    assert.equal(report.directories.removed.includes('local/uploads'), false);
    assert.equal(report.errors.length, 0);
  } finally {
    cleanup(storageRoot);
  }
});

test('un fichier temporaire multer dans uploads/ n’est jamais traité comme orphelin', async () => {
  const { storageRoot, sweep } = setup();
  // multer écrit `local/uploads/<uuid>` pendant la requête, avant la création
  // de la fiche MediaAsset : le fichier n’est référencé nulle part à cet instant.
  const tempKey = 'local/uploads/0b7f6e1a-en-cours';
  writeFile(storageRoot, relativePath(tempKey), 'envoi partiel');
  try {
    const simulation = await sweep.run();
    assert.deepEqual(
      simulation.orphans.detected,
      [ORPHAN_KEY],
      'le fichier en cours d’envoi n’est même pas détecté'
    );

    const report = await sweep.run({ dryRun: false });
    assert.equal(exists(storageRoot, tempKey), true, 'le temporaire multer est conservé');
    assert.equal(report.orphans.deleted.includes(tempKey), false);
    assert.deepEqual(report.orphans.deleted, [ORPHAN_KEY], 'les vrais orphelins restent supprimés');
    assert.equal(report.errors.length, 0);
  } finally {
    cleanup(storageRoot);
  }
});

test('le rapport --json est refusé dans le dossier de stockage', () => {
  const root = path.join(os.tmpdir(), 'sweep-report-guard');
  const inside = (fileName) => path.join(root, fileName);

  for (const target of [inside('rapport.json'), root, path.join(root, '..', path.basename(root), 'x.json')]) {
    assert.throws(
      () => resolveReportPath(target, root),
      (error) => error.code === 'REPORT_INSIDE_STORAGE' && /dossier de stockage/.test(error.message),
      `${target} doit être refusé`
    );
  }

  const outside = path.join(os.tmpdir(), 'sweep-report-outside.json');
  assert.equal(resolveReportPath(outside, root), path.resolve(outside), 'un chemin extérieur reste accepté');
  assert.equal(
    resolveReportPath(inside('rapport.json'), null),
    path.resolve(inside('rapport.json')),
    'sur stockage distant (aucun listing local) le chemin est libre'
  );
});

test('le script refuse --json dans le stockage avant toute suppression', () => {
  const storageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sweep-cli-guard-'));
  const orphanPath = writeFile(storageRoot, 'private-story-media/orphelin-cli');
  const reportPath = path.join(storageRoot, 'rapport.json');
  try {
    const result = spawnSync(process.execPath, ['scripts/sweep-uploads.js', '--apply', '--json', reportPath], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, STORAGE_DRIVER: 'local', STORAGE_LOCAL_DIRECTORY: storageRoot },
      encoding: 'utf8'
    });

    assert.equal(result.status, 2, `code de sortie attendu 2, reçu ${result.status} : ${result.stderr}`);
    assert.match(result.stderr, /dossier de stockage/i);
    assert.equal(fs.existsSync(reportPath), false, 'aucun rapport écrit dans le stockage');
    assert.equal(fs.existsSync(orphanPath), true, 'aucune suppression avant le refus');
  } finally {
    fs.rmSync(storageRoot, { recursive: true, force: true });
  }
});

test('un rejeu impossible repousse la tâche avec le backoff', async () => {
  const { storageRoot, StorageDeletionJob, models } = setup();
  const sweep = createUploadSweep({
    models,
    storageDirectory: storageRoot,
    now: () => NOW,
    logger: { warn() {} },
    deleteDocumentObject: async () => {
      throw Object.assign(new Error('EBUSY: fichier verrouillé'), { code: 'EBUSY' });
    }
  });
  try {
    const report = await sweep.run({ dryRun: false });

    const job = StorageDeletionJob.rows.find((row) => row.storageKey === QUEUED_KEY);
    assert.ok(job, 'la tâche doit rester dans la file');
    assert.equal(job.attempts, 1);
    assert.equal(job.lastError, 'EBUSY: fichier verrouillé');
    assert.deepEqual(job.nextAttemptAt, new Date(NOW.getTime() + BASE_DELAY_MS));
    assert.deepEqual(report.deletionJobs.failed.map((entry) => entry.key), [QUEUED_KEY]);
    assert.ok(report.errors.length >= 1);
    assert.equal(exists(storageRoot, QUEUED_KEY), true);
  } finally {
    cleanup(storageRoot);
  }
});

test('une tâche abandonnée ou devenue référencée ne supprime aucun fichier', async () => {
  const { storageRoot, MediaAsset, StorageDeletionJob, models } = setup();
  StorageDeletionJob.seed({
    storageKey: 'local/private-story-media/abandoned-job',
    attempts: MAX_ATTEMPTS,
    nextAttemptAt: TWO_DAYS_AGO
  });
  writeFile(storageRoot, 'private-story-media/abandoned-job');
  StorageDeletionJob.seed({
    storageKey: REFERENCED_KEY,
    attempts: 1,
    nextAttemptAt: TWO_DAYS_AGO
  });

  const sweep = createUploadSweep({
    models,
    storageDirectory: storageRoot,
    now: () => NOW,
    logger: { warn() {} }
  });

  try {
    const report = await sweep.run({ dryRun: false });

    assert.deepEqual(
      report.deletionJobs.exhausted.map((entry) => entry.key),
      ['local/private-story-media/abandoned-job']
    );
    assert.equal(exists(storageRoot, 'local/private-story-media/abandoned-job'), true);
    assert.ok(report.deletionJobs.skipped.some((entry) => entry.key === REFERENCED_KEY));
    assert.equal(exists(storageRoot, REFERENCED_KEY), true, 'le fichier référencé reste en place');
    assert.equal(
      StorageDeletionJob.rows.some((row) => row.storageKey === REFERENCED_KEY),
      false,
      'la tâche devenue inutile est retirée'
    );
    // Seule la fiche du dépôt abandonné disparaît ; celles du fichier référencé restent.
    assert.equal(MediaAsset.rows.length, 2);
    assert.equal(MediaAsset.rows.some((row) => row.storageKey === REFERENCED_KEY), true);
  } finally {
    cleanup(storageRoot);
  }
});
