const fetch = require('./support/localFetch');

const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

const audit = require('../utils/audit');
const emailQueue = require('../utils/emailQueue');
audit.recordAudit = async () => {};
emailQueue.enqueueTemplateEmails = async () => 0;

const { app } = require('../index');
const { Book, Collection, MediaAsset, Story, StoryPart, StoryVideo, User } = require('../models');

function startServer(context) {
  const server = app.listen(0, '127.0.0.1');
  return new Promise((resolve, reject) => {
    server.once('listening', () => resolve(server));
    server.once('error', reject);
  }).then((listening) => {
    context.after(() => new Promise((resolve, reject) => {
      listening.close((error) => error ? reject(error) : resolve());
    }));
    return listening;
  });
}

test('an admin can publish their own draft story without a second reviewer', async (context) => {
  const previousSecret = process.env.JWT_SECRET_KEY;
  process.env.JWT_SECRET_KEY = 'test-secret-for-self-publish';
  const originals = {
    userFindByPk: User.findByPk,
    userFindAll: User.findAll,
    storyFindByPk: Story.findByPk,
    storyFindOne: Story.findOne,
    collectionFindByPk: Collection.findByPk,
    collectionFindOne: Collection.findOne,
    bookFindOne: Book.findOne,
    parts: StoryPart.findAll
  };
  const author = {
    id: 8,
    role: 'ADMIN',
    status: 'ACTIVE',
    emailVerifiedAt: new Date(),
    tokenVersion: 0,
    language: 'fr',
    firstName: 'Admin',
    lastName: 'Unique'
  };
  const story = {
    id: 5,
    authorId: 8,
    status: 'draft',
    title: 'Histoire',
    summary: 'Résumé',
    collectionId: 2,
    slug: 'histoire-test',
    sourceReferences: [{ reference: 'source' }],
    reviewChecklist: {
      sourcesProvided: true,
      reviewedBy: 'Admin',
      reviewedAt: '2026-11-01',
      representationConfirmed: true
    },
    translations: { ar: { title: 'قصة' } },
    publishedAt: null,
    save: async () => {}
  };
  User.findByPk = async () => author;
  User.findAll = async () => [];
  Story.findByPk = async () => story;
  Story.findOne = async () => story;
  Collection.findByPk = async () => ({ id: 2 });
  Collection.findOne = async () => null;
  Book.findOne = async () => null;
  StoryPart.findAll = async () => [{ title: 'Partie', content: 'Contenu' }];

  const server = await startServer(context);
  context.after(() => {
    User.findByPk = originals.userFindByPk;
    User.findAll = originals.userFindAll;
    Story.findByPk = originals.storyFindByPk;
    Story.findOne = originals.storyFindOne;
    Collection.findByPk = originals.collectionFindByPk;
    Collection.findOne = originals.collectionFindOne;
    Book.findOne = originals.bookFindOne;
    StoryPart.findAll = originals.parts;
    if (previousSecret === undefined) delete process.env.JWT_SECRET_KEY;
    else process.env.JWT_SECRET_KEY = previousSecret;
  });

  const token = jwt.sign({ id: 8, role: 'ADMIN', status: 'ACTIVE', aud: 'admin', tokenVersion: 0, jti: `self-publish-${Math.random()}` }, process.env.JWT_SECRET_KEY);
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/admin/content/stories/5/publish`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'accept-language': 'fr' },
    body: '{}'
  });
  const body = await response.json();

  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(story.status, 'published');
  assert.equal(story.reviewedBy, 8);
  assert.equal(story.reviewerId, 8);
});

test('an admin can approve their own draft video without a second reviewer', async (context) => {
  const previousSecret = process.env.JWT_SECRET_KEY;
  process.env.JWT_SECRET_KEY = 'test-secret-for-self-video-publish';
  const originalFindUser = User.findByPk;
  const originalFindVideo = StoryVideo.findByPk;
  const admin = {
    id: 8,
    role: 'ADMIN',
    status: 'ACTIVE',
    emailVerifiedAt: new Date(),
    tokenVersion: 0,
    language: 'fr'
  };
  const video = {
    id: 9,
    authorId: 8,
    status: 'draft',
    videoUrl: 'https://example.com/video',
    save: async () => {}
  };
  User.findByPk = async () => admin;
  StoryVideo.findByPk = async () => video;

  const server = await startServer(context);
  context.after(() => {
    User.findByPk = originalFindUser;
    StoryVideo.findByPk = originalFindVideo;
    if (previousSecret === undefined) delete process.env.JWT_SECRET_KEY;
    else process.env.JWT_SECRET_KEY = previousSecret;
  });

  const token = jwt.sign({ id: 8, role: 'ADMIN', status: 'ACTIVE', aud: 'admin', tokenVersion: 0, jti: `self-publish-${Math.random()}` }, process.env.JWT_SECRET_KEY);
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/admin/content/videos/9/review`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'accept-language': 'fr' },
    body: JSON.stringify({ decision: 'approved', comments: '' })
  });
  const body = await response.json();

  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(video.status, 'published');
  assert.equal(video.reviewedBy, 8);
});

