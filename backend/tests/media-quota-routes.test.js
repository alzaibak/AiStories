const fetch = require('./support/localFetch');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const { PDFDocument, StandardFonts } = require('pdf-lib');

const { app } = require('../index');
const { AuditLog, MediaAsset, User } = require('../models');
const { normalizePdfBuffer } = require('../utils/pdfDocument');

const EDITOR = {
  id: 7,
  role: 'EDITOR',
  status: 'ACTIVE',
  emailVerifiedAt: new Date(),
  tokenVersion: 0,
  mustChangePassword: false,
  language: 'fr'
};

const UPLOAD_KEY = 'local/private-story-media-uploads/test-pending-upload';
const STORAGE_KEY = 'local/private-story-media/test-pending-media';

let tempRoot;
let server;
let baseUrl;
let token;
const originals = {};

async function buildPdf() {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  const page = document.addPage([595, 842]);
  page.drawText('Livre de test — quota', { x: 60, y: 760, size: 14, font });
  page.drawText('y'.repeat(400), { x: 60, y: 700, size: 9, font });
  return Buffer.from(await document.save({ useObjectStreams: false }));
}

/** PDF volontairement verbeux : une réécriture le compresse de ~45 %. */
async function buildVerbosePdf(pages = 5, linesPerPage = 20) {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < pages; index += 1) {
    const page = document.addPage([595, 842]);
    for (let line = 0; line < linesPerPage; line += 1) {
      page.drawText('Livre de test — quota et compression '.repeat(3), {
        x: 40,
        y: 800 - line * 12,
        size: 9,
        font
      });
    }
  }
  return Buffer.from(await document.save({ useObjectStreams: false }));
}

function pendingMedia(uploadKey = UPLOAD_KEY, storageKey = STORAGE_KEY) {
  return {
    id: 55,
    uploadedBy: EDITOR.id,
    mediaType: 'ebook',
    mimeType: 'application/pdf',
    storageKey,
    metadata: { uploadPending: true, uploadKey }
  };
}

