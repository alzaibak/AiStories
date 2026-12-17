const { randomUUID } = require('crypto');
const fs = require('fs');
const path = require('path');

const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;
const DEFAULT_LOCAL_DIRECTORY = path.join(__dirname, '..', 'private_uploads');

function storageConfigurationError() {
  const error = new Error('Private file storage must use the local driver.');
  error.status = 503;
  error.code = 'STORAGE_NOT_CONFIGURED';
  return error;
}

/**
 * Le stockage est local uniquement : les fichiers privés vivent dans le
 * dossier du projet (`private_uploads/` par défaut). Toute autre valeur de
 * `STORAGE_DRIVER` est refusée explicitement pour qu'une ancienne
 * configuration S3 ne bascule pas silencieusement ailleurs.
 */
function getStorageDriver() {
  const configuredDriver = process.env.STORAGE_DRIVER?.trim().toLowerCase();
  if (configuredDriver && configuredDriver !== 'local') {
    throw storageConfigurationError();
  }
  return 'local';
}

function getMaxDocumentBytes() {
  const configuredLimit = process.env.STORAGE_MAX_UPLOAD_BYTES;
  if (!configuredLimit) return MAX_DOCUMENT_BYTES;
  const limit = Number(configuredLimit);
  if (!Number.isSafeInteger(limit) || limit < 1) throw storageConfigurationError();
  return limit;
}

function getLocalStorageDirectory() {
  return path.resolve(process.env.STORAGE_LOCAL_DIRECTORY || DEFAULT_LOCAL_DIRECTORY);
}

function storageKeyPrefix(prefix) {
  getStorageDriver();
  return `local/${prefix}`;
}

function createMediaUploadKey() {
  return `${storageKeyPrefix('private-story-media-uploads')}/${randomUUID()}`;
}

function createMediaKey() {
  return `${storageKeyPrefix('private-story-media')}/${randomUUID()}`;
}

function createPrivateDocumentKey() {
  return `${storageKeyPrefix('private-documents')}/${randomUUID()}`;
}

function isLocalStorageKey(key) {
  return typeof key === 'string' && key.startsWith('local/');
}

function localStoragePath(key) {
  if (!isLocalStorageKey(key)) throw storageConfigurationError();
  const root = getLocalStorageDirectory();
  const resolved = path.resolve(root, key.slice('local/'.length));
  const relative = path.relative(root, resolved);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw storageConfigurationError();
  }
  return resolved;
}

async function createUploadForm({ localUploadUrl }) {
  getStorageDriver();
  if (!localUploadUrl) throw storageConfigurationError();
  return { driver: 'local', url: localUploadUrl, fields: {} };
}

async function createMediaUploadForm(options) {
  return createUploadForm(options);
}

async function promoteLocalFile({ sourceKey, destinationKey }) {
  if (!isLocalStorageKey(sourceKey) || !isLocalStorageKey(destinationKey)) {
    throw storageConfigurationError();
  }
  const destinationPath = localStoragePath(destinationKey);
  await fs.promises.mkdir(path.dirname(destinationPath), { recursive: true });
  await fs.promises.rename(localStoragePath(sourceKey), destinationPath);
}

async function promoteUploadedDocument({ sourceKey, destinationKey }) {
  return promoteLocalFile({ sourceKey, destinationKey });
}

async function promoteUploadedMedia({ sourceKey, destinationKey }) {
  return promoteLocalFile({ sourceKey, destinationKey });
}

/**
 * Supprime un objet local. Les clés qui ne sont pas préfixées `local/` (données
 * héritées d'un ancien stockage distant) sont ignorées : il n'existe plus de
 * moyen de les supprimer ici, et les faire échouer remplirait la file de
 * réessai sans jamais aboutir.
 */
async function deleteDocumentObject(key) {
  if (!isLocalStorageKey(key)) return false;
  await fs.promises.rm(localStoragePath(key), { force: true });
  return true;
}

async function readDocumentObject(key) {
  if (!isLocalStorageKey(key)) throw storageConfigurationError();
  return fs.promises.readFile(localStoragePath(key));
}

async function writeDocumentObject({ key, buffer }) {
  if (!isLocalStorageKey(key)) throw storageConfigurationError();
  const target = localStoragePath(key);
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  await fs.promises.writeFile(target, buffer);
}

function getLocalUploadDirectory() {
  return path.join(getLocalStorageDirectory(), 'uploads');
}

async function ensureLocalStorageDirectories() {
  const root = getLocalStorageDirectory();
  await Promise.all([
    fs.promises.mkdir(getLocalUploadDirectory(), { recursive: true }),
    fs.promises.mkdir(path.join(root, 'private-story-media'), { recursive: true }),
    fs.promises.mkdir(path.join(root, 'private-story-media-uploads'), { recursive: true }),
    fs.promises.mkdir(path.join(root, 'private-documents'), { recursive: true })
  ]);
}

function detectedMimeType(filePath) {
  const buffer = Buffer.alloc(12);
  const descriptor = fs.openSync(filePath, 'r');
  try {
    const bytesRead = fs.readSync(descriptor, buffer, 0, buffer.length, 0);
    return detectMimeType(buffer.subarray(0, bytesRead));
  } finally {
    fs.closeSync(descriptor);
  }
}

function mediaUploadMatches({ filePath, mimeType, mediaType }) {
  const detected = detectedMimeType(filePath);
  return detected === mimeType &&
    (mediaType === 'ebook'
      ? detected === 'application/pdf'
      : mediaType === 'video'
        ? detected?.startsWith('video/')
        : detected?.startsWith('image/'));
}

function detectMimeType(buffer) {
  if (buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
  if (buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp') return 'video/mp4';
  if (buffer.length >= 4 && buffer.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) {
    return 'video/webm';
  }
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return 'image/png';
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}

async function storeLocalUploadFile({ sourcePath, key }) {
  const destinationPath = localStoragePath(key);
  await fs.promises.mkdir(path.dirname(destinationPath), { recursive: true });
  await fs.promises.rename(sourcePath, destinationPath);
}

async function getDocumentMetadata(key) {
  const filePath = localStoragePath(key);
  const stat = await fs.promises.stat(filePath);
  const detectedContentType = detectedMimeType(filePath);
  return {
    ContentLength: stat.size,
    ContentType: detectedContentType,
    DetectedContentType: detectedContentType,
    ETag: `"${stat.size}-${stat.mtimeMs}"`
  };
}

module.exports = {
  MAX_DOCUMENT_BYTES,
  createMediaUploadKey,
  createMediaKey,
  createPrivateDocumentKey,
  createUploadForm,
  createMediaUploadForm,
  getDocumentMetadata,
  promoteUploadedDocument,
  promoteUploadedMedia,
  deleteDocumentObject,
  readDocumentObject,
  writeDocumentObject,
  getStorageDriver,
  getMaxDocumentBytes,
  getLocalStorageDirectory,
  getLocalUploadDirectory,
  ensureLocalStorageDirectories,
  storeLocalUploadFile,
  localStoragePath,
  detectedMimeType,
  mediaUploadMatches,
  detectMimeType,
  isLocalStorageKey
};