test('a video backed by mediaAssetId can be submitted and published', async (context) => {
  const previousSecret = process.env.JWT_SECRET_KEY;
  process.env.JWT_SECRET_KEY = 'test-secret-for-media-video-review';
  const originals = {
    userFindByPk: User.findByPk,
    videoFindByPk: StoryVideo.findByPk,
    mediaFindByPk: MediaAsset.findByPk
  };
  const editor = {
    id: 9,
    role: 'EDITOR',
    status: 'ACTIVE',
    emailVerifiedAt: new Date(),
    tokenVersion: 0,
    mustChangePassword: false,
    language: 'fr',
    firstName: 'Éditeur',
    lastName: 'Test'
  };
  const admin = {
    id: 8,
    role: 'ADMIN',
    status: 'ACTIVE',
    emailVerifiedAt: new Date(),
    tokenVersion: 0,
    mustChangePassword: false,
    language: 'fr',
    firstName: 'Admin',
    lastName: 'Test'
  };
  const video = {
    id: 11,
    storyId: 5,
    authorId: editor.id,
    status: 'draft',
    title: 'فيديو',
    translations: { ar: { title: 'فيديو' } },
    videoUrl: null,
    mediaAssetId: 33,
    depictionPolicyConfirmed: true,
    save: async () => {}
  };
  const mediaAsset = {
    id: 33,
    storyId: 5,
    mediaType: 'video',
    storageKey: 'local/private-story-media/video-review-test',
    metadata: {}
  };
  User.findByPk = async (id) => (Number(id) === editor.id ? editor : admin);
  StoryVideo.findByPk = async () => video;
  MediaAsset.findByPk = async (id) => (Number(id) === mediaAsset.id ? mediaAsset : null);

  const server = await startServer(context);
  context.after(() => {
    User.findByPk = originals.userFindByPk;
    StoryVideo.findByPk = originals.videoFindByPk;
    MediaAsset.findByPk = originals.mediaFindByPk;
    if (previousSecret === undefined) delete process.env.JWT_SECRET_KEY;
    else process.env.JWT_SECRET_KEY = previousSecret;
  });

  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1/admin/content/videos/11`;
  const editorToken = jwt.sign({ id: editor.id, role: 'EDITOR', status: 'ACTIVE', aud: 'admin', tokenVersion: 0, jti: `media-video-submit-${Math.random()}` }, process.env.JWT_SECRET_KEY);
  const adminToken = jwt.sign({ id: admin.id, role: 'ADMIN', status: 'ACTIVE', aud: 'admin', tokenVersion: 0, jti: `media-video-review-${Math.random()}` }, process.env.JWT_SECRET_KEY);

  mediaAsset.storyId = 99;
  const wrongStory = await fetch(`${baseUrl}/submit-review`, {
    method: 'POST',
    headers: { authorization: `Bearer ${editorToken}`, 'content-type': 'application/json', 'accept-language': 'fr' },
    body: '{}'
  });
  assert.equal(wrongStory.status, 409, 'un média rattaché à une autre histoire est refusé');
  mediaAsset.storyId = 5;
  mediaAsset.metadata = { uploadPending: true };
  const pending = await fetch(`${baseUrl}/submit-review`, {
    method: 'POST',
    headers: { authorization: `Bearer ${editorToken}`, 'content-type': 'application/json', 'accept-language': 'fr' },
    body: '{}'
  });
  assert.equal(pending.status, 409, 'un média dont le téléversement est en cours est refusé');
  mediaAsset.metadata = {};
  assert.equal(video.status, 'draft');

  const submitted = await fetch(`${baseUrl}/submit-review`, {
    method: 'POST',
    headers: { authorization: `Bearer ${editorToken}`, 'content-type': 'application/json', 'accept-language': 'fr' },
    body: '{}'
  });
  const submittedBody = await submitted.json();
  assert.equal(submitted.status, 200, JSON.stringify(submittedBody));
  assert.equal(video.status, 'in_review');

  mediaAsset.storageKey = '';
  const incompleteReview = await fetch(`${baseUrl}/review`, {
    method: 'POST',
    headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json', 'accept-language': 'fr' },
    body: JSON.stringify({ decision: 'approved', comments: '' })
  });
  assert.equal(incompleteReview.status, 409, 'la publication exige aussi une source complète');
  assert.equal(video.status, 'in_review');
  mediaAsset.storageKey = 'local/private-story-media/video-review-test';

  const approved = await fetch(`${baseUrl}/review`, {
    method: 'POST',
    headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json', 'accept-language': 'fr' },
    body: JSON.stringify({ decision: 'approved', comments: '' })
  });
  const approvedBody = await approved.json();
  assert.equal(approved.status, 200, JSON.stringify(approvedBody));
  assert.equal(video.status, 'published');
  assert.equal(video.reviewedBy, admin.id);
});

test('an admin cannot approve their own story through the review workflow', async (context) => {
  const previousSecret = process.env.JWT_SECRET_KEY;
  process.env.JWT_SECRET_KEY = 'test-secret-for-self-review-story';
  const originalFindUser = User.findByPk;
  const originalFindStory = Story.findByPk;
  const admin = {
    id: 8,
    role: 'ADMIN',
    status: 'ACTIVE',
    emailVerifiedAt: new Date(),
    tokenVersion: 0,
    mustChangePassword: false,
    language: 'fr',
    firstName: 'Admin',
    lastName: 'Unique'
  };
  let saves = 0;
  const story = {
    id: 6,
    authorId: 8,
    status: 'in_review',
    title: 'Histoire',
    slug: 'histoire-auto-approbation',
    save: async () => { saves += 1; }
  };
  User.findByPk = async () => admin;
  Story.findByPk = async () => story;

  const server = await startServer(context);
  context.after(() => {
    User.findByPk = originalFindUser;
    Story.findByPk = originalFindStory;
    if (previousSecret === undefined) delete process.env.JWT_SECRET_KEY;
    else process.env.JWT_SECRET_KEY = previousSecret;
  });

  const token = jwt.sign({ id: 8, role: 'ADMIN', status: 'ACTIVE', aud: 'admin', tokenVersion: 0, jti: `self-review-${Math.random()}` }, process.env.JWT_SECRET_KEY);
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/admin/content/stories/6/review`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'accept-language': 'fr' },
    body: JSON.stringify({ decision: 'approved', comments: '' })
  });
  const body = await response.json();

  assert.equal(response.status, 403, JSON.stringify(body));
  assert.equal(body.code, 'SELF_APPROVAL_FORBIDDEN');
  assert.equal(story.status, 'in_review', 'le statut ne doit pas changer');
  assert.equal(saves, 0, 'aucune publication ne doit être écrite');
});