test.before(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'media-quota-'));
  process.env.JWT_SECRET_KEY = 'test-secret-media-quota';
  process.env.STORAGE_DRIVER = 'local';
  process.env.STORAGE_LOCAL_DIRECTORY = tempRoot;
  process.env.STORAGE_USER_QUOTA_BYTES = '1000';

  originals.userFindByPk = User.findByPk;
  originals.mediaFindByPk = MediaAsset.findByPk;
  originals.mediaSum = MediaAsset.sum;
  originals.mediaCreate = MediaAsset.create;
  originals.auditCreate = AuditLog.create;

  // Les routes journalisent leurs actions : sans ce bouchon, le test écrirait
  // dans la base de développement (clé étrangère audit_logs.userId).
  AuditLog.create = async () => ({});

  User.findByPk = async () => EDITOR;
  token = jwt.sign(
    { id: EDITOR.id, role: EDITOR.role, status: EDITOR.status, tokenVersion: 0, aud: 'admin', jti: 'media-quota-routes' },
    process.env.JWT_SECRET_KEY
  );

  server = app.listen(0, '127.0.0.1');
  // Course keep-alive : Node ferme une socket inactive après keepAliveTimeout
  // (5 s, plus 1 s de marge depuis Node 22.19/24.6), alors que le pool de
  // `fetch` (undici) garde la sienne jusqu'à ~4 s. Quand la boucle de ce test
  // est retardée par la charge de la suite complète, le client réutilise une
  // socket que le serveur vient de fermer et lit un ECONNRESET
  // (nodejs/undici#3492, #5450). À 0, le serveur ne ferme jamais une socket
  // inactive : la fermeture revient au client, et la course disparaît.
  server.keepAliveTimeout = 0;
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/v1/admin/content/media`;
});

test.after(async () => {
  User.findByPk = originals.userFindByPk;
  MediaAsset.findByPk = originals.mediaFindByPk;
  MediaAsset.sum = originals.mediaSum;
  MediaAsset.create = originals.mediaCreate;
  AuditLog.create = originals.auditCreate;
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

test('quota déjà atteint : upload-url renvoie 413 et ne crée aucun média', async () => {
  let created = 0;
  MediaAsset.sum = async () => 1000;
  MediaAsset.create = async () => {
    created += 1;
    return { id: 1, destroy: async () => {} };
  };

  const response = await fetch(`${baseUrl}/upload-url`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      mediaType: 'ebook',
      fileName: 'livre.pdf',
      mimeType: 'application/pdf',
      depictionPolicyConfirmed: true
    })
  });
  const body = await response.json();

  assert.equal(response.status, 413);
  assert.equal(body.code, 'STORAGE_QUOTA_EXCEEDED');
  assert.equal(body.quota.limitBytes, 1000);
  assert.equal(body.quota.usedBytes, 1000);
  assert.equal(body.quota.remainingBytes, 0);
  assert.equal(created, 0, 'aucun MediaAsset ne doit être créé');
});

test('sous le quota : upload-url délivre un dépôt local et le restant', async () => {
  MediaAsset.sum = async () => 200;
  MediaAsset.create = async (values) => ({
    id: 321,
    ...values,
    destroy: async () => {}
  });

  const response = await fetch(`${baseUrl}/upload-url`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      mediaType: 'ebook',
      fileName: 'livre.pdf',
      mimeType: 'application/pdf',
      depictionPolicyConfirmed: true
    })
  });
  const body = await response.json();

  assert.equal(response.status, 201);
  assert.equal(body.mediaId, 321);
  assert.equal(body.upload.driver, 'local');
  assert.equal(body.upload.url, '/admin/content/media/321/upload');
  assert.equal(body.remainingBytes, 800);
  assert.equal(body.upload.fields && Object.keys(body.upload.fields).length, 0);
});

test('quota atteint : l’envoi local renvoie 413 et n’écrit aucun fichier', async () => {
  MediaAsset.findByPk = async () => pendingMedia();
  MediaAsset.sum = async () => 1000;

  const form = new FormData();
  form.append('file', new Blob([await buildPdf()], { type: 'application/pdf' }), 'livre.pdf');
  const response = await fetch(`${baseUrl}/55/upload`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: form
  });
  const body = await response.json();

  assert.equal(response.status, 413);
  assert.equal(body.code, 'STORAGE_QUOTA_EXCEEDED');
  assert.equal(fs.existsSync(path.join(tempRoot, 'private-story-media-uploads', 'test-pending-upload')), false);
});

test('sous le quota : l’envoi local écrit le fichier et renvoie sa taille', async () => {
  process.env.STORAGE_USER_QUOTA_BYTES = String(10 * 1024 * 1024);
  MediaAsset.findByPk = async () => pendingMedia();
  MediaAsset.sum = async () => 0;

  try {
    const form = new FormData();
    form.append('file', new Blob([await buildPdf()], { type: 'application/pdf' }), 'livre.pdf');
    const response = await fetch(`${baseUrl}/55/upload`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: form
    });
    const body = await response.json();

    assert.equal(response.status, 201);
    assert.equal(body.uploaded, true);
    assert.ok(body.bytes > 0);

    const stored = path.join(tempRoot, 'private-story-media-uploads', 'test-pending-upload');
    assert.equal(fs.existsSync(stored), true);
    assert.equal(fs.statSync(stored).size, body.bytes);

    const leftovers = fs.readdirSync(path.join(tempRoot, 'uploads'));
    assert.deepEqual(leftovers, [], 'le fichier temporaire doit être supprimé');
  } finally {
    process.env.STORAGE_USER_QUOTA_BYTES = '1000';
  }
});

test('quota atteint à la finalisation : 413 et l’objet déposé est supprimé', async () => {
  process.env.STORAGE_USER_QUOTA_BYTES = '1';
  const uploadKey = 'local/private-story-media-uploads/test-complete-quota';
  const pendingPath = path.join(tempRoot, 'private-story-media-uploads', 'test-complete-quota');
  fs.mkdirSync(path.dirname(pendingPath), { recursive: true });
  fs.writeFileSync(pendingPath, await buildPdf());

  let saves = 0;
  const media = {
    ...pendingMedia(uploadKey, 'local/private-story-media/test-complete-quota'),
    save: async () => {
      saves += 1;
    }
  };
  MediaAsset.findByPk = async () => media;
  MediaAsset.sum = async () => 0;

  try {
    const response = await fetch(`${baseUrl}/55/complete`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` }
    });
    const body = await response.json();

    assert.equal(response.status, 413);
    assert.equal(body.code, 'STORAGE_QUOTA_EXCEEDED');
    assert.equal(saves, 0, 'le média ne doit pas être finalisé');
    assert.equal(media.size, undefined);
    assert.equal(media.metadata.uploadPending, true, 'la fiche reste en attente pour un nouvel envoi');
    assert.equal(
      fs.existsSync(pendingPath),
      false,
      'l’objet déposé doit être supprimé, pas laissé orphelin'
    );

    // Sans renvoi du fichier, une nouvelle finalisation ne doit pas finir en 500.
    const retry = await fetch(`${baseUrl}/55/complete`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` }
    });
    const retryBody = await retry.json();
    assert.equal(retry.status, 409);
    assert.equal(retryBody.code, 'UPLOAD_MISSING');
    assert.equal(saves, 0);
  } finally {
    process.env.STORAGE_USER_QUOTA_BYTES = '1000';
  }
});

test('finalisation locale : le PDF validé à l’envoi n’est pas relu ni réécrit', async () => {
  process.env.STORAGE_USER_QUOTA_BYTES = String(10 * 1024 * 1024);
  const uploadKey = 'local/private-story-media-uploads/test-complete-no-rewrite';
  const pendingPath = path.join(tempRoot, 'private-story-media-uploads', 'test-complete-no-rewrite');
  fs.mkdirSync(path.dirname(pendingPath), { recursive: true });

  // Fixture : un PDF volontairement verbeux, qu'une seconde réécriture
  // compresserait — sans quoi le test ne prouverait rien.
  const verbose = await buildVerbosePdf();
  const wouldCompress = await normalizePdfBuffer(verbose);
  assert.equal(wouldCompress.compressed, true, 'fixture : le PDF doit être compressible');
  fs.writeFileSync(pendingPath, verbose);

  const media = {
    ...pendingMedia(uploadKey, 'local/private-story-media/test-complete-no-rewrite'),
    save: async () => {}
  };
  MediaAsset.findByPk = async () => media;
  MediaAsset.sum = async () => 0;

  try {
    const response = await fetch(`${baseUrl}/55/complete`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` }
    });
    const body = await response.json();

    assert.equal(response.status, 200, `finalisation refusée : ${response.status} ${JSON.stringify(body)}`);
    const promoted = path.join(tempRoot, 'private-story-media', 'test-complete-no-rewrite');
    assert.equal(fs.existsSync(pendingPath), false, 'la clé de dépôt doit être promue puis retirée');
    assert.deepEqual(
      fs.readFileSync(promoted),
      verbose,
      'le PDF ne doit pas être réécrit à la finalisation : l’envoi l’a déjà fait'
    );
    assert.equal(media.size, verbose.length);
  } finally {
    process.env.STORAGE_USER_QUOTA_BYTES = '1000';
  }
});

test('un PDF corrompu est refusé à l’envoi (422 INVALID_PDF)', async () => {
  process.env.STORAGE_USER_QUOTA_BYTES = String(10 * 1024 * 1024);
  const corruptKey = 'local/private-story-media-uploads/test-corrupt-upload';
  MediaAsset.findByPk = async () => pendingMedia(corruptKey, 'local/private-story-media/test-corrupt-media');
  MediaAsset.sum = async () => 0;

  try {
    const broken = Buffer.concat([
      Buffer.from('%PDF-1.7\n', 'latin1'),
      Buffer.alloc(3000, 0x41)
    ]);
    const form = new FormData();
    form.append('file', new Blob([broken], { type: 'application/pdf' }), 'casse.pdf');
    const response = await fetch(`${baseUrl}/55/upload`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: form
    });
    const body = await response.json();

    assert.equal(response.status, 422);
    assert.equal(body.code, 'INVALID_PDF');
    assert.equal(fs.existsSync(path.join(tempRoot, 'private-story-media-uploads', 'test-corrupt-upload')), false);
  } finally {
    process.env.STORAGE_USER_QUOTA_BYTES = '1000';
  }
});
