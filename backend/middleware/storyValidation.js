const { z } = require('zod');
const { isAllowedImageUrl, isAllowedMediaUrl } = require('../utils/mediaOrigins');
const slugValue = z.string().trim().min(2).max(255).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

// An empty slug from the form means "generate one from the title".
const optionalSlugValue = z.preprocess((value) => (typeof value === 'string' && !value.trim() ? undefined : value), slugValue.optional());

const slug = optionalSlugValue;
const absoluteHttpUrl = z.string().trim().max(1000).refine((value) => {
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}, {
  message: 'Une URL HTTP/HTTPS valide est requise.'
});
const embeddableVideoUrl = absoluteHttpUrl.refine((value) => {
  try {
    const { hostname } = new URL(value);
    return hostname === 'youtu.be' || hostname === 'youtube.com' || hostname.endsWith('.youtube.com') ||
      hostname === 'vimeo.com' || hostname.endsWith('.vimeo.com');
  } catch {
    return false;
  }
}, { message: 'Utilisez un lien YouTube ou Vimeo autorisé.' });
// Seules les origines média autorisées (API, CDN configuré) et les fichiers
// téléversés sur l'origine du site sont acceptés : la CSP n'a plus de `https:`.
const imageUrl = z.string().trim().max(1000).refine((value) => isAllowedImageUrl(value), {
  message: 'Image non autorisée : utilisez un fichier téléversé ou un domaine média autorisé.'
});
const mediaUrl = z.string().trim().max(1000).refine((value) => isAllowedMediaUrl(value), {
  message: 'Média non autorisé : utilisez un fichier téléversé ou un domaine média autorisé.'
});
// Optional image pickers submit an empty string when no image is selected.
// Treat it as "no image" instead of rejecting an otherwise valid draft.
const optionalImageUrl = z.preprocess(
  (value) => (typeof value === 'string' && !value.trim() ? null : value),
  imageUrl.nullable().optional()
);
const optionalMediaUrl = z.preprocess(
  (value) => (typeof value === 'string' && !value.trim() ? null : value),
  mediaUrl.nullable().optional()
);
const optionalSubtitleUrl = z.preprocess(
  (value) => (typeof value === 'string' && !value.trim() ? undefined : value),
  mediaUrl.optional()
);
const imageVariants = z.preprocess(
  (value) => (Array.isArray(value)
    ? value.filter((entry) => entry && (typeof entry.url !== 'string' || entry.url.trim()))
    : value),
  z.array(z.object({
    width: z.number().int().positive().max(4000),
    url: imageUrl
  })).max(10).optional()
);
const sourceReference = z.object({
  reference: z.string().trim().min(1).max(1000)
}).catchall(z.unknown());
const localizedText = (fields) => z.object(Object.fromEntries(fields.map((field) => [
  field,
  z.string().trim().min(1).max(field === 'content' ? 1000000 : 10000)
])));
const optionalLocalizedValue = (max = 5000) => z.object({
  ar: z.string().trim().max(max).optional().default(''),
  en: z.string().trim().max(max).optional().default(''),
  fr: z.string().trim().max(max).optional().default('')
});
const translationsSchema = (fields) => z.object({
  ar: z.object(Object.fromEntries(fields.map((field) => [field, z.string().trim().max(1000000).optional()]))).optional(),
  en: z.object(Object.fromEntries(fields.map((field) => [field, z.string().trim().max(1000000).optional()]))).optional(),
  fr: z.object(Object.fromEntries(fields.map((field) => [field, z.string().trim().max(1000000).optional()]))).optional()
}).optional();
const planTranslationsSchema = z.object(Object.fromEntries(['ar', 'en', 'fr'].map((language) => [
  language,
  z.object({
    name: z.string().trim().min(1).max(120),
    features: z.array(z.string().trim().min(1).max(500)).max(30)
  })
])));

const collectionSchema = z.object({
  title: z.string().trim().min(1).max(255),
  slug,
  description: z.string().max(10000).nullable().optional(),
  cover: optionalImageUrl,
  coverImage: optionalImageUrl,
  bannerImage: optionalImageUrl,
  coverAlt: optionalLocalizedValue(300).optional(),
  bannerAlt: optionalLocalizedValue(300).optional(),
  focalPoint: z.object({ x: z.number().min(0).max(100), y: z.number().min(0).max(100) }).optional(),
  imageCredit: z.string().trim().max(300).optional(),
  translations: translationsSchema(['title', 'description']),
  isFree: z.boolean().optional(),
  sortOrder: z.number().int().min(0).optional(),
  isActive: z.boolean().optional()
});

