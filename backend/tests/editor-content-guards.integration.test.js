const fetch = require('./support/localFetch');

/**
 * Intégration HTTP des gardes de rôle sur le contenu.
 *
 * Un EDITOR peut corriger le contenu éditorial, mais ne peut pas :
 * - modifier le prix ou le fichier PDF d'un livre ;
 * - créer un livre en brouillon avec des valeurs sûres forcées (prix 0, aucun PDF), même s'il envoie des champs commerciaux ;
 * - remplacer le PDF d'un livre par un dépôt média ;
 * - publier une vidéo, changer son statut via PATCH ou créer une vidéo publiée ;
 * - créer un média qui pointe vers un fichier privé existant.
 *
 * Chaque test vérifie la réponse HTTP ET l'état réellement écrit en base.
 * La base est celle préparée par `npm test` (MYSQL_DATABASE_TEST), avec des
 * enregistrements uniques nettoyés à la fin.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.JWT_SECRET_KEY = process.env.JWT_SECRET_KEY ||
  'editor-content-guards-secret-0123456789abcdef0123456789';
const storageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'editor-content-guards-'));
process.env.STORAGE_DRIVER = 'local';
process.env.STORAGE_LOCAL_DIRECTORY = storageRoot;

const { app } = require('../index');
const {
  AuditLog,
  Book,
  Collection,
  MediaAsset,
  Story,
  StoryVideo,
  User,
  sequelize
} = require('../models');
const { hashPassword } = require('../utils/security');
const { createSessionToken } = require('../utils/sessionToken');

const suffix = crypto.randomUUID().slice(0, 8);
const originalPdfKey = `local/private-story-media/original-${suffix}.pdf`;
const originalPreviewKey = `local/private-story-media/preview-${suffix}.pdf`;
const attackerPdfKey = `local/private-story-media/attacker-${suffix}.pdf`;
const privateSecretKey = `local/private-story-media/secret-${suffix}.pdf`;

let server;
let baseUrl;
let editor;
let admin;
let book;
let collection;
let story;
let video;
let pendingBookMedia;
let editorToken;
let adminToken;
let previousShippingFee;
const createdBookIds = [];
const createdVideoIds = [];

async function jsonFetch(pathname, { token, method = 'GET', body } = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      'accept-language': 'fr',
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = text;
  }
  return { status: response.status, payload };
}

test.before(async () => {
  previousShippingFee = process.env.BOOK_SHIPPING_FEE;
  process.env.BOOK_SHIPPING_FEE = '5.00';

  // Fichier privé réel : sans la garde, un média créé avec cette clé
  // permettrait de le servir via /media-assets/:id/file.
  const secretPath = path.join(storageRoot, 'private-story-media', `secret-${suffix}.pdf`);
  fs.mkdirSync(path.dirname(secretPath), { recursive: true });
  fs.writeFileSync(secretPath, '%PDF-1.4\ncontenu privé\n%%EOF\n');

  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

  const passwordHash = await hashPassword('EditorGuardTest!2026');
  editor = await User.create({
    firstName: 'Garde',
    lastName: 'Éditeur',
    email: `garde.editeur.${suffix}@qa.test`,
    passwordHash,
    role: 'EDITOR',
    status: 'ACTIVE',
    language: 'fr',
    emailVerifiedAt: new Date()
  });
  admin = await User.create({
    firstName: 'Garde',
    lastName: 'Admin',
    email: `garde.admin.${suffix}@qa.test`,
    passwordHash,
    role: 'ADMIN',
    status: 'ACTIVE',
    language: 'fr',
    emailVerifiedAt: new Date()
  });
  editorToken = createSessionToken(editor);
  adminToken = createSessionToken(admin);

  book = await Book.create({
    title: `Livre garde ${suffix}`,
    slug: `livre-garde-${suffix}`,
    description: 'Livre de test des gardes EDITOR.',
    translations: {},
    availabilityMode: 'both',
    format: 'print',
    price: 20,
    digitalPrice: 8,
    currency: 'EUR',
    stockQuantity: 5,
    bookFiles: { ar: { key: originalPdfKey, name: 'original.pdf' } },
    fileStorageKey: originalPdfKey,
    previewFileKey: originalPreviewKey,
    status: 'draft',
    isPublished: false
  });

  collection = await Collection.create({
    title: `Collection garde ${suffix}`,
    slug: `collection-garde-${suffix}`,
    translations: {},
    isFree: true,
    isActive: true
  });
  story = await Story.create({
    collectionId: collection.id,
    title: `Histoire garde ${suffix}`,
    slug: `histoire-garde-${suffix}`,
    summary: 'Histoire de test des gardes EDITOR.',
    translations: {},
    type: 'history',
    sourceBadge: 'historical_source',
    sourceReferences: [{ label: 'test' }],
    reviewChecklist: {},
    status: 'draft',
    isFree: true
  });
  video = await StoryVideo.create({
    storyId: story.id,
    episodeNumber: 1,
    title: `Vidéo garde ${suffix}`,
    translations: { ar: { title: 'فيديو' } },
    videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    depictionPolicyConfirmed: true,
    status: 'draft',
    authorId: editor.id
  });

  // Dépôt en attente déjà créé (par exemple avant le déploiement) : la
  // finalisation doit aussi être refusée à un EDITOR.
  pendingBookMedia = await MediaAsset.create({
    bookId: book.id,
    uploadedBy: editor.id,
    mediaType: 'ebook',
    fileName: 'remplacement.pdf',
    storageKey: `local/private-story-media/pending-${suffix}.pdf`,
    mimeType: 'application/pdf',
    depictionPolicyConfirmed: true,
    metadata: {
      uploadPending: true,
      uploadKey: `local/private-story-media-uploads/pending-${suffix}.pdf`
    }
  });
});

test.after(async () => {
  for (const id of createdVideoIds) await StoryVideo.destroy({ where: { id } }).catch(() => {});
  for (const id of createdBookIds) await Book.destroy({ where: { id } }).catch(() => {});
  if (pendingBookMedia) await MediaAsset.destroy({ where: { id: pendingBookMedia.id } }).catch(() => {});
  if (video) await StoryVideo.destroy({ where: { id: video.id } }).catch(() => {});
  if (story) await Story.destroy({ where: { id: story.id } }).catch(() => {});
  if (collection) await Collection.destroy({ where: { id: collection.id } }).catch(() => {});
  if (book) await Book.destroy({ where: { id: book.id } }).catch(() => {});
  if (editor || admin) {
    const userIds = [editor?.id, admin?.id].filter(Boolean);
    await AuditLog.destroy({ where: { userId: userIds } }).catch(() => {});
    await MediaAsset.destroy({ where: { uploadedBy: userIds } }).catch(() => {});
    await User.destroy({ where: { id: userIds } }).catch(() => {});
  }
  if (server) {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
  fs.rmSync(storageRoot, { recursive: true, force: true });
  if (previousShippingFee === undefined) delete process.env.BOOK_SHIPPING_FEE;
  else process.env.BOOK_SHIPPING_FEE = previousShippingFee;
  await sequelize.close().catch(() => {});
});

test('un EDITOR ne peut pas modifier le prix ni le prix numérique d’un livre', async () => {
  const before = await Book.findByPk(book.id);

  const price = await jsonFetch(`/admin/content/books/${book.id}`, {
    token: editorToken,
    method: 'PATCH',
    body: { price: 1 }
  });
  assert.equal(price.status, 403);
  assert.equal(price.payload.code, 'ADMIN_ROLE_REQUIRED');
  assert.deepEqual(price.payload.fields, ['price']);

  const digitalPrice = await jsonFetch(`/admin/content/books/${book.id}`, {
    token: editorToken,
    method: 'PATCH',
    body: { digitalPrice: 0 }
  });
  assert.equal(digitalPrice.status, 403);
  assert.equal(digitalPrice.payload.code, 'ADMIN_ROLE_REQUIRED');
  assert.deepEqual(digitalPrice.payload.fields, ['digitalPrice']);

  const after = await Book.findByPk(book.id);
  assert.equal(Number(after.price), Number(before.price));
  assert.equal(Number(after.digitalPrice), Number(before.digitalPrice));
});

test('un EDITOR ne peut pas modifier les conditions commerciales et de livraison d’un livre', async () => {
  const before = await Book.findByPk(book.id);
  const attempts = [
    ['currency', 'USD'],
    ['stockQuantity', 0],
    ['isReturnable', false],
    ['returnWindowDays', 3],
    ['shippingCountries', ['FR', 'MA']],
    ['shippingFees', { FR: 9.99 }],
    ['shippingFreeOver', 25]
  ];

  for (const [field, value] of attempts) {
    const response = await jsonFetch(`/admin/content/books/${book.id}`, {
      token: editorToken,
      method: 'PATCH',
      body: { [field]: value }
    });
    assert.equal(response.status, 403, field);
    assert.equal(response.payload.code, 'ADMIN_ROLE_REQUIRED', field);
    assert.deepEqual(response.payload.fields, [field], field);
  }

  const after = await Book.findByPk(book.id);
  assert.equal(after.currency, before.currency);
  assert.equal(after.stockQuantity, before.stockQuantity);
  assert.equal(after.isReturnable, before.isReturnable);
  assert.equal(after.returnWindowDays, before.returnWindowDays);
  assert.deepEqual(after.shippingCountries, before.shippingCountries);
  assert.deepEqual(after.shippingFees, before.shippingFees);
  assert.equal(after.shippingFreeOver, before.shippingFreeOver);

  // Une correction éditoriale qui renvoie les valeurs inchangées reste permise.
  const unchanged = await jsonFetch(`/admin/content/books/${book.id}`, {
    token: editorToken,
    method: 'PATCH',
    body: {
      title: `Livre garde ${suffix}`,
      currency: before.currency,
      stockQuantity: before.stockQuantity,
      isReturnable: before.isReturnable,
      returnWindowDays: before.returnWindowDays,
      shippingCountries: before.shippingCountries,
      shippingFees: before.shippingFees,
      shippingFreeOver: before.shippingFreeOver
    }
  });
  assert.equal(unchanged.status, 200, JSON.stringify(unchanged.payload));
});

test('un ADMIN peut modifier les conditions commerciales et de livraison d’un livre', async () => {
  const adminBook = await Book.create({
    title: `Livre conditions admin ${suffix}`,
    slug: `livre-conditions-admin-${suffix}`,
    description: 'Livre de test des conditions commerciales.',
    translations: {},
    availabilityMode: 'both',
    format: 'print',
    price: 20,
    digitalPrice: 8,
    currency: 'EUR',
    stockQuantity: 5,
    isReturnable: true,
    returnWindowDays: 14,
    shippingCountries: ['FR'],
    shippingFees: { FR: 5 },
    shippingFreeOver: 40,
    status: 'draft',
    isPublished: false
  });
  createdBookIds.push(adminBook.id);

  const response = await jsonFetch(`/admin/content/books/${adminBook.id}`, {
    token: adminToken,
    method: 'PATCH',
    body: {
      currency: 'USD',
      stockQuantity: 9,
      isReturnable: false,
      returnWindowDays: 7,
      shippingCountries: ['FR', 'MA'],
      shippingFees: { FR: 8, MA: 12 },
      shippingFreeOver: 60
    }
  });
  assert.equal(response.status, 200, JSON.stringify(response.payload));

  const stored = await Book.findByPk(adminBook.id);
  assert.equal(stored.currency, 'USD');
  assert.equal(stored.stockQuantity, 9);
  assert.equal(stored.isReturnable, false);
  assert.equal(stored.returnWindowDays, 7);
  assert.deepEqual(stored.shippingCountries, ['FR', 'MA']);
  assert.deepEqual(stored.shippingFees, { FR: 8, MA: 12 });
  assert.equal(Number(stored.shippingFreeOver), 60);
});

test('un EDITOR ne peut pas modifier le fichier PDF d’un livre', async () => {
  const response = await jsonFetch(`/admin/content/books/${book.id}`, {
    token: editorToken,
    method: 'PATCH',
    body: { fileStorageKey: attackerPdfKey }
  });
  assert.equal(response.status, 403);
  assert.equal(response.payload.code, 'ADMIN_ROLE_REQUIRED');
  assert.deepEqual(response.payload.fields, ['fileStorageKey']);

  const preview = await jsonFetch(`/admin/content/books/${book.id}`, {
    token: editorToken,
    method: 'PATCH',
    body: { previewFileKey: attackerPdfKey }
  });
  assert.equal(preview.status, 403);
  assert.equal(preview.payload.code, 'ADMIN_ROLE_REQUIRED');
  assert.deepEqual(preview.payload.fields, ['previewFileKey']);

  const stored = await Book.findByPk(book.id);
  assert.equal(stored.fileStorageKey, originalPdfKey);
  assert.equal(stored.bookFiles.ar.key, originalPdfKey);
  assert.equal(stored.previewFileKey, originalPreviewKey);
});

test('un EDITOR ne peut pas remplacer le PDF d’un livre via un dépôt média', async () => {
  const before = await MediaAsset.count({ where: { bookId: book.id } });

  const upload = await jsonFetch('/admin/content/media/upload-url', {
    token: editorToken,
    method: 'POST',
    body: {
      bookId: book.id,
      mediaType: 'ebook',
      fileName: 'remplacement.pdf',
      mimeType: 'application/pdf',
      depictionPolicyConfirmed: true,
      language: 'ar'
    }
  });
  assert.equal(upload.status, 403);
  assert.equal(upload.payload.code, 'ADMIN_ROLE_REQUIRED');
  assert.equal(
    await MediaAsset.count({ where: { bookId: book.id } }),
    before,
    'aucun nouveau dépôt ne doit être créé'
  );

  const complete = await jsonFetch(`/admin/content/media/${pendingBookMedia.id}/complete`, {
    token: editorToken,
    method: 'POST'
  });
  assert.equal(complete.status, 403);
  assert.equal(complete.payload.code, 'ADMIN_ROLE_REQUIRED');
  const stored = await MediaAsset.findByPk(pendingBookMedia.id);
  assert.equal(stored.metadata.uploadPending, true, 'le dépôt en attente reste intact');
  const storedBook = await Book.findByPk(book.id);
  assert.equal(storedBook.fileStorageKey, originalPdfKey);
});

test('un EDITOR ne peut pas publier une vidéo ni changer son statut', async () => {
  const patch = await jsonFetch(`/admin/content/videos/${video.id}`, {
    token: editorToken,
    method: 'PATCH',
    body: { status: 'published' }
  });
  assert.equal(patch.status, 403);
  assert.equal(patch.payload.code, 'STATUS_ACTION_REQUIRED');
  assert.equal((await StoryVideo.findByPk(video.id)).status, 'draft');

  const review = await jsonFetch(`/admin/content/videos/${video.id}/review`, {
    token: editorToken,
    method: 'POST',
    body: { decision: 'approved', comments: '' }
  });
  assert.equal(review.status, 403);
  assert.equal((await StoryVideo.findByPk(video.id)).status, 'draft');
});

test('un EDITOR ne peut pas créer un média pointant vers un fichier privé', async () => {
  const before = await MediaAsset.count();

  const response = await jsonFetch('/admin/content/media', {
    token: editorToken,
    method: 'POST',
    body: {
      mediaType: 'ebook',
      fileName: 'secret.pdf',
      storageKey: privateSecretKey,
      mimeType: 'application/pdf',
      depictionPolicyConfirmed: true
    }
  });
  assert.equal(response.status, 403);
  assert.equal(response.payload.code, 'ADMIN_ROLE_REQUIRED');
  assert.equal(await MediaAsset.count(), before, 'aucun média ne doit être créé');
  assert.equal(
    await MediaAsset.count({ where: { storageKey: privateSecretKey } }),
    0,
    'la clé privée ne doit pas être référencée'
  );
});

test('un EDITOR peut créer un livre en brouillon avec des valeurs sûres forcées', async () => {
  const slug = `livre-editor-${suffix}`;
  const response = await jsonFetch('/admin/content/books', {
    token: editorToken,
    method: 'POST',
    body: {
      title: 'Livre éditeur',
      slug,
      translations: { ar: { title: 'كتاب المحرر' } },
      availabilityMode: 'digital_only',
      format: 'ebook',
      price: 49,
      digitalPrice: 19,
      currency: 'EUR',
      fileStorageKey: attackerPdfKey,
      previewFileKey: attackerPdfKey,
      bookFiles: { ar: { key: attackerPdfKey, name: 'attacker.pdf' } },
      isPublished: true,
      status: 'published'
    }
  });
  assert.equal(response.status, 201, JSON.stringify(response.payload));
  createdBookIds.push(response.payload.id);

  const stored = await Book.findByPk(response.payload.id);
  assert.ok(stored, 'le livre doit être créé');
  assert.equal(stored.slug, slug);
  assert.equal(Number(stored.price), 0);
  assert.equal(Number(stored.digitalPrice), 0);
  assert.equal(stored.fileStorageKey, null);
  assert.equal(stored.previewFileKey, null);
  assert.equal(stored.bookFiles, null);
  assert.equal(stored.isPublished, false);
  assert.equal(stored.status, 'draft');
  assert.equal(stored.publishedAt, null);

  const upload = await jsonFetch('/admin/content/media/upload-url', {
    token: editorToken,
    method: 'POST',
    body: {
      bookId: stored.id,
      mediaType: 'ebook',
      fileName: 'attacker.pdf',
      mimeType: 'application/pdf',
      depictionPolicyConfirmed: true
    }
  });
  assert.equal(upload.status, 403);
  assert.equal(upload.payload.code, 'ADMIN_ROLE_REQUIRED');
});

test('un EDITOR qui crée un livre ne peut pas choisir d’offre imprimée ni de conditions commerciales', async () => {
  const slug = `livre-editor-print-${suffix}`;
  const response = await jsonFetch('/admin/content/books', {
    token: editorToken,
    method: 'POST',
    body: {
      title: 'Livre imprimé éditeur',
      slug,
      translations: { ar: { title: 'كتاب مطبوع' } },
      availabilityMode: 'print_only',
      format: 'print',
      price: 30,
      currency: 'USD',
      stockQuantity: 10,
      isReturnable: true,
      returnWindowDays: 14,
      shippingCountries: ['FR'],
      shippingFees: { FR: 5 },
      shippingFreeOver: 40,
      isPublished: true
    }
  });
  assert.equal(response.status, 201, JSON.stringify(response.payload));
  createdBookIds.push(response.payload.id);

  const stored = await Book.findByPk(response.payload.id);
  assert.equal(stored.availabilityMode, 'digital_only');
  assert.equal(stored.format, 'ebook');
  assert.equal(stored.currency, 'EUR');
  assert.equal(Number(stored.price), 0);
  assert.equal(Number(stored.digitalPrice), 0);
  assert.equal(stored.stockQuantity, null);
  assert.equal(stored.isReturnable, false);
  assert.equal(stored.returnWindowDays, null);
  assert.equal((stored.shippingCountries || []).length, 0);
  assert.equal(Object.keys(stored.shippingFees || {}).length, 0);
  assert.equal(stored.shippingFreeOver, null);
  assert.equal(stored.status, 'draft');
});

test('un EDITOR ne peut pas créer un ebook par URL externe', async () => {
  const before = await MediaAsset.count();
  const response = await jsonFetch('/admin/content/media', {
    token: editorToken,
    method: 'POST',
    body: {
      mediaType: 'ebook',
      fileName: 'livre.pdf',
      externalUrl: 'https://api.dipahnt.fr/uploads/public/covers/livre.pdf',
      mimeType: 'application/pdf',
      depictionPolicyConfirmed: true
    }
  });
  assert.equal(response.status, 403);
  assert.equal(response.payload.code, 'ADMIN_ROLE_REQUIRED');
  assert.equal(await MediaAsset.count(), before);

  const imageForBook = await jsonFetch('/admin/content/media', {
    token: editorToken,
    method: 'POST',
    body: {
      bookId: book.id,
      mediaType: 'image',
      fileName: 'couverture.webp',
      externalUrl: 'https://api.dipahnt.fr/uploads/public/covers/couverture.webp',
      mimeType: 'image/webp',
      depictionPolicyConfirmed: true
    }
  });
  assert.equal(imageForBook.status, 403);
  assert.equal(imageForBook.payload.code, 'ADMIN_ROLE_REQUIRED');
  assert.equal(await MediaAsset.count(), before);
});

test('un EDITOR qui ajoute un média à une histoire publiée la renvoie en révision', async () => {
  await story.update({ status: 'published', approvedAt: new Date() });
  let mediaId;
  try {
    const created = await jsonFetch('/admin/content/media', {
      token: editorToken,
      method: 'POST',
      body: {
        storyId: story.id,
        mediaType: 'image',
        fileName: 'illustration.webp',
        externalUrl: 'https://api.dipahnt.fr/uploads/public/covers/illustration.webp',
        mimeType: 'image/webp',
        depictionPolicyConfirmed: true
      }
    });
    assert.equal(created.status, 201, JSON.stringify(created.payload));
    mediaId = created.payload.id;
    const stored = await Story.findByPk(story.id);
    assert.equal(stored.status, 'in_review');
    assert.equal(stored.approvedAt, null);
  } finally {
    await story.update({ status: 'draft', approvedAt: null });
    if (mediaId) await MediaAsset.destroy({ where: { id: mediaId } }).catch(() => {});
  }
});

test('un média refuse les métadonnées internes et les types non autorisés', async () => {
  const metadata = await jsonFetch('/admin/content/media', {
    token: adminToken,
    method: 'POST',
    body: {
      mediaType: 'image',
      fileName: 'illustration.webp',
      externalUrl: 'https://api.dipahnt.fr/uploads/public/covers/illustration.webp',
      mimeType: 'image/webp',
      depictionPolicyConfirmed: true,
      metadata: { uploadPending: false, uploadKey: 'cle-attaque' }
    }
  });
  assert.equal(metadata.status, 422);
  assert.equal(metadata.payload.code, 'VALIDATION_FAILED');

  const mimeType = await jsonFetch('/admin/content/media', {
    token: adminToken,
    method: 'POST',
    body: {
      mediaType: 'image',
      fileName: 'page.html',
      externalUrl: 'https://api.dipahnt.fr/uploads/public/covers/page.html',
      mimeType: 'text/html',
      depictionPolicyConfirmed: true
    }
  });
  assert.equal(mimeType.status, 422);
  assert.equal(mimeType.payload.code, 'VALIDATION_FAILED');
});

test('un EDITOR ne peut pas définir bookFiles sur un livre', async () => {
  const response = await jsonFetch(`/admin/content/books/${book.id}`, {
    token: editorToken,
    method: 'PATCH',
    body: { bookFiles: { ar: { key: attackerPdfKey, name: 'attacker.pdf' } } }
  });
  assert.equal(response.status, 403);
  assert.equal(response.payload.code, 'ADMIN_ROLE_REQUIRED');
  assert.deepEqual(response.payload.fields, ['bookFiles']);
  const stored = await Book.findByPk(book.id);
  assert.equal(stored.bookFiles.ar.key, originalPdfKey);
});

test('un EDITOR ne peut pas créer une vidéo publiée', async () => {
  const before = await StoryVideo.count({ where: { storyId: story.id } });
  const response = await jsonFetch(`/admin/content/stories/${story.id}/videos`, {
    token: editorToken,
    method: 'POST',
    body: {
      episodeNumber: 2,
      videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      title: 'Vidéo publiée interdite',
      translations: { ar: { title: 'فيديو' } },
      depictionPolicyConfirmed: true,
      status: 'published'
    }
  });
  assert.equal(response.status, 403);
  assert.equal(response.payload.code, 'STATUS_ACTION_REQUIRED');
  assert.equal(await StoryVideo.count({ where: { storyId: story.id } }), before);
  assert.equal(await StoryVideo.count({ where: { storyId: story.id, episodeNumber: 2 } }), 0);
});

test('un EDITOR peut toujours créer une vidéo en brouillon', async () => {
  const response = await jsonFetch(`/admin/content/stories/${story.id}/videos`, {
    token: editorToken,
    method: 'POST',
    body: {
      episodeNumber: 3,
      videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      title: 'Vidéo brouillon',
      translations: { ar: { title: 'فيديو' } },
      depictionPolicyConfirmed: true
    }
  });
  assert.equal(response.status, 201, JSON.stringify(response.payload));
  createdVideoIds.push(response.payload.id);
  assert.equal(response.payload.status, 'draft');
  const stored = await StoryVideo.findByPk(response.payload.id);
  assert.equal(stored.status, 'draft');
});

test('un ADMIN peut toujours créer un livre avec un prix et un fichier', async () => {
  const slug = `livre-admin-${suffix}`;
  const fileKey = `local/private-story-media/admin-${suffix}.pdf`;
  const response = await jsonFetch('/admin/content/books', {
    token: adminToken,
    method: 'POST',
    body: {
      title: `Livre admin ${suffix}`,
      slug,
      translations: { ar: { title: `كتاب ${suffix}` } },
      availabilityMode: 'digital_only',
      format: 'ebook',
      price: 12.5,
      digitalPrice: 9.9,
      currency: 'EUR',
      fileStorageKey: fileKey
    }
  });
  assert.equal(response.status, 201, JSON.stringify(response.payload));
  createdBookIds.push(response.payload.id);
  const stored = await Book.findByPk(response.payload.id);
  assert.equal(Number(stored.price), 12.5);
  assert.equal(stored.fileStorageKey, fileKey);
});

test('un ADMIN peut modifier le prix et le fichier PDF d’un livre', async () => {
  const slug = `livre-admin-edit-${suffix}`;
  const created = await jsonFetch('/admin/content/books', {
    token: adminToken,
    method: 'POST',
    body: {
      title: `Livre admin à modifier ${suffix}`,
      slug,
      translations: { ar: { title: `كتاب ${suffix}` } },
      availabilityMode: 'digital_only',
      format: 'ebook',
      price: 10,
      digitalPrice: 5,
      currency: 'EUR',
      fileStorageKey: `local/private-story-media/admin-old-${suffix}.pdf`
    }
  });
  assert.equal(created.status, 201, JSON.stringify(created.payload));
  createdBookIds.push(created.payload.id);

  const newPdfKey = `local/private-story-media/admin-new-${suffix}.pdf`;
  const newPreviewKey = `local/private-story-media/admin-preview-${suffix}.pdf`;
  const response = await jsonFetch(`/admin/content/books/${created.payload.id}`, {
    token: adminToken,
    method: 'PATCH',
    body: {
      price: 34.5,
      digitalPrice: 19.9,
      fileStorageKey: newPdfKey,
      previewFileKey: newPreviewKey
    }
  });
  assert.equal(response.status, 200, JSON.stringify(response.payload));
  const stored = await Book.findByPk(created.payload.id);
  assert.equal(Number(stored.price), 34.5);
  assert.equal(Number(stored.digitalPrice), 19.9);
  assert.equal(stored.fileStorageKey, newPdfKey);
  assert.equal(stored.previewFileKey, newPreviewKey);
});

test('un ADMIN peut publier une vidéo', async () => {
  const created = await jsonFetch(`/admin/content/stories/${story.id}/videos`, {
    token: adminToken,
    method: 'POST',
    body: {
      episodeNumber: 4,
      videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      title: 'Vidéo à publier par admin',
      translations: { ar: { title: 'فيديو' } },
      depictionPolicyConfirmed: true
    }
  });
  assert.equal(created.status, 201, JSON.stringify(created.payload));
  createdVideoIds.push(created.payload.id);
  assert.equal(created.payload.status, 'draft');

  const response = await jsonFetch(`/admin/content/videos/${created.payload.id}/review`, {
    token: adminToken,
    method: 'POST',
    body: { decision: 'approved', comments: '' }
  });
  assert.equal(response.status, 200, JSON.stringify(response.payload));
  const stored = await StoryVideo.findByPk(created.payload.id);
  assert.equal(stored.status, 'published');
  assert.equal(stored.reviewedBy, admin.id);
});

test('un ADMIN peut créer un média', async () => {
  const storageKey = `local/private-story-media/admin-media-${suffix}.pdf`;
  const response = await jsonFetch('/admin/content/media', {
    token: adminToken,
    method: 'POST',
    body: {
      mediaType: 'ebook',
      fileName: `admin-media-${suffix}.pdf`,
      storageKey,
      mimeType: 'application/pdf',
      depictionPolicyConfirmed: true
    }
  });
  assert.equal(response.status, 201, JSON.stringify(response.payload));
  assert.equal(response.payload.storageKey, storageKey);
  assert.equal(response.payload.uploadedBy, admin.id);
  const stored = await MediaAsset.findByPk(response.payload.id);
  assert.ok(stored, 'le média doit être enregistré');
  assert.equal(stored.storageKey, storageKey);
});

test('un EDITOR peut toujours modifier un champ éditorial du livre', async () => {
  const description = 'Description corrigée par un éditeur.';
  const response = await jsonFetch(`/admin/content/books/${book.id}`, {
    token: editorToken,
    method: 'PATCH',
    body: { description }
  });
  assert.equal(response.status, 200, JSON.stringify(response.payload));
  assert.equal(response.payload.description, description);
  const stored = await Book.findByPk(book.id);
  assert.equal(stored.description, description);
  assert.equal(stored.fileStorageKey, originalPdfKey);
  assert.equal(Number(stored.price), 20);
});

test('un EDITOR ne peut pas modifier la gratuité, la date de publication ni la mise en avant d’une histoire', async () => {
  const response = await jsonFetch(`/admin/content/stories/${story.id}`, {
    token: editorToken,
    method: 'PATCH',
    body: {
      isFree: false,
      publishAt: '2027-01-15T10:00:00.000Z',
      isStoryOfTheWeek: true
    }
  });
  assert.equal(response.status, 403);
  assert.equal(response.payload.code, 'ADMIN_ROLE_REQUIRED');
  assert.deepEqual(response.payload.fields, ['isFree', 'publishAt', 'isStoryOfTheWeek']);
  const stored = await Story.findByPk(story.id);
  assert.equal(stored.isFree, true);
  assert.equal(stored.publishAt, null);
  assert.equal(stored.isStoryOfTheWeek, false);
});

test('un EDITOR ne peut pas créer une histoire avec des champs commerciaux', async () => {
  const slug = `histoire-commerciale-${suffix}`;
  const response = await jsonFetch('/admin/content/stories', {
    token: editorToken,
    method: 'POST',
    body: {
      collectionId: collection.id,
      title: `Histoire commerciale ${suffix}`,
      slug,
      summary: 'Tentative de création avec des champs réservés.',
      type: 'history',
      sourceBadge: 'historical_source',
      isFree: true,
      publishAt: '2027-01-15T10:00:00.000Z',
      isStoryOfTheWeek: true
    }
  });
  assert.equal(response.status, 403);
  assert.equal(response.payload.code, 'ADMIN_ROLE_REQUIRED');
  assert.deepEqual(response.payload.fields, ['isFree', 'publishAt', 'isStoryOfTheWeek']);
  assert.equal(await Story.count({ where: { slug } }), 0);
});

test('un EDITOR peut toujours modifier un champ éditorial de l’histoire', async () => {
  const title = `Histoire garde modifiée ${suffix}`;
  const response = await jsonFetch(`/admin/content/stories/${story.id}`, {
    token: editorToken,
    method: 'PATCH',
    body: { title, isFree: true, publishAt: null, isStoryOfTheWeek: false }
  });
  assert.equal(response.status, 200, JSON.stringify(response.payload));
  assert.equal(response.payload.title, title);
  const stored = await Story.findByPk(story.id);
  assert.equal(stored.title, title);
  assert.equal(stored.isFree, true);
});

test('un ADMIN peut modifier les champs commerciaux d’une histoire', async () => {
  const publishAt = '2027-01-15T10:00:00.000Z';
  const response = await jsonFetch(`/admin/content/stories/${story.id}`, {
    token: adminToken,
    method: 'PATCH',
    body: { isFree: false, publishAt, isStoryOfTheWeek: true }
  });
  assert.equal(response.status, 200, JSON.stringify(response.payload));
  const stored = await Story.findByPk(story.id);
  assert.equal(stored.isFree, false);
  assert.equal(new Date(stored.publishAt).toISOString(), publishAt);
  assert.equal(stored.isStoryOfTheWeek, true);
});
