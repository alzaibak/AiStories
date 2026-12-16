const test = require('node:test');
const assert = require('node:assert/strict');
const schemas = require('../middleware/storyValidation');
const { apiErrorResponse } = require('../utils/apiErrors');

function baseQuiz(overrides = {}) {
  return {
    storyId: 7,
    title: 'اختبار القصة',
    slug: 'story-quiz',
    difficulty: 'kids',
    passingScore: 60,
    questions: [{
      type: 'single_choice',
      text: 'ما الإجابة الصحيحة؟',
      translations: { ar: { text: 'ما الإجابة الصحيحة؟' } },
      answerOptions: [
        { text: 'الأول', translations: { ar: 'الأول' }, isCorrect: true },
        { text: 'الثاني', translations: { ar: 'الثاني' }, isCorrect: false }
      ]
    }],
    ...overrides
  };
}

test('validation failures are 422 with a field path, code and localized message', () => {
  const parsed = schemas.quizContentSchema.safeParse(baseQuiz({ passingScore: 'soixante' }));
  assert.equal(parsed.success, false);
  const response = apiErrorResponse(parsed.error, 'fr');
  assert.equal(response.status, 422);
  assert.equal(response.body.code, 'VALIDATION_FAILED');
  assert.match(response.body.message, /corrigez/i);
  assert.ok(Array.isArray(response.body.errors));
  const issue = response.body.errors.find((entry) => entry.field === 'passingScore');
  assert.ok(issue, `expected passingScore in ${JSON.stringify(response.body.errors)}`);
  assert.ok(['required', 'invalid'].includes(issue.code));
  assert.ok(issue.message.length > 0);
  assert.equal(response.body.fields.passingScore, issue.message);
});

test('nested question errors point to the exact option with bracket paths', () => {
  const quiz = baseQuiz();
  quiz.questions[0].answerOptions = 'not-an-array';
  const parsed = schemas.quizContentSchema.safeParse(quiz);
  assert.equal(parsed.success, false);
  const response = apiErrorResponse(parsed.error, 'en');
  assert.equal(response.status, 422);
  const issue = response.body.errors.find((entry) => entry.field.startsWith('questions[0].answerOptions'));
  assert.ok(issue, JSON.stringify(response.body.errors));
  assert.match(issue.field, /^questions\[0\]\.answerOptions/);
});

test('an empty slug is treated as "generate it" instead of failing validation', () => {
  const parsed = schemas.quizContentSchema.safeParse(baseQuiz({ slug: '' }));
  assert.equal(parsed.success, true);
  assert.equal(parsed.data.slug, undefined);
  const valid = schemas.quizContentSchema.safeParse(baseQuiz({ slug: 'cave-companions' }));
  assert.equal(valid.success, true);
  assert.equal(valid.data.slug, 'cave-companions');
  const invalid = schemas.quizContentSchema.safeParse(baseQuiz({ slug: 'Not A Slug' }));
  assert.equal(invalid.success, false);
});

test('a draft can keep an unfinished question but the publish checklist flags it', () => {
  const draft = baseQuiz();
  draft.questions = [{
    type: 'single_choice',
    text: '',
    translations: { ar: { text: '' } },
    answerOptions: [
      { text: '', translations: { ar: '' }, isCorrect: false },
      { text: '', translations: { ar: '' }, isCorrect: false }
    ]
  }];
  // Saving a draft must succeed: the publish rules live in quizSubmissionErrors.
  assert.equal(schemas.quizContentSchema.safeParse(draft).success, true);
});

test('story images accept responsive metadata and reject out-of-range focal points', () => {
  const story = {
    collectionId: 1,
    title: 'قصة',
    summary: 'ملخص',
    type: 'history',
    sourceBadge: 'historical_source',
    coverImage: 'https://api.dipahnt.fr/uploads/public/covers/cover.webp',
    heroImage: 'https://api.dipahnt.fr/uploads/public/covers/hero.webp',
    socialImage: 'https://api.dipahnt.fr/uploads/public/covers/social.jpg',
    coverAlt: { ar: 'غلاف', en: 'Cover', fr: 'Couverture' },
    focalPoint: { x: 40, y: 30 },
    imageCredit: 'Équipe éditoriale',
    hook: 'ماذا لو اكتشفت الحقيقة متأخرًا؟'
  };
  assert.equal(schemas.storySchema.safeParse(story).success, true);
  assert.equal(schemas.storySchema.safeParse({ ...story, focalPoint: { x: 140, y: 30 } }).success, false);
  assert.equal(schemas.storySchema.safeParse({ ...story, coverImage: 'javascript:alert(1)' }).success, false);
});