const storySchema = z.object({
  collectionId: z.number().int().positive(),
  title: z.string().trim().min(1).max(255),
  slug,
  summary: z.string().trim().min(1).max(10000),
  cover: optionalImageUrl,
  coverImage: optionalImageUrl,
  heroImage: optionalImageUrl,
  socialImage: optionalImageUrl,
  coverAlt: optionalLocalizedValue(300).optional(),
  coverVariants: imageVariants,
  focalPoint: z.object({ x: z.number().min(0).max(100), y: z.number().min(0).max(100) }).optional(),
  imageCredit: z.string().trim().max(300).optional(),
  hook: z.string().trim().max(500).optional(),
  translations: translationsSchema(['title', 'summary', 'hook']),
  type: z.enum(['quran', 'sunnah', 'history', 'new']),
  sourceBadge: z.enum(['quran_verse', 'authentic_hadith', 'historical_source', 'inspired_story']),
  sourceReferences: z.array(sourceReference).max(100).default([]),
  reviewChecklist: z.object({
    sourcesProvided: z.boolean().default(false),
    reviewedBy: z.string().trim().max(255).optional().default(''),
    reviewedAt: z.string().datetime().nullable().optional(),
    representationConfirmed: z.boolean().default(false)
  }).optional(),
  isFree: z.boolean().optional(),
  publishAt: z.string().datetime().nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
  ageGroup: z.enum(['kids', 'teens', 'adults', 'all']).optional(),
  isStoryOfTheWeek: z.boolean().optional()
});

const blockLocalizedText = (max) => z.object({
  ar: z.string().trim().max(max).optional().default(''),
  en: z.string().trim().max(max).optional().default(''),
  fr: z.string().trim().max(max).optional().default('')
});

const partBlockImage = z.object({
  url: imageUrl,
  thumbUrl: imageUrl.optional().default(''),
  width: z.number().int().nonnegative().max(20000).optional().default(0),
  height: z.number().int().nonnegative().max(20000).optional().default(0),
  placeholder: z.string().max(8000).optional().default('')
});

const partBlockSchema = z.object({
  id: z.union([z.number().int().positive(), z.string().max(64)]).optional(),
  type: z.enum(['text', 'image', 'quote']),
  text: blockLocalizedText(100000).optional(),
  image: partBlockImage.optional(),
  alt: blockLocalizedText(300).optional(),
  caption: blockLocalizedText(500).optional(),
  reference: blockLocalizedText(300).optional(),
  credit: z.string().trim().max(300).optional().default(''),
  layout: z.enum(['full', 'wide']).optional().default('full'),
  decorative: z.boolean().optional().default(false)
}).superRefine((block, ctx) => {
  if (block.type === 'image') {
    if (!block.image) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'L’image du bloc est manquante.', path: ['image'] });
    }
    if (!block.decorative && !(block.alt?.ar || '').trim() && !(block.alt?.en || '').trim() && !(block.alt?.fr || '').trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Un texte alternatif est requis, ou cochez « image décorative ».',
        path: ['alt', 'ar']
      });
    }
    return;
  }
  if (!(block.text?.ar || '').trim()) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Le texte arabe est requis.', path: ['text', 'ar'] });
  }
});

const partBlocksSchema = z.array(partBlockSchema).max(40).superRefine((blocks, ctx) => {
  const images = blocks.filter((block) => block.type === 'image').length;
  if (images > 12) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Une partie ne peut pas contenir plus de 12 images.' });
  }
});

const partSchema = z.object({
  partNumber: z.number().int().positive(),
  title: z.string().trim().min(1).max(255),
  content: z.string().trim().max(1000000).optional().default(''),
  blocks: partBlocksSchema.optional(),
  illustrationImage: optionalImageUrl,
  illustrationAlt: optionalLocalizedValue(300).optional(),
  translations: translationsSchema(['title', 'content', 'endingHook']),
  estimatedReadingMinutes: z.number().int().min(1).max(120).default(5),
  // Empty only for a coming-soon placeholder; published parts require a hook.
  endingHook: z.string().trim().max(2000).optional().default(''),
  isFree: z.boolean().optional(),
  status: z.enum(['published', 'coming_soon']).optional().default('published'),
  expectedAt: z.string().datetime().nullable().optional(),
  teaser: optionalLocalizedValue(500).optional(),
  releaseAt: z.string().datetime().nullable().optional(),
  earlyAccessUntil: z.string().datetime().nullable().optional()
});

