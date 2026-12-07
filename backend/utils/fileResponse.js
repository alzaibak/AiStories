'use strict';

const INLINE_TYPE_PATTERNS = [/^image\//, /^video\//];

/**
 * Images et vidéos s'affichent dans le navigateur ; tout le reste (PDF compris)
 * est téléchargé en pièce jointe, pour ne pas ouvrir un PDF piégé dans le
 * lecteur du navigateur, sur l'origine de l'API.
 */
function contentDispositionFor(mimeType) {
  const type = String(mimeType || '').trim().toLowerCase();
  return INLINE_TYPE_PATTERNS.some((pattern) => pattern.test(type)) ? 'inline' : 'attachment';
}

module.exports = { contentDispositionFor };
