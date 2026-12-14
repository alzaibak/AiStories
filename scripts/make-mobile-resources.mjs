/*
 * Builds the source images for the Android and iOS app icons and splash
 * screens. Run once, then `npm run mobile:assets` turns them into every size
 * the two platforms need.
 *
 *   node scripts/make-mobile-resources.mjs
 *
 * The logo is reused from the website; the forest green is the brand colour
 * already used by the app icon in public/brand.
 */

import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'public/brand/logo-mark-transparent-512.png');
const output = path.join(root, 'resources');

const FOREST = '#0B3D32';

async function logo(size) {
  return sharp(source).resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
}

async function onBackground(size, logoSize, background) {
  const mark = await logo(logoSize);
  return sharp({ create: { width: size, height: size, channels: 4, background } })
    .composite([{ input: mark, gravity: 'centre' }])
    .png()
    .toBuffer();
}

await mkdir(output, { recursive: true });

// Full app icon (iOS and legacy Android).
await sharp(await onBackground(1024, 660, FOREST)).toFile(path.join(output, 'icon.png'));

// Android adaptive icon: the foreground keeps its own transparent margin, the
// background is a flat colour (the launcher applies the mask).
await sharp({
  create: { width: 1024, height: 1024, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } }
})
  .composite([{ input: await logo(640), gravity: 'centre' }])
  .png()
  .toFile(path.join(output, 'icon-foreground.png'));

await sharp({
  create: { width: 1024, height: 1024, channels: 4, background: FOREST }
})
  .png()
  .toFile(path.join(output, 'icon-background.png'));

// Splash: a large square; both platforms crop it around the centre.
for (const name of ['splash.png', 'splash-dark.png']) {
  await sharp(await onBackground(2732, 700, FOREST)).toFile(path.join(output, name));
}

console.log('resources/ written: icon, adaptive icon, splash');