const videoFieldsSchema = z.object({
  partId: z.number().int().positive().nullable().optional(),
  videoUrl: embeddableVideoUrl.nullable().optional(),
  mediaAssetId: z.number().int().positive().nullable().optional(),
  title: z.string().trim().min(1).max(255),
  description: z.string().trim().max(10000).optional(),
  translations: z.object({
    ar: z.object({
      title: z.string().trim().min(1).max(255),
      description: z.string().trim().max(10000).optional().default('')
    }),
    en: z.object({
      title: z.string().trim().max(255).optional().default(''),
      description: z.string().trim().max(10000).optional().default('')
    }).optional(),
    fr: z.object({
      title: z.string().trim().max(255).optional().default(''),
      description: z.string().trim().max(10000).optional().default('')
    }).optional()
  }),
  subtitles: z.object({
    ar: optionalSubtitleUrl,
    en: optionalSubtitleUrl,
    fr: optionalSubtitleUrl
  }).optional(),
  durationSeconds: z.number().int().positive().max(3600).nullable().optional(),
  thumbnail: optionalImageUrl,
  episodeNumber: z.number().int().positive(),
  isFree: z.boolean().optional(),
  status: z.enum(['draft', 'in_review', 'published', 'rejected', 'archived']).optional(),
  productionStatus: z.enum(['script_reviewed', 'storyboard', 'images', 'voice_over', 'music', 'montage', 'published']).optional(),
  productionCost: z.number().nonnegative().nullable().optional(),
  depictionPolicyConfirmed: z.literal(true)
});

const videoSchema = videoFieldsSchema.refine((value) => value.videoUrl || value.mediaAssetId, {
  message: 'Un fichier vidéo ou un lien YouTube/Vimeo est requis.',
  path: ['videoUrl']
});
const videoUpdateSchema = videoFieldsSchema.partial().refine((value) => Object.keys(value).length > 0, {
  message: 'Au moins un champ doit être mis à jour.'
});

const quizSchema = z.object({
  partId: z.number().int().positive().nullable().optional(),
  title: z.string().trim().min(1).max(255),
  slug: optionalSlugValue,
  description: z.string().trim().max(10000).optional().default(''),
  translations: z.object({
    ar: z.object({
      title: z.string().trim().min(1).max(255),
      description: z.string().trim().max(10000).optional().default('')
    }),
    en: z.object({
      title: z.string().trim().max(255).optional().default(''),
      description: z.string().trim().max(10000).optional().default('')
    }).optional(),
    fr: z.object({
      title: z.string().trim().max(255).optional().default(''),
      description: z.string().trim().max(10000).optional().default('')
    }).optional()
  }).optional(),
  difficulty: z.enum(['kids', 'teens', 'adults']),
  passingScore: z.number().int().min(0).max(100).default(60),
  maxAttempts: z.number().int().positive().max(100).nullable().optional(),
  timeLimitSeconds: z.number().int().positive().max(7200).nullable().optional(),
  shuffleQuestions: z.boolean().optional(),
  shuffleAnswers: z.boolean().optional(),
  showCorrectAnswersAfterSubmit: z.boolean().optional(),
  accessMode: z.enum(['follow_part', 'free', 'premium']).optional()
});

const questionSchema = z.object({
  id: z.number().int().positive().optional(),
  type: z.enum(['single_choice', 'multiple_choice', 'true_false']).default('single_choice'),
  text: z.string().trim().max(5000).optional().default(''),
  translations: z.object({
    ar: z.object({ text: z.string().trim().max(5000).optional().default('') }),
    en: z.object({ text: z.string().trim().max(5000).optional().default('') }).optional(),
    fr: z.object({ text: z.string().trim().max(5000).optional().default('') }).optional()
  }).optional(),
  options: z.array(z.string().trim().max(500)).max(10).optional(),
  correctAnswer: z.string().trim().max(500).optional(),
  answerOptions: z.array(z.object({
    id: z.number().int().positive().optional(),
    text: z.string().trim().max(500).optional().default(''),
    translations: optionalLocalizedValue(500),
    isCorrect: z.boolean().default(false),
    sortOrder: z.number().int().min(0).optional()
  })).max(10).optional(),
  points: z.number().int().positive().max(1000).default(1),
  explanation: z.string().trim().max(5000).optional().default(''),
  explanationTranslations: optionalLocalizedValue().optional().default({}),
  source: z.string().trim().max(1000).optional().default(''),
  sourceTranslations: optionalLocalizedValue(1000).optional().default({}),
  sortOrder: z.number().int().min(0).optional()
}).superRefine((value, context) => {
  const options = value.answerOptions || [];
  // Incomplete drafts are allowed: publish requirements are checked separately.
  if (!options.length) return;
  const correctCount = value.answerOptions
    ? value.answerOptions.filter((option) => option.isCorrect).length
    : value.options?.filter((option) => option === value.correctAnswer).length || 0;
  if (value.type === 'single_choice' && correctCount > 1) {
    context.addIssue({ code: 'custom', path: ['answerOptions'], message: 'Une seule bonne réponse est requise.' });
  }
});

const quizContentSchema = quizSchema.extend({
  storyId: z.number().int().positive(),
  questions: z.array(questionSchema).min(1).max(100)
});

