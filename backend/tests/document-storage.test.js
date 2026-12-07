const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  createUploadForm,
  createMediaUploadForm,
  createMediaUploadKey,
  createMediaKey,
  getDocumentMetadata,
  getStorageDriver,
  promoteUploadedMedia,
  deleteDocumentObject,
  mediaUploadMatches,
  MAX_DOCUMENT_BYTES
} = require('../utils/documentStorage');

test('le stockage refuse tout pilote distant et rend un formulaire local', async () => {
  const environmentKeys = ['STORAGE_DRIVER', 'STORAGE_LOCAL_DIRECTORY', 'STORAGE_MAX_UPLOAD_BYTES'];
  const previousEnvironment = Object.fromEntries(environmentKeys.map((key) => [key, process.env[key]]));

  try {
    for (const key of environmentKeys) delete process.env[key];
    process.env.STORAGE_DRIVER = 's3';
    await assert.rejects(
      createUploadForm({ localUploadUrl: '/admin/content/media/5/upload' }),
      (error) => error.status === 503 && error.code === 'STORAGE_NOT_CONFIGURED'
    );

    process.env.STORAGE_DRIVER = 'local';
    const upload = await createUploadForm({ localUploadUrl: '/admin/content/media/5/upload' });
    assert.deepEqual(upload, {
      driver: 'local',
      url: '/admin/content/media/5/upload',
      fields: {}
    });
    assert.equal(MAX_DOCUMENT_BYTES, 20 * 1024 * 1024);
  } finally {
    for (const key of environmentKeys) {
      if (previousEnvironment[key] === undefined) delete process.env[key];
      else process.env[key] = previousEnvironment[key];
    }
  }
});

test('le stockage reste local par défaut, y compris en production', () => {
  const environmentKeys = ['STORAGE_DRIVER', 'NODE_ENV'];
  const previousEnvironment = Object.fromEntries(environmentKeys.map((key) => [key, process.env[key]]));

  try {
    delete process.env.STORAGE_DRIVER;
    process.env.NODE_ENV = 'production';
    assert.equal(getStorageDriver(), 'local');

    process.env.NODE_ENV = 'development';
    assert.equal(getStorageDriver(), 'local');

    // Aucun stockage externe : une configuration héritée est refusée, pas suivie.
    process.env.STORAGE_DRIVER = 's3';
    assert.throws(
      () => getStorageDriver(),
      (error) => error.status === 503 && error.code === 'STORAGE_NOT_CONFIGURED'
    );
  } finally {
    for (const key of environmentKeys) {
      if (previousEnvironment[key] === undefined) delete process.env[key];
      else process.env[key] = previousEnvironment[key];
    }
  }
});

test('aucune fabrique de clé exportée ne produit de clé hors du préfixe local/', () => {
  const storage = require('../utils/documentStorage');
  const previousDriver = process.env.STORAGE_DRIVER;

  try {
    process.env.STORAGE_DRIVER = 'local';
    const keyFactories = Object.entries(storage)
      .filter(([name, value]) => /^create[A-Za-z]*Key$/.test(name) && typeof value === 'function');

    assert.ok(keyFactories.length > 0, 'aucune fabrique de clé exportée');
    for (const [name, factory] of keyFactories) {
      const key = factory('test');
      assert.ok(
        key.startsWith('local/'),
        `${name} produit une clé hors du stockage local : ${key}`
      );
      assert.equal(storage.localStoragePath(key).startsWith(storage.getLocalStorageDirectory()), true);
    }
  } finally {
    if (previousDriver === undefined) delete process.env.STORAGE_DRIVER;
    else process.env.STORAGE_DRIVER = previousDriver;
  }
});

