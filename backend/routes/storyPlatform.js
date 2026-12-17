const crypto = require('node:crypto');
const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { rateLimit } = require('express-rate-limit');
const { Op } = require('sequelize');
const { sequelize } = require('../models');
const {
  Collection,
  Story,
  StoryPart,
  StoryPartBlock,
  StoryVideo,
  Quiz,
  Question,
  QuizOption,
  QuizAttempt,
  ReadingProgress,
  Book,
  SlugRedirect,
  MediaAsset,
  StyleGuide,
  Subscription,
  Plan,
  Entitlement,
  StoreOrderItem,
  ReviewerNote,
  User,
  BadgeType,
  BadgeAward,
  Certificate,
  StoryReview,
  StoryRequest,
  CommunityEvent,
  EventEntry,
  Team,
  TeamMember,
  DonationCampaign,
  Donation,
  EmailTemplate,
  ScheduledReminder,
  EmailDelivery,
  PolicyPage
  , DownloadToken, DownloadLog
} = require('../models');
const { authenticate, optionalAuthenticate, allowRoles } = require('../middleware/authorization');
const { validateBody } = require('../middleware/validation');
const schemas = require('../middleware/storyValidation');
const { canAccessPart, canAccessBook, subscriptionIsActive, loadAccessContext } = require('../utils/contentAccess');
const { setPublicCache, setReaderAwareCache } = require('../utils/cacheHeaders');
const {
  isComingSoon,
  publishedParts,
  comingSoonPart,
  completedIdSet,
  previousPart,
  partAccess,
  partStates,
  firstReadablePartNumber,
  storyFinished,
  newPartAvailable,
  nextPartAfter
} = require('../utils/storySequence');
const {
  getMaxDocumentBytes,
  getStorageDriver,
  ensureLocalStorageDirectories,
  getLocalUploadDirectory,
  storeLocalUploadFile,
  localStoragePath,
  mediaUploadMatches,
  isLocalStorageKey,
  createDownloadUrl,
  createMediaUrl,
  createMediaUploadKey,
  createMediaKey,
  createMediaUploadForm,
  getDocumentMetadata,
  promoteUploadedMedia,
  deleteDocumentObject
} = require('../utils/documentStorage');
const { normalizePdfBuffer } = require('../utils/pdfDocument');
const { storageQuotaState, assertStorageQuota, quotaExceededError } = require('../utils/storageQuota');
const { SAMPLE_EBOOK_STORAGE_KEY, SAMPLE_EBOOK_PATH } = require('../utils/sampleEbook');
const { createDownloadToken, consumeDownloadToken, peekDownloadToken } = require('../utils/downloadTokens');
const {
  findActiveEntitlement,
  findDownloadableEntitlement,
  downloadQuota,
  consumeDownload,
  releaseDownload
} = require('../utils/bookDownloads');
const { availableBookLanguages, isBookLanguage, resolveBookFile } = require('../utils/bookFiles');
const {
  availabilitySummary,
  availabilityModeOf,
  baseFormatFor,
  hasDigitalFormat,
  isPubliclyVisible
} = require('../utils/bookAvailability');
const { shippingCountriesWithoutFee } = require('../utils/bookShipping');
const { logSecurityEvent } = require('../utils/securityEvents');
const { processStoryImage, PUBLIC_DIRECTORY } = require('../utils/publicImages');
const { contentDispositionFor } = require('../utils/fileResponse');
const {
  FILE_PATTERN,
  textFromBlocks,
  sanitizeBlocks,
  localizeBlocks,
  fallbackBlocks,
  blockImageUrls
} = require('../utils/partBlocks');
const { deleteBookWithMedia, deleteCollectionWithMedia, deleteStoryWithMedia } = require('../utils/mediaCleanup');
const { recordAudit } = require('../utils/audit');
const { requestedLanguage, localizeFields } = require('../utils/contentLocalization');
const { slugFromLocalized } = require('../utils/slug');
const { deliverEmail, composeTemplateMessage } = require('../utils/email');
const {
  buildOrderShippedPreview,
  buildOrderShippedTestSend,
  resolveTemplateLanguage
} = require('../utils/orderShippedPreview');
const { processDueReminders } = require('../utils/reminders');
const { enqueueTemplateEmails } = require('../utils/emailQueue');
const { createNotification, FAMILIES } = require('../utils/notifications');
const { getClientAppUrl } = require('../utils/stripe');
const {
  localizedQuizValue,
  localizedTextValue,
  localizedOptionValue,
  publicQuestion
} = require('../utils/quizPresentation');

const router = express.Router();
const contentEditors = [authenticate, allowRoles('ADMIN', 'SUPER_ADMIN', 'EDITOR')];
const reviewers = [authenticate, allowRoles('ADMIN', 'REVIEWER')];
const publishers = [authenticate, allowRoles('ADMIN', 'SUPER_ADMIN')];
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const quizAttemptRateLimit = rateLimit({
  windowMs: 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false
});
function uploadError(message, status, code) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}

function uploadLocalMedia(req, res, next) {
  const fileUpload = multer({
    storage: multer.diskStorage({
      destination(_request, _file, callback) {
        ensureLocalStorageDirectories()
          .then(() => callback(null, getLocalUploadDirectory()))
          .catch(callback);
      },
      filename(_request, _file, callback) {
        callback(null, crypto.randomUUID());
      }
    }),
    limits: { fileSize: getMaxDocumentBytes(), files: 1 }
  }).single('file');
  fileUpload(req, res, next);
}

const blockImageRateLimit = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-8',
  legacyHeaders: false
});

/** Old parts keep their `content`; new ones derive it from their text blocks. */
function resolvePartContent(payload, fallback = '') {
  const typed = String(payload?.content || '').trim();
  if (typed) return typed;
  const derived = textFromBlocks(payload?.blocks, 'ar').trim();
  return derived || fallback;
}

function syncPartTranslations(translations, blocks) {
  if (!Array.isArray(blocks) || !blocks.length) return translations;
  const next = { ...(translations || {}) };
  for (const language of ['en', 'fr']) {
    const translated = textFromBlocks(blocks, language).trim();
    if (!translated) continue;
    next[language] = { ...(next[language] || {}), content: translated };
  }
  return next;
}

async function deleteUnusedBlockFiles(urls, storyId) {
  if (!urls.length) return;
  const siblings = await StoryPartBlock.findAll({
    include: [{ model: StoryPart, as: 'part', where: { storyId }, attributes: ['id'] }]
  });
  const stillUsed = new Set(siblings.flatMap((block) => blockImageUrls(block)));
  for (const url of urls) {
    if (stillUsed.has(url)) continue;
    const name = String(url).split('?')[0].split('/').pop();
    if (!name || !FILE_PATTERN.test(name)) continue;
    await fs.promises.unlink(path.join(PUBLIC_DIRECTORY, name)).catch(() => {});
  }
}

/**
 * Replaces a part's blocks in order. The legacy columns stay in sync so search,
 * previews and older clients keep working; removed images are deleted from disk.
 */
async function syncPartBlocks(part, blocks) {
  const cleaned = sanitizeBlocks(blocks);
  if (cleaned === null) return null;
  const existing = await StoryPartBlock.findAll({ where: { partId: part.id } });
  const previousUrls = [...new Set(existing.flatMap((block) => blockImageUrls(block)))];
  const partStoryId = part.storyId;
  await sequelize.transaction(async (transaction) => {
    await StoryPartBlock.destroy({ where: { partId: part.id }, transaction });
    if (cleaned.length) {
      await StoryPartBlock.bulkCreate(
        cleaned.map((block) => ({ ...block, partId: part.id })),
        { transaction }
      );
    }
  });
  const kept = new Set(cleaned.flatMap((block) => blockImageUrls(block)));
  await deleteUnusedBlockFiles(previousUrls.filter((url) => !kept.has(url)), partStoryId);
  return StoryPartBlock.findAll({ where: { partId: part.id }, order: [['position', 'ASC']] });
}

async function partWithBlocks(partId) {
  return StoryPart.findByPk(partId, {
    include: [{ model: StoryPartBlock, as: 'blocks', order: [['position', 'ASC']] }]
  });
}

function partNumberConflict(part) {
  const error = uploadError(
    `Part ${part.partNumber} already exists for this story.`,
    409,
    'PART_NUMBER_CONFLICT'
  );
  error.partNumber = part.partNumber;
  error.fields = { partNumber: error.message };
  error.existingPart = { id: part.id, partNumber: part.partNumber };
  return error;
}

function isPartNumberUniqueError(error) {
  return error.name === 'SequelizeUniqueConstraintError' &&
    (error.errors || []).some((item) => item.path === 'partNumber' || item.path === 'storyId');
}

function parseId(value, label) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    const error = new Error(`${label} invalide.`);
    error.status = 400;
    throw error;
  }
  return parsed;
}

function notFound(message) {
  const error = new Error(message);
  error.status = 404;
  return error;
}

function isPrivileged(user) {
  return ['ADMIN', 'SUPER_ADMIN', 'EDITOR', 'REVIEWER'].includes(user?.role);
}

function isAdministrator(user) {
  return ['ADMIN', 'SUPER_ADMIN'].includes(user?.role);
}

const STORY_COMMERCIAL_FIELDS = ['isFree', 'publishAt', 'isStoryOfTheWeek'];
const STORY_COMMERCIAL_DEFAULTS = { isFree: false, publishAt: null, isStoryOfTheWeek: false };

function sameStoredStoryValue(field, current, next) {
  if (next === undefined) return true;
  if (field === 'publishAt') {
    const currentTime = current ? new Date(current).getTime() : null;
    const nextTime = next ? new Date(next).getTime() : null;
    return currentTime === nextTime;
  }
  return Boolean(current) === Boolean(next);
}

function changedStoryCommercialFields(story, body) {
  return STORY_COMMERCIAL_FIELDS.filter((field) =>
    body?.[field] !== undefined && !sameStoredStoryValue(field, story?.[field], body[field])
  );
}

function rejectEditorStoryCommercialFields(req, res, story) {
  if (isAdministrator(req.user)) return null;
  const restricted = changedStoryCommercialFields(story, req.body);
  if (!restricted.length) return null;
  res.status(403).json({
    message: 'La gratuité, la date de publication et la mise en avant des histoires sont réservées aux administrateurs.',
    code: 'ADMIN_ROLE_REQUIRED',
    fields: restricted
  });
  return res;
}

// À la création d'une vidéo, un éditeur ne choisit jamais le statut : la
// création reste un brouillon et la publication passe par la revue.
function rejectEditorVideoStatusOnCreate(req, res, next) {
  if (!isAdministrator(req.user) && req.body?.status !== undefined) {
    return res.status(403).json({
      message: 'La publication et le changement de statut des vidéos sont réservés aux administrateurs. Utilisez la soumission en révision.',
      code: 'STATUS_ACTION_REQUIRED'
    });
  }
  next();
}

function httpError(message, status, code) {
  const error = new Error(message);
  error.status = status;
  if (code) error.code = code;
  return error;
}

function generateVerificationCode() {
  return `${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}`.toUpperCase();
}

