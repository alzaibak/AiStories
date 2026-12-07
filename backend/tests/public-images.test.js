const test = require('node:test');
const { after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stories-covers-'));
process.env.PUBLIC_IMAGE_DIRECTORY = directory;
process.env.PUBLIC_MEDIA_BASE_URL = 'https://cdn.example.test';

const {
  processStoryImage,
  MAX_WIDTH,
  THUMBNAIL_WIDTH,
  TARGET_BYTES
} = require('../utils/publicImages');

after(() => {
  try {
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {
    // Windows may briefly lock generated files; the temp folder is disposable.
  }
});

/** Photo synthétique et déterministe : dégradé + grain, comme une vraie photo. */
function photo(width, height, amplitude = 18) {
  const pixels = Buffer.alloc(width * height * 3);
  let seed = 42;
  for (let index = 0; index < width * height; index += 1) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    const noise = (seed % (2 * amplitude + 1)) - amplitude;
    const x = index % width;
    const y = Math.floor(index / width);
    const offset = index * 3;
    pixels[offset] = Math.max(0, Math.min(255, Math.round(60 + 120 * (x / width)) + noise));
    pixels[offset + 1] = Math.max(0, Math.min(255, Math.round(90 + 80 * (y / height)) + noise));
    pixels[offset + 2] = Math.max(0, Math.min(255, Math.round(120 + 60 * Math.sin(x / 90)) + noise));
  }
  return sharp(pixels, { raw: { width, height, channels: 3 } });
}

function storedFiles(root = directory) {
  return fs.readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath || entry.path, entry.name));
}