const quizReviewSchema = z.object({
  decision: z.enum(['approved', 'rejected', 'return_to_draft']),
  comments: z.string().trim().max(10000).optional().default('')
}).refine((value) => value.decision !== 'rejected' || value.comments.length > 0, {
  message: 'Un commentaire est obligatoire pour rejeter un quiz.',
  path: ['comments']
});
const reviewSchema = z.object({
  decision: z.enum(['approved', 'rejected', 'return_to_draft', 'changes_requested']),
  comments: z.string().trim().max(10000).optional().default('')
}).refine((value) => value.decision !== 'rejected' || value.comments.length > 0, {
  message: 'Un commentaire est obligatoire pour rejeter une histoire.',
  path: ['comments']
});

const bookSchema = z.object({
  collectionId: z.number().int().positive().nullable().optional(),
  storyId: z.number().int().positive().nullable().optional(),
  title: z.string().trim().min(1).max(255),
  slug,
  description: z.string().max(10000).nullable().optional(),
  cover: optionalImageUrl,
  coverAlt: optionalLocalizedValue(300).optional(),
  translations: translationsSchema(['title', 'description']),
  // `format` is now derived from the availability mode; it stays accepted so
  // older admin clients keep working.
  availabilityMode: z.enum(['both', 'digital_only', 'print_only']).optional(),
  format: z.enum(['print', 'ebook']).optional(),
  price: z.number().nonnegative(),
  digitalPrice: z.number().nonnegative().nullable().optional(),
  currency: z.string().trim().length(3).default('EUR'),
  stockQuantity: z.number().int().nonnegative().nullable().optional(),
  isReturnable: z.boolean().optional(),
  returnWindowDays: z.number().int().min(1).max(365).nullable().optional(),
  fileStorageKey: z.string().max(1024).nullable().optional(),
  previewFileKey: z.string().max(1024).nullable().optional(),
  weightGrams: z.number().int().nonnegative().nullable().optional(),
  isbn: z.string().trim().max(32).nullable().optional(),
  shippingCountries: z.array(z.string().trim().regex(/^[A-Za-z]{2}$/)).max(80).optional(),
  shippingFees: z.record(z.string().trim().regex(/^[A-Za-z]{2}$/), z.number().nonnegative()).optional(),
  shippingFreeOver: z.number().nonnegative().nullable().optional(),
  isPublished: z.boolean().optional()
});

/** Reader delivery address, saved once in the profile and reused by the cart. */
const shippingAddressSchema = z.object({
  name: z.string().trim().min(2).max(120),
  line1: z.string().trim().min(3).max(200),
  line2: z.string().trim().max(200).optional().default(''),
  city: z.string().trim().min(2).max(120),
  postalCode: z.string().trim().min(2).max(20),
  country: z.string().trim().regex(/^[A-Za-z]{2}$/).transform((value) => value.toUpperCase()),
  phone: z.string().trim().min(6).max(30).regex(/^[0-9+().\s-]+$/)
});

const mediaSchema = z.object({
  storyId: z.number().int().positive().nullable().optional(),
  partId: z.number().int().positive().nullable().optional(),
  bookId: z.number().int().positive().nullable().optional(),
  mediaType: z.enum(['image', 'audio', 'video', 'ebook', 'cover', 'thumbnail']),
  fileName: z.string().trim().min(1).max(255),
  storageKey: z.string().trim().min(1).max(1024).nullable().optional(),
  externalUrl: optionalMediaUrl,
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'video/mp4', 'video/webm']).nullable().optional(),
  depictionPolicyConfirmed: z.literal(true),
  // Métadonnées éditoriales connues uniquement : les clés internes d’un dépôt
  // (uploadPending, uploadKey) sont posées par le serveur, jamais par le client.
  metadata: z.object({
    altText: optionalLocalizedValue(1000).optional()
  }).strict().optional()
}).refine((value) => value.storageKey || value.externalUrl, {
  message: 'Un fichier doit être associé à une clé de stockage ou à une URL externe.'
});

const mediaUploadSchema = z.object({
  storyId: z.number().int().positive().nullable().optional(),
  partId: z.number().int().positive().nullable().optional(),
  bookId: z.number().int().positive().nullable().optional(),
  mediaType: z.enum(['image', 'video', 'ebook', 'cover', 'thumbnail']),
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'video/mp4', 'video/webm']),
  depictionPolicyConfirmed: z.literal(true),
  altText: optionalLocalizedValue(1000).optional(),
  // Language of an ebook PDF: one private file per language version.
  language: z.enum(['ar', 'en', 'fr']).optional()

}).refine((value) =>
  value.mediaType === 'ebook'
    ? value.mimeType === 'application/pdf'
    : value.mediaType === 'video'
      ? value.mimeType.startsWith('video/')
      : value.mimeType.startsWith('image/'), {
  message: 'Le type de fichier ne correspond pas au type de média.'
});

