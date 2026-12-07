const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFDocument, StandardFonts } = require('pdf-lib');

const { inspectPdf, normalizePdfBuffer, loadPdf } = require('../utils/pdfDocument');
const { contentDispositionFor } = require('../utils/fileResponse');

async function buildPdf({ pages = 2, text = 'AI stories — PDF de test' } = {}) {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < pages; index += 1) {
    const page = document.addPage([595, 842]);
    page.drawText(`${text} (page ${index + 1})`, { x: 60, y: 760, size: 14, font });
    page.drawText('x'.repeat(400), { x: 60, y: 700, size: 9, font });
  }
  return Buffer.from(await document.save({ useObjectStreams: false }));
}

test('un PDF valide est accepté et son nombre de pages est lu', async () => {
  const buffer = await buildPdf({ pages: 3 });
  const result = await inspectPdf(buffer);
  assert.equal(result.pageCount, 3);
  assert.equal(result.bytes, buffer.length);
});

test('un PDF tronqué est refusé', async () => {
  const buffer = await buildPdf({ pages: 2 });
  const truncated = buffer.subarray(0, Math.floor(buffer.length * 0.6));
  await assert.rejects(inspectPdf(truncated), (error) =>
    error.status === 422 && error.code === 'INVALID_PDF');
});

test('un fichier avec un en-tête %PDF- mais un contenu invalide est refusé', async () => {
  const fake = Buffer.concat([
    Buffer.from('%PDF-1.7\n', 'latin1'),
    Buffer.alloc(2048, 0x41),
    Buffer.from('\nstartxref\n0\n%%EOF\n', 'latin1')
  ]);
  await assert.rejects(inspectPdf(fake), (error) =>
    error.status === 422 && error.code === 'INVALID_PDF');
});

test('un fichier trop petit ou sans en-tête est refusé', async () => {
  await assert.rejects(loadPdf(Buffer.from('%PDF-1.4\n%%EOF\n', 'latin1')), (error) =>
    error.code === 'INVALID_PDF');
  await assert.rejects(loadPdf(Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(3000)])), (error) =>
    error.code === 'INVALID_PDF');
});

test('la réécriture conserve un PDF lisible et ne grossit jamais le fichier', async () => {
  const buffer = await buildPdf({ pages: 4 });
  const normalized = await normalizePdfBuffer(buffer);

  assert.equal(normalized.pageCount, 4);
  assert.ok(normalized.bytes <= buffer.length, 'le PDF réécrit ne doit pas grossir');
  assert.equal(normalized.originalBytes, buffer.length);
  assert.equal(normalized.compressed, normalized.bytes < buffer.length * (1 - 0.05));

  const reloaded = await inspectPdf(normalized.buffer);
  assert.equal(reloaded.pageCount, 4);
});

test('Content-Disposition : inline pour images et vidéos, attachment sinon', () => {
  assert.equal(contentDispositionFor('image/webp'), 'inline');
  assert.equal(contentDispositionFor('image/jpeg'), 'inline');
  assert.equal(contentDispositionFor('video/mp4'), 'inline');
  assert.equal(contentDispositionFor('application/pdf'), 'attachment');
  assert.equal(contentDispositionFor('application/octet-stream'), 'attachment');
  assert.equal(contentDispositionFor(null), 'attachment');
  assert.equal(contentDispositionFor('IMAGE/PNG'), 'inline');
});
