'use strict';

const { PDFDocument } = require('pdf-lib');

const MIN_PDF_BYTES = 1024;
const TAIL_BYTES = 2048;
const COMPRESSION_MIN_GAIN = 0.05;

function invalidPdf(message) {
  const error = new Error(message || 'PDF illisible ou corrompu. Réexportez le fichier.');
  error.status = 422;
  error.code = 'INVALID_PDF';
  return error;
}

function looksLikePdf(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length >= 5 &&
    buffer.subarray(0, 5).toString('latin1') === '%PDF-';
}

function hasPdfEnd(buffer) {
  const tail = buffer.subarray(Math.max(0, buffer.length - TAIL_BYTES)).toString('latin1');
  return tail.includes('startxref') && tail.includes('%%EOF');
}

/**
 * Controls bornés avant de charger le document : en-tête, taille minimale et
 * fin de fichier. Un fichier tronqué est refusé ici, sans faire travailler pdf-lib.
 */
async function loadPdf(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw invalidPdf('Aucun fichier PDF reçu.');
  if (!looksLikePdf(buffer)) throw invalidPdf();
  if (buffer.length < MIN_PDF_BYTES) throw invalidPdf();
  if (!hasPdfEnd(buffer)) throw invalidPdf();
  try {
    return await PDFDocument.load(buffer, { ignoreEncryption: false, updateMetadata: false });
  } catch {
    // Y compris les PDF chiffrés non supportés (EncryptedPDFError).
    throw invalidPdf();
  }
}

async function inspectPdf(buffer) {
  const document = await loadPdf(buffer);
  try {
    return { pageCount: document.getPageCount(), bytes: buffer.length };
  } catch {
    // pdf-lib charge paresseusement le catalogue : un fichier sans /Pages
    // n'échoue qu'ici, et doit être refusé de la même façon.
    throw invalidPdf();
  }
}

/**
 * Vérifie la lisibilité puis réécrit le document (suppression des objets
 * inutilisés, streams d'objets) quand le gain dépasse 5 %. La réécriture doit
 * rester chargeable, sinon l'original est conservé : jamais de perte de qualité.
 */
async function normalizePdfBuffer(buffer) {
  const document = await loadPdf(buffer);
  let pageCount;
  try {
    pageCount = document.getPageCount();
  } catch {
    throw invalidPdf();
  }
  let candidate;
  try {
    candidate = Buffer.from(await document.save({ useObjectStreams: true, addDefaultPage: false }));
  } catch {
    throw invalidPdf();
  }

  try {
    const reloaded = await loadPdf(candidate);
    if (reloaded.getPageCount() !== pageCount) throw new Error('page count changed');
  } catch {
    return { buffer, bytes: buffer.length, originalBytes: buffer.length, pageCount, compressed: false };
  }

  const gain = buffer.length ? 1 - candidate.length / buffer.length : 0;
  if (gain < COMPRESSION_MIN_GAIN) {
    return { buffer, bytes: buffer.length, originalBytes: buffer.length, pageCount, compressed: false };
  }
  return {
    buffer: candidate,
    bytes: candidate.length,
    originalBytes: buffer.length,
    pageCount,
    compressed: true
  };
}

module.exports = {
  MIN_PDF_BYTES,
  COMPRESSION_MIN_GAIN,
  invalidPdf,
  loadPdf,
  inspectPdf,
  normalizePdfBuffer
};
