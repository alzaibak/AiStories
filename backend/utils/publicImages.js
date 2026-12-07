const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const PUBLIC_DIRECTORY = process.env.PUBLIC_IMAGE_DIRECTORY ||
  path.join(__dirname, '..', 'public_uploads', 'covers');
const ALLOWED_FORMATS = new Set(['jpeg', 'png', 'webp']);
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_BLOCK_BYTES = 8 * 1024 * 1024;
// Toute variante reste sous cette cible : la qualité descend par paliers
// jusqu'à l'atteindre, sans jamais ré-encoder au-delà de la largeur maximale.
const TARGET_BYTES = 200 * 1024;
const QUALITY_STEPS = [75, 70, 65, 60, 55, 50];
// L'image sociale est un JPEG : elle vise la même cible de 200 Ko et descend
// aussi par paliers de qualité quand le bruit de la photo la fait dépasser.
const SOCIAL_QUALITY_STEPS = [82, 78, 74, 70, 66, 62, 58, 54];
const MAX_WIDTH = 1200;
const THUMBNAIL_WIDTH = 300;
const KINDS = {
  cover: { widths: [THUMBNAIL_WIDTH, 640, 960, MAX_WIDTH], minWidth: 600, minHeight: 600, maxBytes: MAX_BYTES },
  hero: { widths: [THUMBNAIL_WIDTH, 640, 960, MAX_WIDTH], minWidth: 1200, minHeight: 600, maxBytes: MAX_BYTES },
  // In-story illustrations: one reading size and one high-density size.
  block: { widths: [600, 1200], minWidth: 480, minHeight: 320, maxBytes: MAX_BLOCK_BYTES }
};

function publicBaseUrl() {
  return String(process.env.PUBLIC_MEDIA_BASE_URL || '').replace(/\/$/, '');
}

function imageUrl(fileName, segments = []) {
  const prefix = segments.length ? `${segments.join('/')}/` : '';
  return `${publicBaseUrl()}/uploads/public/covers/${prefix}${fileName}`;
}

/**
 * Dossier `covers/<entité>/<id>/` quand l'appelant connaît l'élément concerné
 * (histoire, livre, coffret…). Sans identifiant sûr, les fichiers restent à la
 * racine de `covers/` comme avant.
 */
function storageSegments(entity, entityId) {
  const safeEntity = typeof entity === 'string' && /^[a-z0-9-]{1,40}$/.test(entity) ? entity : null;
  const safeId = (typeof entityId === 'number' || typeof entityId === 'string') &&
    /^[A-Za-z0-9_-]{1,40}$/.test(String(entityId))
    ? String(entityId)
    : null;
  return safeEntity && safeId ? [safeEntity, safeId] : [];
}

async function ensureDirectory(directory) {
  await fs.promises.mkdir(directory, { recursive: true });
}

/**
 * Encode une variante WebP à la qualité nominale (~75). Si le résultat dépasse
 * la cible de 200 Ko, la qualité descend par paliers (70, 65…) jusqu'à passer
 * sous la cible, avec un plancher : on ne dégrade pas indéfiniment l'image.
 */
async function encodeVariant(pipeline, width) {
  let encoded = null;
  for (const quality of QUALITY_STEPS) {
    encoded = await pipeline
      .clone()
      .resize({ width, withoutEnlargement: true })
      .webp({ quality })
      .toBuffer();
    if (encoded.length <= TARGET_BYTES) break;
  }
  return encoded;
}

/**
 * Encode l'image sociale 1200 × 630 en JPEG, en abaissant la qualité depuis 82
 * tant que le fichier dépasse la cible de 200 Ko.
 */
async function encodeSocialImage(pipeline) {
  let encoded = null;
  for (const quality of SOCIAL_QUALITY_STEPS) {
    encoded = await pipeline
      .clone()
      .resize({ width: 1200, height: 630, fit: 'cover', position: 'centre' })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer();
    if (encoded.length <= TARGET_BYTES) break;
  }
  return encoded;
}

