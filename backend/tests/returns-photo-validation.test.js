const test = require('node:test');
const assert = require('node:assert/strict');

const { createReturnSchema } = require('../middleware/returnsValidation');

const baseReturn = {
  orderId: 1,
  reason: 'damaged',
  items: [{ orderItemId: 1, quantity: 1 }]
};

function parsePhotos(photos) {
  return createReturnSchema.safeParse({ ...baseReturn, photos });
}

test('les photos de retour acceptent uniquement https et les chemins média internes', () => {
  const accepted = [
    'https://api.dipahnt.fr/uploads/public/covers/retour.jpg',
    'HTTPS://api.dipahnt.fr/uploads/public/covers/retour.jpg?cache=1#photo',
    '/uploads/public/covers/retour.webp',
    '/uploads/public/covers/retour.webp?v=2',
    '/media-assets/12/file',
    '  https://api.dipahnt.fr/uploads/public/covers/retour.jpg  '
  ];
  for (const photo of accepted) {
    const result = parsePhotos([photo]);
    assert.equal(result.success, true, photo);
    assert.equal(result.data.photos[0], photo.trim(), photo);
  }

  const refused = [
    'javascript:alert(1)',
    'data:image/png;base64,AAAA',
    'http://example.test/photo.jpg',
    '//example.test/photo.jpg',
    'file:///etc/passwd',
    'ftp://example.test/photo.jpg',
    'https://user:pass@example.test/photo.jpg',
    'https://',
    'https://cdn.example.test/retour.jpg',
    'https://api.dipahnt.fr.evil.example/retour.jpg',
    '/admin/returns',
    'uploads/public/photo.jpg',
    '/uploads/private/photo.jpg',
    '/uploads/public/../private/photo.jpg',
    '/uploads/public/%2e%2e/private/photo.jpg',
    '/uploads/%2e%2e/admin/returns',
    '/uploads/%2E%2E/admin/returns',
    '/media-assets/12/url',
    '/media-assets/0/file',
    '/media-assets/12/file/extra',
    '/media-assets/12/../../admin',
    '/uploads/public/photo%2f..%2fadmin',
    '/uploads/public/photo.jpg\\..\\admin'
  ];
  for (const photo of refused) {
    const result = parsePhotos([photo]);
    assert.equal(result.success, false, photo);
    const issue = result.error.issues[0];
    assert.ok(
      issue.path[0] === 'photos' || issue.path[0] === 'photos[0]',
      `le champ photos doit être signalé pour ${photo}`
    );
  }
});

test('les photos de retour acceptent uniquement les origines média autorisées configurées', () => {
  const previous = process.env.MEDIA_ALLOWED_ORIGINS;
  process.env.MEDIA_ALLOWED_ORIGINS = 'https://cdn.example.test';
  try {
    assert.equal(parsePhotos(['https://cdn.example.test/retour.jpg']).success, true);
    assert.equal(parsePhotos(['https://autre.example.test/retour.jpg']).success, false);
  } finally {
    if (previous === undefined) delete process.env.MEDIA_ALLOWED_ORIGINS;
    else process.env.MEDIA_ALLOWED_ORIGINS = previous;
  }
});