test('le démarrage crée les dossiers du stockage privé local', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'story-storage-boot-'));
  const storageRoot = path.join(directory, 'private_uploads');
  const previous = {
    STORAGE_DRIVER: process.env.STORAGE_DRIVER,
    STORAGE_LOCAL_DIRECTORY: process.env.STORAGE_LOCAL_DIRECTORY
  };

  try {
    process.env.STORAGE_DRIVER = 'local';
    process.env.STORAGE_LOCAL_DIRECTORY = storageRoot;
    const storage = require('../utils/documentStorage');

    await assert.rejects(fs.access(storageRoot));
    await storage.ensureLocalStorageDirectories();

    for (const name of ['uploads', 'private-story-media', 'private-story-media-uploads']) {
      const stat = await fs.stat(path.join(storageRoot, name));
      assert.equal(stat.isDirectory(), true, `${name} n’est pas un dossier`);
    }
    assert.equal(storage.getLocalUploadDirectory(), path.join(storageRoot, 'uploads'));

    // Appel répété : le démarrage ne doit jamais échouer sur des dossiers déjà présents.
    await storage.ensureLocalStorageDirectories();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('le stockage local privé crée des uploads de taille limitée et finalise les fichiers', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'story-private-storage-'));
  const environmentKeys = ['STORAGE_DRIVER', 'STORAGE_LOCAL_DIRECTORY', 'STORAGE_MAX_UPLOAD_BYTES'];
  const previousEnvironment = Object.fromEntries(environmentKeys.map((key) => [key, process.env[key]]));

  try {
    process.env.STORAGE_DRIVER = 'local';
    process.env.STORAGE_LOCAL_DIRECTORY = directory;
    delete process.env.STORAGE_MAX_UPLOAD_BYTES;
    const uploadKey = createMediaUploadKey();
    const mediaKey = createMediaKey();
    const upload = await createMediaUploadForm({
      key: uploadKey,
      mimeType: 'application/pdf',
      localUploadUrl: '/admin/content/media/5/upload'
    });
    assert.deepEqual(upload, {
      driver: 'local',
      url: '/admin/content/media/5/upload',
      fields: {}
    });

    const sourcePath = path.join(directory, 'pending-upload');
    await fs.writeFile(sourcePath, Buffer.from('%PDF-1.7\nprivate test'));
    const { storeLocalUploadFile } = require('../utils/documentStorage');
    assert.equal(mediaUploadMatches({
      filePath: sourcePath,
      mimeType: 'application/pdf',
      mediaType: 'ebook'
    }), true);
    assert.equal(mediaUploadMatches({
      filePath: sourcePath,
      mimeType: 'image/png',
      mediaType: 'cover'
    }), false);
    await storeLocalUploadFile({ sourcePath, key: uploadKey });
    const metadata = await getDocumentMetadata(uploadKey);
    assert.equal(metadata.ContentType, 'application/pdf');
    assert.equal(metadata.DetectedContentType, 'application/pdf');
    assert.equal(metadata.ContentLength, Buffer.byteLength('%PDF-1.7\nprivate test'));

    await promoteUploadedMedia({ sourceKey: uploadKey, destinationKey: mediaKey });
    assert.equal((await fs.readFile(path.join(directory, mediaKey.slice('local/'.length)))).toString(), '%PDF-1.7\nprivate test');
    await deleteDocumentObject(mediaKey);
    await assert.rejects(fs.stat(path.join(directory, mediaKey.slice('local/'.length))));
  } finally {
    for (const key of environmentKeys) {
      if (previousEnvironment[key] === undefined) delete process.env[key];
      else process.env[key] = previousEnvironment[key];
    }
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('la validation de fichier refuse un texte ou une fausse extension présentés comme PDF', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'story-upload-validation-'));
  const fakePdfPath = path.join(directory, 'misleading.pdf');
  try {
    await fs.writeFile(fakePdfPath, '<html>not a PDF</html>');
    assert.equal(mediaUploadMatches({
      filePath: fakePdfPath,
      mimeType: 'application/pdf',
      mediaType: 'ebook'
    }), false);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