const styleGuideSchema = z.object({
  title: z.string().trim().min(1).max(255),
  notes: z.string().trim().min(1).max(20000),
  referenceImages: z.preprocess(
    (value) => (Array.isArray(value) ? value.filter((entry) => typeof entry !== 'string' || entry.trim()) : value),
    z.array(imageUrl).max(100).optional()
  ),
  isActive: z.boolean().optional()
});

const quizAnswersSchema = z.object({
  attemptId: z.number().int().positive(),
  answers: z.record(z.string(), z.union([z.string(), z.array(z.string())]))
});

const readingProgressSchema = z.object({
  completedParts: z.array(z.number().int().positive()).max(500).default([]),
  lastPartId: z.number().int().positive().nullable().optional()
});

const bookCheckoutSchema = z.object({
  language: z.enum(['ar', 'en', 'fr']).default('ar'),
  // "paypal" approves on PayPal and is captured server-side, like donations.
  method: z.enum(['card', 'paypal']).default('card'),
  promoCode: z.string().trim().min(2).max(64).optional(),
  digitalConsent: z.boolean().default(false),
  items: z.array(z.object({
    bookId: z.number().int().positive(),
    quantity: z.number().int().min(1).max(20),
    // Purchase format chosen by the reader (printed copy or e-book).
    format: z.enum(['print', 'ebook']).optional(),
    // Ebook PDF version chosen by the reader (only that file is downloadable).
    language: z.enum(['ar', 'en', 'fr']).optional()
  }).strict()).min(1).max(10).superRefine((items, context) => {
    // A book can be bought in several PDF languages (and once as a printed copy).
    const keys = items.map((item) => [
      item.bookId,
      item.format || 'auto',
      item.format === 'ebook' ? (item.language || 'default') : 'print'
    ].join(':'));
    if (new Set(keys).size !== keys.length) {
      context.addIssue({ code: 'custom', message: 'Chaque version (livre, format, langue) ne peut apparaître qu’une seule fois.' });
    }
  }),
  shippingAddress: z.object({
    name: z.string().trim().min(1).max(255),
    line1: z.string().trim().min(1).max(255),
    line2: z.string().trim().max(255).optional().default(''),
    city: z.string().trim().min(1).max(120),
    postalCode: z.string().trim().min(1).max(32),
    country: z.string().trim().length(2).regex(/^[A-Za-z]{2}$/).transform((value) => value.toUpperCase()),
    phone: z.string().trim().min(5).max(40)
  }).optional()
}).strict();

const subscriptionCheckoutSchema = z.object({
  planId: z.number().int().positive(),
  promoCode: z.string().trim().min(2).max(64).optional(),
  language: z.enum(['ar', 'en', 'fr']).default('ar')
}).strict();

const planSchema = z.object({
  name: z.string().trim().min(1).max(120),
  slug: optionalSlugValue,
  price: z.number().positive().max(99999999.99),
  currency: z.string().trim().length(3).regex(/^[A-Za-z]{3}$/).transform((value) => value.toUpperCase()).default('EUR'),
  interval: z.enum(['month', 'year']),
  features: z.array(z.string().trim().min(1).max(500)).max(30).default([]),
  translations: planTranslationsSchema,
  isFamily: z.boolean().default(false),
  isActive: z.boolean().default(true)
});
const planUpdateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  slug,
  price: z.number().positive().max(99999999.99),
  currency: z.string().trim().length(3).regex(/^[A-Za-z]{3}$/).transform((value) => value.toUpperCase()),
  interval: z.enum(['month', 'year']),
  features: z.array(z.string().trim().min(1).max(500)).max(30),
  translations: planTranslationsSchema.optional(),
  isFamily: z.boolean(),
  isActive: z.boolean()
}).partial().refine((value) => Object.keys(value).length > 0, {
  message: 'Au moins un champ doit être mis à jour.'
});

const adminSubscriptionUpdateSchema = z.object({
  status: z.enum(['incomplete', 'trialing', 'active', 'past_due', 'canceled', 'unpaid', 'paused', 'expired']).optional(),
  startedAt: z.string().datetime().nullable().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
  gracePeriodEndsAt: z.string().datetime().nullable().optional(),
  cancelAtPeriodEnd: z.boolean().optional()
}).refine((value) => Object.keys(value).length > 0, {
  message: 'Au moins un champ doit être mis à jour.'
});

const adminOrderUpdateSchema = z.object({
  fulfillmentStatus: z.enum(['processing', 'shipped', 'delivered']).optional(),
  trackingNumber: z.string().trim().max(255).nullable().optional()
}).strict().refine((value) => Object.keys(value).length > 0, {
  message: 'Au moins un champ doit être mis à jour.'
});