/**
 * Validates, strips metadata and derives responsive WebP variants plus a
 * blur-up placeholder. The uploaded original is never exposed nor written:
 * only the normalised WebP derivatives are stored, under the entity folder
 * when one is provided.
 */
async function processStoryImage(buffer, { kind = 'cover', entity, entityId } = {}) {
  const preset = KINDS[kind] || KINDS.cover;
  if (!Buffer.isBuffer(buffer) || !buffer.length) {
    const error = new Error('Aucun fichier image reçu.');
    error.status = 422;
    error.code = 'INVALID_IMAGE';
    throw error;
  }
  if (buffer.length > preset.maxBytes) {
    const error = new Error(`L’image dépasse ${Math.round(preset.maxBytes / (1024 * 1024))} Mo.`);
    error.status = 422;
    error.code = 'IMAGE_TOO_LARGE';
    throw error;
  }

  let metadata;
  try {
    metadata = await sharp(buffer).metadata();
  } catch {
    const error = new Error('Le fichier envoyé n’est pas une image lisible.');
    error.status = 422;
    error.code = 'INVALID_IMAGE';
    throw error;
  }
  if (!ALLOWED_FORMATS.has(metadata.format)) {
    const error = new Error('Formats acceptés : JPG, PNG ou WebP.');
    error.status = 422;
    error.code = 'INVALID_IMAGE';
    throw error;
  }
  const minWidth = preset.minWidth;
  const minHeight = preset.minHeight;
  if ((metadata.width || 0) < minWidth || (metadata.height || 0) < minHeight) {
    const error = new Error(`Dimensions minimales : ${minWidth} × ${minHeight} px.`);
    error.status = 422;
    error.code = 'IMAGE_TOO_SMALL';
    throw error;
  }

  const segments = storageSegments(entity, entityId);
  const directory = path.join(PUBLIC_DIRECTORY, ...segments);
  await ensureDirectory(directory);
  const id = crypto.randomUUID();
  const pipeline = sharp(buffer).rotate();
  const variants = [];
  // `rotate()` applique l'orientation EXIF : les dimensions affichées sont
  // inversées pour les orientations 5 à 8 (portrait photographié en paysage).
  const swapped = [5, 6, 7, 8].includes(metadata.orientation);
  const sourceWidth = (swapped ? metadata.height : metadata.width) || MAX_WIDTH;
  const sourceHeight = (swapped ? metadata.width : metadata.height) || sourceWidth;
  const cappedWidth = Math.min(sourceWidth, MAX_WIDTH);
  for (const width of preset.widths) {
    const target = Math.min(width, cappedWidth);
    const fileName = `${id}-${width}.webp`;
    const encoded = await encodeVariant(pipeline, target);
    await fs.promises.writeFile(path.join(directory, fileName), encoded);
    variants.push({ width: target, url: imageUrl(fileName, segments) });
  }

  const placeholderBuffer = await pipeline
    .clone()
    .resize({ width: 24, blur: 1.4 })
    .webp({ quality: 45 })
    .toBuffer();

  let socialImage = null;
  if (kind === 'cover') {
    const socialName = `${id}-social.jpg`;
    const socialBuffer = await encodeSocialImage(pipeline);
    await fs.promises.writeFile(path.join(directory, socialName), socialBuffer);
    socialImage = imageUrl(socialName, segments);
  }

  const largest = variants[variants.length - 1] || variants[0];
  return {
    url: largest.url,
    width: largest.width,
    height: Math.round(sourceHeight * (largest.width / sourceWidth)),
    variants,
    placeholder: `data:image/webp;base64,${placeholderBuffer.toString('base64')}`,
    socialImage,
    credit: ''
  };
}

module.exports = {
  processStoryImage,
  PUBLIC_DIRECTORY,
  MAX_BYTES,
  MAX_BLOCK_BYTES,
  MAX_WIDTH,
  THUMBNAIL_WIDTH,
  TARGET_BYTES,
  QUALITY_STEPS
};