function escapePdfText(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function buildCertificatePdf({ name, title, date, code }) {
  const lines = [
    'Récits Islamiques',
    'Certificate of Completion',
    `Awarded to: ${name}`,
    `For: ${title}`,
    `Date: ${date}`,
    `Verification code: ${code}`
  ];
  const stream = lines.map((line, index) => {
    const y = 760 - (index * 36);
    return `BT /F1 18 Tf 72 ${y} Td (${escapePdfText(line)}) Tj ET`;
  }).join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (let i = 0; i < objects.length; i += 1) {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Buffer.from(pdf, 'latin1');
}

// Reused by the admin certificates tab to download a sample PDF.
router.buildCertificatePdf = buildCertificatePdf;

async function ensureBadgeAward(userId, badgeCode, sourceType, sourceId, metadata = {}) {
  let badgeType = await BadgeType.findOne({ where: { code: badgeCode, isActive: true } });
  if (!badgeType) {
    badgeType = await BadgeType.create({
      code: badgeCode,
      name: badgeCode.replace(/[-_]+/g, ' '),
      description: 'Awarded automatically by the platform.',
      translations: { ar: badgeCode, en: badgeCode, fr: badgeCode },
      icon: 'award',
      criteria: { type: sourceType },
      isActive: true
    });
  }
  const existing = await BadgeAward.findOne({ where: { userId, badgeTypeId: badgeType.id, sourceType, sourceId } });
  if (existing) return existing;
  return BadgeAward.create({ userId, badgeTypeId: badgeType.id, sourceType, sourceId, metadata });
}

async function maybeIssueCertificate({ userId, badgeTypeId, title, storyId = null, quizId = null }) {
  const user = await User.findByPk(userId, { attributes: ['id', 'firstName', 'lastName', 'email'] });
  if (!user) return null;
  const existing = await Certificate.findOne({ where: { userId, ...(storyId ? { storyId } : {}), ...(quizId ? { quizId } : {}) } });
  // Callers expect the { certificate, pdf } shape; a replay reuses the document.
  if (existing) return { certificate: existing, pdf: null };
  const code = generateVerificationCode();
  const certificate = await Certificate.create({
    userId,
    badgeTypeId,
    title,
    storyId,
    quizId,
    verificationCode: code,
    issuedAt: new Date()
  });
  const pdf = buildCertificatePdf({
    name: `${user.firstName} ${user.lastName}`.trim() || user.email,
    title,
    date: new Date().toISOString().slice(0, 10),
    code
  });
  certificate.pdfPath = `certificates/${certificate.id}.pdf`;
  await certificate.save();
  return { certificate, pdf };
}

function contentSlug(requestedSlug, title, translations) {
  const slug = requestedSlug || slugFromLocalized(title, translations);
  if (!slug || slug.length < 2 || !slugPattern.test(slug)) {
    throw httpError('Un titre anglais ou arabe pouvant être converti en URL est requis pour créer le slug.', 400, 'INVALID_SLUG');
  }
  return slug;
}

async function slugSuggestion(slug, models) {
  const base = slug.slice(0, 235);
  for (let suffix = 2; suffix < 100; suffix += 1) {
    const candidate = `${base}-${suffix}`;
    let taken = false;
    for (const Model of models) {
      if (await Model.findOne({ where: { slug: candidate } })) {
        taken = true;
        break;
      }
    }
    if (!taken) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}

async function uniqueSlugFor(Model, base) {
  if (!await Model.findOne({ where: { slug: base } })) return base;
  return slugSuggestion(base, [Model]);
}

async function assertUniqueSlug(Model, slug, id) {
  for (const Candidate of [Collection, Story, Book]) {
    const existing = await Candidate.findOne({ where: { slug } });
    if (existing && !(Candidate === Model && existing.id === id)) {
      const error = httpError('Ce slug est déjà utilisé. Choisissez un autre lien public.', 409, 'SLUG_CONFLICT');
      error.suggestion = await slugSuggestion(slug, [Collection, Story, Book]);
      throw error;
    }
  }
}

async function availableSlug(assertUnique, base) {
  try {
    await assertUnique(base);
    return base;
  } catch (error) {
    if (error.code === 'SLUG_CONFLICT' && error.suggestion) return error.suggestion;
    throw error;
  }
}

async function assertUniqueQuizSlug(slug, id) {
  for (const Candidate of [Collection, Story, Book, Quiz]) {
    const existing = await Candidate.findOne({ where: { slug } });
    if (existing && !(Candidate === Quiz && existing.id === id)) {
      const error = httpError('Ce slug est déjà utilisé. Choisissez un autre lien public.', 409, 'SLUG_CONFLICT');
      error.suggestion = await slugSuggestion(slug, [Collection, Story, Book, Quiz]);
      throw error;
    }
  }
}

function quizSubmissionErrors(quiz, questions) {
  const errors = [];
  const push = (field, code, message) => errors.push({ field, code, message });
  if (!quiz.translations?.ar?.title?.trim()) push('title', 'required', 'Arabic quiz title is required.');
  if (!quiz.slug || quiz.slug.length < 2 || !slugPattern.test(quiz.slug)) {
    push('slug', 'invalid', 'A valid public slug is required.');
  }
  if (!questions.length) push('questions', 'required', 'At least one question is required.');
  questions.forEach((question, index) => {
    const base = `questions[${index}]`;
    if (!question.translations?.ar?.text?.trim()) push(`${base}.translations.ar.text`, 'required', `Question ${index + 1}: Arabic text is required.`);
    const options = question.answerOptions || [];
    if (options.length < 2) push(`${base}.answerOptions`, 'too_small', `Question ${index + 1}: at least two options are required.`);
    options.forEach((option, optionIndex) => {
      if (!option.translations?.ar?.trim()) {
        push(`${base}.answerOptions[${optionIndex}].translations.ar`, 'required', `Question ${index + 1}, option ${optionIndex + 1}: Arabic text is required.`);
      }
    });
    const correct = options.filter((option) => option.isCorrect).length;
    if (!correct) push(`${base}.answerOptions`, 'invalid', `Question ${index + 1}: at least one correct answer is required.`);
    if (question.type === 'single_choice' && correct > 1) {
      push(`${base}.answerOptions`, 'invalid', `Question ${index + 1}: single choice accepts exactly one correct answer.`);
    }
    if (!question.explanation?.trim() && !question.explanationTranslations?.ar?.trim()) {
      push(`${base}.explanationTranslations.ar`, 'required', `Question ${index + 1}: an explanation is required before publishing.`);
    }
    if (!question.source?.trim() && !question.sourceTranslations?.ar?.trim()) {
      push(`${base}.sourceTranslations.ar`, 'required', `Question ${index + 1}: a source is required before publishing.`);
    }
  });
  return errors;
}

function quizSubmissionRequirements(quiz, questions) {
  return quizSubmissionErrors(quiz, questions).map((issue) => issue.message);
}

function questionRecordValues(question, quizId, sortOrder) {
  const translations = question.translations || { ar: { text: question.text } };
  const answerOptions = question.answerOptions || (question.options || []).map((text, index) => ({
    text,
    translations: { ar: text, en: '', fr: '' },
    isCorrect: text === question.correctAnswer,
    sortOrder: index
  }));
  const correctOption = answerOptions.find((option) => option.isCorrect);
  return {
    question: {
      quizId,
      type: question.type || 'single_choice',
      text: translations.ar?.text || question.text,
      translations,
      options: answerOptions.map((option) => option.translations?.ar || option.text),
      correctAnswer: correctOption?.translations?.ar || correctOption?.text || question.correctAnswer || '',
      points: question.points || 1,
      explanation: question.explanationTranslations?.ar || question.explanation || '',
      explanationTranslations: question.explanationTranslations || {},
      source: question.sourceTranslations?.ar || question.source || '',
      sourceTranslations: question.sourceTranslations || {},
      sortOrder: question.sortOrder ?? sortOrder
    },
    answerOptions
  };
}

async function saveQuizQuestions(quizId, questions, transaction) {
  const existingQuestions = await Question.findAll({
    where: { quizId },
    include: [{ model: QuizOption, as: 'answerOptions' }],
    transaction
  });
  const questionsById = new Map(existingQuestions.map((question) => [question.id, question]));
  const retainedQuestionIds = new Set();
  for (const [index, item] of questions.entries()) {
    const { question: values, answerOptions } = questionRecordValues(item, quizId, index);
    let question = item.id ? questionsById.get(item.id) : null;
    if (item.id && !question) throw httpError('Une question ne correspond pas à ce quiz.', 400, 'INVALID_QUIZ_QUESTION');
    if (question) {
      await question.update(values, { transaction });
    } else {
      question = await Question.create(values, { transaction });
    }
    retainedQuestionIds.add(question.id);
    const existingOptions = question.answerOptions || [];
    const optionsById = new Map(existingOptions.map((option) => [option.id, option]));
    const retainedOptionIds = new Set(answerOptions.filter((option) => option.id).map((option) => option.id));
    await QuizOption.destroy({
      where: {
        questionId: question.id,
        ...(retainedOptionIds.size ? { id: { [Op.notIn]: [...retainedOptionIds] } } : {})
      },
      transaction
    });
    for (const [optionIndex, option] of answerOptions.entries()) {
      if (option.id) await optionsById.get(option.id).update({ sortOrder: -(optionIndex + 1) }, { transaction });
    }
    for (const [optionIndex, option] of answerOptions.entries()) {
      const optionValues = {
        questionId: question.id,
        text: option.translations?.ar || option.text,
        translations: option.translations || { ar: option.text },
        isCorrect: Boolean(option.isCorrect),
        sortOrder: option.sortOrder ?? optionIndex
      };
      let existingOption = option.id ? optionsById.get(option.id) : null;
      if (option.id && !existingOption) {
        throw httpError('Une option ne correspond pas à cette question.', 400, 'INVALID_QUIZ_OPTION');
      }
      if (existingOption) await existingOption.update(optionValues, { transaction });
      else await QuizOption.create(optionValues, { transaction });
    }
  }
  await Question.destroy({
    where: {
      quizId,
      ...(retainedQuestionIds.size ? { id: { [Op.notIn]: [...retainedQuestionIds] } } : {})
    },
    transaction
  });
}

function quizQuestionInclude() {
  return {
    model: Question,
    as: 'questions',
    include: [{ model: QuizOption, as: 'answerOptions', order: [['sortOrder', 'ASC']] }],
    order: [['sortOrder', 'ASC']]
  };
}

async function publicationRequirements(story) {
  const missing = [];
  if (!story.title?.trim()) missing.push('Arabic title');
  if (!story.summary?.trim()) missing.push('Arabic summary');
  if (!story.collectionId || !await Collection.findByPk(story.collectionId)) missing.push('collection');
  if (!story.slug || story.slug.length < 2 || !slugPattern.test(story.slug)) missing.push('valid unique slug');
  if (story.slug) {
    const conflictingContent = await Promise.all([Collection, Story, Book].map((Model) =>
      Model.findOne({ where: { slug: story.slug } })
    ));
    if (conflictingContent.some((item, index) => item && !(index === 1 && item.id === story.id))) {
      missing.push('unique slug');
    }
  }
  if (!Array.isArray(story.sourceReferences) || story.sourceReferences.length === 0) missing.push('sources/references');
  if (!story.reviewChecklist?.sourcesProvided) missing.push('source review checklist: sources provided');
  if (!story.reviewChecklist?.reviewedBy?.trim()) missing.push('source review checklist: reviewer');
  if (!story.reviewChecklist?.reviewedAt) missing.push('source review checklist: review date');
  if (!story.reviewChecklist?.representationConfirmed) missing.push('representation review checklist');
  const parts = await StoryPart.findAll({ where: { storyId: story.id }, order: [['partNumber', 'ASC']] });
  if (!parts.some((part) => part.status !== 'coming_soon' && part.title?.trim() && part.content?.trim())) {
    missing.push('at least one published episode with Arabic text');
  }
  return missing;
}

async function publishStory(req, story) {
  if (!story || !['draft', 'rejected', 'in_review'].includes(story.status)) {
    throw httpError('La story doit être en brouillon, rejetée ou en révision avant sa publication.', 409);
  }
  const missing = await publicationRequirements(story);
  if (missing.length) {
    const error = httpError(`Publication impossible. Éléments manquants : ${missing.join(', ')}.`, 409, 'PUBLISH_REQUIREMENTS');
    error.missing = missing;
    throw error;
  }
  const now = new Date();
  story.status = 'published';
  story.reviewedBy = req.user.id;
  story.reviewedAt = now;
  story.reviewerId = req.user.id;
  story.reviewerName = `${req.user.firstName} ${req.user.lastName}`.trim();
  story.approvedAt = now;
  story.publishedAt = story.publishedAt || now;
  story.rejectionReason = null;
  await story.save();
  try {
    const readers = await User.findAll({
      attributes: ['id', 'firstName', 'language', 'emailPreferences'],
      where: {
        role: 'READER',
        status: 'ACTIVE',
        emailVerifiedAt: { [Op.ne]: null }
      }
    });
    const publicUrl = getClientAppUrl();
    const queued = await enqueueTemplateEmails({
      recipients: readers,
      code: 'story_published',
      preferenceCategory: 'marketing',
      dedupeKeyPrefix: `story-published:${story.id}`,
      metadata: (reader) => {
        const language = requestedLanguage(reader.language);
        const storyTitle = story.translations?.[language]?.title || story.title;
        return {
          firstName: reader.firstName || '',
          storyTitle,
          actionUrl: `${publicUrl}/${language}/stories/${encodeURIComponent(story.slug)}`
        };
      }
    });
    if (queued) console.info(`Notifications de publication mises en file : ${queued} destinataires pour l’histoire ${story.id}.`);
  } catch (error) {
    console.error(`Impossible de mettre en file les notifications de publication pour l’histoire ${story.id} :`, error);
  }
}

async function sendPublishedStoryBackToReview(req, story) {
  if (story?.status !== 'published') return;
  story.status = 'in_review';
  story.approvedAt = null;
  await story.save();
  await recordAudit(req, 'STORY_UNPUBLISHED_FOR_EDIT', 'Story', story.id);
}

async function canAccessMedia(media, user) {
  let accessible = isPrivileged(user);
  const storyVideo = media.mediaType === 'video'
    ? await StoryVideo.findOne({ where: { mediaAssetId: media.id, status: 'published' } })
    : null;
  if (!accessible && media.bookId) {
    const book = await Book.findByPk(media.bookId);
    // Un média rattaché à un livre ne s'ouvre que si ce livre est réellement
    // publié et non archivé : un droit de téléchargement ne doit pas survivre
    // à la dépublication ou à l'archivage du livre.
    accessible = Boolean(isPubliclyVisible(book) && await canAccessBook({
      userId: user?.id,
      role: user?.role,
      book
    }));
  } else if (!accessible && (media.storyId || media.partId)) {
    const part = media.partId ? await StoryPart.findByPk(media.partId) : null;
    const storyId = media.storyId || part?.storyId;
    const story = storyId ? await Story.findByPk(storyId, {
      include: [{ model: Collection, as: 'collection' }]
    }) : null;
    const accessPart = part
      ? (part.storyId === story?.id ? part : null)
      : story && await StoryPart.findOne({ where: { storyId: story.id }, order: [['partNumber', 'ASC']] });
    accessible = Boolean(story && accessPart && story.status === 'published' && await canAccessPart({
      userId: user?.id,
      role: user?.role,
      story,
      part: storyVideo?.isFree ? { ...accessPart.toJSON(), isFree: true } : accessPart
    }));
  }
  return accessible;
}

async function findPublishedStory(slug) {
  const include = [
    { model: Collection, as: 'collection' },
    {
      model: StoryPart,
      as: 'parts',
      order: [['partNumber', 'ASC']],
      include: [{ model: StoryPartBlock, as: 'blocks', separate: true, order: [['position', 'ASC']] }]
    },
    { model: StoryVideo, as: 'videos', include: [{ model: MediaAsset, as: 'mediaAsset', required: false }] },
    { model: User, as: 'reviewer', attributes: ['firstName', 'lastName'], required: false }
  ];
  const story = await Story.findOne({ where: { slug, status: 'published' }, include });
  if (story) return story;
  const redirect = await SlugRedirect.findOne({ where: { entityType: 'story', oldSlug: slug } });
  if (!redirect) return null;
  return Story.findOne({ where: { slug: redirect.newSlug, status: 'published' }, include });
}

/**
 * Every reader endpoint answers a locked part the same way: a typed code plus
 * the part the reader must finish first, so the page can offer the right button
 * instead of a raw error.
 */
function sendPartAccessError(res, issue, part) {
  res.set('Cache-Control', 'private, no-store');
  return res.status(issue.status || 403).json({
    message: issue.message,
    code: issue.code,
    partNumber: part?.partNumber ?? null,
    requiredPartNumber: issue.requiredPartNumber ?? null
  });
}

function localizedPartTitle(part, language) {
  return localizeFields(part, language, ['title'])?.title || part.title;
}

function shuffle(items) {
  const shuffled = [...items];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = crypto.randomInt(index + 1);
    [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
  }
  return shuffled;
}

async function loadPublishedQuiz(quizId) {
  const quiz = await Quiz.findOne({
    where: { id: quizId, status: 'published' },
    include: [
      {
        model: Story,
        as: 'story',
        where: { status: 'published' },
        include: [{ model: Collection, as: 'collection' }, { model: StoryPart, as: 'parts' }]
      },
      { model: StoryPart, as: 'part' },
      {
        model: Question,
        as: 'questions',
        include: [{ model: QuizOption, as: 'answerOptions', order: [['sortOrder', 'ASC']] }],
        order: [['sortOrder', 'ASC']]
      }
    ]
  });
  if (!quiz) throw notFound('Quiz publié introuvable.');
  return quiz;
}

async function checkQuizAccess(quiz, user) {
  const storyParts = [...quiz.story.parts].sort((left, right) => left.partNumber - right.partNumber);
  const part = quiz.part || (quiz.partId ? null : storyParts[storyParts.length - 1]);
  if (!part) {
    const error = new Error('Partie du quiz introuvable.');
    error.status = 404;
    throw error;
  }
  if (quiz.accessMode === 'free') {
    if (part.releaseAt && new Date(part.releaseAt) > new Date()) {
      const error = new Error('Ce quiz n’est pas encore disponible.');
      error.status = 403;
      error.code = 'CONTENT_LOCKED';
      throw error;
    }
    return;
  }
  const story = quiz.accessMode === 'premium'
    ? { ...quiz.story.toJSON(), isFree: false, collection: { ...quiz.story.collection?.toJSON(), isFree: false } }
    : quiz.story;
  const accessPart = quiz.accessMode === 'premium' ? { ...part.toJSON(), isFree: false } : part;
  if (!part || !await canAccessPart({ userId: user?.id, role: user?.role, story, part: accessPart })) {
    const error = new Error('Un abonnement actif ou un droit d’accès est requis pour ce quiz.');
    error.status = 403;
    error.code = 'CONTENT_LOCKED';
    throw error;
  }
}
router.get('/collections', async (req, res, next) => {
  try {
    const language = requestedLanguage(req.query.lang);
    const collections = await Collection.findAll({
      where: { isActive: true },
      include: [{
        model: Story,
        as: 'stories',
        attributes: ['id', 'title', 'slug', 'summary', 'cover', 'sourceBadge', 'isFree', 'translations'],
        where: { status: 'published' },
        required: false
      }],
      order: [['sortOrder', 'ASC'], ['title', 'ASC']]
    });
    setPublicCache(res);
    res.json(collections.map((collection) => {
      const localizedCollection = localizeFields(collection, language, ['title', 'description'], ['title']);
      if (!localizedCollection) return null;
      localizedCollection.coverAltText = collection.coverAlt?.[language] || collection.coverAlt?.ar || null;
      localizedCollection.bannerAltText = collection.bannerAlt?.[language] || collection.bannerAlt?.ar || null;
      localizedCollection.stories = (localizedCollection.stories || [])
        .map((story) => localizeFields(story, language, ['title', 'summary']))
        .filter(Boolean);
      return localizedCollection;
    }).filter(Boolean));
  } catch (error) {
    next(error);
  }
});

router.get('/collections/:slug', async (req, res, next) => {
  try {
    const language = requestedLanguage(req.query.lang);
    const include = [{
        model: Story,
        as: 'stories',
        attributes: ['id', 'title', 'slug', 'summary', 'cover', 'sourceBadge', 'sourceReferences', 'isFree', 'translations'],
        where: { status: 'published' },
        required: false,
        include: [{
          model: StoryPart,
          as: 'parts',
          attributes: ['id', 'partNumber', 'title', 'estimatedReadingMinutes', 'isFree', 'translations'],
          order: [['partNumber', 'ASC']]
        }]
      }];
    let collection = await Collection.findOne({
      where: { slug: req.params.slug, isActive: true },
      include
    });
    if (!collection) {
      const redirect = await SlugRedirect.findOne({ where: { entityType: 'collection', oldSlug: req.params.slug } });
      if (redirect) collection = await Collection.findOne({
        where: { slug: redirect.newSlug, isActive: true },
        include
      });
    }
    if (!collection) return res.status(404).json({ message: 'Collection introuvable.' });
    const localizedCollection = localizeFields(collection, language, ['title', 'description'], ['title']);
    if (!localizedCollection) return res.status(404).json({ message: 'Collection introuvable dans cette langue.' });
    localizedCollection.coverAltText = collection.coverAlt?.[language] || collection.coverAlt?.ar || null;
    localizedCollection.bannerAltText = collection.bannerAlt?.[language] || collection.bannerAlt?.ar || null;
    localizedCollection.stories = (localizedCollection.stories || [])
      .map((story) => {
        const localizedStory = localizeFields(story, language, ['title', 'summary']);
        if (!localizedStory) return null;
        localizedStory.parts = (localizedStory.parts || [])
          .map((part) => localizeFields(part, language, ['title']))
          .filter(Boolean);
        return localizedStory;
      })
      .filter(Boolean);
    setPublicCache(res);
    res.json(localizedCollection);
  } catch (error) {
    next(error);
  }
});

router.get('/stories', async (req, res, next) => {
  try {
    const language = requestedLanguage(req.query.lang);
    const where = { status: 'published' };
    if (req.query.collectionId) where.collectionId = parseId(req.query.collectionId, 'Collection');
    const stories = await Story.findAll({
      where,
      attributes: ['id', 'collectionId', 'title', 'slug', 'summary', 'cover', 'coverImage', 'heroImage', 'socialImage', 'coverAlt', 'coverVariants', 'focalPoint', 'imageCredit', 'hook', 'translations', 'type', 'sourceBadge', 'sourceReferences', 'isFree', 'publishAt', 'tags', 'ageGroup', 'isStoryOfTheWeek', 'updatedAt'],
      include: [
        { model: Collection, as: 'collection', attributes: ['id', 'title', 'slug', 'isFree', 'translations'] },
        {
          model: StoryPart,
          as: 'parts',
          attributes: ['id', 'partNumber', 'title', 'estimatedReadingMinutes', 'isFree', 'translations'],
          order: [['partNumber', 'ASC']]
        },
        { model: User, as: 'reviewer', attributes: ['firstName', 'lastName'], required: false }
      ],
      order: [['isStoryOfTheWeek', 'DESC'], ['publishAt', 'DESC'], ['title', 'ASC']],
      limit: Math.min(Math.max(Number(req.query.limit) || 50, 1), 100)
    });
    setPublicCache(res);
    res.json(stories.map((story) => {
      const localizedStory = localizeFields(story, language, ['title', 'summary', 'hook'], ['title']);
      if (!localizedStory) return null;
      localizedStory.cover = story.coverImage || story.cover || null;
      localizedStory.coverAltText = story.coverAlt?.[language] || story.coverAlt?.ar || story.title;
      if (localizedStory.collection) {
        localizedStory.collection = localizeFields(localizedStory.collection, language, ['title']);
      }
      localizedStory.parts = (localizedStory.parts || [])
        .map((part) => localizeFields(part, language, ['title']))
        .filter(Boolean);
      return localizedStory;
    }).filter(Boolean));
  } catch (error) {
    next(error);
  }
});

router.get('/stories/:slug', optionalAuthenticate, async (req, res, next) => {
  try {
    const language = requestedLanguage(req.query.lang);
    const story = await findPublishedStory(req.params.slug);
    if (!story) return res.status(404).json({ message: 'Histoire introuvable.' });
    const localizedStory = localizeFields(story, language, ['title', 'summary', 'hook'], ['title']);
    if (!localizedStory) return res.status(404).json({ message: 'Histoire introuvable dans cette langue.' });
    const reviewerName = story.reviewerName ||
      (story.reviewer ? `${story.reviewer.firstName} ${story.reviewer.lastName}` : null);
    const progress = req.user
      ? await ReadingProgress.findOne({ where: { userId: req.user.id, storyId: story.id } })
      : null;
    const completed = completedIdSet(progress);
    const readableParts = publishedParts(story);
    // Droits et abonnements chargés une seule fois pour toutes les parties et
    // vidéos de la réponse (docs/rapidite-serveur.md, O1).
    const accessContext = req.user
      ? await loadAccessContext({
        userId: req.user.id,
        storyId: story.id,
        partIds: [...new Set([...story.parts, ...readableParts].map((candidate) => candidate.id))]
      })
      : null;
    const accessibleByPart = new Map();
    for (const candidate of readableParts) {
      accessibleByPart.set(candidate.id, await canAccessPart({
        userId: req.user?.id,
        role: req.user?.role,
        story,
        part: candidate,
        context: accessContext
      }));
    }
    const states = await partStates({
      story,
      user: req.user,
      completedIds: completed,
      accessibleFor: (candidate) => accessibleByPart.get(candidate.id)
    });
    const parts = states.map(({ part, status }) => {
      const localizedPart = localizeFields(part, language, ['title']);
      if (!localizedPart) return null;
      return {
        id: part.id,
        partNumber: part.partNumber,
        title: localizedPart.title,
        estimatedReadingMinutes: part.estimatedReadingMinutes,
        endingHook: part.endingHook,
        illustrationImage: part.illustrationImage || null,
        illustrationAlt: part.illustrationAlt?.[language] || part.illustrationAlt?.ar || null,
        isFree: part.isFree,
        // The reader never gets part content here, only where they stand.
        status,
        accessible: ['completed', 'current', 'available'].includes(status),
        expectedAt: part.expectedAt || null,
        teaser: part.teaser?.[language] || part.teaser?.ar || null
      };
    }).filter(Boolean);
    const upcoming = comingSoonPart(story);
    const videos = await Promise.all(story.videos.filter((video) => video.status === 'published').map(async (video) => {
      const part = video.partId
        ? story.parts.find((candidate) => candidate.id === video.partId)
        : story.parts[0];
      const accessible = part && video.depictionPolicyConfirmed && await canAccessPart({
        userId: req.user?.id,
        role: req.user?.role,
        story,
        part: video.isFree ? { ...part.toJSON(), isFree: true } : part,
        context: accessContext
      });
      return {
        id: video.id,
        title: localizeFields(video, language, ['title', 'description'])?.title || video.title,
        description: localizeFields(video, language, ['title', 'description'])?.description || '',
        subtitles: video.subtitles?.[language] || null,
        partId: video.partId,
        episodeNumber: video.episodeNumber,
        durationSeconds: video.durationSeconds,
        thumbnail: video.thumbnail,
        isFree: video.isFree,
        ...(accessible ? {
          ...(video.mediaAsset?.storageKey && isLocalStorageKey(video.mediaAsset.storageKey)
            ? { mediaAssetId: video.mediaAsset.id }
            : { videoUrl: video.mediaAsset?.storageKey
              ? await createMediaUrl({ key: video.mediaAsset.storageKey, mimeType: video.mediaAsset.mimeType })
              : video.videoUrl })
        } : {})
      };
    }));
    setReaderAwareCache(req, res);
    res.json({
      id: story.id,
      title: localizedStory.title,
      slug: story.slug,
      summary: localizedStory.summary,
      hook: localizedStory.hook || '',
      cover: story.coverImage || story.cover || null,
      heroImage: story.heroImage || null,
      socialImage: story.socialImage || story.coverImage || story.cover || null,
      coverAlt: story.coverAlt?.[language] || story.coverAlt?.ar || story.title,
      coverVariants: story.coverVariants || [],
      focalPoint: story.focalPoint || null,
      imageCredit: story.imageCredit || '',
      type: story.type,
      sourceBadge: story.sourceBadge,
      sourceReferences: story.sourceReferences,
      reviewerName,
      isFree: story.isFree || story.collection.isFree,
      collection: {
        id: story.collection.id,
        title: localizeFields(story.collection, language, ['title'])?.title || '',
        slug: story.collection.slug
      },
      parts,
      progress: {
        completedParts: [...completed],
        completedCount: parts.filter((part) => part.status === 'completed').length,
        totalParts: publishedParts(story).length,
        currentPartNumber: firstReadablePartNumber(states),
        finished: storyFinished(story, completed),
        newPartAvailable: newPartAvailable(story, completed)
      },
      upcomingPart: upcoming ? {
        id: upcoming.id,
        partNumber: upcoming.partNumber,
        title: localizeFields(upcoming, language, ['title'])?.title || upcoming.title,
        expectedAt: upcoming.expectedAt || null,
        teaser: upcoming.teaser?.[language] || upcoming.teaser?.ar || null
      } : null,
      videos
    });
  } catch (error) {
    next(error);
  }
});

router.get('/stories/:slug/parts/:partNumber', optionalAuthenticate, async (req, res, next) => {
  try {
    const language = requestedLanguage(req.query.lang);
    const partNumber = parseId(req.params.partNumber, 'Numéro de partie');
    const story = await findPublishedStory(req.params.slug);
    if (!story) return res.status(404).json({ message: 'Histoire introuvable.' });
    const part = story.parts.find((candidate) => candidate.partNumber === partNumber);
    if (!part) return res.status(404).json({ message: 'Partie introuvable.' });
    const progress = req.user
      ? await ReadingProgress.findOne({ where: { userId: req.user.id, storyId: story.id } })
      : null;
    const completed = completedIdSet(progress);
    const issue = await partAccess({ story, part, user: req.user, completedIds: completed });
    if (issue) return sendPartAccessError(res, issue, part);
    if (req.user) {
      // Opening a part remembers where the reader stopped; completion is explicit.
      if (progress) {
        progress.lastPartId = part.id;
        progress.lastReadAt = new Date();
        await progress.save();
      } else {
        await ReadingProgress.create({
          userId: req.user.id,
          storyId: story.id,
          lastPartId: part.id,
          completedParts: [],
          lastReadAt: new Date()
        });
      }
    }
    const storedBlocks = Array.isArray(part.blocks) ? part.blocks : [];
    const localizedBlocks = storedBlocks.length ? localizeBlocks(storedBlocks, language) : [];
    let localizedPart = localizeFields(part, language, ['title', 'content', 'endingHook']);
    if (!localizedPart && localizedBlocks.length) {
      // Blocks are the translation source; the legacy content column may stay empty.
      const shell = localizeFields(part, language, ['title', 'endingHook'], []) || {};
      localizedPart = { ...part.toJSON(), ...shell, content: textFromBlocks(storedBlocks, language) };
    }
    if (!localizedPart) return res.status(404).json({ message: 'Cette partie n’est pas encore disponible dans cette langue.' });
    if (localizedBlocks.length) {
      const fromBlocks = textFromBlocks(storedBlocks, language).trim();
      if (fromBlocks) localizedPart.content = fromBlocks;
    }
    localizedPart.illustrationAlt = part.illustrationAlt?.[language] || part.illustrationAlt?.ar || '';
    localizedPart.blocks = localizedBlocks.length
      ? localizedBlocks
      : fallbackBlocks({ id: part.id, content: localizedPart.content });
    setReaderAwareCache(req, res);
    res.json(localizedPart);
  } catch (error) {
    next(error);
  }
});

router.post('/stories/:slug/parts/:partNumber/complete', authenticate, async (req, res, next) => {
  try {
    const language = requestedLanguage(req.query.lang || req.user.language);
    const partNumber = parseId(req.params.partNumber, 'Numéro de partie');
    const story = await findPublishedStory(req.params.slug);
    if (!story) return res.status(404).json({ message: 'Histoire introuvable.' });
    const part = story.parts.find((candidate) => candidate.partNumber === partNumber);
    if (!part) return res.status(404).json({ message: 'Partie introuvable.' });
    const [progress] = await ReadingProgress.findOrCreate({
      where: { userId: req.user.id, storyId: story.id },
      defaults: { userId: req.user.id, storyId: story.id, completedParts: [], lastReadAt: new Date() }
    });
    const completedBefore = completedIdSet(progress);
    const issue = await partAccess({ story, part, user: req.user, completedIds: completedBefore });
    if (issue) return sendPartAccessError(res, issue, part);
    const alreadyCompleted = completedBefore.has(part.id);
    if (!alreadyCompleted) {
      progress.completedParts = [...new Set([...(Array.isArray(progress.completedParts) ? progress.completedParts : []), part.id])];
      progress.lastPartId = part.id;
      progress.lastReadAt = new Date();
      await progress.save();
    }
    // A retry never awards points again; it only replays the current summary.
    const { completion } = await awardPartProgress({
      user: req.user,
      story,
      completedPartIds: Array.isArray(progress.completedParts) ? progress.completedParts.map(Number) : [],
      pointsTriggered: !alreadyCompleted
    });
    const completed = completedIdSet(progress);
    const nextPart = nextPartAfter(story, part);
    const upcoming = comingSoonPart(story);
    res.set('Cache-Control', 'private, no-store');
    res.json({
      partNumber: part.partNumber,
      alreadyCompleted,
      progress: {
        completedParts: [...completed],
        lastPartId: progress.lastPartId,
        completedCount: publishedParts(story).filter((candidate) => completed.has(candidate.id)).length,
        totalParts: publishedParts(story).length
      },
      nextPart: nextPart ? {
        id: nextPart.id,
        partNumber: nextPart.partNumber,
        title: localizedPartTitle(nextPart, language),
        estimatedReadingMinutes: nextPart.estimatedReadingMinutes
      } : null,
      completion,
      storyFinished: storyFinished(story, completed),
      upcomingPart: upcoming ? {
        id: upcoming.id,
        partNumber: upcoming.partNumber,
        title: localizedPartTitle(upcoming, language),
        expectedAt: upcoming.expectedAt || null,
        teaser: upcoming.teaser?.[language] || upcoming.teaser?.ar || null
      } : null
    });
  } catch (error) {
    next(error);
  }
});

router.get('/stories/:slug/parts/:partNumber/quiz', optionalAuthenticate, async (req, res, next) => {
  try {
    const partNumber = parseId(req.params.partNumber, 'Numéro de partie');
    const story = await findPublishedStory(req.params.slug);
    if (!story) return res.status(404).json({ message: 'Histoire introuvable.' });
    const part = story.parts.find((candidate) => candidate.partNumber === partNumber);
    if (!part) return res.status(404).json({ message: 'Partie introuvable.' });
    const progress = req.user
      ? await ReadingProgress.findOne({ where: { userId: req.user.id, storyId: story.id } })
      : null;
    const completed = completedIdSet(progress);
    const issue = await partAccess({ story, part, user: req.user, completedIds: completed });
    if (issue) return sendPartAccessError(res, issue, part);
    const quizzes = await Quiz.findAll({
      where: {
        storyId: story.id,
        status: 'published',
        [Op.or]: [{ partId: part.id }, { partId: null }]
      },
      include: [{
        model: Question,
        as: 'questions',
        include: [{ model: QuizOption, as: 'answerOptions', order: [['sortOrder', 'ASC']] }],
        order: [['sortOrder', 'ASC']]
      }]
    });
    const readable = publishedParts(story);
    const lastPartNumber = readable.length ? readable[readable.length - 1].partNumber : 0;
    const quiz = quizzes.find((candidate) => candidate.partId === part.id) ||
      (part.partNumber === lastPartNumber ? quizzes.find((candidate) => candidate.partId == null) : null);
    if (!quiz) return res.status(404).json({ message: 'Quiz validé introuvable.' });
    // The quiz follows the reading rules of its part: never openable earlier.
    const quizWithContext = { ...quiz.toJSON(), story, ...(quiz.partId ? { part } : {}) };
    if (quiz.accessMode === 'premium' || !completed.has(part.id)) {
      await checkQuizAccess(quizWithContext, req.user);
    }
    const language = requestedLanguage(req.query.lang);
    res.json({
      id: quiz.id,
      slug: quiz.slug,
      title: localizedQuizValue(quiz.translations, language, 'title') || quiz.title,
      description: localizedQuizValue(quiz.translations, language, 'description') || quiz.description || '',
      difficulty: quiz.difficulty,
      passingScore: quiz.passingScore,
      timeLimitSeconds: quiz.timeLimitSeconds,
      maxAttempts: quiz.maxAttempts,
      questions: quiz.questions
        .sort((left, right) => left.sortOrder - right.sortOrder)
        .map((question) => publicQuestion(question, language, false))
    });
  } catch (error) {
    next(error);
  }
});

router.get('/books', async (req, res, next) => {
  try {
    const language = requestedLanguage(req.query.lang);
    const books = await Book.findAll({
      where: { status: { [Op.ne]: 'archived' }, [Op.or]: [{ status: 'published' }, { isPublished: true }] },
      attributes: ['id', 'collectionId', 'storyId', 'title', 'slug', 'description', 'translations', 'cover', 'coverAlt', 'format', 'availabilityMode', 'price', 'digitalPrice', 'currency', 'stockQuantity', 'isReturnable', 'returnWindowDays', 'shippingCountries', 'shippingFees', 'shippingFreeOver', 'bookFiles', 'fileStorageKey'],
      order: [['createdAt', 'DESC']],
      limit: Math.min(Math.max(Number(req.query.limit) || 50, 1), 100)
    });
    setPublicCache(res);
    res.json(books.map((book) => {
      const localized = localizeFields(book, language, ['title', 'description'], ['title']);
      if (!localized) return null;
      const { bookFiles, fileStorageKey, ...publicBook } = localized;
      return { ...publicBook, ...availabilitySummary(book) };
    }).filter(Boolean));
  } catch (error) {
    next(error);
  }
});

router.get('/books/:slug', async (req, res, next) => {
  try {
    const language = requestedLanguage(req.query.lang);
    const options = {
      attributes: ['id', 'collectionId', 'storyId', 'title', 'slug', 'description', 'translations', 'cover', 'coverAlt', 'format', 'availabilityMode', 'price', 'digitalPrice', 'currency', 'stockQuantity', 'isReturnable', 'returnWindowDays', 'shippingCountries', 'shippingFees', 'shippingFreeOver', 'bookFiles', 'fileStorageKey']
    };
    let book = await Book.findOne({
      where: { slug: req.params.slug, status: { [Op.ne]: 'archived' }, [Op.or]: [{ status: 'published' }, { isPublished: true }] },
      ...options
    });
    if (!book) {
      const redirect = await SlugRedirect.findOne({ where: { entityType: 'book', oldSlug: req.params.slug } });
      if (redirect) book = await Book.findOne({
        where: { slug: redirect.newSlug, status: { [Op.ne]: 'archived' }, [Op.or]: [{ status: 'published' }, { isPublished: true }] },
        ...options
      });
    }
    if (!book) return res.status(404).json({ message: 'Livre introuvable.' });
    // The store only needs the list of available PDFs, never their storage keys.
    const languages = hasDigitalFormat(book) ? availableBookLanguages(book) : [];
    const localizedBook = localizeFields(book, language, ['title', 'description'], ['title']);
    if (!localizedBook) return res.status(404).json({ message: 'Livre introuvable dans cette langue.' });
    const { bookFiles, fileStorageKey, ...publicBook } = localizedBook;
    setPublicCache(res);
    res.json({ ...publicBook, languages, ...availabilitySummary(book) });
  } catch (error) {
    next(error);
  }
});

router.get('/books/:slug/access', authenticate, async (req, res, next) => {
  try {
    const book = await Book.findOne({ where: { slug: req.params.slug, status: { [Op.ne]: 'archived' }, [Op.or]: [{ status: 'published' }, { isPublished: true }] } });
    if (!book || !hasDigitalFormat(book)) return res.status(404).json({ message: 'Livre numérique introuvable.' });
    const canDownload = await canAccessBook({ userId: req.user.id, role: req.user.role, book });
    const downloaded = !canDownload && await canAccessBook({
      userId: req.user.id,
      role: req.user.role,
      book,
      allowExhausted: true
    });
    const entitlement = await findDownloadableEntitlement(req.user.id, book.id);
    res.json({
      canDownload,
      downloaded,
      languages: availableBookLanguages(book),
      // Which PDF version the current right covers (null = any available one).
      language: entitlement?.contentLanguage || null
    });
  } catch (error) {
    next(error);
  }
});

function downloadLimitReached(res) {
  return res.status(409).json({
    message: 'Ce PDF a déjà été téléchargé. Vous pouvez le retrouver dans votre profil.',
    code: 'DOWNLOAD_LIMIT_REACHED',
    remaining: 0
  });
}

const MISSING_FILE_CODES = new Set(['ENOENT', 'ENOTDIR', 'ENAMETOOLONG']);

/**
 * Un PDF annoncé sur la fiche mais absent du disque ne doit jamais produire un
 * jeton ni un 404 de la couche système : on vérifie avant de consommer un
 * droit. Une clé distante est signée au moment de l'envoi, rien à vérifier ici.
 */
function localBookFileMissing(key) {
  if (key === SAMPLE_EBOOK_STORAGE_KEY) return !fs.existsSync(SAMPLE_EBOOK_PATH);
  if (isLocalStorageKey(key)) return !fs.existsSync(localStoragePath(key));
  return false;
}

/**
 * Envoie un PDF du stockage local.
 *
 * Un fichier disparu entre la vérification et l'envoi (course avec un
 * balayage, disque démonté) ne doit ni remonter en 500, ni renvoyer le
 * message système avec le chemin absolu de l'API : la réponse est un 404
 * neutre, et l'essai consommé est rendu par `releaseAttempt`.
 */
function sendLocalPdf(res, next, absolutePath, fileName, releaseAttempt) {
  res.download(absolutePath, fileName, async (error) => {
    if (!error) return;
    if (MISSING_FILE_CODES.has(error.code) && !res.headersSent) {
      // Aucun octet n'est parti : l'essai consommé est rendu avant la réponse,
      // sans exposer le chemin absolu ni le message de la couche système.
      try {
        if (releaseAttempt) await releaseAttempt();
      } catch {
        // L'écriture du quota ne doit pas transformer un 404 en 500.
      }
      if (!res.headersSent) return res.status(404).json({ message: 'Fichier introuvable.' });
      return res.end();
    }
    next(error);
  });
}

async function enforceDownloadQuota(req, res, book, { consume }) {
  const quota = consume
    ? await consumeDownload(req.user.id, book.id)
    : await downloadQuota(req.user.id, book.id);
  if (!quota.allowed) {
    downloadLimitReached(res);
    return null;
  }
  if (quota.remaining !== null && quota.remaining !== undefined) {
    res.setHeader('X-Download-Remaining', String(quota.remaining));
  }
  return quota;
}

router.get('/books/:slug/download', authenticate, async (req, res, next) => {
  try {
    const book = await Book.findOne({ where: { slug: req.params.slug, status: { [Op.ne]: 'archived' }, [Op.or]: [{ status: 'published' }, { isPublished: true }] } });
    if (!book || !hasDigitalFormat(book)) return res.status(404).json({ message: 'Livre numérique introuvable.' });
    if (!await canAccessBook({ userId: req.user.id, role: req.user.role, book, allowExhausted: true })) {
      return res.status(403).json({ message: 'Un droit de téléchargement actif est requis.', code: 'CONTENT_LOCKED' });
    }
    const entitlement = await findDownloadableEntitlement(req.user.id, book.id);
    const file = resolveBookFile(book, entitlement?.contentLanguage || null);
    if (!file) return res.status(404).json({ message: 'Le fichier du livre n’est pas encore disponible.' });
    if (file.key === SAMPLE_EBOOK_STORAGE_KEY) {
      if (!await enforceDownloadQuota(req, res, book, { consume: false })) return;
      await fs.promises.access(SAMPLE_EBOOK_PATH, fs.constants.R_OK);
      return res.json({
        url: `/books/${encodeURIComponent(book.slug)}/sample-download`,
        requiresAuth: true,
        expiresInSeconds: 300
      });
    }
    if (isLocalStorageKey(file.key)) {
      if (!await enforceDownloadQuota(req, res, book, { consume: false })) return;
      return res.json({
        url: `/books/${encodeURIComponent(book.slug)}/local-download`,
        requiresAuth: true,
        expiresInSeconds: 300
      });
    }
    if (!await enforceDownloadQuota(req, res, book, { consume: true })) return;
    res.json({
      url: await createDownloadUrl({
        key: file.key,
        fileName: `${book.slug}-${file.language}.pdf`,
        mimeType: 'application/pdf'
      }),
      language: file.language,
      expiresInSeconds: 300
    });
  } catch (error) {
    next(error);
  }
});

router.post('/books/:slug/download-token', authenticate, async (req, res, next) => {
  try {
    const book = await Book.findOne({ where: { slug: req.params.slug, status: { [Op.ne]: 'archived' }, [Op.or]: [{ status: 'published' }, { isPublished: true }] } });
    if (!book || !hasDigitalFormat(book)) return res.status(404).json({ message: 'Livre numérique introuvable.' });
    const entitlement = await findDownloadableEntitlement(req.user.id, book.id);
    const file = entitlement ? resolveBookFile(book, entitlement.contentLanguage || null) : null;
    if (entitlement && !file) {
      return res.status(404).json({ message: 'Le fichier du livre n’est pas encore disponible.' });
    }
    // Un PDF absent du disque est refusé avant l'émission du jeton : aucun droit
    // n'est débité et le lecteur reçoit un 404 neutre, sans chemin serveur.
    if (file && localBookFileMissing(file.key)) {
      return res.status(404).json({ message: 'Fichier ebook introuvable.' });
    }
    if (!entitlement) {
      await logSecurityEvent(req, {
        type: 'download_without_entitlement',
        severity: 'high',
        reason: 'Reader requested a download token without an active entitlement.',
        metadata: { bookId: book.id }
      });
      return res.status(403).json({ message: 'Un droit de téléchargement actif est requis.', code: 'CONTENT_LOCKED' });
    }
    const quota = await downloadQuota(req.user.id, book.id);
    if (!quota.allowed) return downloadLimitReached(res);
    const token = await createDownloadToken({
      userId: req.user.id,
      entitlementId: entitlement.id,
      bookId: book.id
    });
    res.set('Cache-Control', 'private, no-store');
    res.status(201).json({
      url: `/api/v1/downloads/${token.token}`,
      expiresAt: token.expiresAt,
      expiresInSeconds: token.expiresInSeconds,
      downloadsRemaining: quota.remaining
    });
  } catch (error) {
    next(error);
  }
});

async function refuseDownloadToken(req, res) {
  await logSecurityEvent(req, {
    type: 'download_token_invalid',
    severity: 'high',
    reason: 'Download token was expired, already used, or belonged to another account.'
  });
  return res.status(403).json({ message: 'Ce lien de téléchargement est invalide ou expiré.', code: 'DOWNLOAD_TOKEN_INVALID' });
}

router.get('/downloads/:token', async (req, res, next) => {
  try {
    // Lecture sans consommation : un PDF disparu doit être refusé avant que le
    // droit ne soit débité et que le jeton à usage unique ne soit brûlé.
    const pending = await peekDownloadToken(req.params.token);
    if (!pending) {
      await refuseDownloadToken(req, res);
      return;
    }
    const book = await Book.findByPk(pending.bookId);
    // Une fiche archivée ou retirée du catalogue n'est plus servie, même avec
    // un lien émis avant l'archivage : refus avant toute consommation, sans
    // révéler l'état éditorial. Ce refus passe avant celui du quota épuisé,
    // pour ne pas annoncer un lien qui ne remarchera pas.
    const file = isPubliclyVisible(book)
      ? resolveBookFile(book, pending.entitlement?.contentLanguage || null)
      : null;
    if (!file) return res.status(404).json({ message: 'Fichier introuvable.' });
    if (pending.exhausted) {
      return res.status(409).json({ message: 'Ce PDF a déjà été téléchargé. Vous pouvez le retrouver dans votre profil.', code: 'DOWNLOAD_LIMIT_REACHED' });
    }
    if (localBookFileMissing(file.key)) {
      return res.status(404).json({ message: 'Fichier ebook introuvable.' });
    }
    // La consommation revalide le jeton sous verrou : une course avec un autre
    // appel retombe sur le refus normal, sans double débit.
    const consumed = await consumeDownloadToken(req.params.token);
    if (!consumed) {
      await refuseDownloadToken(req, res);
      return;
    }
    if (consumed.unavailable) {
      return res.status(404).json({ message: 'Fichier introuvable.' });
    }
    if (consumed.exhausted) {
      return res.status(409).json({ message: 'Ce PDF a déjà été téléchargé. Vous pouvez le retrouver dans votre profil.', code: 'DOWNLOAD_LIMIT_REACHED' });
    }
    const downloadLog = await DownloadLog.create({
      userId: consumed.userId,
      bookId: book.id,
      entitlementId: consumed.entitlement.id,
      ip: String(req.ip || '').slice(0, 64),
      userAgent: String(req.get('user-agent') || '').slice(0, 512)
    });
    // Un fichier disparu entre la vérification et l'envoi ne laisse ni journal
    // de téléchargement, ni essai débité, ni chemin serveur dans la réponse.
    const releaseAttempt = () => Promise.allSettled([
      DownloadLog.destroy({ where: { id: downloadLog.id } }),
      releaseDownload(consumed.entitlement.id)
    ]);
    if (file.key === SAMPLE_EBOOK_STORAGE_KEY) {
      return sendLocalPdf(res, next, SAMPLE_EBOOK_PATH, `${book.slug}-${file.language}.pdf`, releaseAttempt);
    }
    if (isLocalStorageKey(file.key)) {
      return sendLocalPdf(res, next, localStoragePath(file.key), `${book.slug}-${file.language}.pdf`, releaseAttempt);
    }
    res.set('Cache-Control', 'private, no-store');
    return res.json({
      url: await createDownloadUrl({
        key: file.key,
        fileName: `${book.slug}-${file.language}.pdf`,
        mimeType: 'application/pdf'
      }),
      language: file.language,
      expiresInSeconds: 300
    });
  } catch (error) {
    next(error);
  }
});

router.get('/books/:slug/local-download', authenticate, async (req, res, next) => {
  try {
    const book = await Book.findOne({ where: { slug: req.params.slug, status: { [Op.ne]: 'archived' }, [Op.or]: [{ status: 'published' }, { isPublished: true }] } });
    if (!book || !hasDigitalFormat(book)) return res.status(404).json({ message: 'Fichier ebook introuvable.' });
    if (!await canAccessBook({ userId: req.user.id, role: req.user.role, book, allowExhausted: true })) {
      return res.status(403).json({ message: 'Un droit de téléchargement actif est requis.', code: 'CONTENT_LOCKED' });
    }
    const entitlement = await findDownloadableEntitlement(req.user.id, book.id);
    const file = resolveBookFile(book, entitlement?.contentLanguage || null);
    if (!file || !isLocalStorageKey(file.key)) {
      return res.status(404).json({ message: 'Fichier ebook introuvable.' });
    }
    // Une fiche peut annoncer un PDF absent du disque : refus avant toute
    // consommation, sans exposer le chemin ni transformer l'erreur en 500.
    if (!fs.existsSync(localStoragePath(file.key))) {
      return res.status(404).json({ message: 'Fichier ebook introuvable.' });
    }
    const localQuota = await enforceDownloadQuota(req, res, book, { consume: true });
    if (!localQuota) return;
    // The quota may have fallen back on another right: serve the language it covers.
    const servedFile = localQuota.contentLanguage
      ? resolveBookFile(book, localQuota.contentLanguage) || file
      : file;
    if (!isLocalStorageKey(servedFile.key)) return res.status(404).json({ message: 'Fichier ebook introuvable.' });
    // A transfer that never completed gives the attempt back (second chance).
    res.on('close', () => {
      if (!res.writableFinished) releaseDownload(localQuota.entitlementId).catch(() => {});
    });
    sendLocalPdf(
      res,
      next,
      localStoragePath(servedFile.key),
      `${book.slug}-${servedFile.language}.pdf`,
      () => releaseDownload(localQuota.entitlementId)
    );
  } catch (error) {
    next(error);
  }
});

router.get('/books/:slug/sample-download', authenticate, async (req, res, next) => {
  try {
    const book = await Book.findOne({ where: { slug: req.params.slug, status: { [Op.ne]: 'archived' }, [Op.or]: [{ status: 'published' }, { isPublished: true }] } });
    if (!book || !hasDigitalFormat(book) || book.fileStorageKey !== SAMPLE_EBOOK_STORAGE_KEY) {
      return res.status(404).json({ message: 'Fichier de démonstration introuvable.' });
    }
    if (!await canAccessBook({ userId: req.user.id, role: req.user.role, book, allowExhausted: true })) {
      return res.status(403).json({ message: 'Un droit de téléchargement actif est requis.', code: 'CONTENT_LOCKED' });
    }
    const sampleQuota = await enforceDownloadQuota(req, res, book, { consume: true });
    if (!sampleQuota) return;
    res.on('close', () => {
      if (!res.writableFinished) releaseDownload(sampleQuota.entitlementId).catch(() => {});
    });
    sendLocalPdf(
      res,
      next,
      SAMPLE_EBOOK_PATH,
      `${book.slug}.pdf`,
      () => releaseDownload(sampleQuota.entitlementId)
    );
  } catch (error) {
    next(error);
  }
});

router.get('/media-assets/:id/url', optionalAuthenticate, async (req, res, next) => {
  try {
    const media = await MediaAsset.findByPk(parseId(req.params.id, 'Média'));
    if (!media) return res.status(404).json({ message: 'Média introuvable.' });
    if (!media.depictionPolicyConfirmed) {
      return res.status(403).json({ message: 'La politique de représentation doit être confirmée pour ce média.' });
    }
    if (media.metadata?.uploadPending) {
      return res.status(409).json({ message: 'Le téléversement du média n’est pas encore finalisé.' });
    }
    const accessible = await canAccessMedia(media, req.user);
    if (!accessible) return res.status(403).json({ message: 'Accès au média non autorisé.', code: 'CONTENT_LOCKED' });
    if (media.externalUrl) return res.json({ url: media.externalUrl });
    if (!media.storageKey) return res.status(404).json({ message: 'Le fichier du média est indisponible.' });
    if (isLocalStorageKey(media.storageKey)) {
      return res.json({ url: `/media-assets/${media.id}/file`, requiresAuth: true });
    }
    res.json({
      url: await createMediaUrl({ key: media.storageKey, mimeType: media.mimeType }),
      expiresInSeconds: 300
    });
  } catch (error) {
    next(error);
  }
});

router.get('/media-assets/:id/file', optionalAuthenticate, async (req, res, next) => {
  try {
    const media = await MediaAsset.findByPk(parseId(req.params.id, 'Média'));
    if (!media || !isLocalStorageKey(media.storageKey) || media.metadata?.uploadPending) {
      return res.status(404).json({ message: 'Fichier média introuvable.' });
    }
    if (!media.depictionPolicyConfirmed) {
      return res.status(403).json({ message: 'La politique de représentation doit être confirmée pour ce média.' });
    }
    if (!await canAccessMedia(media, req.user)) {
      return res.status(403).json({ message: 'Accès au média non autorisé.', code: 'CONTENT_LOCKED' });
    }
    res.type(media.mimeType || 'application/octet-stream');
    // Images et vidéos s'affichent dans le navigateur, tout le reste (PDF
    // compris) part en pièce jointe : ouvrir un PDF piégé sur l'origine de
    // l'API exposerait l'application elle-même.
    res.setHeader('Content-Disposition', contentDispositionFor(media.mimeType));
    res.sendFile(localStoragePath(media.storageKey), (error) => {
      if (error) next(error);
    });
  } catch (error) {
    next(error);
  }
});

router.post('/quizzes/:id/start', authenticate, quizAttemptRateLimit, async (req, res, next) => {
  try {
    const quiz = await loadPublishedQuiz(parseId(req.params.id, 'Quiz'));
    await checkQuizAccess(quiz, req.user);
    if (!quiz.questions.length) {
      return res.status(409).json({ message: 'Le quiz publié ne contient pas encore de questions.' });
    }
    const startedAt = new Date();
    const attempt = await sequelize.transaction(async (transaction) => {
      const lockedQuiz = await Quiz.findByPk(quiz.id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!lockedQuiz) throw notFound('Quiz publié introuvable.');
      const attemptCount = await QuizAttempt.count({
        where: { quizId: quiz.id, userId: req.user.id },
        transaction
      });
      if (lockedQuiz.maxAttempts && attemptCount >= lockedQuiz.maxAttempts) {
        throw httpError('Vous avez atteint le nombre maximal de tentatives.', 409, 'QUIZ_ATTEMPTS_EXHAUSTED');
      }
      return QuizAttempt.create({
        userId: req.user.id,
        quizId: quiz.id,
        score: null,
        answers: {},
        startedAt
      }, { transaction });
    });
    res.status(201).json({
      attemptId: attempt.id,
      startedAt,
      timeLimitSeconds: quiz.timeLimitSeconds,
      questions: (quiz.shuffleQuestions ? shuffle(quiz.questions) : quiz.questions)
        .map((question) => publicQuestion(question, requestedLanguage(req.query.lang), quiz.shuffleAnswers, shuffle))
    });
  } catch (error) {
    next(error);
  }
});

router.post('/quizzes/:id/attempts', authenticate, quizAttemptRateLimit, validateBody(schemas.quizAnswersSchema), async (req, res, next) => {
  try {
    const quiz = await loadPublishedQuiz(parseId(req.params.id, 'Quiz'));
    await checkQuizAccess(quiz, req.user);
    const attemptId = parseId(req.body.attemptId, 'Tentative');
    const attempt = await QuizAttempt.findOne({
      where: { id: attemptId, quizId: quiz.id, userId: req.user.id }
    });
    if (!attempt || attempt.completedAt) {
      return res.status(409).json({ message: 'Cette tentative est introuvable ou déjà terminée.' });
    }
    if (quiz.timeLimitSeconds && Date.now() > new Date(attempt.startedAt).getTime() + quiz.timeLimitSeconds * 1000) {
      return res.status(409).json({ message: 'Le temps imparti pour ce quiz est écoulé.', code: 'QUIZ_TIME_EXPIRED' });
    }
    const answers = req.body.answers;
    const questions = quiz.questions;
    const validIds = new Set(questions.map((question) => String(question.id)));
    if (Object.keys(answers).some((questionId) => !validIds.has(questionId))) {
      return res.status(400).json({ message: 'La réponse contient une question qui n’appartient pas à ce quiz.' });
    }
    let earnedPoints = 0;
    let totalPoints = 0;
    const language = requestedLanguage(req.query.lang);
    const feedback = questions.map((question) => {
      const selectedValue = answers[question.id] ?? answers[String(question.id)] ?? '';
      const selectedIds = (Array.isArray(selectedValue) ? selectedValue : [selectedValue]).map(String).sort();
      const options = question.answerOptions || [];
      const optionIds = new Set(options.map((option) => String(option.id)));
      if (selectedIds.some((id) => !optionIds.has(id)) || new Set(selectedIds).size !== selectedIds.length) {
        throw httpError('الإجابة تحتوي على خيار غير صالح لهذا السؤال.', 400, 'INVALID_QUIZ_ANSWER');
      }
      const correctIds = options.filter((option) => option.isCorrect).map((option) => String(option.id)).sort();
      const correct = correctIds.length
        ? selectedIds.length === correctIds.length && selectedIds.every((id, index) => id === correctIds[index])
        : selectedIds.length === 1 && selectedIds[0] === question.correctAnswer;
      const points = question.points || 1;
      totalPoints += points;
      if (correct) earnedPoints += points;
      const selectedOptions = options.filter((option) => selectedIds.includes(String(option.id)));
      const correctOptions = options.filter((option) => option.isCorrect);
      return {
        questionId: question.id,
        selectedAnswer: selectedOptions.map((option) => localizedOptionValue(option, language)),
        correct,
        ...(quiz.showCorrectAnswersAfterSubmit ? {
          correctAnswer: correctOptions.map((option) => localizedOptionValue(option, language))
        } : {}),
        explanation: localizedTextValue(question.explanationTranslations, language) || question.explanation || '',
        source: localizedTextValue(question.sourceTranslations, language) || question.source || ''
      };
    });
    const score = totalPoints ? Math.round((earnedPoints / totalPoints) * 100) : 0;
    const passed = score >= quiz.passingScore;
    const finishedAt = new Date();
    attempt.score = score;
    attempt.answers = answers;
    attempt.passed = passed;
    attempt.finishedAt = finishedAt;
    attempt.completedAt = finishedAt;
    await attempt.save();
    await require('../utils/badges/engine')
      .evaluateUserBadges(req.user.id, { trigger: 'quiz_completed' })
      .catch(() => {});
    const totalAttempts = await QuizAttempt.count({
      where: { quizId: quiz.id, userId: req.user.id }
    });
    if (passed) {
      const awarded = await ensureBadgeAward(req.user.id, 'quiz-passed', 'quiz', quiz.id, { quizId: quiz.id, score });
      const certificate = await maybeIssueCertificate({
        userId: req.user.id,
        badgeTypeId: awarded.badgeTypeId,
        title: `Certificate: ${quiz.title || quiz.slug}`,
        quizId: quiz.id
      });
      if (certificate) {
        await ensureBadgeAward(req.user.id, 'quiz-certificate', 'quiz', quiz.id, { certificateId: certificate.certificate.id, score });
      }
    }
    try {
      await enqueueTemplateEmails({
        recipients: [req.user],
        code: 'quiz_result',
        preferenceCategory: 'transactional',
        dedupeKeyPrefix: `quiz-result:${attempt.id}`,
        metadata: {
          quizTitle: localizedQuizValue(quiz.translations, language, 'title') || quiz.title || quiz.slug,
          score,
          passed,
          result: passed
            ? ({ ar: 'اجتزت الاختبار بنجاح.', en: 'You passed the quiz.', fr: 'Vous avez réussi le quiz.' })[language]
            : ({ ar: 'يمكنك مواصلة التعلم والمحاولة مجددًا.', en: 'Keep learning and try again.', fr: 'Continuez à apprendre et réessayez.' })[language],
          actionUrl: `${getClientAppUrl()}/${language}/account`
        }
      });
    } catch (error) {
      console.error(`Impossible de mettre en file le résultat du quiz ${attempt.id} :`, error);
    }
    const quizTitles = {
      fr: `Résultat du quiz : ${score} %`,
      en: `Quiz result: ${score}%`,
      ar: `نتيجة الاختبار: ${score}%`
    };
    await createNotification({
      userId: req.user.id,
      type: 'quiz_result',
      title: quizTitles[language],
      body: localizedQuizValue(quiz.translations, language, 'title') || quiz.title || quiz.slug,
      link: `/${language}/account?tab=overview`,
      groupKey: `quiz:${quiz.id}`,
      user: req.user
    });
    res.json({
      attemptId: attempt.id,
      score,
      correctCount: feedback.filter((item) => item.correct).length,
      totalQuestions: questions.length,
      passed,
      canRetry: !quiz.maxAttempts || totalAttempts < quiz.maxAttempts,
      feedback
    });
  } catch (error) {
    next(error);
  }
});

router.get('/quiz-attempts', authenticate, async (req, res, next) => {
  try {
    const attempts = await QuizAttempt.findAll({
      where: { userId: req.user.id, completedAt: { [Op.ne]: null } },
      include: [{
        model: Quiz,
        as: 'quiz',
        attributes: ['id', 'slug', 'title', 'translations', 'storyId', 'partId'],
        include: [{ model: Story, as: 'story', attributes: ['id', 'slug', 'title', 'translations'] }]
      }],
      order: [['finishedAt', 'DESC'], ['completedAt', 'DESC']],
      limit: 100
    });
    const language = requestedLanguage(req.query.lang);
    res.json(attempts.map((attempt) => ({
      id: attempt.id,
      quizId: attempt.quizId,
      score: attempt.score,
      passed: attempt.passed,
      finishedAt: attempt.finishedAt || attempt.completedAt,
      quiz: attempt.quiz ? {
        id: attempt.quiz.id,
        slug: attempt.quiz.slug,
        title: localizedQuizValue(attempt.quiz.translations, language, 'title') || attempt.quiz.title,
        story: attempt.quiz.story ? {
          slug: attempt.quiz.story.slug,
          title: localizeFields(attempt.quiz.story, language, ['title'])?.title || attempt.quiz.story.title
        } : null
      } : null
    })));
  } catch (error) {
    next(error);
  }
});

router.get('/badges', authenticate, async (req, res, next) => {
  try {
    const awards = await BadgeAward.findAll({
      where: { userId: req.user.id },
      include: [{ model: BadgeType, as: 'badgeType', attributes: ['id', 'code', 'name', 'translations', 'icon'] }],
      order: [['awardedAt', 'DESC']]
    });
    res.json(awards.map((award) => ({
      id: award.id,
      code: award.badgeType?.code,
      name: award.badgeType?.translations?.ar || award.badgeType?.name,
      icon: award.badgeType?.icon || 'award',
      awardedAt: award.awardedAt,
      metadata: award.metadata || {}
    })));
  } catch (error) {
    next(error);
  }
});

router.get('/certificates', authenticate, async (req, res, next) => {
  try {
    const certificates = await Certificate.findAll({
      where: { userId: req.user.id },
      include: [{ model: BadgeType, as: 'badgeType', attributes: ['id', 'code', 'name', 'translations'] }],
      order: [['issuedAt', 'DESC']]
    });
    res.json(certificates.map((certificate) => ({
      id: certificate.id,
      title: certificate.title,
      verificationCode: certificate.verificationCode,
      issuedAt: certificate.issuedAt,
      badge: certificate.badgeType ? { code: certificate.badgeType.code, name: certificate.badgeType.name } : null,
      downloadUrl: `/api/v1/certificates/${certificate.id}/pdf`
    })));
  } catch (error) {
    next(error);
  }
});

router.get('/certificates/:id/pdf', authenticate, async (req, res, next) => {
  try {
    const certificate = await Certificate.findOne({ where: { id: parseId(req.params.id, 'Certificat'), userId: req.user.id } });
    if (!certificate) return res.status(404).json({ message: 'Certificat introuvable.' });
    const user = await User.findByPk(req.user.id, { attributes: ['firstName', 'lastName', 'email'] });
    const pdf = buildCertificatePdf({
      name: `${user?.firstName || ''} ${user?.lastName || ''}`.trim() || user?.email || 'Reader',
      title: certificate.title,
      date: new Date(certificate.issuedAt).toISOString().slice(0, 10),
      code: certificate.verificationCode
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="certificate-${certificate.id}.pdf"`);
    res.send(pdf);
  } catch (error) {
    next(error);
  }
});

function publicReviewAuthor(user) {
  if (!user) return null;
  const initials = [user.firstName, user.lastName]
    .map((part) => String(part || '').trim())
    .filter(Boolean)
    .map((part) => part[0].toUpperCase());
  // Les avis publics ne doivent exposer ni l'identifiant du lecteur ni son nom
  // complet : on ne garde que des initiales, sous la forme attendue par l'interface.
  return { name: initials.length ? `${initials.join('.')}.` : 'Lecteur' };
}

router.get('/stories/:id/reviews', async (req, res, next) => {
  try {
    const storyId = parseId(req.params.id, 'Histoire');
    const reviews = await StoryReview.findAll({
      where: { storyId, status: 'approved' },
      include: [{ model: User, as: 'user', attributes: ['firstName', 'lastName'] }],
      order: [['createdAt', 'DESC']],
      limit: 100
    });
    res.json(reviews.map((review) => ({
      id: review.id,
      rating: review.rating,
      title: review.title,
      body: review.body,
      user: publicReviewAuthor(review.user),
      createdAt: review.createdAt
    })));
  } catch (error) {
    next(error);
  }
});

/**
 * Crée un avis une seule fois par lecteur et par contenu.
 *
 * La transaction verrouille la ligne existante ; les index uniques
 * `(storyId, userId)` et `(bookId, userId)` restent le garde-fou de dernier
 * recours quand aucune ligne n'existe encore (deux inserts simultanés).
 */
async function createReviewOnce({ where, values, message }) {
  try {
    return await sequelize.transaction(async (transaction) => {
      const existing = await StoryReview.findOne({
        where,
        transaction,
        lock: transaction.LOCK.UPDATE
      });
      if (existing) {
        const conflict = new Error(message);
        conflict.status = 409;
        conflict.code = 'REVIEW_ALREADY_SUBMITTED';
        throw conflict;
      }
      return StoryReview.create(values, { transaction });
    });
  } catch (error) {
    if (error?.name === 'SequelizeUniqueConstraintError') {
      const conflict = new Error(message);
      conflict.status = 409;
      conflict.code = 'REVIEW_ALREADY_SUBMITTED';
      throw conflict;
    }
    throw error;
  }
}

router.post(
  '/stories/:id/reviews',
  authenticate,
  allowRoles('READER'),
  validateBody(schemas.reviewSubmissionSchema),
  async (req, res, next) => {
    try {
      const storyId = parseId(req.params.id, 'Histoire');
      // L'histoire est vérifiée avant toute écriture : un identifiant inconnu
      // partait sinon en violation de clé étrangère (500) au lieu d'un 404.
      const story = await Story.findOne({ where: { id: storyId, status: 'published' } });
      if (!story) {
        return res.status(404).json({ message: 'Histoire introuvable.' });
      }
      const review = await createReviewOnce({
        where: { storyId, userId: req.user.id },
        values: {
          storyId,
          userId: req.user.id,
          title: req.body.title || '',
          body: req.body.body,
          rating: req.body.rating,
          status: 'pending'
        },
        message: 'Vous avez déjà publié un avis sur cette histoire.'
      });
      res.status(201).json(review);
    } catch (error) {
      next(error);
    }
  }
);

router.get('/books/:id/reviews', async (req, res, next) => {
  try {
    const bookId = parseId(req.params.id, 'Livre');
    const reviews = await StoryReview.findAll({
      where: { bookId, status: 'approved' },
      include: [{ model: User, as: 'user', attributes: ['firstName', 'lastName'] }],
      order: [['createdAt', 'DESC']],
      limit: 100
    });
    res.json(reviews.map((review) => ({
      id: review.id,
      rating: review.rating,
      title: review.title,
      body: review.body,
      user: publicReviewAuthor(review.user),
      createdAt: review.createdAt
    })));
  } catch (error) {
    next(error);
  }
});

router.post(
  '/books/:id/reviews',
  authenticate,
  allowRoles('READER'),
  validateBody(schemas.reviewSubmissionSchema),
  async (req, res, next) => {
    try {
      const bookId = parseId(req.params.id, 'Livre');
      // Le livre est vérifié avant toute écriture : un identifiant inconnu,
      // brouillon ou archivé ne doit pas produire une erreur SQL ni recevoir d'avis.
      const book = await Book.findOne({
        where: {
          id: bookId,
          status: { [Op.ne]: 'archived' },
          [Op.or]: [{ status: 'published' }, { isPublished: true }]
        }
      });
      if (!book) {
        return res.status(404).json({ message: 'Livre introuvable.' });
      }
      const review = await createReviewOnce({
        where: { bookId, userId: req.user.id },
        values: {
          bookId,
          userId: req.user.id,
          title: req.body.title || '',
          body: req.body.body,
          rating: req.body.rating,
          status: 'pending'
        },
        message: 'Vous avez déjà publié un avis sur ce livre.'
      });
      res.status(201).json(review);
    } catch (error) {
      next(error);
    }
  }
);

router.post('/story-requests', validateBody(schemas.storyRequestSchema), async (req, res, next) => {
  try {
    // Le statut et le demandeur sont décidés par le serveur : le schéma strict
    // rejette (422) tout champ supplémentaire, dont `status` ou `userId`.
    const request = await StoryRequest.create({
      userId: req.user ? req.user.id : null,
      title: req.body.title,
      description: req.body.description,
      source: req.body.source || null,
      contactEmail: req.body.contactEmail || null,
      status: 'new'
    });
    res.status(201).json(request);
  } catch (error) {
    next(error);
  }
});

router.get('/events', async (req, res, next) => {
  try {
    const language = requestedLanguage(req.query.lang);
    const events = await CommunityEvent.findAll({
      where: { status: 'published' },
      order: [['startsAt', 'ASC']],
      limit: Math.min(50, Math.max(1, Number(req.query.limit) || 20))
    });
    setPublicCache(res);
    res.json(events.map((event) => ({
      id: event.id,
      slug: event.slug,
      title: event.translations?.[language]?.title || event.translations?.ar?.title || '',
      rules: event.translations?.[language]?.rules || event.translations?.ar?.rules || '',
      startsAt: event.startsAt,
      endsAt: event.endsAt,
      quizId: event.quizId,
      winnerDisplayName: event.winnerDisplayName,
      winnerAnnouncement: event.winnerAnnouncement?.[language] || event.winnerAnnouncement?.ar || ''
    })));
  } catch (error) {
    next(error);
  }
});

router.get('/events/:id/leaderboard', async (req, res, next) => {
  try {
    const eventId = parseId(req.params.id, 'Événement');
    const event = await CommunityEvent.findOne({ where: { id: eventId, status: 'published' } });
    if (!event) return res.status(404).json({ message: 'Événement introuvable.' });
    const entries = await EventEntry.findAll({
      where: { eventId },
      include: [{ model: User, as: 'user', attributes: ['firstName'] }],
      order: [['score', 'DESC'], ['createdAt', 'ASC']],
      limit: 100
    });
    res.json(entries.map((entry, index) => ({
      rank: index + 1,
      displayName: entry.user?.firstName || 'Lecteur',
      score: entry.score
    })));
  } catch (error) {
    next(error);
  }
});

router.post('/events/:id/entries', authenticate, validateBody(schemas.eventEntrySchema), async (req, res, next) => {
  try {
    const event = await CommunityEvent.findOne({
      where: { id: parseId(req.params.id, 'Événement'), status: 'published' }
    });
    if (!event || new Date() < event.startsAt || new Date() > event.endsAt) {
      return res.status(404).json({ message: 'Cet événement n’est pas ouvert aux participations.' });
    }
    // Le score ne vient jamais du navigateur : il ne peut être que celui d'une
    // tentative de quiz réussie (0 pour un événement sans quiz).
    let score = 0;
    if (event.quizId) {
      const attempt = await QuizAttempt.findOne({
        where: { quizId: event.quizId, userId: req.user.id, passed: true, finishedAt: { [Op.ne]: null } },
        order: [['score', 'DESC']]
      });
      if (!attempt) return res.status(409).json({ message: 'Réussissez le quiz lié pour participer.' });
      score = attempt.score;
    }
    const [entry, created] = await EventEntry.findOrCreate({
      where: { eventId: event.id, userId: req.user.id },
      defaults: { eventId: event.id, userId: req.user.id, score }
    });
    if (!created && score > entry.score) await entry.update({ score });
    res.status(created ? 201 : 200).json({ id: entry.id, score: Math.max(score, entry.score) });
  } catch (error) {
    next(error);
  }
});

router.post('/teams', authenticate, validateBody(schemas.teamCreateSchema), async (req, res, next) => {
  const transaction = await sequelize.transaction();
  try {
    const name = String(req.body.name || '').trim();
    const displayName = String(req.body.displayName || req.user.firstName || '').trim();
    if (!name || name.length > 120 || !displayName || displayName.length > 80) {
      await transaction.rollback();
      return res.status(400).json({ message: 'Un nom d’équipe et un pseudonyme sont requis.' });
    }
    if (await TeamMember.findOne({ where: { userId: req.user.id }, transaction })) {
      await transaction.rollback();
      return res.status(409).json({ message: 'Vous faites déjà partie d’une équipe.' });
    }
    const team = await Team.create({
      ownerId: req.user.id,
      name,
      inviteCode: crypto.randomBytes(9).toString('base64url')
    }, { transaction });
    await TeamMember.create({
      teamId: team.id,
      userId: req.user.id,
      displayName,
      role: 'owner'
    }, { transaction });
    await transaction.commit();
    res.status(201).json({ id: team.id, name: team.name, inviteCode: team.inviteCode });
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    next(error);
  }
});

router.post('/teams/join', authenticate, validateBody(schemas.teamJoinSchema), async (req, res, next) => {
  try {
    const inviteCode = String(req.body.inviteCode || '').trim();
    const displayName = String(req.body.displayName || req.user.firstName || '').trim().slice(0, 80);
    if (!inviteCode || !displayName) return res.status(400).json({ message: 'Le code d’invitation et un pseudonyme sont requis.' });
    if (await TeamMember.findOne({ where: { userId: req.user.id } })) {
      return res.status(409).json({ message: 'Vous faites déjà partie d’une équipe.' });
    }
    const team = await Team.findOne({ where: { inviteCode, isActive: true } });
    if (!team) return res.status(404).json({ message: 'Code d’invitation introuvable.' });
    const member = await TeamMember.create({ teamId: team.id, userId: req.user.id, displayName });
    res.status(201).json({ id: team.id, name: team.name, memberId: member.id });
  } catch (error) {
    next(error);
  }
});

router.get('/teams/me', authenticate, async (req, res, next) => {
  try {
    const membership = await TeamMember.findOne({
      where: { userId: req.user.id },
      include: [{ model: Team, as: 'team', include: [{ model: TeamMember, as: 'members' }] }]
    });
    if (!membership?.team) return res.json(null);
    const members = await Promise.all(membership.team.members.map(async (member) => {
      const progress = await ReadingProgress.findAll({
        where: { userId: member.userId },
        attributes: ['completedParts']
      });
      return {
        displayName: member.displayName,
        completedParts: progress.reduce((total, item) => total + (Array.isArray(item.completedParts) ? item.completedParts.length : 0), 0)
      };
    }));
    res.json({
      id: membership.team.id,
      name: membership.team.name,
      inviteCode: membership.role === 'owner' ? membership.team.inviteCode : undefined,
      members
    });
  } catch (error) {
    next(error);
  }
});

router.get('/donation-campaigns', async (req, res, next) => {
  try {
    const language = requestedLanguage(req.query.lang);
    const campaigns = await DonationCampaign.findAll({
      where: { status: 'active' },
      order: [['createdAt', 'DESC']],
      limit: Math.min(50, Math.max(1, Number(req.query.limit) || 20))
    });
    const results = await Promise.all(campaigns.map(async (campaign) => {
      const paid = await Donation.sum('amount', { where: { campaignId: campaign.id, status: 'paid' } });
      return {
        id: campaign.id,
        slug: campaign.slug,
        title: campaign.translations?.[language]?.title || campaign.translations?.ar?.title || '',
        description: campaign.translations?.[language]?.description || campaign.translations?.ar?.description || '',
        goalAmount: campaign.goalAmount,
        raisedAmount: paid || 0,
        currency: campaign.currency,
        startsAt: campaign.startsAt,
        endsAt: campaign.endsAt
      };
    }));
    res.json(results);
  } catch (error) {
    next(error);
  }
});

router.get('/policy/:code', async (req, res, next) => {
  try {
    const code = String(req.params.code || '').trim();
    const language = requestedLanguage(req.query.lang);
    // Pages légales : lues uniquement dans le fichier local, jamais en base.
    const { findLegalDocument, resolveLegalDocument } = require('../utils/legalDocuments');
    if (findLegalDocument(code)) {
      const { getLegalDocumentOverride, readSiteSettings } = require('../utils/localSettings');
      const resolved = resolveLegalDocument(code, {
        language,
        stored: getLegalDocumentOverride(code),
        settings: readSiteSettings()
      });
      if (resolved) {
        return res.json({ code, title: resolved.title, body: resolved.body, html: resolved.html === true });
      }
    }
    const page = await PolicyPage.findOne({ where: { code } });
    res.json({
      code,
      ...(page?.translations?.[language] || page?.translations?.ar || { title: '', body: '' })
    });
  } catch (error) {
    next(error);
  }
});

router.get('/admin/community/badges', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), async (req, res, next) => {
  try {
    const badges = await BadgeType.findAll({ order: [['createdAt', 'DESC']] });
    res.json(badges);
  } catch (error) {
    next(error);
  }
});

router.get('/admin/community/events', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const where = {};
    if (req.query.status) where.status = req.query.status;
    if (req.query.q) where.slug = { [Op.like]: `%${String(req.query.q).trim()}%` };
    const result = await CommunityEvent.findAndCountAll({
      where,
      order: [['startsAt', 'DESC']],
      limit,
      offset: (page - 1) * limit
    });
    res.json({ items: result.rows, total: result.count, page, limit });
  } catch (error) {
    next(error);
  }
});

router.post('/admin/community/events', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), validateBody(schemas.communityEventSchema), async (req, res, next) => {
  try {
    const translations = req.body.translations || {};
    const baseSlug = contentSlug(req.body.slug, translations.ar?.title, translations);
    const slug = await uniqueSlugFor(CommunityEvent, baseSlug);
    const event = await CommunityEvent.create({ ...req.body, slug });
    await recordAudit(req, 'CREATE_COMMUNITY_EVENT', 'CommunityEvent', event.id);
    res.status(201).json(event);
  } catch (error) {
    next(error);
  }
});

router.patch('/admin/community/events/:id', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), validateBody(schemas.communityEventUpdateSchema), async (req, res, next) => {
  try {
    const event = await CommunityEvent.findByPk(parseId(req.params.id, 'Événement'));
    if (!event) return res.status(404).json({ message: 'Événement introuvable.' });
    const startsAt = req.body.startsAt ? new Date(req.body.startsAt) : new Date(event.startsAt);
    const endsAt = req.body.endsAt ? new Date(req.body.endsAt) : new Date(event.endsAt);
    if (endsAt <= startsAt) return res.status(400).json({ message: 'La fin doit être postérieure au début.' });
    await event.update(req.body);
    await recordAudit(req, 'UPDATE_COMMUNITY_EVENT', 'CommunityEvent', event.id);
    res.json(event);
  } catch (error) {
    next(error);
  }
});

router.get('/admin/community/events/:id/entries', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const result = await EventEntry.findAndCountAll({
      where: { eventId: parseId(req.params.id, 'Événement') },
      include: [{ model: User, as: 'user', attributes: ['firstName'] }],
      order: [['score', 'DESC'], ['createdAt', 'ASC']],
      limit,
      offset: (page - 1) * limit
    });
    res.json({
      items: result.rows.map((entry) => ({
        id: entry.id,
        displayName: entry.user?.firstName || 'Lecteur',
        score: entry.score,
        createdAt: entry.createdAt
      })),
      total: result.count,
      page,
      limit
    });
  } catch (error) {
    next(error);
  }
});

router.get('/admin/community/teams', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const result = await Team.findAndCountAll({
      where: req.query.q ? { name: { [Op.like]: `%${String(req.query.q).trim()}%` } } : {},
      include: [{ model: TeamMember, as: 'members', attributes: ['displayName', 'role'] }],
      order: [['createdAt', 'DESC']],
      limit,
      offset: (page - 1) * limit
    });
    res.json({
      items: result.rows.map((team) => ({
        id: team.id,
        name: team.name,
        isActive: team.isActive,
        memberCount: team.members.length,
        members: team.members.map((member) => ({ displayName: member.displayName, role: member.role }))
      })),
      total: result.count,
      page,
      limit
    });
  } catch (error) {
    next(error);
  }
});

router.get('/admin/money/donation-campaigns', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const result = await DonationCampaign.findAndCountAll({
      order: [['createdAt', 'DESC']],
      limit,
      offset: (page - 1) * limit
    });
    const items = await Promise.all(result.rows.map(async (campaign) => ({
      ...campaign.toJSON(),
      raisedAmount: await Donation.sum('amount', { where: { campaignId: campaign.id, status: 'paid' } }) || 0
    })));
    res.json({ items, total: result.count, page, limit });
  } catch (error) {
    next(error);
  }
});

router.post('/admin/money/donation-campaigns', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), validateBody(schemas.donationCampaignSchema), async (req, res, next) => {
  try {
    const translations = req.body.translations || {};
    const baseSlug = contentSlug(req.body.slug, translations.ar?.title, translations);
    const slug = await uniqueSlugFor(DonationCampaign, baseSlug);
    const campaign = await DonationCampaign.create({ ...req.body, slug });
    await recordAudit(req, 'CREATE_DONATION_CAMPAIGN', 'DonationCampaign', campaign.id);
    res.status(201).json(campaign);
  } catch (error) {
    next(error);
  }
});

router.patch('/admin/money/donation-campaigns/:id', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), validateBody(schemas.donationCampaignSchema.partial()), async (req, res, next) => {
  try {
    const campaign = await DonationCampaign.findByPk(parseId(req.params.id, 'Campagne'));
    if (!campaign) return res.status(404).json({ message: 'Campagne introuvable.' });
    await campaign.update(req.body);
    await recordAudit(req, 'UPDATE_DONATION_CAMPAIGN', 'DonationCampaign', campaign.id);
    res.json(campaign);
  } catch (error) {
    next(error);
  }
});

router.get('/admin/money/donations', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const result = await Donation.findAndCountAll({
      include: [
        { model: DonationCampaign, as: 'campaign', attributes: ['id', 'slug', 'translations'] },
        { model: User, as: 'user', attributes: ['firstName', 'lastName', 'email'], required: false }
      ],
      order: [['createdAt', 'DESC']],
      limit,
      offset: (page - 1) * limit
    });
    res.json({ items: result.rows, total: result.count, page, limit });
  } catch (error) {
    next(error);
  }
});

router.get('/admin/system/email-templates', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const result = await EmailTemplate.findAndCountAll({
      order: [['code', 'ASC']],
      limit,
      offset: (page - 1) * limit
    });
    res.json({ items: result.rows, total: result.count, page, limit });
  } catch (error) {
    next(error);
  }
});

router.get('/admin/system/email-templates/order-shipped/preview', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), async (req, res, next) => {
  try {
    const template = await EmailTemplate.findOne({ where: { code: 'order_shipped' } });
    if (!template) return res.status(404).json({ message: 'Modèle de courriel order_shipped introuvable.' });
    const language = requestedLanguage(req.query.language || req.user.language);
    const preview = buildOrderShippedPreview({ template, language });
    if (!preview) return res.status(409).json({ message: 'Le modèle ne contient pas de texte pour cette langue.' });
    res.set('Cache-Control', 'private, no-store');
    res.json(preview);
  } catch (error) {
    next(error);
  }
});

router.post('/admin/system/email-templates', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), validateBody(schemas.emailTemplateSchema), async (req, res, next) => {
  try {
    const [template, created] = await EmailTemplate.findOrCreate({
      where: { code: req.body.code },
      defaults: req.body
    });
    if (!created) return res.status(409).json({ message: 'Ce modèle de courriel existe déjà.' });
    await recordAudit(req, 'CREATE_EMAIL_TEMPLATE', 'EmailTemplate', template.id);
    res.status(201).json(template);
  } catch (error) {
    next(error);
  }
});

router.patch('/admin/system/email-templates/:id', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), validateBody(schemas.emailTemplateSchema.partial()), async (req, res, next) => {
  try {
    const template = await EmailTemplate.findByPk(parseId(req.params.id, 'Modèle'));
    if (!template) return res.status(404).json({ message: 'Modèle de courriel introuvable.' });
    await template.update(req.body);
    await recordAudit(req, 'UPDATE_EMAIL_TEMPLATE', 'EmailTemplate', template.id);
    res.json(template);
  } catch (error) {
    next(error);
  }
});

router.post('/admin/system/email-templates/:id/test', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), async (req, res, next) => {
  try {
    const template = await EmailTemplate.findByPk(parseId(req.params.id, 'Modèle'));
    if (!template) return res.status(404).json({ message: 'Modèle de courriel introuvable.' });
    const requested = requestedLanguage(req.body.language || req.user.language);
    let message;
    let attachments = [];
    let fakeOrder = null;
    if (template.code === 'order_shipped') {
      const result = await buildOrderShippedTestSend({ template, language: requested });
      if (!result) return res.status(409).json({ message: 'Le modèle ne contient pas de texte pour cette langue.' });
      if (result.missingVariables.length) {
        return res.status(409).json({
          message: `Variables manquantes dans le modèle : ${result.missingVariables.map((name) => `{{${name}}}`).join(', ')}.`,
          code: 'TEMPLATE_VARIABLES_MISSING',
          missingVariables: result.missingVariables
        });
      }
      message = result.message;
      attachments = result.attachments;
      fakeOrder = result.fakeOrder;
    } else {
      const resolved = resolveTemplateLanguage(template, requested);
      if (!resolved.content) return res.status(409).json({ message: 'Le modèle ne contient pas de texte pour cette langue.' });
      const variables = {
        firstName: req.user.firstName,
        lastName: req.user.lastName,
        email: req.user.email,
        // A test send must render every block, including the action button,
        // without ever using a real code or a real order reference.
        code: '000000',
        orderId: 'TEST-0000',
        total: '0.00',
        currency: 'EUR',
        amount: '0.00',
        items: '• Exemple ×1 — 0.00 EUR',
        shippingAddress: '—',
        paymentLine: '—',
        planName: 'Exemple',
        invoiceNumber: 'TEST-0000',
        periodEnd: new Date().toISOString().slice(0, 10),
        actionUrl: (process.env.CLIENT_URL || process.env.CLIENT_DOMAIN || 'http://localhost:8080').split(',')[0].trim()
      };
      message = composeTemplateMessage({
        template,
        templateCode: template.code,
        language: resolved.language,
        variables
      });
      if (!message) return res.status(409).json({ message: 'Le modèle ne contient pas de texte pour cette langue.' });
    }
    await deliverEmail({
      to: req.user.email,
      subject: `[TEST] ${message.subject}`,
      html: message.html,
      text: message.text,
      purpose: `template-test:${template.code}`,
      templateCode: template.code,
      userId: req.user.id,
      attachments
    });
    res.json({
      sent: true,
      email: req.user.email,
      ...(fakeOrder ? { fakeOrderId: fakeOrder.orderId, attachmentCount: attachments.length } : {})
    });
  } catch (error) {
    next(error);
  }
});

router.get('/admin/system/email-deliveries', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25));
    const where = ['sent', 'failed'].includes(req.query.status) ? { status: req.query.status } : {};
    const result = await EmailDelivery.findAndCountAll({
      where,
      order: [['createdAt', 'DESC']],
      limit,
      offset: (page - 1) * limit
    });
    res.set('Cache-Control', 'private, no-store');
    res.json({ items: result.rows, total: result.count, page, limit });
  } catch (error) {
    next(error);
  }
});

router.get('/admin/system/policy', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), async (req, res, next) => {
  try {
    const { LEGAL_CODES } = require('../utils/legalDocuments');
    const { readSiteSettings } = require('../utils/localSettings');
    const pages = await PolicyPage.findAll({ order: [['code', 'ASC']] });
    const overrides = readSiteSettings().legalDocuments || {};
    const rows = pages
      .filter((page) => !LEGAL_CODES.includes(page.code))
      .map((page) => page.toJSON ? page.toJSON() : page);
    for (const code of LEGAL_CODES) {
      if (overrides[code]) {
        rows.push({ id: null, code, translations: overrides[code], updatedBy: null, storage: 'local' });
      }
    }
    rows.sort((left, right) => String(left.code).localeCompare(String(right.code)));
    res.set('Cache-Control', 'private, no-store');
    res.json(rows);
  } catch (error) {
    next(error);
  }
});

router.put('/admin/system/policy/:code', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), validateBody(schemas.policyPageSchema), async (req, res, next) => {
  try {
    const code = String(req.params.code).trim().toLowerCase();
    if (!/^[a-z0-9_-]{2,80}$/.test(code)) return res.status(400).json({ message: 'Code de politique invalide.' });
    const { findLegalDocument } = require('../utils/legalDocuments');
    if (findLegalDocument(code)) {
      // Les mentions légales, CGV, confidentialité et cookies sont stockées
      // dans le fichier local, jamais en base de données.
      const { saveLegalDocumentOverride } = require('../utils/localSettings');
      const saved = saveLegalDocumentOverride(code, req.body.translations, req.user.id);
      await recordAudit(req, 'UPDATE_POLICY_PAGE', 'SiteSettings', code, { storage: 'local' });
      return res.json({ code, translations: saved.legalDocuments[code], storage: 'local' });
    }
    const [page, created] = await PolicyPage.findOrCreate({
      where: { code },
      defaults: { code, translations: req.body.translations, updatedBy: req.user.id }
    });
    if (!created) await page.update({ translations: req.body.translations, updatedBy: req.user.id });
    await recordAudit(req, created ? 'CREATE_POLICY_PAGE' : 'UPDATE_POLICY_PAGE', 'PolicyPage', page.id);
    res.json(page);
  } catch (error) {
    next(error);
  }
});

router.post('/reminders', authenticate, async (req, res, next) => {
  try {
    const scheduledAt = new Date(req.body.scheduledAt);
    if (Number.isNaN(scheduledAt.getTime()) || scheduledAt <= new Date()) {
      return res.status(400).json({ message: 'Une date future valide est requise.' });
    }
    if (req.user.emailPreferences?.reminders === false) {
      return res.status(403).json({ message: 'Les rappels par e-mail sont désactivés dans vos préférences.' });
    }
    // The client never supplies the link or the title: they are derived from a
    // story the reader can actually open, so a branded e-mail cannot be turned
    // into a phishing relay.
    const storyId = Number(req.body.storyId);
    if (!Number.isSafeInteger(storyId) || storyId < 1) {
      return res.status(400).json({ message: 'Une histoire valide est requise.' });
    }
    const story = await Story.findByPk(storyId, { attributes: ['id', 'slug', 'status', 'translations', 'title'] });
    if (!story || story.status !== 'published') {
      return res.status(404).json({ message: 'Histoire introuvable.' });
    }
    const active = await ScheduledReminder.count({
      where: { userId: req.user.id, code: 'continue_reading', status: 'pending' }
    });
    if (active >= 10) {
      return res.status(429).json({ message: 'Trop de rappels programmés. Attendez qu’ils soient envoyés.' });
    }
    const language = requestedLanguage(req.body.language || req.user.language);
    const storyTitle = story.translations?.[language]?.title || story.title;
    const reminder = await ScheduledReminder.create({
      userId: req.user.id,
      code: 'continue_reading',
      preferenceCategory: 'reminders',
      scheduledAt,
      metadata: {
        storyTitle,
        actionUrl: `${getClientAppUrl()}/${language}/stories/${encodeURIComponent(story.slug)}`
      }
    });
    res.status(201).json({ id: reminder.id, code: reminder.code, scheduledAt: reminder.scheduledAt });
  } catch (error) {
    next(error);
  }
});

router.patch('/account/email-preferences', authenticate, async (req, res, next) => {
  try {
    const { marketing, reminders, inApp } = req.body || {};
    if (typeof marketing !== 'boolean' || typeof reminders !== 'boolean') {
      return res.status(400).json({ message: 'Les préférences marketing et rappels doivent être booléennes.' });
    }
    let nextInApp = req.user.emailPreferences?.inApp;
    if (inApp !== undefined) {
      if (!inApp || typeof inApp !== 'object' || Array.isArray(inApp)) {
        return res.status(400).json({ message: 'Les préférences de notifications sont invalides.' });
      }
      nextInApp = { ...(req.user.emailPreferences?.inApp || {}) };
      for (const family of FAMILIES) {
        if (typeof inApp[family] !== 'boolean') continue;
        nextInApp[family] = family === 'security' ? true : inApp[family];
      }
    }
    await req.user.update({ emailPreferences: { marketing, reminders, ...(nextInApp ? { inApp: nextInApp } : {}) } });
    res.json({ emailPreferences: req.user.emailPreferences });
  } catch (error) {
    next(error);
  }
});

router.post('/admin/system/reminders/process', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), async (req, res, next) => {
  try {
    res.json(await processDueReminders());
  } catch (error) {
    next(error);
  }
});

router.post('/admin/community/badges', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), async (req, res, next) => {
  try {
    const badge = await BadgeType.create({
      code: String(req.body.code || '').trim(),
      name: String(req.body.name || '').trim(),
      description: String(req.body.description || '').trim(),
      translations: req.body.translations || { ar: String(req.body.name || ''), en: String(req.body.name || ''), fr: String(req.body.name || '') },
      icon: String(req.body.icon || 'award'),
      criteria: req.body.criteria || {},
      isActive: req.body.isActive !== false
    });
    res.status(201).json(badge);
  } catch (error) {
    next(error);
  }
});

router.patch('/admin/community/badges/:id', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), async (req, res, next) => {
  try {
    const badge = await BadgeType.findByPk(parseId(req.params.id, 'Badge'));
    if (!badge) return res.status(404).json({ message: 'Badge introuvable.' });
    await badge.update({
      code: req.body.code ?? badge.code,
      name: req.body.name ?? badge.name,
      description: req.body.description ?? badge.description,
      translations: req.body.translations ?? badge.translations,
      icon: req.body.icon ?? badge.icon,
      criteria: req.body.criteria ?? badge.criteria,
      isActive: req.body.isActive ?? badge.isActive
    });
    res.json(badge);
  } catch (error) {
    next(error);
  }
});

router.get('/admin/community/reviews', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), async (req, res, next) => {
  try {
    const reviews = await StoryReview.findAll({
      include: [{ model: User, as: 'user', attributes: ['id', 'firstName', 'lastName', 'email'] }, { model: Story, as: 'story', attributes: ['id', 'title', 'slug'] }, { model: Book, as: 'book', attributes: ['id', 'title', 'slug'] }],
      order: [['createdAt', 'DESC']],
      limit: 200
    });
    res.json(reviews.map((review) => ({
      id: review.id,
      rating: review.rating,
      title: review.title,
      body: review.body,
      status: review.status,
      moderationNote: review.moderationNote,
      user: review.user ? { id: review.user.id, name: `${review.user.firstName} ${review.user.lastName}`.trim(), email: review.user.email } : null,
      story: review.story ? { id: review.story.id, title: review.story.title, slug: review.story.slug } : null,
      book: review.book ? { id: review.book.id, title: review.book.title, slug: review.book.slug } : null,
      createdAt: review.createdAt
    })));
  } catch (error) {
    next(error);
  }
});

router.post('/admin/community/reviews/:id/moderate', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), async (req, res, next) => {
  try {
    const review = await StoryReview.findByPk(parseId(req.params.id, 'Avis'));
    if (!review) return res.status(404).json({ message: 'Avis introuvable.' });
    const status = String(req.body.status || 'approved');
    if (!['approved', 'rejected', 'hidden', 'reported'].includes(status)) {
      return res.status(400).json({ message: 'Statut de modération invalide.' });
    }
    review.status = status;
    review.moderationNote = req.body.moderationNote || review.moderationNote;
    await review.save();
    res.json(review);
  } catch (error) {
    next(error);
  }
});

router.get('/admin/content/requests', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN', 'EDITOR'), async (req, res, next) => {
  try {
    const requests = await StoryRequest.findAll({
      include: [{ model: User, as: 'user', attributes: ['id', 'firstName', 'lastName', 'email'] }],
      order: [['createdAt', 'DESC']],
      limit: 200
    });
    res.json(requests.map((request) => ({
      id: request.id,
      title: request.title,
      description: request.description,
      source: request.source,
      status: request.status,
      adminNotes: request.adminNotes,
      contactEmail: request.contactEmail,
      user: request.user ? { id: request.user.id, name: `${request.user.firstName} ${request.user.lastName}`.trim(), email: request.user.email } : null,
      createdAt: request.createdAt
    })));
  } catch (error) {
    next(error);
  }
});

router.patch('/admin/content/requests/:id', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN', 'EDITOR'), validateBody(schemas.contentRequestUpdateSchema), async (req, res, next) => {
  try {
    const request = await StoryRequest.findByPk(parseId(req.params.id, 'Demande'));
    if (!request) return res.status(404).json({ message: 'Demande introuvable.' });
    if (req.body.status) request.status = req.body.status;
    if (req.body.adminNotes !== undefined) request.adminNotes = req.body.adminNotes;
    await request.save();
    res.json(request);
  } catch (error) {
    next(error);
  }
});

router.post('/admin/content/requests/:id/convert', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN', 'EDITOR'), async (req, res, next) => {
  try {
    const request = await StoryRequest.findByPk(parseId(req.params.id, 'Demande'));
    if (!request) return res.status(404).json({ message: 'Demande introuvable.' });
    const collection = await Collection.findOne({ where: { isActive: true } });
    const story = await Story.create({
      collectionId: collection ? collection.id : 1,
      title: request.title,
      slug: `${request.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'story-request'}-${Date.now()}`,
      summary: request.description,
      translations: { ar: { title: request.title, summary: request.description }, en: { title: request.title, summary: request.description }, fr: { title: request.title, summary: request.description } },
      type: 'new',
      sourceBadge: 'historical_source',
      status: 'draft',
      authorId: req.user.id,
      sourceReferences: request.source ? [request.source] : [],
      isFree: false,
      tags: []
    });
    request.status = 'converted';
    request.convertedStoryId = story.id;
    await request.save();
    res.status(201).json({ story, request });
  } catch (error) {
    next(error);
  }
});

router.get('/admin/community/badges/:id/awards', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), async (req, res, next) => {
  try {
    const badge = await BadgeType.findByPk(parseId(req.params.id, 'Badge'));
    if (!badge) return res.status(404).json({ message: 'Badge introuvable.' });
    const awards = await BadgeAward.findAll({
      where: { badgeTypeId: badge.id },
      include: [{ model: User, as: 'user', attributes: ['id', 'firstName', 'lastName', 'email'] }],
      order: [['awardedAt', 'DESC']]
    });
    res.json(awards.map((award) => ({ id: award.id, user: award.user, sourceType: award.sourceType, sourceId: award.sourceId, awardedAt: award.awardedAt })));
  } catch (error) {
    next(error);
  }
});

router.get('/admin/community/reports', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), async (req, res, next) => {
  try {
    const reports = await StoryReview.findAll({ where: { status: 'reported' }, order: [['createdAt', 'DESC']] });
    res.json(reports);
  } catch (error) {
    next(error);
  }
});

router.get('/reading-progress', authenticate, async (req, res, next) => {
  try {
    const progressRows = await ReadingProgress.findAll({
      where: { userId: req.user.id },
      include: [{
        model: Story,
        as: 'story',
        attributes: ['id', 'title', 'slug', 'cover', 'isFree'],
        include: [
          { model: Collection, as: 'collection', attributes: ['id', 'isFree'] },
          {
            model: StoryPart,
            as: 'parts',
            attributes: ['id', 'partNumber', 'isFree', 'status', 'releaseAt', 'earlyAccessUntil', 'expectedAt', 'teaser']
          }
        ]
      }],
      order: [['lastReadAt', 'DESC']]
    });
    const payload = await Promise.all(progressRows.map(async (row) => {
      const story = row.story;
      const completedParts = completedIdSet(row);
      let nextPart = null;
      let finished = false;
      let hasNewPart = false;
      let upcoming = null;
      if (story) {
        const states = await partStates({
          story,
          user: req.user,
          completedIds: completedParts,
          accessibleFor: (part) => canAccessPart({ userId: req.user.id, role: req.user.role, story, part })
        });
        const currentNumber = firstReadablePartNumber(states);
        if (currentNumber) {
          const current = publishedParts(story).find((part) => part.partNumber === currentNumber);
          nextPart = { id: current.id, partNumber: current.partNumber };
        }
        finished = storyFinished(story, completedParts);
        hasNewPart = newPartAvailable(story, completedParts);
        const placeholder = comingSoonPart(story);
        if (placeholder) {
          upcoming = {
            partNumber: placeholder.partNumber,
            expectedAt: placeholder.expectedAt || null,
            teaser: placeholder.teaser?.[req.user.language] || placeholder.teaser?.ar || null
          };
        }
      }
      const json = row.toJSON();
      if (json.story) {
        delete json.story.parts;
        delete json.story.collection;
      }
      return {
        ...json,
        nextPart,
        finished,
        newPartAvailable: hasNewPart,
        upcomingPart: upcoming,
        publishedParts: story ? publishedParts(story).length : 0
      };
    }));
    res.json(payload);
  } catch (error) {
    next(error);
  }
});

router.put('/reading-progress/:storyId', authenticate, validateBody(schemas.readingProgressSchema), async (req, res, next) => {
  try {
    const storyId = parseId(req.params.storyId, 'Histoire');
    const story = await findPublishedStoryById(storyId);
    if (!story) return res.status(404).json({ message: 'Histoire introuvable.' });
    const partIds = [...new Set(req.body.completedParts.map((id) => parseId(id, 'Partie')))];
    if (partIds.length > 500) return res.status(400).json({ message: 'Trop de parties terminées.' });
    const validPartIds = new Set(story.parts.map((part) => part.id));
    if (partIds.some((id) => !validPartIds.has(id))) {
      return res.status(400).json({ message: 'La progression contient une partie qui n’appartient pas à cette histoire.' });
    }
    const lastPartId = req.body.lastPartId == null ? null : parseId(req.body.lastPartId, 'Partie');
    if (lastPartId && !validPartIds.has(lastPartId)) {
      return res.status(400).json({ message: 'La dernière partie ne correspond pas à cette histoire.' });
    }
    const existingProgress = await ReadingProgress.findOne({ where: { userId: req.user.id, storyId } });
    const previouslyCompleted = completedIdSet(existingProgress);
    const finalCompleted = new Set(partIds);
    for (const partId of partIds) {
      const part = story.parts.find((candidate) => candidate.id === partId);
      if (!part) continue;
      // Progress saved before this rule existed stays valid and never re-locks.
      if (previouslyCompleted.has(partId)) continue;
      if (isComingSoon(part)) {
        return res.status(422).json({ message: 'Cette partie n’est pas encore disponible.', code: 'COMING_SOON', partNumber: part.partNumber });
      }
      const previous = previousPart(story, part);
      if (previous && !finalCompleted.has(previous.id)) {
        return res.status(409).json({
          message: `Terminez d’abord la partie ${previous.partNumber}.`,
          code: 'SEQUENCE_LOCKED',
          requiredPartNumber: previous.partNumber
        });
      }
      if (!await canAccessPart({ userId: req.user.id, role: req.user.role, story, part })) {
        return res.status(403).json({ message: 'La progression ne peut pas inclure une partie sans droit d’accès.', code: 'SUBSCRIPTION_REQUIRED' });
      }
    }
    if (lastPartId && !previouslyCompleted.has(lastPartId)) {
      const lastPart = story.parts.find((candidate) => candidate.id === lastPartId);
      if (lastPart && !await canAccessPart({ userId: req.user.id, role: req.user.role, story, part: lastPart })) {
        return res.status(403).json({ message: 'La progression ne peut pas inclure une partie sans droit d’accès.', code: 'SUBSCRIPTION_REQUIRED' });
      }
    }
    const [progress] = await ReadingProgress.findOrCreate({
      where: { userId: req.user.id, storyId },
      defaults: { userId: req.user.id, storyId, completedParts: [], lastReadAt: new Date() }
    });
    progress.completedParts = partIds;
    progress.lastPartId = lastPartId;
    progress.lastReadAt = new Date();
    await progress.save();
    const { completion } = await awardPartProgress({ user: req.user, story, completedPartIds: partIds });
    res.json({ ...progress.toJSON(), completion });
  } catch (error) {
    next(error);
  }
});

/**
 * Points, badges and the end-of-story payload for a saved progress. Shared by
 * PUT /reading-progress and POST /stories/:slug/parts/:n/complete so both award
 * exactly the same thing, and only for parts that were just completed.
 */
async function awardPartProgress({ user, story, completedPartIds, pointsTriggered = true }) {
  const badgeEngine = require('../utils/badges/engine');
  let badgeResult = { newAwards: [], pointsGained: 0, totalPoints: 0 };
  if (pointsTriggered) {
    try {
      badgeResult = await badgeEngine.evaluateUserBadges(user.id, { trigger: 'part_completed' });
    } catch (error) {
      console.warn(`Impossible d'évaluer les badges pour l'utilisateur ${user.id} :`, error?.message || error);
    }
  }
  const readable = publishedParts(story);
  const isComplete = readable.length > 0 && readable.every((part) => completedPartIds.includes(part.id));
  let completion = null;
  if (isComplete) {
    // Badges and certificates are a bonus: they must never fail the progress save.
    try {
      const awarded = await ensureBadgeAward(user.id, 'story-complete', 'story', story.id, { storyId: story.id, completedParts: completedPartIds });
      const certificate = await maybeIssueCertificate({
        userId: user.id,
        badgeTypeId: awarded.badgeTypeId,
        title: `Certificate: ${story.title}`,
        storyId: story.id
      });
      if (certificate) {
        await ensureBadgeAward(user.id, 'story-certificate', 'story', story.id, { certificateId: certificate.certificate.id, storyId: story.id });
      }
    } catch (error) {
      console.warn(`Certificat de fin d'histoire indisponible pour ${user.id} :`, error?.message || error);
    }
    try {
      const profile = await badgeEngine.profileSummary(user.id, {
        language: requestedLanguage(user.language)
      });
      completion = {
        completedParts: completedPartIds.length,
        totalParts: readable.length,
        pointsGained: Number(badgeResult.pointsGained) || 0,
        totalPoints: profile.user.points,
        level: profile.level,
        streak: { current: profile.streak.current, best: profile.streak.best },
        newBadges: (badgeResult.newAwards || []).map((badge) => ({
          id: badge.id,
          name: badge.name,
          points: badge.points,
          iconKey: badge.iconKey
        })),
        nextBadges: (profile.nextBadges || []).map((badge) => ({
          id: badge.id,
          name: badge.name,
          iconKey: badge.iconKey,
          points: badge.points,
          currentValue: badge.progress.currentValue,
          targetValue: badge.progress.targetValue,
          ratio: badge.progress.ratio
        }))
      };
    } catch (error) {
      console.warn(`Résumé de fin d'histoire indisponible pour ${user.id} :`, error?.message || error);
    }
  }
  return { badgeResult, completion, isComplete };
}

async function findPublishedStoryById(id) {
  return Story.findOne({
    where: { id, status: 'published' },
    include: [
      { model: Collection, as: 'collection' },
      { model: StoryPart, as: 'parts', attributes: ['id', 'partNumber', 'isFree', 'status', 'releaseAt', 'earlyAccessUntil'] }
    ]
  });
}

router.get('/admin/content/collections', ...contentEditors, async (req, res, next) => {
  try {
    res.json(await Collection.findAll({ order: [['sortOrder', 'ASC'], ['title', 'ASC']] }));
  } catch (error) {
    next(error);
  }
});

router.post('/admin/content/collections', ...contentEditors, validateBody(schemas.collectionSchema), async (req, res, next) => {
  try {
    const slug = await availableSlug(
      (candidate) => assertUniqueSlug(Collection, candidate),
      contentSlug(req.body.slug, req.body.title, req.body.translations)
    );
    const collection = await Collection.create({ ...req.body, slug });
    await recordAudit(req, 'CREATE_COLLECTION', 'Collection', collection.id);
    res.status(201).json(collection);
  } catch (error) {
    next(error);
  }
});

router.patch('/admin/content/collections/:id', ...contentEditors, validateBody(schemas.collectionSchema.partial()), async (req, res, next) => {
  try {
    const collection = await Collection.findByPk(parseId(req.params.id, 'Collection'));
    if (!collection) return res.status(404).json({ message: 'Collection introuvable.' });
    const values = { ...req.body };
    if (values.slug !== undefined || values.title !== undefined || values.translations !== undefined) {
      values.slug = contentSlug(values.slug || collection.slug, values.title || collection.title, values.translations || collection.translations);
      if (values.slug !== collection.slug) {
        const publishedContents = await Promise.all([
          Story.count({ where: { collectionId: collection.id, publishedAt: { [require('sequelize').Op.ne]: null } } }),
          Book.count({ where: { collectionId: collection.id, publishedAt: { [require('sequelize').Op.ne]: null } } })
        ]);
        if (publishedContents.some(Boolean)) {
          return res.status(409).json({ message: 'Le slug ne peut plus être modifié après publication de contenu dans cette collection.', code: 'SLUG_LOCKED' });
        }
        await assertUniqueSlug(Collection, values.slug, collection.id);
      }
    }
    await collection.update(values);
    await recordAudit(req, 'UPDATE_COLLECTION', 'Collection', collection.id);
    res.json(collection);
  } catch (error) {
    next(error);
  }
});

router.delete('/admin/content/collections/:id', ...contentEditors, async (req, res, next) => {
  try {
    const collection = await Collection.findByPk(parseId(req.params.id, 'Collection'));
    if (!collection) return res.status(404).json({ message: 'Collection introuvable.' });
    const [storyCount, bookCount] = await Promise.all([
      Story.count({ where: { collectionId: collection.id } }),
      Book.count({ where: { collectionId: collection.id } })
    ]);
    if (storyCount || bookCount) {
      return res.status(409).json({ message: 'Cette collection contient encore des histoires ou des livres. Supprimez ou déplacez-les avant de supprimer la collection.' });
    }
    await recordAudit(req, 'DELETE_COLLECTION', 'Collection', collection.id, { slug: collection.slug });
    await deleteCollectionWithMedia(collection);
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

router.get('/admin/content/stories', ...contentEditors, async (req, res, next) => {
  try {
    res.json(await Story.findAll({
      include: [
        { model: Collection, as: 'collection' },
        { model: User, as: 'reviewer', attributes: ['id', 'firstName', 'lastName'], required: false },
        {
          model: StoryPart,
          as: 'parts',
          include: [{ model: StoryPartBlock, as: 'blocks', separate: true, order: [['position', 'ASC']] }]
        }
      ],
      order: [['updatedAt', 'DESC']]
    }));
  } catch (error) {
    next(error);
  }
});

router.get('/admin/content/review-queue', ...reviewers, async (req, res, next) => {
  try {
    const where = { status: 'in_review' };
    if (req.user.role === 'REVIEWER') where.reviewerId = req.user.id;
    res.json(await Story.findAll({
      where,
      include: [{ model: Collection, as: 'collection' }, { model: StoryPart, as: 'parts' }],
      order: [['updatedAt', 'ASC']]
    }));
  } catch (error) {
    next(error);
  }
});

router.post('/admin/content/stories', ...contentEditors, validateBody(schemas.storySchema), async (req, res, next) => {
  try {
    if (rejectEditorStoryCommercialFields(req, res, STORY_COMMERCIAL_DEFAULTS)) return;
    const slug = await availableSlug(
      (candidate) => assertUniqueSlug(Story, candidate),
      contentSlug(req.body.slug, req.body.title, req.body.translations)
    );
    const story = await Story.create({ ...req.body, slug, authorId: req.user.id, status: 'draft' });
    await recordAudit(req, 'CREATE_STORY', 'Story', story.id);
    res.status(201).json(story);
  } catch (error) {
    next(error);
  }
});

router.patch('/admin/content/stories/:id', ...contentEditors, validateBody(schemas.storySchema.partial()), async (req, res, next) => {
  try {
    const story = await Story.findByPk(parseId(req.params.id, 'Histoire'));
    if (!story) return res.status(404).json({ message: 'Histoire introuvable.' });
    if (rejectEditorStoryCommercialFields(req, res, story)) return;
    const values = { ...req.body };
    if (values.slug !== undefined || values.title !== undefined || values.translations !== undefined) {
      values.slug = contentSlug(values.slug || story.slug, values.title || story.title, values.translations || story.translations);
      if (values.slug !== story.slug && story.publishedAt) {
        return res.status(409).json({ message: 'Le slug ne peut plus être modifié après la première publication.', code: 'SLUG_LOCKED' });
      }
      await assertUniqueSlug(Story, values.slug, story.id);
    }
    const previousStatus = story.status;
    await story.update({
      ...values,
      ...(story.status === 'published' ? { status: 'in_review', approvedAt: null, publishedAt: story.publishedAt } : {})
    });
    await recordAudit(req, 'UPDATE_STORY', 'Story', story.id);
    if (previousStatus !== story.status) {
      await recordAudit(req, `STORY_${story.status.toUpperCase()}`, 'Story', story.id, { previousStatus });
    }
    res.json(story);
  } catch (error) {
    next(error);
  }
});

router.delete('/admin/content/stories/:id', ...contentEditors, async (req, res, next) => {
  try {
    const story = await Story.findByPk(parseId(req.params.id, 'Histoire'));
    if (!story) return res.status(404).json({ message: 'Histoire introuvable.' });
    if (!['draft', 'rejected', 'archived'].includes(story.status) || story.publishedAt) {
      return res.status(409).json({ message: 'Seules les histoires jamais publiées et hors révision peuvent être supprimées. Les histoires déjà publiées doivent être archivées.' });
    }
    await recordAudit(req, 'DELETE_STORY', 'Story', story.id, { slug: story.slug });
    await deleteStoryWithMedia(story);
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

router.put('/admin/content/stories/:id/reviewer', ...contentEditors, async (req, res, next) => {
  try {
    const story = await Story.findByPk(parseId(req.params.id, 'Histoire'));
    if (!story) return res.status(404).json({ message: 'Histoire introuvable.' });
    const reviewerId = parseId(req.body.reviewerId, 'Réviseur');
    const reviewer = await User.findOne({ where: { id: reviewerId, role: 'REVIEWER', status: 'ACTIVE' } });
    if (!reviewer) return res.status(400).json({ message: 'Le compte indiqué n’est pas un réviseur actif.' });
    story.reviewerId = reviewer.id;
    story.reviewerName = `${reviewer.firstName} ${reviewer.lastName}`;
    story.approvedAt = null;
    await story.save();
    await recordAudit(req, 'ASSIGN_STORY_REVIEWER', 'Story', story.id, { reviewerId });
    res.json(story);
  } catch (error) {
    next(error);
  }
});

router.post('/admin/content/stories/:id/submit-review', ...contentEditors, async (req, res, next) => {
  try {
    const story = await Story.findByPk(parseId(req.params.id, 'Histoire'));
    if (!story) return res.status(404).json({ message: 'Histoire introuvable.' });
    if (!['draft', 'rejected'].includes(story.status)) {
      return res.status(409).json({ message: 'Seules les brouillons ou les histoires rejetées peuvent être envoyées en révision.' });
    }
    story.status = 'in_review';
    story.approvedAt = null;
    await story.save();
    await recordAudit(req, 'SUBMIT_STORY_FOR_REVIEW', 'Story', story.id);
    res.json(story);
  } catch (error) {
    next(error);
  }
});

router.post('/admin/content/stories/:id/review', ...publishers, validateBody(schemas.reviewSchema), async (req, res, next) => {
  try {
    const story = await Story.findByPk(parseId(req.params.id, 'Histoire'));
    if (!story || story.status !== 'in_review') {
      return res.status(404).json({ message: 'Histoire en attente de révision introuvable.' });
    }
    // Comme pour les quiz, un auteur ne peut pas approuver sa propre histoire :
    // une seconde personne doit valider la publication.
    if (req.body.decision === 'approved' && story.authorId != null &&
      Number(story.authorId) === Number(req.user.id)) {
      return res.status(403).json({
        message: 'Vous ne pouvez pas approuver votre propre histoire.',
        code: 'SELF_APPROVAL_FORBIDDEN'
      });
    }
    const now = new Date();
    story.reviewedBy = req.user.id;
    story.reviewedAt = now;
    story.reviewerId = req.user.id;
    story.reviewerName = `${req.user.firstName} ${req.user.lastName}`.trim();
    if (req.body.decision === 'approved') {
      await publishStory(req, story);
    } else if (req.body.decision === 'rejected') {
      story.status = 'rejected';
      story.rejectionReason = req.body.comments;
      story.approvedAt = null;
      await story.save();
    } else {
      story.status = 'draft';
      story.approvedAt = null;
      story.rejectionReason = null;
      await story.save();
    }
    await ReviewerNote.create({
      storyId: story.id,
      reviewerId: req.user.id,
      status: req.body.decision === 'approved' ? 'approved' : 'changes_requested',
      comments: req.body.comments || ''
    });
    await recordAudit(req, `STORY_${story.status.toUpperCase()}`, 'Story', story.id, { decision: req.body.decision, comments: req.body.comments || null });
    res.json(story);
  } catch (error) {
    next(error);
  }
});

router.post('/admin/content/stories/:id/publish', ...publishers, async (req, res, next) => {
  try {
    const story = await Story.findByPk(parseId(req.params.id, 'Histoire'), {
      include: [{ model: Collection, as: 'collection' }]
    });
    if (!story) return res.status(404).json({ message: 'Histoire introuvable.' });
    await publishStory(req, story);
    await story.save();
    // The story is readable again: announce the parts published since the last
    // announcement, now that their page really exists.
    await notifyPendingPartPublications(story);
    await recordAudit(req, 'PUBLISH_STORY', 'Story', story.id);
    res.json(story);
  } catch (error) {
    next(error);
  }
});

router.post('/admin/content/stories/:id/unpublish', ...publishers, async (req, res, next) => {
  try {
    const story = await Story.findByPk(parseId(req.params.id, 'Histoire'));
    if (!story || story.status !== 'published') return res.status(404).json({ message: 'Histoire publiée introuvable.' });
    story.status = 'draft';
    story.approvedAt = null;
    await story.save();
    await recordAudit(req, 'STORY_UNPUBLISHED', 'Story', story.id);
    res.json(story);
  } catch (error) {
    next(error);
  }
});

router.post('/admin/content/stories/:id/archive', ...publishers, async (req, res, next) => {
  try {
    const story = await Story.findByPk(parseId(req.params.id, 'Histoire'));
    if (!story) return res.status(404).json({ message: 'Histoire introuvable.' });
    story.status = 'archived';
    await story.save();
    await recordAudit(req, 'STORY_ARCHIVED', 'Story', story.id);
    res.json(story);
  } catch (error) {
    next(error);
  }
});

/**
 * Numbers are kept as 1..N with no gaps; the upcoming placeholder always stays
 * after the last published part.
 */
async function renumberStoryParts(storyId, transaction) {
  const parts = await StoryPart.findAll({
    where: { storyId },
    order: [['partNumber', 'ASC']],
    ...(transaction ? { transaction } : {})
  });
  const ordered = [...parts].sort((left, right) => {
    const leftUpcoming = left.status === 'coming_soon' ? 1 : 0;
    const rightUpcoming = right.status === 'coming_soon' ? 1 : 0;
    return leftUpcoming - rightUpcoming || left.partNumber - right.partNumber;
  });
  // Two passes: the unique index forbids duplicate numbers mid-swap.
  for (let index = 0; index < ordered.length; index += 1) {
    await ordered[index].update({ partNumber: -(index + 1) }, { transaction });
  }
  for (let index = 0; index < ordered.length; index += 1) {
    await ordered[index].update({ partNumber: index + 1 }, { transaction });
  }
  return ordered;
}

/**
 * Queues the "new episode" email for every part published since the last
 * announcement, then marks it done. Called once the story is publicly readable.
 */
async function notifyPendingPartPublications(story) {
  if (!story || story.status !== 'published') return;
  try {
    const pending = await StoryPart.findAll({
      where: { storyId: story.id, status: 'published', publishNotifiedAt: null },
      order: [['partNumber', 'ASC']]
    });
    for (const part of pending) {
      await notifyComingSoonPartPublished(story, part);
      await part.update({ publishNotifiedAt: new Date() });
    }
  } catch (error) {
    console.error(`Impossible d’annoncer les nouvelles parties de l’histoire ${story.id} :`, error);
  }
}

/**
 * Optional "new episode" email, sent when a coming-soon placeholder becomes a
 * real part. Only readers who finished every part published before it are
 * notified, and only if they kept the reminder preference on; everything goes
 * through the existing queue so a mail failure never blocks the publication.
 */
async function notifyComingSoonPartPublished(story, part) {
  if (!story || story.status !== 'published' || part.status !== 'published') return;
  try {
    const previousParts = await StoryPart.findAll({
      where: { storyId: story.id, status: 'published', partNumber: { [Op.lt]: part.partNumber } },
      attributes: ['id']
    });
    if (!previousParts.length) return;
    const previousIds = previousParts.map((entry) => entry.id);
    const rows = await ReadingProgress.findAll({
      where: { storyId: story.id },
      attributes: ['userId', 'completedParts']
    });
    const eligibleIds = rows
      .filter((row) => {
        const completed = completedIdSet(row);
        return previousIds.every((id) => completed.has(id));
      })
      .map((row) => row.userId);
    if (!eligibleIds.length) return;
    const readers = await User.findAll({
      where: {
        id: { [Op.in]: eligibleIds },
        role: 'READER',
        status: 'ACTIVE',
        emailVerifiedAt: { [Op.ne]: null }
      },
      attributes: ['id', 'firstName', 'language', 'emailPreferences']
    });
    // The queue helper re-checks the preference; this filter makes the intent explicit.
    const recipients = readers.filter((reader) => reader.emailPreferences?.reminders !== false);
    if (!recipients.length) return;
    const publicUrl = getClientAppUrl();
    const queued = await enqueueTemplateEmails({
      recipients,
      code: 'story_part_published',
      preferenceCategory: 'reminders',
      dedupeKeyPrefix: `story-part-published:${part.id}`,
      metadata: (reader) => {
        const language = requestedLanguage(reader.language);
        return {
          firstName: reader.firstName || '',
          storyTitle: story.translations?.[language]?.title || story.title,
          partTitle: part.translations?.[language]?.title || part.title,
          partNumber: part.partNumber,
          actionUrl: `${publicUrl}/${language}/stories/${encodeURIComponent(story.slug)}`
        };
      }
    });
    if (queued) {
      console.info(`Notifications de nouvelle partie mises en file : ${queued} destinataires pour la partie ${part.id}.`);
    }
    await Promise.all(recipients.map((reader) => {
      const language = requestedLanguage(reader.language);
      const storyTitle = story.translations?.[language]?.title || story.title;
      const titles = {
        fr: `Nouvelle partie de ${storyTitle}`,
        en: `New part of ${storyTitle}`,
        ar: `جزء جديد من ${storyTitle}`
      };
      return createNotification({
        userId: reader.id,
        type: 'new_part',
        title: titles[language],
        body: part.translations?.[language]?.title || part.title || null,
        link: `/${language}/stories/${encodeURIComponent(story.slug)}`,
        groupKey: `story:${story.id}`,
        user: reader
      });
    }));
  } catch (error) {
    console.error(`Impossible de mettre en file la notification de la partie ${part.id} :`, error);
  }
}

router.post('/admin/content/stories/:id/parts', ...contentEditors, validateBody(schemas.partSchema), async (req, res, next) => {
  try {
    const storyId = parseId(req.params.id, 'Histoire');
    const story = await Story.findByPk(storyId);
    if (!story) return res.status(404).json({ message: 'Histoire introuvable.' });
    const existing = await StoryPart.findOne({
      where: { storyId, partNumber: req.body.partNumber }
    });
    if (existing) throw partNumberConflict(existing);
    const isUpcoming = req.body.status === 'coming_soon';
    if (isUpcoming && await StoryPart.findOne({ where: { storyId, status: 'coming_soon' } })) {
      return res.status(409).json({
        message: 'Cette histoire a déjà une partie à venir.',
        code: 'UPCOMING_PART_EXISTS'
      });
    }
    const content = isUpcoming ? '' : resolvePartContent(req.body);
    if (!isUpcoming && !content) {
      return res.status(422).json({
        message: 'Ajoutez au moins un bloc de texte arabe.',
        code: 'PART_CONTENT_REQUIRED',
        errors: [{ field: 'content', code: 'required', message: 'Ajoutez au moins un bloc de texte arabe.' }]
      });
    }
    const { blocks, ...rest } = req.body;
    const part = await StoryPart.create({
      ...rest,
      storyId,
      content,
      endingHook: isUpcoming ? '' : rest.endingHook,
      translations: syncPartTranslations(rest.translations, blocks),
      // Only a coming-soon part that becomes readable is announced, and only once
      // the story is published again: a brand-new part is not an "episode is out".
      publishNotifiedAt: isUpcoming ? null : new Date()
    });
    if (blocks && !isUpcoming) await syncPartBlocks(part, blocks);
    await renumberStoryParts(storyId);
    await sendPublishedStoryBackToReview(req, story);
    await recordAudit(req, 'CREATE_STORY_PART', 'StoryPart', part.id, { storyId, upcoming: isUpcoming });
    res.status(201).json(await partWithBlocks(part.id));
  } catch (error) {
    if (isPartNumberUniqueError(error) && req.body.partNumber !== undefined) {
      const existing = await StoryPart.findOne({
        where: { storyId: Number(req.params.id), partNumber: req.body.partNumber }
      });
      if (existing) return next(partNumberConflict(existing));
    }
    next(error);
  }
});

router.patch('/admin/content/parts/:id', ...contentEditors, validateBody(schemas.partSchema.partial()), async (req, res, next) => {
  try {
    const part = await StoryPart.findByPk(parseId(req.params.id, 'Partie'));
    if (!part) return res.status(404).json({ message: 'Partie introuvable.' });
    if (req.body.partNumber !== undefined && req.body.partNumber !== part.partNumber) {
      const existing = await StoryPart.findOne({
        where: { storyId: part.storyId, partNumber: req.body.partNumber }
      });
      if (existing) throw partNumberConflict(existing);
    }
    const { blocks, ...rest } = req.body;
    const nextStatus = rest.status || part.status;
    const becomesUpcoming = nextStatus === 'coming_soon';
    if (becomesUpcoming && part.status !== 'coming_soon') {
      const other = await StoryPart.findOne({ where: { storyId: part.storyId, status: 'coming_soon', id: { [Op.ne]: part.id } } });
      if (other) {
        return res.status(409).json({ message: 'Cette histoire a déjà une partie à venir.', code: 'UPCOMING_PART_EXISTS' });
      }
      // A published story must keep at least one readable part.
      const owner = await Story.findByPk(part.storyId);
      const publishedCount = await StoryPart.count({ where: { storyId: part.storyId, status: 'published' } });
      if (owner?.status === 'published' && publishedCount <= 1) {
        return res.status(409).json({
          message: 'Cette partie est la seule partie publiée : ajoutez une autre partie ou dépubliez l’histoire avant de la passer en « à venir ».',
          code: 'LAST_PUBLISHED_PART'
        });
      }
    }
    // Turning a part into a placeholder hides it, but its text is kept so it can
    // be published again later without retyping anything.
    const wasComingSoon = part.status === 'coming_soon';
    const content = becomesUpcoming ? part.content : resolvePartContent(rest, part.content);
    if (!becomesUpcoming && !content) {
      return res.status(422).json({
        message: 'Ajoutez au moins un bloc de texte arabe.',
        code: 'PART_CONTENT_REQUIRED',
        errors: [{ field: 'content', code: 'required', message: 'Ajoutez au moins un bloc de texte arabe.' }]
      });
    }
    await part.update({
      ...rest,
      content,
      endingHook: becomesUpcoming ? part.endingHook : (rest.endingHook ?? part.endingHook),
      translations: blocks ? syncPartTranslations(rest.translations ?? part.translations, blocks) : rest.translations
    });
    if (blocks && !becomesUpcoming) await syncPartBlocks(part, blocks);
    await renumberStoryParts(part.storyId);
    const story = await Story.findByPk(part.storyId);
    if (wasComingSoon && part.status === 'published') {
      // Arm the notification now, but queue it only when the story is published
      // again: this edit sends the story back to review, so the link would be dead.
      await part.update({ publishNotifiedAt: null });
    }
    await sendPublishedStoryBackToReview(req, story);
    await recordAudit(req, 'UPDATE_STORY_PART', 'StoryPart', part.id);
    res.json(await partWithBlocks(part.id));
  } catch (error) {
    if (isPartNumberUniqueError(error) && req.body.partNumber !== undefined) {
      const part = await StoryPart.findByPk(Number(req.params.id));
      const existing = part && await StoryPart.findOne({
        where: { storyId: part.storyId, partNumber: req.body.partNumber }
      });
      if (existing) return next(partNumberConflict(existing));
    }
    next(error);
  }
});

router.post('/admin/content/parts/:id/move', ...contentEditors, async (req, res, next) => {
  try {
    const partId = parseId(req.params.id, 'Partie');
    if (!['up', 'down'].includes(req.body.direction)) {
      return res.status(400).json({ message: 'Choisissez un déplacement valide.' });
    }
    const result = await sequelize.transaction(async (transaction) => {
      const part = await StoryPart.findByPk(partId, {
        transaction,
        lock: transaction.LOCK.UPDATE
      });
      if (!part) return null;
      const parts = await StoryPart.findAll({
        where: { storyId: part.storyId },
        order: [['partNumber', 'ASC']],
        transaction,
        lock: transaction.LOCK.UPDATE
      });
      const index = parts.findIndex((entry) => entry.id === part.id);
      const targetIndex = index + (req.body.direction === 'up' ? -1 : 1);
      if (index < 0 || targetIndex < 0 || targetIndex >= parts.length) {
        return { parts, storyId: part.storyId, changed: false };
      }
      [parts[index], parts[targetIndex]] = [parts[targetIndex], parts[index]];
      for (let position = 0; position < parts.length; position += 1) {
        await parts[position].update({ partNumber: -(position + 1) }, { transaction });
      }
      for (let position = 0; position < parts.length; position += 1) {
        await parts[position].update({ partNumber: position + 1 }, { transaction });
      }
      return { parts, storyId: part.storyId, changed: true };
    });
    if (!result) return res.status(404).json({ message: 'Partie introuvable.' });
    if (!result.changed) return res.json(result.parts);
    // Keep the upcoming placeholder after the last published part.
    const ordered = await renumberStoryParts(result.storyId);
    const story = await Story.findByPk(result.storyId);
    await sendPublishedStoryBackToReview(req, story);
    await recordAudit(req, 'REORDER_STORY_PARTS', 'StoryPart', Number(req.params.id), {
      direction: req.body.direction
    });
    res.json(ordered);
  } catch (error) {
    next(error);
  }
});

router.post('/admin/content/parts/:id/duplicate', ...contentEditors, async (req, res, next) => {
  try {
    const part = await StoryPart.findByPk(parseId(req.params.id, 'Partie'));
    if (!part) return res.status(404).json({ message: 'Partie introuvable.' });
    const nextPartNumber = (await StoryPart.max('partNumber', { where: { storyId: part.storyId } }) || 0) + 1;
    const duplicate = await StoryPart.create({
      storyId: part.storyId,
      partNumber: nextPartNumber,
      title: part.title,
      content: part.content,
      translations: part.translations,
      estimatedReadingMinutes: part.estimatedReadingMinutes,
      endingHook: part.endingHook,
      isFree: part.isFree,
      releaseAt: part.releaseAt,
      earlyAccessUntil: part.earlyAccessUntil
    });
    const story = await Story.findByPk(part.storyId);
    await sendPublishedStoryBackToReview(req, story);
    await recordAudit(req, 'DUPLICATE_STORY_PART', 'StoryPart', duplicate.id, {
      sourcePartId: part.id
    });
    res.status(201).json(duplicate);
  } catch (error) {
    next(error);
  }
});

router.get('/admin/content/parts/:id/impact', ...contentEditors, async (req, res, next) => {
  try {
    const part = await StoryPart.findByPk(parseId(req.params.id, 'Partie'));
    if (!part) return res.status(404).json({ message: 'Partie introuvable.' });
    const rows = await ReadingProgress.findAll({
      where: { storyId: part.storyId },
      attributes: ['userId', 'completedParts']
    });
    const completedBy = rows.filter((row) => completedIdSet(row).has(part.id)).length;
    const quizzes = await Quiz.count({ where: { partId: part.id } });
    res.json({ partId: part.id, completedBy, quizzes });
  } catch (error) {
    next(error);
  }
});

router.delete('/admin/content/parts/:id', ...contentEditors, async (req, res, next) => {
  try {
    const partId = parseId(req.params.id, 'Partie');
    const target = await StoryPart.findByPk(partId);
    if (!target) return res.status(404).json({ message: 'Partie introuvable.' });
    if (target.status !== 'coming_soon') {
      const owner = await Story.findByPk(target.storyId);
      const publishedCount = await StoryPart.count({ where: { storyId: target.storyId, status: 'published' } });
      if (owner?.status === 'published' && publishedCount <= 1) {
        return res.status(409).json({
          message: 'Cette partie est la seule partie publiée : ajoutez une autre partie ou dépubliez l’histoire avant de la supprimer.',
          code: 'LAST_PUBLISHED_PART'
        });
      }
    }
    const storyId = await sequelize.transaction(async (transaction) => {
      const part = await StoryPart.findByPk(partId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!part) return null;
      await Quiz.destroy({ where: { partId }, transaction });
      await part.destroy({ transaction });
      await renumberStoryParts(part.storyId, transaction);
      return part.storyId;
    });
    if (!storyId) return res.status(404).json({ message: 'Partie introuvable.' });
    const story = await Story.findByPk(storyId);
    await sendPublishedStoryBackToReview(req, story);
    await recordAudit(req, 'DELETE_STORY_PART', 'StoryPart', partId, { storyId });
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

router.post('/admin/content/stories/:id/videos', ...contentEditors, rejectEditorVideoStatusOnCreate, validateBody(schemas.videoSchema), async (req, res, next) => {
  try {
    const storyId = parseId(req.params.id, 'Histoire');
    if (!await Story.findByPk(storyId)) return res.status(404).json({ message: 'Histoire introuvable.' });
    if (req.body.partId && !await StoryPart.findOne({ where: { id: req.body.partId, storyId } })) {
      return res.status(400).json({ message: 'La partie vidéo ne correspond pas à cette histoire.' });
    }
    if (req.body.mediaAssetId) {
      const mediaAsset = await MediaAsset.findByPk(req.body.mediaAssetId);
      if (!mediaAsset || mediaAsset.mediaType !== 'video' || !mediaAsset.storageKey || mediaAsset.metadata?.uploadPending) {
        return res.status(400).json({ message: 'Le fichier vidéo sélectionné est introuvable ou incomplet.' });
      }
      if (mediaAsset.storyId && mediaAsset.storyId !== storyId) {
        return res.status(400).json({ message: 'Le fichier vidéo est déjà associé à une autre histoire.' });
      }
      await mediaAsset.update({ storyId, partId: req.body.partId || null });
    }
    const video = await StoryVideo.create({ ...req.body, storyId, authorId: req.user.id, status: 'draft' });
    await recordAudit(req, 'CREATE_STORY_VIDEO', 'StoryVideo', video.id, { storyId });
    res.status(201).json(video);
  } catch (error) {
    next(error);
  }
});

router.patch('/admin/content/videos/:id', ...contentEditors, validateBody(schemas.videoUpdateSchema), async (req, res, next) => {
  try {
    const video = await StoryVideo.findByPk(parseId(req.params.id, 'Vidéo'));
    if (!video) return res.status(404).json({ message: 'Vidéo introuvable.' });
    if (req.body.status !== undefined && !isAdministrator(req.user)) {
      return res.status(403).json({
        message: 'La publication et le changement de statut des vidéos sont réservés aux administrateurs. Utilisez la soumission en révision.',
        code: 'STATUS_ACTION_REQUIRED'
      });
    }
    if (req.body.partId &&
      !await StoryPart.findOne({ where: { id: req.body.partId, storyId: video.storyId } })) {
      return res.status(400).json({ message: 'La partie vidéo ne correspond pas à cette histoire.' });
    }
    if (req.body.mediaAssetId) {
      const mediaAsset = await MediaAsset.findByPk(req.body.mediaAssetId);
      if (!mediaAsset || mediaAsset.mediaType !== 'video' || !mediaAsset.storageKey || mediaAsset.metadata?.uploadPending) {
        return res.status(400).json({ message: 'Le fichier vidéo sélectionné est introuvable ou incomplet.' });
      }
      if (mediaAsset.storyId && mediaAsset.storyId !== video.storyId) {
        return res.status(400).json({ message: 'Le fichier vidéo est déjà associé à une autre histoire.' });
      }
      await mediaAsset.update({ storyId: video.storyId, partId: req.body.partId || video.partId });
    }
    const videoUrl = req.body.videoUrl === undefined ? video.videoUrl : req.body.videoUrl;
    const mediaAssetId = req.body.mediaAssetId === undefined ? video.mediaAssetId : req.body.mediaAssetId;
    if (!videoUrl && !mediaAssetId) {
      return res.status(400).json({ message: 'Un fichier vidéo ou un lien YouTube/Vimeo est requis.' });
    }
    await video.update(req.body);
    const story = await Story.findByPk(video.storyId);
    await sendPublishedStoryBackToReview(req, story);
    await recordAudit(req, 'UPDATE_STORY_VIDEO', 'StoryVideo', video.id);
    res.json(video);
  } catch (error) {
    next(error);
  }
});

router.get('/admin/content/videos', ...contentEditors, async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const where = {};
    if (req.query.status) where.status = req.query.status;
    if (req.query.storyId) where.storyId = parseId(req.query.storyId, 'Histoire');
    const query = String(req.query.q || '').trim();
    if (query) {
      where[Op.or] = [
        { title: { [Op.like]: `%${query}%` } },
        { '$story.title$': { [Op.like]: `%${query}%` } }
      ];
    }
    const result = await StoryVideo.findAndCountAll({
      where,
      include: [{
        model: Story,
        as: 'story',
        attributes: ['id', 'title', 'slug']
      }],
      order: [['updatedAt', 'DESC']],
      limit,
      offset: (page - 1) * limit,
      distinct: true
    });
    res.json({ items: result.rows, total: result.count, page, limit });
  } catch (error) {
    next(error);
  }
});

/**
 * Une vidéo est publiable soit par un lien externe (`videoUrl`), soit par un
 * fichier vidéo téléversé (`mediaAssetId`). Dans le second cas, le média doit
 * encore exister, être complet et appartenir à la même histoire.
 */
async function videoHasPlayableSource(video) {
  if (video.videoUrl) return true;
  if (!video.mediaAssetId) return false;
  const mediaAsset = video.mediaAsset || await MediaAsset.findByPk(video.mediaAssetId);
  if (!mediaAsset || mediaAsset.mediaType !== 'video' || !mediaAsset.storageKey || mediaAsset.metadata?.uploadPending) {
    return false;
  }
  if (mediaAsset.storyId && Number(mediaAsset.storyId) !== Number(video.storyId)) {
    return false;
  }
  return true;
}

router.post('/admin/content/videos/:id/submit-review', ...contentEditors, async (req, res, next) => {
  try {
    const video = await StoryVideo.findByPk(parseId(req.params.id, 'Vidéo'));
    if (!video) return res.status(404).json({ message: 'Vidéo introuvable.' });
    if (!video.title?.trim() || !video.depictionPolicyConfirmed || !await videoHasPlayableSource(video)) {
      return res.status(409).json({ message: 'Le titre arabe, la vidéo et la validation de la politique de représentation sont requis.' });
    }
    video.status = 'in_review';
    video.rejectionReason = null;
    await video.save();
    await recordAudit(req, 'SUBMIT_STORY_VIDEO_FOR_REVIEW', 'StoryVideo', video.id);
    res.json(video);
  } catch (error) {
    next(error);
  }
});

router.post('/admin/content/videos/:id/review', ...publishers, validateBody(schemas.reviewSchema), async (req, res, next) => {
  try {
    const video = await StoryVideo.findByPk(parseId(req.params.id, 'Vidéo'));
    if (!video) return res.status(404).json({ message: 'Vidéo introuvable.' });
    if (!['draft', 'rejected', 'in_review'].includes(video.status)) return res.status(409).json({ message: 'La vidéo doit être en brouillon, rejetée ou en révision.' });
    const rejected = req.body.decision === 'rejected';
    if (rejected && !req.body.comments.trim()) return res.status(400).json({ message: 'Un commentaire est obligatoire pour rejeter une vidéo.' });
    const nextStatus = req.body.decision === 'approved' ? 'published' : req.body.decision === 'return_to_draft' ? 'draft' : 'rejected';
    if (nextStatus === 'published' && !await videoHasPlayableSource(video)) {
      return res.status(409).json({ message: 'Une vidéo doit avoir un fichier ou une URL avant sa publication.' });
    }
    video.status = nextStatus;
    video.reviewedBy = req.user.id;
    video.reviewedAt = new Date();
    video.rejectionReason = rejected ? req.body.comments.trim() : null;
    await video.save();
    await recordAudit(req, `STORY_VIDEO_${video.status.toUpperCase()}`, 'StoryVideo', video.id, { comments: req.body.comments || null });
    res.json(video);
  } catch (error) {
    next(error);
  }
});

router.get('/admin/content/quizzes', ...contentEditors, async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const where = {};
    if (req.query.status) where.status = req.query.status;
    if (req.query.storyId) where.storyId = parseId(req.query.storyId, 'Histoire');
    if (req.query.search) {
      const search = `%${String(req.query.search).trim().slice(0, 100)}%`;
      where[Op.or] = [{ title: { [Op.like]: search } }, { slug: { [Op.like]: search } }];
    }
    const result = await Quiz.findAndCountAll({
      where,
      include: [
        { model: Story, as: 'story', attributes: ['id', 'title', 'slug'] },
        { model: StoryPart, as: 'part', attributes: ['id', 'partNumber', 'title'] }
      ],
      order: [['updatedAt', 'DESC']],
      limit,
      offset: (page - 1) * limit,
      distinct: true
    });
    res.json({ items: result.rows, total: result.count, page, limit });
  } catch (error) {
    next(error);
  }
});

router.post('/admin/content/quizzes/:id/questions', ...contentEditors, validateBody(schemas.questionSchema), async (req, res, next) => {
  try {
    const quiz = await Quiz.findByPk(parseId(req.params.id, 'Quiz'));
    if (!quiz) return res.status(404).json({ message: 'Quiz introuvable.' });
    const count = await Question.count({ where: { quizId: quiz.id } });
    if (count >= 100) return res.status(409).json({ message: 'Un quiz ne peut pas contenir plus de 100 questions.' });
    const { question: values, answerOptions } = questionRecordValues(req.body, quiz.id, count);
    const question = await sequelize.transaction(async (transaction) => {
      const created = await Question.create(values, { transaction });
      await QuizOption.bulkCreate(answerOptions.map((option, index) => ({
        questionId: created.id,
        text: option.translations?.ar || option.text,
        translations: option.translations || { ar: option.text },
        isCorrect: Boolean(option.isCorrect),
        sortOrder: option.sortOrder ?? index
      })), { transaction });
      quiz.status = 'draft';
      quiz.validationStatus = 'draft';
      await quiz.save({ transaction });
      return created;
    });
    await recordAudit(req, 'CREATE_QUIZ_QUESTION', 'Question', question.id, { quizId: quiz.id });
    res.status(201).json(question);
  } catch (error) {
    next(error);
  }
});

router.get('/admin/content/quizzes/:id', ...contentEditors, async (req, res, next) => {
  try {
    const quiz = await Quiz.findByPk(parseId(req.params.id, 'Quiz'), {
      include: [{ model: Story, as: 'story', attributes: ['id', 'title', 'slug'] }, quizQuestionInclude()]
    });
    if (!quiz) return res.status(404).json({ message: 'Quiz introuvable.' });
    res.json(quiz);
  } catch (error) {
    next(error);
  }
});

router.get('/admin/content/quizzes/:id/stats', ...contentEditors, async (req, res, next) => {
  try {
    const quiz = await Quiz.findByPk(parseId(req.params.id, 'Quiz'), {
      include: [quizQuestionInclude()]
    });
    if (!quiz) return res.status(404).json({ message: 'Quiz introuvable.' });
    const attempts = await QuizAttempt.findAll({
      where: { quizId: quiz.id, completedAt: { [Op.ne]: null } },
      attributes: ['answers', 'score', 'passed']
    });
    const hardestQuestions = quiz.questions.map((question) => {
      const options = question.answerOptions || [];
      const correctIds = options.filter((option) => option.isCorrect).map((option) => String(option.id)).sort();
      const responses = attempts.filter((attempt) => {
        const answer = attempt.answers?.[question.id] ?? attempt.answers?.[String(question.id)];
        return answer !== undefined;
      });
      const correct = responses.filter((attempt) => {
        const answer = attempt.answers?.[question.id] ?? attempt.answers?.[String(question.id)];
        const selected = (Array.isArray(answer) ? answer : [answer]).map(String).sort();
        return selected.length === correctIds.length && selected.every((id, index) => id === correctIds[index]);
      }).length;
      return {
        questionId: question.id,
        text: question.text,
        attempts: responses.length,
        correctRate: responses.length ? Math.round((correct / responses.length) * 100) : null
      };
    }).sort((left, right) => (left.correctRate ?? 101) - (right.correctRate ?? 101)).slice(0, 5);
    res.json({
      attempts: attempts.length,
      averageScore: attempts.length
        ? Math.round(attempts.reduce((sum, attempt) => sum + Number(attempt.score || 0), 0) / attempts.length)
        : null,
      passRate: attempts.length
        ? Math.round((attempts.filter((attempt) => attempt.passed).length / attempts.length) * 100)
        : null,
      hardestQuestions
    });
  } catch (error) {
    next(error);
  }
});

router.post('/admin/content/quizzes', ...contentEditors, validateBody(schemas.quizContentSchema), async (req, res, next) => {
  try {
    const { questions, ...input } = req.body;
    const story = await Story.findByPk(input.storyId);
    if (!story) return res.status(404).json({ message: 'Histoire introuvable.' });
    if (input.partId && !await StoryPart.findOne({ where: { id: input.partId, storyId: input.storyId } })) {
      return res.status(400).json({ message: 'La partie ne correspond pas à cette histoire.' });
    }
    const translations = input.translations || { ar: { title: input.title, description: input.description || '' } };
    const title = translations.ar?.title || input.title;
    const slug = await availableSlug(
      (candidate) => assertUniqueQuizSlug(candidate),
      contentSlug(input.slug, translations.en?.title || title, translations)
    );
    const quiz = await sequelize.transaction(async (transaction) => {
      const created = await Quiz.create({
        ...input,
        title,
        description: translations.ar?.description || input.description || '',
        translations,
        slug,
        status: 'draft',
        validationStatus: 'draft',
        authorId: req.user.id
      }, { transaction });
      await saveQuizQuestions(created.id, questions, transaction);
      return created;
    });
    await recordAudit(req, 'CREATE_QUIZ', 'Quiz', quiz.id, { storyId: story.id });
    res.status(201).json(quiz);
  } catch (error) {
    next(error);
  }
});

router.post('/admin/content/stories/:id/quizzes', ...contentEditors, validateBody(schemas.quizSchema), async (req, res, next) => {
  try {
    const storyId = parseId(req.params.id, 'Histoire');
    const story = await Story.findByPk(storyId);
    if (!story) return res.status(404).json({ message: 'Histoire introuvable.' });
    const partId = req.body.partId == null ? null : req.body.partId;
    if (partId && !await StoryPart.findOne({ where: { id: partId, storyId } })) {
      return res.status(400).json({ message: 'La partie ne correspond pas à cette histoire.' });
    }
    const translations = req.body.translations || { ar: { title: req.body.title, description: req.body.description || '' } };
    const slug = await availableSlug(
      (candidate) => assertUniqueQuizSlug(candidate),
      contentSlug(req.body.slug, translations.en?.title || req.body.title, translations)
    );
    const quiz = await Quiz.create({
      ...req.body,
      title: translations.ar?.title || req.body.title,
      description: translations.ar?.description || req.body.description || '',
      translations,
      slug,
      storyId,
      status: 'draft',
      validationStatus: 'draft',
      authorId: req.user.id
    });
    await recordAudit(req, 'CREATE_QUIZ', 'Quiz', quiz.id, { storyId });
    res.status(201).json(quiz);
  } catch (error) {
    next(error);
  }
});

router.patch('/admin/content/quizzes/:id', ...contentEditors, validateBody(schemas.quizContentSchema), async (req, res, next) => {
  try {
    const quizId = parseId(req.params.id, 'Quiz');
    const quiz = await Quiz.findByPk(quizId);
    if (!quiz) return res.status(404).json({ message: 'Quiz introuvable.' });
    const { questions, ...input } = req.body;
    const story = await Story.findByPk(input.storyId);
    if (!story) return res.status(404).json({ message: 'Histoire introuvable.' });
    if (input.partId && !await StoryPart.findOne({ where: { id: input.partId, storyId: input.storyId } })) {
      return res.status(400).json({ message: 'La partie ne correspond pas à cette histoire.' });
    }
    const translations = input.translations || quiz.translations || { ar: { title: input.title, description: input.description || '' } };
    const title = translations.ar?.title || input.title;
    const slug = contentSlug(input.slug, translations.en?.title || title, translations);
    await assertUniqueQuizSlug(slug, quiz.id);
    await sequelize.transaction(async (transaction) => {
      await quiz.update({
        ...input,
        title,
        description: translations.ar?.description || input.description || '',
        translations,
        slug,
        status: 'draft',
        validationStatus: 'draft',
        rejectionReason: null
      }, { transaction });
      await saveQuizQuestions(quiz.id, questions, transaction);
    });
    await recordAudit(req, 'UPDATE_QUIZ', 'Quiz', quiz.id);
    res.json(await Quiz.findByPk(quiz.id, { include: [quizQuestionInclude()] }));
  } catch (error) {
    next(error);
  }
});

router.post('/admin/content/quizzes/:id/submit-review', ...contentEditors, async (req, res, next) => {
  try {
    const quiz = await Quiz.findByPk(parseId(req.params.id, 'Quiz'), {
      include: [quizQuestionInclude()]
    });
    if (!quiz) return res.status(404).json({ message: 'Quiz introuvable.' });
    const missing = quizSubmissionRequirements(quiz, quiz.questions);
    if (missing.length) {
      return res.status(422).json({
        message: 'Le quiz ne peut pas être envoyé en révision.',
        code: 'VALIDATION_FAILED',
        requirements: missing,
        errors: quizSubmissionErrors(quiz, quiz.questions)
      });
    }
    await assertUniqueQuizSlug(quiz.slug, quiz.id);
    quiz.status = 'in_review';
    quiz.validationStatus = 'draft';
    quiz.rejectionReason = null;
    await quiz.save();
    await recordAudit(req, 'QUIZ_SUBMITTED_FOR_REVIEW', 'Quiz', quiz.id);
    res.json(quiz);
  } catch (error) {
    next(error);
  }
});

router.post('/admin/content/quizzes/:id/review', ...publishers, validateBody(schemas.quizReviewSchema), async (req, res, next) => {
  try {
    const quiz = await Quiz.findByPk(parseId(req.params.id, 'Quiz'), {
      include: [quizQuestionInclude()]
    });
    if (!quiz) return res.status(404).json({ message: 'Quiz introuvable.' });
    if (quiz.status !== 'in_review') return res.status(409).json({ message: 'Seuls les quiz en révision peuvent être examinés.' });
    if (req.body.decision === 'approved' && quiz.authorId === req.user.id) {
      return res.status(403).json({ message: 'Vous ne pouvez pas approuver votre propre quiz.' });
    }
    if (req.body.decision === 'approved') {
      const missing = quizSubmissionRequirements(quiz, quiz.questions);
      if (missing.length) {
        return res.status(422).json({
          message: 'Le quiz ne peut pas être publié.',
          code: 'VALIDATION_FAILED',
          requirements: missing,
          errors: quizSubmissionErrors(quiz, quiz.questions)
        });
      }
      quiz.status = 'published';
      quiz.validationStatus = 'validated';
      quiz.publishedAt = quiz.publishedAt || new Date();
      quiz.rejectionReason = null;
    } else if (req.body.decision === 'rejected') {
      quiz.status = 'rejected';
      quiz.validationStatus = 'draft';
      quiz.rejectionReason = req.body.comments;
    } else {
      quiz.status = 'draft';
      quiz.validationStatus = 'draft';
      quiz.rejectionReason = null;
    }
    quiz.reviewedBy = req.user.id;
    quiz.reviewedAt = new Date();
    await quiz.save();
    await recordAudit(req, `QUIZ_${quiz.status.toUpperCase()}`, 'Quiz', quiz.id, { comments: req.body.comments || null });
    res.json(quiz);
  } catch (error) {
    next(error);
  }
});

router.post('/admin/content/quizzes/:id/unpublish', ...publishers, async (req, res, next) => {
  try {
    const quiz = await Quiz.findByPk(parseId(req.params.id, 'Quiz'));
    if (!quiz || quiz.status !== 'published') return res.status(404).json({ message: 'Quiz publié introuvable.' });
    quiz.status = 'archived';
    quiz.validationStatus = 'draft';
    await quiz.save();
    await recordAudit(req, 'QUIZ_UNPUBLISHED', 'Quiz', quiz.id);
    res.json(quiz);
  } catch (error) {
    next(error);
  }
});

router.post('/admin/content/quizzes/:id/duplicate', ...contentEditors, async (req, res, next) => {
  try {
    const source = await Quiz.findByPk(parseId(req.params.id, 'Quiz'), { include: [quizQuestionInclude()] });
    if (!source) return res.status(404).json({ message: 'Quiz introuvable.' });
    const slugBase = source.slug.slice(0, 240);
    let slug = `${slugBase}-copy`;
    let suffix = 2;
    while (await Quiz.findOne({ where: { slug } }) || await Story.findOne({ where: { slug } }) ||
      await Collection.findOne({ where: { slug } }) || await Book.findOne({ where: { slug } })) {
      slug = `${slugBase}-copy-${suffix++}`;
    }
    const duplicate = await sequelize.transaction(async (transaction) => {
      const attributes = Object.keys(Quiz.rawAttributes).filter((key) =>
        !['id', 'createdAt', 'updatedAt'].includes(key)
      );
      const values = Object.fromEntries(attributes.map((key) => [key, source.get(key)]));
      const created = await Quiz.create({
        ...values,
        slug,
        status: 'draft',
        validationStatus: 'draft',
        authorId: req.user.id,
        reviewedBy: null,
        reviewedAt: null,
        publishedAt: null,
        rejectionReason: null
      }, { transaction });
      await saveQuizQuestions(created.id, source.questions.map((question) => ({
        ...question.toJSON(),
        id: undefined,
        answerOptions: question.answerOptions.map((option) => {
          const { id: _optionId, ...optionValues } = option.toJSON();
          return optionValues;
        })
      })), transaction);
      return created;
    });
    await recordAudit(req, 'DUPLICATE_QUIZ', 'Quiz', duplicate.id, { sourceQuizId: source.id });
    res.status(201).json(duplicate);
  } catch (error) {
    next(error);
  }
});

router.delete('/admin/content/quizzes/:id', ...contentEditors, async (req, res, next) => {
  try {
    const quiz = await Quiz.findByPk(parseId(req.params.id, 'Quiz'));
    if (!quiz) return res.status(404).json({ message: 'Quiz introuvable.' });
    if (quiz.status === 'published' || quiz.publishedAt) {
      return res.status(409).json({ message: 'Un quiz déjà publié ne peut pas être supprimé.' });
    }
    if (await QuizAttempt.count({ where: { quizId: quiz.id } })) {
      return res.status(409).json({ message: 'Un quiz ayant des tentatives ne peut pas être supprimé.' });
    }
    await quiz.destroy();
    await recordAudit(req, 'DELETE_QUIZ', 'Quiz', quiz.id);
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

/**
 * `availabilityMode` decides the base format: an e-book-only book is an e-book,
 * a "both" book keeps its printed data (price, stock, weight) and may add PDFs.
 */
function normalizeBookAvailability(fields, current = {}) {
  const values = { ...fields };
  const requestedMode = values.availabilityMode
    ?? current.availabilityMode
    ?? (values.format === 'ebook' || current.format === 'ebook' ? 'digital_only' : 'both');
  values.availabilityMode = ['digital_only', 'print_only'].includes(requestedMode) ? requestedMode : 'both';
  values.format = baseFormatFor(values.availabilityMode);
  if (values.availabilityMode === 'digital_only') {
    values.stockQuantity = null;
    values.isReturnable = false;
    values.weightGrams = null;
    values.returnWindowDays = null;
  }
  // A printed-only book never sells its PDFs, even if files were uploaded earlier.
  if (values.availabilityMode === 'print_only') values.digitalPrice = null;
  return values;
}

const BOOK_ADMIN_ONLY_FIELDS = [
  'price',
  'digitalPrice',
  'currency',
  'stockQuantity',
  'isReturnable',
  'returnWindowDays',
  'shippingCountries',
  'shippingFees',
  'shippingFreeOver',
  'fileStorageKey',
  'previewFileKey',
  'availabilityMode',
  'format'
];

const BOOK_NUMERIC_FIELDS = new Set([
  'price', 'digitalPrice', 'stockQuantity', 'returnWindowDays', 'shippingFreeOver'
]);

function sameShippingCountries(current, next) {
  const normalize = (value) => (Array.isArray(value)
    ? value.map((code) => String(code).trim().toUpperCase()).sort()
    : []);
  return JSON.stringify(normalize(current)) === JSON.stringify(normalize(next));
}

function sameShippingFees(current, next) {
  const normalize = (value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value)
      .map(([country, fee]) => [String(country).trim().toUpperCase(), Number(fee)])
      .sort(([left], [right]) => left.localeCompare(right)));
  };
  return JSON.stringify(normalize(current)) === JSON.stringify(normalize(next));
}

function sameStoredBookValue(field, current, next) {
  if (next === undefined) return true;
  if (current === null || current === undefined) return next === null || next === '';
  if (BOOK_NUMERIC_FIELDS.has(field)) return Number(current) === Number(next);
  if (field === 'isReturnable') return Boolean(current) === Boolean(next);
  if (field === 'currency') return String(current).trim().toUpperCase() === String(next).trim().toUpperCase();
  if (field === 'shippingCountries') return sameShippingCountries(current, next);
  if (field === 'shippingFees') return sameShippingFees(current, next);
  return String(current) === String(next);
}

function changedAdminOnlyBookFields(book, body) {
  return BOOK_ADMIN_ONLY_FIELDS.filter((field) =>
    body[field] !== undefined && !sameStoredBookValue(field, book[field], body[field])
  );
}

// `bookFiles` n'est pas dans le schéma (Zod le retirerait) : on le contrôle
// avant validation pour refuser explicitement une tentative d'écriture.
function rejectEditorBookFiles(req, res, next) {
  if (!isAdministrator(req.user) && req.body?.bookFiles !== undefined) {
    return res.status(403).json({
      message: 'La modification des fichiers PDF est réservée aux administrateurs.',
      code: 'ADMIN_ROLE_REQUIRED',
      fields: ['bookFiles']
    });
  }
  next();
}

// Un éditeur peut créer un livre, mais uniquement comme brouillon sûr :
// prix à 0, aucun fichier PDF et aucune publication. Les champs envoyés par
// le client sont conservés pour le contenu éditorial et écrasés pour le reste.
const EDITOR_BOOK_SAFE_CREATE_VALUES = {
  availabilityMode: 'digital_only',
  currency: 'EUR',
  price: 0,
  digitalPrice: 0,
  stockQuantity: null,
  isReturnable: false,
  returnWindowDays: null,
  shippingCountries: [],
  shippingFees: {},
  shippingFreeOver: null,
  fileStorageKey: null,
  previewFileKey: null,
  bookFiles: null
};

function sanitizeEditorBookCreate(user, fields) {
  if (isAdministrator(user)) return fields;
  return { ...fields, ...EDITOR_BOOK_SAFE_CREATE_VALUES };
}

/** A printed destination without a fee would ship for free: refuse to save it. */
function assertShippingFeesComplete(fields) {
  const missing = shippingCountriesWithoutFee(fields);
  if (!missing.length) return;
  // 409 (not 422) so the API keeps this specific code and message instead of
  // the generic validation error.
  const error = new Error(`Tarif de livraison manquant pour : ${missing.join(', ')}.`);
  error.status = 409;
  error.code = 'SHIPPING_FEE_MISSING';
  error.missing = missing;
  throw error;
}

router.get('/admin/content/books', ...contentEditors, async (req, res, next) => {
  try {
    res.json(await Book.findAll({ order: [['createdAt', 'DESC']] }));
  } catch (error) {
    next(error);
  }
});

router.post('/admin/content/books', ...contentEditors, validateBody(schemas.bookSchema), async (req, res, next) => {
  try {
    const slug = await availableSlug(
      (candidate) => assertUniqueSlug(Book, candidate),
      contentSlug(req.body.slug, req.body.title, req.body.translations)
    );
    const bookFields = normalizeBookAvailability(sanitizeEditorBookCreate(req.user, { ...req.body }));
    assertShippingFeesComplete(bookFields);
    delete bookFields.isPublished;
    const book = await Book.create({ ...bookFields, slug, isPublished: false, status: 'draft' });
    await recordAudit(req, 'CREATE_BOOK', 'Book', book.id);
    res.status(201).json(book);
  } catch (error) {
    next(error);
  }
});

router.patch('/admin/content/books/:id', ...contentEditors, rejectEditorBookFiles, validateBody(schemas.bookSchema.partial()), async (req, res, next) => {
  try {
    const book = await Book.findByPk(parseId(req.params.id, 'Livre'));
    if (!book) return res.status(404).json({ message: 'Livre introuvable.' });
    // Un éditeur peut corriger le contenu, pas les conditions commerciales ni
    // le fichier PDF. Les champs renvoyés à l'identique par le formulaire
    // restent acceptés pour ne pas bloquer une simple correction de texte.
    if (!isAdministrator(req.user)) {
      const restricted = changedAdminOnlyBookFields(book, req.body);
      if (restricted.length) {
        return res.status(403).json({
          message: 'La modification des prix, des conditions commerciales, des formats de vente et des fichiers PDF est réservée aux administrateurs.',
          code: 'ADMIN_ROLE_REQUIRED',
          fields: restricted
        });
      }
    }
    const values = normalizeBookAvailability({ ...req.body }, book);
    assertShippingFeesComplete({ ...book.toJSON(), ...values });
    if (values.status !== undefined || values.isPublished !== undefined) {
      return res.status(403).json({ message: 'Utilisez les actions de publication du tableau de bord.', code: 'STATUS_ACTION_REQUIRED' });
    }
    if (values.slug !== undefined || values.title !== undefined || values.translations !== undefined) {
      values.slug = contentSlug(values.slug || book.slug, values.title || book.title, values.translations || book.translations);
      if (values.slug !== book.slug && book.publishedAt) {
        return res.status(409).json({ message: 'Le slug ne peut plus être modifié après la première publication.', code: 'SLUG_LOCKED' });
      }
      await assertUniqueSlug(Book, values.slug, book.id);
    }
    await book.update(values);
    await recordAudit(req, 'UPDATE_BOOK', 'Book', book.id);
    res.json(book);
  } catch (error) {
    next(error);
  }
});

router.delete('/admin/content/books/:id', ...contentEditors, async (req, res, next) => {
  try {
    const book = await Book.findByPk(parseId(req.params.id, 'Livre'));
    if (!book) return res.status(404).json({ message: 'Livre introuvable.' });
    if (book.status === 'published' || book.publishedAt || book.isPublished) {
      return res.status(409).json({ message: 'Un livre déjà publié ne peut pas être supprimé. Dépubliez-le ou archivez-le.' });
    }
    if (await StoreOrderItem.count({ where: { bookId: book.id } })) {
      return res.status(409).json({ message: 'Ce livre est référencé dans l’historique des commandes et ne peut pas être supprimé.' });
    }
    await recordAudit(req, 'DELETE_BOOK', 'Book', book.id, { slug: book.slug });
    await deleteBookWithMedia(book);
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

router.post('/admin/content/books/:id/publish', ...publishers, async (req, res, next) => {
  try {
    const book = await Book.findByPk(parseId(req.params.id, 'Livre'));
    if (!book) return res.status(404).json({ message: 'Livre introuvable.' });
    const missing = [];
    if (!book.title?.trim()) missing.push('Arabic title');
    if (availabilityModeOf(book) === 'digital_only' && !availableBookLanguages(book).length) missing.push('PDF file');
    await assertUniqueSlug(Book, book.slug, book.id).catch((error) => {
      if (error.code === 'SLUG_CONFLICT') missing.push('unique slug');
      else throw error;
    });
    if (missing.length) {
      return res.status(409).json({
        message: `Publication impossible. Éléments manquants : ${missing.join(', ')}.`,
        code: 'PUBLISH_REQUIREMENTS',
        missing
      });
    }
    book.status = 'published';
    book.isPublished = true;
    book.publishedAt = book.publishedAt || new Date();
    await book.save();
    await recordAudit(req, 'BOOK_PUBLISHED', 'Book', book.id);
    res.json(book);
  } catch (error) {
    next(error);
  }
});

router.post('/admin/content/books/:id/unpublish', ...publishers, async (req, res, next) => {
  try {
    const book = await Book.findByPk(parseId(req.params.id, 'Livre'));
    if (!book || book.status !== 'published') return res.status(404).json({ message: 'Livre publié introuvable.' });
    book.status = 'draft';
    book.isPublished = false;
    await book.save();
    await recordAudit(req, 'BOOK_UNPUBLISHED', 'Book', book.id);
    res.json(book);
  } catch (error) {
    next(error);
  }
});

router.post('/admin/content/books/:id/archive', ...publishers, async (req, res, next) => {
  try {
    const book = await Book.findByPk(parseId(req.params.id, 'Livre'));
    if (!book) return res.status(404).json({ message: 'Livre introuvable.' });
    book.status = 'archived';
    book.isPublished = false;
    await book.save();
    await recordAudit(req, 'BOOK_ARCHIVED', 'Book', book.id);
    res.json(book);
  } catch (error) {
    next(error);
  }
});

// Multer only caps the transport; the per-kind limit lives in processStoryImage
// (5 MB for covers, 8 MB for in-story illustrations).
const publicImageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 1 },
  fileFilter(_req, file, callback) {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      const error = new Error('Formats acceptés : JPG, PNG ou WebP.');
      error.status = 422;
      error.code = 'INVALID_IMAGE';
      return callback(error);
    }
    return callback(null, true);
  }
});

router.post('/admin/content/images', ...contentEditors, blockImageRateLimit, publicImageUpload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(422).json({ message: 'Aucune image reçue.' });
    const kind = req.body.role === 'hero' ? 'hero' : req.body.role === 'block' ? 'block' : 'cover';
    // L'entité et son identifiant, quand l'appelant les fournit, rangent les
    // fichiers sous covers/<entité>/<id>/ ; `storageSegments` écarte toute
    // valeur non sûre et retombe alors sur le rangement à plat.
    const result = await processStoryImage(req.file.buffer, {
      kind,
      entity: req.body.entity,
      entityId: req.body.entityId
    });
    await recordAudit(req, 'UPLOAD_PUBLIC_IMAGE', 'MediaImage', null, {
      kind,
      bytes: req.file.size,
      width: result.width
    });
    res.status(201).json(result);
  } catch (error) {
    if (error.code === 'INVALID_IMAGE' || error.code === 'IMAGE_TOO_LARGE' ||
      error.code === 'IMAGE_TOO_SMALL') {
      return res.status(error.status || 422).json({
        message: error.message,
        code: error.code,
        errors: [{ field: 'file', code: error.code.toLowerCase(), message: error.message }]
      });
    }
    next(error);
  }
});

router.post('/admin/content/media', ...contentEditors, validateBody(schemas.mediaSchema), async (req, res, next) => {
  try {
    if (req.body.storageKey && !isAdministrator(req.user)) {
      return res.status(403).json({
        message: 'L’association d’un fichier privé existant est réservée aux administrateurs.',
        code: 'ADMIN_ROLE_REQUIRED'
      });
    }
    if (!isAdministrator(req.user) && (req.body.mediaType === 'ebook' || req.body.bookId)) {
      return res.status(403).json({
        message: 'La gestion des médias d’un livre (ebook compris) est réservée aux administrateurs.',
        code: 'ADMIN_ROLE_REQUIRED'
      });
    }
    let targetStoryId = req.body.storyId || null;
    if (req.body.partId) {
      const part = await StoryPart.findByPk(req.body.partId);
      if (!part || req.body.storyId && part.storyId !== req.body.storyId) {
        return res.status(400).json({ message: 'La partie sélectionnée ne correspond pas à l’histoire indiquée.' });
      }
      targetStoryId = targetStoryId || part.storyId;
    }
    if (req.body.storyId && !await Story.findByPk(req.body.storyId)) {
      return res.status(400).json({ message: 'Histoire introuvable.' });
    }
    if (req.body.bookId) {
      const book = await Book.findByPk(req.body.bookId);
      if (!book) return res.status(400).json({ message: 'Livre introuvable.' });
      if (req.body.mediaType === 'ebook' && !hasDigitalFormat(book)) {
        return res.status(400).json({ message: 'Un fichier ebook ne peut être rattaché qu’à un livre numérique.' });
      }
    }
    const media = await MediaAsset.create({ ...req.body, uploadedBy: req.user.id });
    // Un média ajouté par un éditeur à une histoire publiée exige une nouvelle
    // validation avant d’être visible des lecteurs.
    if (!isAdministrator(req.user) && targetStoryId) {
      const story = await Story.findByPk(targetStoryId);
      if (story?.status === 'published') {
        story.status = 'in_review';
        story.approvedAt = null;
        await story.save();
      }
    }
    await recordAudit(req, 'CREATE_MEDIA_ASSET', 'MediaAsset', media.id);
    res.status(201).json(media);
  } catch (error) {
    next(error);
  }
});

router.post('/admin/content/media/upload-url', ...contentEditors, validateBody(schemas.mediaUploadSchema), async (req, res, next) => {
  try {
    if (req.body.bookId && !isAdministrator(req.user)) {
      return res.status(403).json({
        message: 'La gestion des médias d’un livre (PDF compris) est réservée aux administrateurs.',
        code: 'ADMIN_ROLE_REQUIRED'
      });
    }
    const maxBytes = getMaxDocumentBytes();
    if (req.body.partId) {
      const part = await StoryPart.findByPk(req.body.partId);
      if (!part || req.body.storyId && part.storyId !== req.body.storyId) {
        return res.status(400).json({ message: 'La partie sélectionnée ne correspond pas à l’histoire indiquée.' });
      }
    }
    if (req.body.storyId && !await Story.findByPk(req.body.storyId)) {
      return res.status(400).json({ message: 'Histoire introuvable.' });
    }
    if (req.body.bookId) {
      const book = await Book.findByPk(req.body.bookId);
      if (!book) return res.status(400).json({ message: 'Livre introuvable.' });
      if (req.body.mediaType === 'ebook' && !hasDigitalFormat(book)) {
        return res.status(400).json({ message: 'Un fichier ebook ne peut être rattaché qu’à un livre numérique.' });
      }
    }
    // Quota vérifié avant de créer la fiche : sans ce contrôle, un compte
    // au quota épuisé pouvait ouvrir autant de dépôts qu'il voulait.
    const quota = await storageQuotaState({ userId: req.user.id, MediaAsset });
    if (quota.limitBytes && quota.remainingBytes <= 0) {
      throw quotaExceededError(quota);
    }
    const uploadKey = createMediaUploadKey();
    const storageKey = createMediaKey();
    const { language: bookLanguage, ...mediaBody } = req.body;
    const media = await MediaAsset.create({
      ...mediaBody,
      storageKey,
      uploadedBy: req.user.id,
      metadata: {
        uploadKey,
        uploadPending: true,
        altText: req.body.altText || {},
        ...(req.body.mediaType === 'ebook' && bookLanguage ? { bookLanguage } : {})
      }
    });
    let upload;
    try {
      upload = await createMediaUploadForm({
        key: uploadKey,
        mimeType: req.body.mimeType,
        localUploadUrl: `/admin/content/media/${media.id}/upload`
      });
    } catch (error) {
      await media.destroy();
      throw error;
    }
    await recordAudit(req, 'REQUEST_MEDIA_UPLOAD', 'MediaAsset', media.id);
    res.status(201).json({
      mediaId: media.id,
      upload,
      completeUrl: `/admin/content/media/${media.id}/complete`,
      maxBytes,
      remainingBytes: quota.limitBytes ? quota.remainingBytes : null
    });
  } catch (error) {
    next(error);
  }
});

router.post('/admin/content/media/:id/upload', ...contentEditors, uploadLocalMedia, async (req, res, next) => {
  const temporaryPath = req.file?.path;
  try {
    const media = await MediaAsset.findByPk(parseId(req.params.id, 'Média'));
    if (!media || media.uploadedBy !== req.user.id) {
      return res.status(404).json({ message: 'Média introuvable.' });
    }
    if (getStorageDriver() !== 'local' || !isLocalStorageKey(media.storageKey)) {
      return res.status(409).json({ message: 'Ce média doit être envoyé vers le stockage configuré.' });
    }
    if (!media.metadata?.uploadPending || !media.metadata.uploadKey) {
      return res.status(409).json({ message: 'Ce dépôt est déjà finalisé ou ne possède pas de fichier en attente.' });
    }
    if (!req.file) {
      throw uploadError('No file was selected.', 400, 'INVALID_UPLOAD');
    }
    if (!mediaUploadMatches({
      filePath: req.file.path,
      mimeType: media.mimeType,
      mediaType: media.mediaType
    })) {
      throw uploadError('The uploaded file content does not match the selected media type.', 400, 'INVALID_UPLOAD');
    }
    if (req.file.size > getMaxDocumentBytes()) {
      throw uploadError('The uploaded file exceeds the configured limit.', 413, 'UPLOAD_TOO_LARGE');
    }
    // Un ebook est vérifié et compacté à l'envoi, une seule fois : la
    // finalisation ne relit plus le fichier. Un PDF tronqué ou illisible est
    // refusé ici (422 INVALID_PDF), avant toute écriture définitive.
    let storedBytes = req.file.size;
    if (media.mediaType === 'ebook' || media.mimeType === 'application/pdf') {
      const normalized = await normalizePdfBuffer(await fs.promises.readFile(req.file.path));
      if (normalized.compressed) await fs.promises.writeFile(req.file.path, normalized.buffer);
      storedBytes = normalized.bytes;
    }
    await assertStorageQuota({ userId: req.user.id, incomingBytes: storedBytes, MediaAsset });
    await storeLocalUploadFile({ sourcePath: req.file.path, key: media.metadata.uploadKey });
    res.status(201).json({ uploaded: true, bytes: storedBytes });
  } catch (error) {
    next(error);
  } finally {
    if (temporaryPath) {
      try {
        await fs.promises.rm(temporaryPath, { force: true });
      } catch (cleanupError) {
        console.error('Échec du nettoyage du fichier temporaire :', cleanupError);
      }
    }
  }
});

router.post('/admin/content/media/:id/complete', ...contentEditors, async (req, res, next) => {
  try {
    const media = await MediaAsset.findByPk(parseId(req.params.id, 'Média'));
    if (!media || media.uploadedBy !== req.user.id) {
      return res.status(404).json({ message: 'Média introuvable.' });
    }
    if (media.mediaType === 'ebook' && media.bookId && !isAdministrator(req.user)) {
      return res.status(403).json({
        message: 'La finalisation d’un PDF de livre est réservée aux administrateurs.',
        code: 'ADMIN_ROLE_REQUIRED'
      });
    }
    if (!media.metadata?.uploadPending || !media.metadata.uploadKey) {
      return res.status(409).json({ message: 'Ce dépôt est déjà finalisé ou ne possède pas de fichier en attente.' });
    }
    let metadata;
    try {
      metadata = await getDocumentMetadata(media.metadata.uploadKey);
    } catch (error) {
      if (error?.code === 'ENOENT') {
        // Fichier en attente absent (envoi jamais terminé, ou supprimé après un
        // refus de quota) : 409 explicite plutôt qu'un 500 ENOENT.
        throw uploadError('Aucun fichier en attente pour ce média.', 409, 'UPLOAD_MISSING');
      }
      throw error;
    }
    const fileSize = Number(metadata.ContentLength);
    if (!metadata.ETag || !Number.isFinite(fileSize) || fileSize < 1 ||
      fileSize > getMaxDocumentBytes() || metadata.ContentType !== media.mimeType ||
      metadata.DetectedContentType !== media.mimeType) {
      throw uploadError('The uploaded file failed type or size validation.', 400, 'INVALID_UPLOAD');
    }
    // Quota vérifié sur la taille réellement déposée, avant promotion : en cas
    // de refus, l'objet en attente est supprimé et la fiche reste en attente
    // pour un nouvel envoi (aucun orphelin, aucun média finalisé).
    try {
      await assertStorageQuota({ userId: req.user.id, incomingBytes: fileSize, MediaAsset });
    } catch (error) {
      await deleteDocumentObject(media.metadata.uploadKey);
      throw error;
    }
    await promoteUploadedMedia({
      sourceKey: media.metadata.uploadKey,
      destinationKey: media.storageKey,
      etag: metadata.ETag
    });
    await deleteDocumentObject(media.metadata.uploadKey);
    // Taille réellement stockée : c'est elle qui alimente le quota de l'utilisateur.
    media.size = fileSize;
    media.metadata = { ...media.metadata, uploadPending: false, uploadKey: undefined };
    await media.save();
    if (media.bookId && media.mediaType === 'ebook') {
      const book = await Book.findByPk(media.bookId);
      if (!book) return res.status(409).json({ message: 'Le livre associé à ce dépôt n’existe plus.' });
      const bookLanguage = media.metadata?.bookLanguage
        || (media.fileName || '').match(/\.(ar|en|fr)\.pdf$/i)?.[1]?.toLowerCase()
        || 'ar';
      // Each language keeps its own PDF; the legacy single key stays for Arabic.
      const bookFiles = { ...(book.bookFiles && typeof book.bookFiles === 'object' ? book.bookFiles : {}) };
      const previousStorageKey = (bookFiles[bookLanguage] && bookFiles[bookLanguage].key)
        || (bookLanguage === 'ar' ? book.fileStorageKey : null);
      bookFiles[bookLanguage] = { key: media.storageKey, name: media.fileName || null };
      book.bookFiles = bookFiles;
      if (bookLanguage === 'ar') book.fileStorageKey = media.storageKey;
      await book.save();
      if (previousStorageKey && previousStorageKey !== media.storageKey &&
        previousStorageKey !== SAMPLE_EBOOK_STORAGE_KEY &&
        !Object.values(bookFiles).some((entry) => entry?.key === previousStorageKey)) {
        const previousMedia = await MediaAsset.findOne({
          where: { bookId: book.id, storageKey: previousStorageKey }
        });
        if (previousMedia) await previousMedia.destroy();
        await deleteDocumentObject(previousStorageKey);
      }
    }
    const storyId = media.storyId || (media.partId && (await StoryPart.findByPk(media.partId))?.storyId);
    if (storyId) {
      const story = await Story.findByPk(storyId);
      if (story?.status === 'published') {
        story.status = 'in_review';
        story.approvedAt = null;
        await story.save();
      }
    }
    await recordAudit(req, 'COMPLETE_MEDIA_UPLOAD', 'MediaAsset', media.id, {
      fileSize: Number(metadata.ContentLength),
      mimeType: metadata.ContentType
    });
    res.json(media);
  } catch (error) {
    next(error);
  }
});

router.get('/admin/content/media', ...contentEditors, async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const where = {};
    if (req.query.mediaType) where.mediaType = req.query.mediaType;
    if (req.query.q) where.fileName = { [Op.like]: `%${String(req.query.q).trim()}%` };
    const result = await MediaAsset.findAndCountAll({
      where,
      order: [['createdAt', 'DESC']],
      limit,
      offset: (page - 1) * limit
    });
    res.json({ items: result.rows, total: result.count, page, limit });
  } catch (error) {
    next(error);
  }
});

router.delete('/admin/content/media/:id', ...contentEditors, async (req, res, next) => {
  try {
    const media = await MediaAsset.findByPk(parseId(req.params.id, 'Média'));
    if (!media) return res.status(404).json({ message: 'Média introuvable.' });
    const usedBy = await Promise.all([
      StoryVideo.count({ where: { mediaAssetId: media.id } }),
      Story.count({ where: { cover: `/media-assets/${media.id}/url` } }),
      Book.count({ where: { cover: `/media-assets/${media.id}/url` } })
    ]);
    if (usedBy.some((count) => count > 0) || media.storyId || media.partId || media.bookId) {
      return res.status(409).json({ message: 'Ce média est utilisé par un contenu et ne peut pas être supprimé.' });
    }
    if (media.storageKey && !media.metadata?.uploadPending) await deleteDocumentObject(media.storageKey);
    await media.destroy();
    await recordAudit(req, 'DELETE_MEDIA_ASSET', 'MediaAsset', media.id);
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

router.get('/admin/content/style-guides', ...contentEditors, async (req, res, next) => {
  try {
    res.json(await StyleGuide.findAll({ order: [['updatedAt', 'DESC']] }));
  } catch (error) {
    next(error);
  }
});

router.patch('/admin/content/style-guides/:id', ...contentEditors, validateBody(schemas.styleGuideSchema.partial()), async (req, res, next) => {
  try {
    const guide = await StyleGuide.findByPk(parseId(req.params.id, 'Guide visuel'));
    if (!guide) return res.status(404).json({ message: 'Guide visuel introuvable.' });
    await guide.update(req.body);
    await recordAudit(req, 'UPDATE_STYLE_GUIDE', 'StyleGuide', guide.id);
    res.json(guide);
  } catch (error) {
    next(error);
  }
});

router.post('/admin/content/style-guides', ...contentEditors, validateBody(schemas.styleGuideSchema), async (req, res, next) => {
  try {
    const guide = await StyleGuide.create(req.body);
    await recordAudit(req, 'CREATE_STYLE_GUIDE', 'StyleGuide', guide.id);
    res.status(201).json(guide);
  } catch (error) {
    next(error);
  }
});

router.get('/admin/subscriptions', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), async (req, res, next) => {
  try {
    const subscriptions = await Subscription.findAll({
      include: [
        { model: Plan, as: 'plan', attributes: ['id', 'name', 'slug', 'price', 'currency', 'interval', 'translations'] },
        { model: User, as: 'user', attributes: ['id', 'firstName', 'lastName', 'email', 'role'] }
      ],
      order: [['createdAt', 'DESC']],
      limit: 500
    });
    res.json(subscriptions.map((subscription) => {
      const value = subscription.toJSON();
      return { ...value, accessActive: subscriptionIsActive(value) };
    }));
  } catch (error) {
    next(error);
  }
});

module.exports = router;