const communityEventFieldsSchema = z.object({
  slug: optionalSlugValue,
  translations: z.object({
    ar: z.object({ title: z.string().trim().min(1).max(255), rules: z.string().trim().min(1).max(10000) }),
    en: z.object({ title: z.string().trim().max(255).optional().default(''), rules: z.string().trim().max(10000).optional().default('') }).optional(),
    fr: z.object({ title: z.string().trim().max(255).optional().default(''), rules: z.string().trim().max(10000).optional().default('') }).optional()
  }),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
  winnerDisplayName: z.string().trim().max(120).nullable().optional(),
  winnerAnnouncement: z.object({
    ar: z.string().trim().min(1).max(5000),
    en: z.string().trim().max(5000).optional().default(''),
    fr: z.string().trim().max(5000).optional().default('')
  }).nullable().optional(),
  quizId: z.number().int().positive().nullable().optional(),
  status: z.enum(['draft', 'published', 'completed', 'cancelled']).optional()
});

const communityEventSchema = communityEventFieldsSchema.extend({
  status: z.enum(['draft', 'published', 'completed', 'cancelled']).default('draft')
}).refine((value) => new Date(value.endsAt) > new Date(value.startsAt), {
  path: ['endsAt'],
  message: 'La fin doit être postérieure au début.'
});
const communityEventUpdateSchema = communityEventFieldsSchema.partial().refine((value) => Object.keys(value).length > 0, {
  message: 'Au moins un champ doit être mis à jour.'
});

const promoCodeFieldsSchema = z.object({
  code: z.string().trim().min(2).max(64).regex(/^[A-Z0-9][A-Z0-9_-]*$/).transform((value) => value.toUpperCase()),
  kind: z.enum(['percentage', 'fixed', 'gift']),
  appliesTo: z.enum(['all', 'books', 'plans']).optional(),
  value: z.number().nonnegative().max(99999999.99),
  currency: z.string().trim().length(3).regex(/^[A-Za-z]{3}$/).transform((value) => value.toUpperCase()).optional(),
  startsAt: z.string().datetime().nullable().optional(),
  endsAt: z.string().datetime().nullable().optional(),
  maxUses: z.number().int().positive().nullable().optional(),
  perUserLimit: z.number().int().positive().max(100).optional(),
  applicableBookIds: z.array(z.number().int().positive()).max(100).optional(),
  applicablePlanIds: z.array(z.number().int().positive()).max(100).optional(),
  giftPlanId: z.number().int().positive().nullable().optional(),
  giftDurationDays: z.number().int().positive().max(3650).nullable().optional(),
  isActive: z.boolean().optional()
});

function validatePromoCode(value, context) {
  if (value.startsAt && value.endsAt && new Date(value.endsAt) <= new Date(value.startsAt)) {
    context.addIssue({ code: 'custom', path: ['endsAt'], message: 'La date de fin doit être postérieure à la date de début.' });
  }
  if (value.kind === 'percentage' && (value.value <= 0 || value.value > 100)) {
    context.addIssue({ code: 'custom', path: ['value'], message: 'Le pourcentage doit être supérieur à 0 et inférieur ou égal à 100.' });
  }
  if (value.kind === 'fixed' && value.value <= 0) {
    context.addIssue({ code: 'custom', path: ['value'], message: 'La remise fixe doit être supérieure à zéro.' });
  }
  if (value.kind === 'gift' && (!value.giftPlanId || !value.giftDurationDays)) {
    context.addIssue({ code: 'custom', path: ['giftPlanId'], message: 'Une offre et une durée sont requises pour un code cadeau.' });
  }
}

const promoCodeSchema = promoCodeFieldsSchema.superRefine(validatePromoCode);
const promoCodeUpdateSchema = promoCodeFieldsSchema.partial().refine((value) => Object.keys(value).length > 0, {
  message: 'Au moins un champ doit être mis à jour.'
});
const giftCodeRedemptionSchema = z.object({
  code: z.string().trim().min(2).max(64).transform((value) => value.toUpperCase())
});