test('produit des variantes WebP ≤ 1200 px, une miniature ~300 px, sans métadonnées', async () => {
  const buffer = await sharp({
    create: { width: 1600, height: 1200, channels: 3, background: '#0d3a2c' }
  }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const result = await processStoryImage(buffer, { kind: 'cover' });

  assert.equal(result.variants.length, 4);
  assert.deepEqual(
    result.variants.map((variant) => variant.width),
    [THUMBNAIL_WIDTH, 640, 960, MAX_WIDTH]
  );
  assert.equal(result.width, 1200);
  // Orientation 6 : la photo portrait (1200 × 1600) est redressée.
  assert.equal(result.height, 1600);

  for (const variant of result.variants) {
    assert.ok(variant.url.startsWith('https://cdn.example.test/uploads/public/covers/'));
    const fileName = variant.url.split('/').pop();
    const metadata = await sharp(path.join(directory, fileName)).metadata();
    assert.equal(metadata.format, 'webp');
    assert.equal(metadata.width, variant.width);
    assert.equal(metadata.exif, undefined, 'l’EXIF doit être supprimé');
    assert.equal(metadata.orientation, undefined, 'l’orientation EXIF ne doit pas subsister');
    assert.ok(fs.statSync(path.join(directory, fileName)).size <= TARGET_BYTES);
  }

  assert.match(result.placeholder, /^data:image\/webp;base64,/);
  assert.ok(result.socialImage.endsWith('-social.jpg'));
  const socialFile = path.join(directory, result.socialImage.split('/').pop());
  assert.equal((await sharp(socialFile).metadata()).format, 'jpeg');
  assert.ok(
    fs.statSync(socialFile).size <= TARGET_BYTES,
    'l’image sociale pèse ' + fs.statSync(socialFile).size + ' octets (> 200 Ko)'
  );

  // L'original lourd n'est jamais conservé : uniquement dérivés WebP + image sociale.
  const files = storedFiles();
  assert.equal(files.length, 5);
  for (const file of files) {
    assert.match(path.basename(file), /^(?:[0-9a-f-]{36}-(?:300|640|960|1200)\.webp|[0-9a-f-]{36}-social\.jpg)$/);
  }
});

test('reste sous 200 Ko par descente de qualité', async () => {
  const source = photo(1200, 900);
  const input = await source.clone().jpeg({ quality: 94 }).toBuffer();
  const atNominalQuality = await source.clone().webp({ quality: 75 }).toBuffer();
  assert.ok(
    atNominalQuality.length > TARGET_BYTES,
    `le cas de test doit dépasser 200 Ko à qualité 75 (reçu ${atNominalQuality.length} octets)`
  );

  const result = await processStoryImage(input, { kind: 'cover' });
  for (const variant of result.variants) {
    const fileName = variant.url.split('/').pop();
    const { size } = fs.statSync(path.join(directory, fileName));
    assert.ok(size <= TARGET_BYTES, `${fileName} pèse ${size} octets (> 200 Ko)`);
  }
  // Même cible pour l’image sociale JPEG 1200 × 630 : une photo bruitée
  // dépasse 200 Ko à qualité 82, la descente de qualité doit la ramener sous
  // la cible.
  const socialName = result.socialImage.split('/').pop();
  const socialSize = fs.statSync(path.join(directory, socialName)).size;
  assert.ok(socialSize <= TARGET_BYTES, socialName + ' pèse ' + socialSize + ' octets (> 200 Ko)');
});

test('l’image sociale JPEG 1200 × 630 descend elle aussi sous 200 Ko', async () => {
  // Photo plus bruitée : à qualité 82, le JPEG social dépasse la cible.
  const source = photo(1200, 900, 40);
  const nominal = await source
    .clone()
    .resize({ width: 1200, height: 630, fit: 'cover', position: 'centre' })
    .jpeg({ quality: 82, mozjpeg: true })
    .toBuffer();
  assert.ok(
    nominal.length > TARGET_BYTES,
    'le cas de test doit dépasser 200 Ko à qualité 82 (reçu ' + nominal.length + ' octets)'
  );

  const input = await source.clone().jpeg({ quality: 94 }).toBuffer();
  const result = await processStoryImage(input, { kind: 'cover' });
  const socialFile = path.join(directory, result.socialImage.split('/').pop());
  const metadata = await sharp(socialFile).metadata();
  assert.equal(metadata.format, 'jpeg');
  assert.equal(metadata.width, 1200);
  assert.equal(metadata.height, 630);
  const size = fs.statSync(socialFile).size;
  assert.ok(size <= TARGET_BYTES, 'l’image sociale pèse ' + size + ' octets (> 200 Ko)');
});

test('refuse un fichier trop lourd avant toute conversion', async () => {
  const oversized = Buffer.alloc(6 * 1024 * 1024, 1);
  await assert.rejects(
    () => processStoryImage(oversized),
    (error) => error.code === 'IMAGE_TOO_LARGE' && error.status === 422 && /5 Mo/.test(error.message)
  );
});

test('refuse un format non pris en charge', async () => {
  const tiff = await sharp({
    create: { width: 800, height: 800, channels: 3, background: '#ffffff' }
  }).tiff().toBuffer();
  await assert.rejects(
    () => processStoryImage(tiff),
    (error) => error.code === 'INVALID_IMAGE' && /Formats acceptés/.test(error.message)
  );
});

test('refuse une image trop petite', async () => {
  const tiny = await sharp({
    create: { width: 120, height: 120, channels: 3, background: '#ffffff' }
  }).jpeg().toBuffer();
  await assert.rejects(
    () => processStoryImage(tiny),
    (error) => error.code === 'IMAGE_TOO_SMALL' && error.status === 422 && /600/.test(error.message)
  );
});

test('range les fichiers sous le dossier de l’entité et de son identifiant', async () => {
  const buffer = await sharp({
    create: { width: 1200, height: 1200, channels: 3, background: '#1a2b3c' }
  }).png().toBuffer();
  const result = await processStoryImage(buffer, {
    kind: 'cover',
    entity: 'stories',
    entityId: 42
  });

  const prefix = 'https://cdn.example.test/uploads/public/covers/stories/42/';
  for (const variant of result.variants) {
    assert.ok(variant.url.startsWith(prefix), variant.url);
    const fileName = variant.url.split('/').pop();
    const stored = path.join(directory, 'stories', '42', fileName);
    assert.equal(fs.existsSync(stored), true, `${fileName} doit être rangé sous stories/42`);
    assert.equal((await sharp(stored).metadata()).format, 'webp');
  }
  assert.ok(result.socialImage.startsWith(prefix));

  // Rien n'est écrit à la racine pour cet envoi : les dérivés portent l'UUID
  // de l'image et vivent tous sous `stories/42/`.
  const assetId = result.url.split('/').pop().split('-')[0];
  assert.deepEqual(
    fs.readdirSync(directory).filter((name) => name.startsWith(assetId)),
    []
  );
});