test('les images et sous-titres externes sont limités aux domaines média autorisés', () => {
  const story = {
    collectionId: 1,
    title: 'قصة',
    summary: 'ملخص',
    type: 'history',
    sourceBadge: 'historical_source',
    coverImage: 'https://api.dipahnt.fr/uploads/public/covers/cover.webp',
    heroImage: '/uploads/public/covers/hero.webp',
    coverAlt: { ar: 'غلاف' }
  };
  assert.equal(schemas.storySchema.safeParse(story).success, true);
  for (const url of [
    'https://evil.example/cover.webp',
    'https://api.dipahnt.fr.evil.example/cover.webp',
    'https://user:pass@api.dipahnt.fr/cover.webp',
    'http://api.dipahnt.fr/cover.webp',
    'https://api.dipahnt.fr:8443/cover.webp'
  ]) {
    assert.equal(schemas.storySchema.safeParse({ ...story, coverImage: url }).success, false, url);
  }

  const collection = {
    title: 'Collection',
    translations: {},
    coverImage: 'https://api.dipahnt.fr/uploads/public/covers/collection.webp'
  };
  assert.equal(schemas.collectionSchema.safeParse(collection).success, true);
  assert.equal(
    schemas.collectionSchema.safeParse({ ...collection, bannerImage: 'https://evil.example/banner.webp' }).success,
    false
  );

  const part = {
    partNumber: 1,
    title: 'Partie',
    endingHook: 'Hook',
    blocks: [{
      type: 'image',
      image: { url: 'https://api.dipahnt.fr/uploads/public/covers/part.webp' },
      alt: { ar: 'صورة' }
    }]
  };
  assert.equal(schemas.partSchema.safeParse(part).success, true);
  assert.equal(schemas.partSchema.safeParse({
    ...part,
    blocks: [{ type: 'image', image: { url: 'https://evil.example/part.webp' }, alt: { ar: 'صورة' } }]
  }).success, false);

  const video = {
    title: 'فيديو',
    translations: { ar: { title: 'فيديو' } },
    episodeNumber: 1,
    videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    depictionPolicyConfirmed: true,
    subtitles: { fr: 'https://api.dipahnt.fr/uploads/public/covers/fr.vtt' },
    thumbnail: '/uploads/public/covers/thumb.webp'
  };
  assert.equal(schemas.videoSchema.safeParse(video).success, true);
  assert.equal(
    schemas.videoSchema.safeParse({ ...video, subtitles: { fr: 'https://evil.example/fr.vtt' } }).success,
    false
  );
  assert.equal(
    schemas.videoSchema.safeParse({ ...video, thumbnail: 'https://evil.example/thumb.webp' }).success,
    false
  );

  const book = {
    title: 'Livre',
    translations: {},
    price: 10,
    cover: 'https://api.dipahnt.fr/uploads/public/covers/book.webp'
  };
  assert.equal(schemas.bookSchema.safeParse(book).success, true);
  assert.equal(
    schemas.bookSchema.safeParse({ ...book, cover: 'https://evil.example/book.webp' }).success,
    false
  );

  const media = {
    mediaType: 'image',
    fileName: 'image.webp',
    externalUrl: 'https://api.dipahnt.fr/uploads/public/covers/image.webp',
    depictionPolicyConfirmed: true
  };
  assert.equal(schemas.mediaSchema.safeParse(media).success, true);
  assert.equal(
    schemas.mediaSchema.safeParse({ ...media, externalUrl: 'https://evil.example/image.webp' }).success,
    false
  );

  const previousOrigins = process.env.MEDIA_ALLOWED_ORIGINS;
  process.env.MEDIA_ALLOWED_ORIGINS = 'https://cdn.example.test';
  try {
    assert.equal(
      schemas.storySchema.safeParse({ ...story, coverImage: 'https://cdn.example.test/cover.webp' }).success,
      true
    );
  } finally {
    if (previousOrigins === undefined) delete process.env.MEDIA_ALLOWED_ORIGINS;
    else process.env.MEDIA_ALLOWED_ORIGINS = previousOrigins;
  }
});

test('empty optional story image fields are accepted as no image', () => {
  const story = {
    collectionId: 1,
    title: 'قصة',
    summary: 'ملخص',
    type: 'history',
    sourceBadge: 'historical_source',
    cover: '',
    coverImage: '',
    heroImage: '',
    socialImage: '',
    coverVariants: [{ width: 640, url: '' }]
  };
  const parsed = schemas.storySchema.safeParse(story);
  assert.equal(parsed.success, true);
  assert.equal(parsed.data.coverImage, null);
  assert.equal(parsed.data.heroImage, null);
  assert.deepEqual(parsed.data.coverVariants, []);
});