const donationCampaignSchema = z.object({
  slug: optionalSlugValue,
  translations: z.object({
    ar: z.object({ title: z.string().trim().min(1).max(255), description: z.string().trim().min(1).max(10000) }),
    en: z.object({ title: z.string().trim().max(255).optional().default(''), description: z.string().trim().max(10000).optional().default('') }).optional(),
    fr: z.object({ title: z.string().trim().max(255).optional().default(''), description: z.string().trim().max(10000).optional().default('') }).optional()
  }),
  summary: optionalLocalizedValue(2000).optional(),
  goalAmount: z.number().positive().max(99999999.99),
  currency: z.string().trim().length(3).regex(/^[A-Za-z]{3}$/).transform((value) => value.toUpperCase()).default('EUR'),
  coverImage: optionalImageUrl,
  bannerImage: optionalImageUrl,
  campaignType: z.enum(['amount_goal', 'items_goal', 'both']).optional(),
  targetUnits: z.number().int().positive().max(10000000).nullable().optional(),
  unitName: optionalLocalizedValue(60).optional(),
  costPerUnit: z.number().positive().max(99999999.99).nullable().optional(),
  extraCosts: z.number().nonnegative().max(99999999.99).optional(),
  allowRecurring: z.boolean().optional(),
  allowAnonymous: z.boolean().optional(),
  allowCustomAmount: z.boolean().optional(),
  minAmount: z.number().positive().max(99999999.99).optional(),
  maxAmount: z.number().positive().max(99999999.99).nullable().optional(),
  overfundingPolicy: z.enum(['close', 'continue', 'transfer']).optional(),
  taxReceiptsEnabled: z.boolean().optional(),
  linkedStoryId: z.number().int().positive().nullable().optional(),
  linkedBookId: z.number().int().positive().nullable().optional(),
  linkedCollectionId: z.number().int().positive().nullable().optional(),
  startsAt: z.string().datetime().nullable().optional(),
  endsAt: z.string().datetime().nullable().optional(),
  status: z.enum(['draft', 'scheduled', 'active', 'completed', 'archived']).default('draft')
});

const donationCheckoutSchema = z.object({
  amount: z.number().positive().max(999999.99).refine((value) => Number.isInteger(Math.round(value * 100)) && Math.abs(value * 100 - Math.round(value * 100)) < 1e-8, {
    message: 'Le montant doit comporter au maximum deux décimales.'
  }).optional(),
  tierId: z.number().int().positive().optional(),
  language: z.enum(['ar', 'en', 'fr']).default('ar'),
  // "paypal" sends the donor to PayPal; "card" keeps the Stripe Checkout.
  method: z.enum(['card', 'paypal']).default('card'),
  recurring: z.boolean().default(false),
  isAnonymous: z.boolean().default(false),
  displayName: z.string().trim().max(120).optional(),
  message: z.string().trim().max(2000).optional()
}).strict().superRefine((value, context) => {
  if (!value.amount && !value.tierId) {
    context.addIssue({ code: 'custom', path: ['amount'], message: 'Choisissez un palier ou un montant.' });
  }
});

const donationTierSchema = z.object({
  amount: z.number().positive().max(99999999.99),
  units: z.number().int().nonnegative().nullable().optional(),
  label: optionalLocalizedValue(120).optional(),
  sortOrder: z.number().int().min(0).max(1000).optional(),
  isActive: z.boolean().optional()
}).strict();

const campaignItemSchema = z.object({
  bookId: z.number().int().positive().nullable().optional(),
  label: optionalLocalizedValue(255).optional(),
  quantityTarget: z.number().int().nonnegative().max(10000000).optional(),
  unitCost: z.number().nonnegative().max(99999999.99).optional(),
  quantityDistributed: z.number().int().nonnegative().max(10000000).optional()
}).strict();

const distributionPlaceSchema = z.object({
  name: z.string().trim().min(1).max(255),
  type: z.enum(['school', 'mosque', 'association', 'orphanage', 'library', 'family', 'other']).optional(),
  city: z.string().trim().max(120).optional(),
  country: z.string().trim().max(120).optional(),
  plannedQuantity: z.number().int().nonnegative().max(10000000).optional(),
  status: z.enum(['planned', 'shipped', 'distributed']).optional(),
  distributionDate: z.string().datetime().nullable().optional(),
  notes: z.string().trim().max(5000).optional(),
  reportText: z.string().trim().max(10000).optional(),
  images: z.array(imageUrl).max(20).optional(),
  consentConfirmed: z.boolean().optional(),
  isPublic: z.boolean().optional()
}).strict();

const campaignUpdateSchema = z.object({
  translations: z.object({
    ar: z.object({ title: z.string().trim().min(1).max(255), body: z.string().trim().min(1).max(10000) }),
    en: z.object({ title: z.string().trim().max(255).optional().default(''), body: z.string().trim().max(10000).optional().default('') }).optional(),
    fr: z.object({ title: z.string().trim().max(255).optional().default(''), body: z.string().trim().max(10000).optional().default('') }).optional()
  }),
  images: z.array(imageUrl).max(20).optional(),
  publishedAt: z.string().datetime().nullable().optional()
}).strict();

