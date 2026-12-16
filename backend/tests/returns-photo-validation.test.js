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
    'https://cdn.example.test/retour.jpg',
    'HTTPS://cdn.example.test/retour.jpg?cache=1#photo',
    '/uploads/public/covers/retour.webp',
    '/uploads/public/covers/retour.webp?v=2',
    '/media-assets/12/url',
    '  https://cdn.example.test/retour.jpg  '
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
    '/admin/returns',
    'uploads/public/photo.jpg',
    '/uploads/../admin/returns',
    '/uploads/%2e%2e/admin/returns',
    '/uploads/%2E%2E/admin/returns',
    '/media-assets/12/../../admin',
    '/uploads/photo%2f..%2fadmin',
    '/uploads/photo.jpg\\..\\admin'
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