const manualDonationSchema = z.object({
  campaignId: z.number().int().positive().nullable().optional(),
  amount: z.number().positive().max(99999999.99),
  currency: z.string().trim().length(3).regex(/^[A-Za-z]{3}$/).transform((value) => value.toUpperCase()).optional(),
  source: z.enum(['manual_cash', 'manual_bank']),
  isAnonymous: z.boolean().optional(),
  displayName: z.string().trim().max(120).optional(),
  message: z.string().trim().max(2000).optional(),
  userId: z.number().int().positive().nullable().optional()
}).strict();

const emailTemplateSchema = z.object({
  code: z.string().trim().min(2).max(100).regex(/^[a-z0-9_-]+$/),
  translations: z.object({
    ar: z.object({ subject: z.string().trim().min(1).max(255), body: z.string().trim().min(1).max(20000) }),
    en: z.object({ subject: z.string().trim().max(255).optional().default(''), body: z.string().trim().max(20000).optional().default('') }).optional(),
    fr: z.object({ subject: z.string().trim().max(255).optional().default(''), body: z.string().trim().max(20000).optional().default('') }).optional()
  }),
  isActive: z.boolean().default(true)
});

const policyPageSchema = z.object({
  translations: z.object({
    ar: z.object({ title: z.string().trim().min(1).max(255), body: z.string().trim().min(1).max(30000) }),
    en: z.object({ title: z.string().trim().max(255).optional().default(''), body: z.string().trim().max(30000).optional().default('') }).optional(),
    fr: z.object({ title: z.string().trim().max(255).optional().default(''), body: z.string().trim().max(30000).optional().default('') }).optional()
  })
});

// Reader-facing writes: every field is bounded and unknown fields are rejected,
// so nothing the browser sends can reach a column the route did not intend.
const reviewSubmissionSchema = z.object({
  rating: z.coerce.number().int().min(1).max(5),
  title: z.string().trim().max(255).optional().default(''),
  body: z.string().trim().min(1).max(4000)
}).strict();

const storyRequestSchema = z.object({
  title: z.string().trim().min(3).max(200),
  description: z.string().trim().min(10).max(4000),
  source: z.string().trim().max(500).optional().default(''),
  contactEmail: z.union([z.literal(''), z.string().trim().email().max(255)]).optional().default('')
}).strict();

// An event entry never carries its own score: it is derived from the linked quiz.
const eventEntrySchema = z.object({}).strict();

const teamCreateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  displayName: z.string().trim().min(1).max(80).optional()
}).strict();

const teamJoinSchema = z.object({
  inviteCode: z.string().trim().min(1).max(64),
  displayName: z.string().trim().min(1).max(80).optional()
}).strict();

const reminderSchema = z.object({
  code: z.literal('continue_reading'),
  scheduledAt: z.string().trim().datetime(),
  metadata: z.record(z.string(), z.union([z.string().max(500), z.number(), z.boolean()])).optional().default({})
}).strict();

const refundApprovalSchema = z.object({
  decision: z.enum(['approve', 'reject']).default('approve'),
  note: z.string().trim().max(1000).optional().default('')
}).strict();

const reviewModerationSchema = z.object({
  status: z.enum(['approved', 'rejected', 'hidden', 'reported']),
  moderationNote: z.string().trim().max(2000).optional()
}).strict();

const contentRequestUpdateSchema = z.object({
  status: z.enum(['new', 'accepted', 'rejected', 'converted']).optional(),
  adminNotes: z.string().trim().max(5000).nullable().optional()
}).strict().refine((value) => Object.keys(value).length > 0, {
  message: 'Au moins un champ doit être mis à jour.'
});

module.exports = {
  collectionSchema,
  reviewSubmissionSchema,
  storyRequestSchema,
  eventEntrySchema,
  teamCreateSchema,
  teamJoinSchema,
  reminderSchema,
  refundApprovalSchema,
  reviewModerationSchema,
  contentRequestUpdateSchema,
  storySchema,
  partSchema,
  videoSchema,
  videoUpdateSchema,
  quizSchema,
  quizContentSchema,
  questionSchema,
  quizReviewSchema,
  reviewSchema,
  bookSchema,
  mediaSchema,
  mediaUploadSchema,
  styleGuideSchema,
  quizAnswersSchema,
  readingProgressSchema,
  bookCheckoutSchema,
  subscriptionCheckoutSchema,
  planSchema,
  planUpdateSchema,
  adminSubscriptionUpdateSchema,
  adminOrderUpdateSchema,
  communityEventSchema,
  communityEventUpdateSchema,
  promoCodeSchema,
  promoCodeUpdateSchema,
  giftCodeRedemptionSchema,
  donationCampaignSchema,
  donationCheckoutSchema,
  donationTierSchema,
  campaignItemSchema,
  distributionPlaceSchema,
  campaignUpdateSchema,
  manualDonationSchema,
  emailTemplateSchema,
  policyPageSchema,
  shippingAddressSchema
};
