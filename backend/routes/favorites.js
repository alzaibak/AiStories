const router = require('express').Router();
const { z } = require('zod');
const { Favorite, Story, Book } = require('../models');
const { authenticate } = require('../middleware/authorization');
const { validateBody } = require('../middleware/validation');

/*
 * Favoris d'un lecteur (histoires et livres publiés uniquement).
 * Toutes les routes lisent l'identifiant du compte dans la session : aucun
 * identifiant utilisateur n'est accepté depuis le corps de la requête.
 */
const favoriteSchema = z.object({
  targetType: z.enum(['story', 'book']),
  targetId: z.coerce.number().int().min(1).max(2147483647)
}).strict();

function requestedLanguage(language) {
  return ['ar', 'en', 'fr'].includes(language) ? language : 'ar';
}

async function publishedTarget(targetType, targetId, language) {
  if (targetType === 'story') {
    if (!Story || typeof Story.findOne !== 'function') return null;
    const story = await Story.findOne({
      where: { id: targetId, status: 'published' },
      attributes: ['id', 'slug', 'title', 'translations', 'cover', 'coverImage', 'summary']
    });
    if (!story) return null;
    const translated = story.translations?.[language];
    return {
      id: story.id,
      type: 'story',
      slug: story.slug,
      title: translated?.title || story.title,
      summary: translated?.summary || story.summary || '',
      cover: story.cover || story.coverImage || null,
      href: `/stories/${story.slug}`
    };
  }
  if (!Book || typeof Book.findOne !== 'function') return null;
  const book = await Book.findOne({
    where: { id: targetId, status: 'published' },
    attributes: ['id', 'slug', 'title', 'translations', 'cover', 'description']
  });
  if (!book) return null;
  const translated = book.translations?.[language];
  return {
    id: book.id,
    type: 'book',
    slug: book.slug,
    title: translated?.title || book.title,
    summary: translated?.description || book.description || '',
    cover: book.cover || null,
    href: `/books/${book.slug}`
  };
}

function languageOf(req) {
  const fromQuery = req.query?.lang;
  const fromHeader = String(req.get('accept-language') || '').split(',')[0].trim().slice(0, 2);
  return requestedLanguage(fromQuery || fromHeader || 'ar');
}

router.get('/me/favorites', authenticate, async (req, res, next) => {
  try {
    const language = languageOf(req);
    const rows = await Favorite.findAll({
      where: { userId: req.user.id },
      order: [['createdAt', 'DESC']],
      limit: 200
    });
    const items = [];
    for (const row of rows) {
      const target = await publishedTarget(row.targetType, row.targetId, language);
      if (target) items.push({ favoriteId: row.id, createdAt: row.createdAt, ...target });
    }
    res.set('Cache-Control', 'private, no-store');
    res.json({ items });
  } catch (error) {
    next(error);
  }
});

router.post('/me/favorites', authenticate, validateBody(favoriteSchema), async (req, res, next) => {
  try {
    const { targetType, targetId } = req.body;
    const target = await publishedTarget(targetType, targetId, languageOf(req));
    if (!target) return res.status(404).json({ message: 'Contenu introuvable.' });
    let favorite = await Favorite.findOne({ where: { userId: req.user.id, targetType, targetId } });
    let created = false;
    if (!favorite) {
      try {
        favorite = await Favorite.create({ userId: req.user.id, targetType, targetId });
        created = true;
      } catch (error) {
        if (error.name !== 'SequelizeUniqueConstraintError') throw error;
        favorite = await Favorite.findOne({ where: { userId: req.user.id, targetType, targetId } });
      }
    }
    res.status(created ? 201 : 200).json({
      favorite: { id: favorite.id, targetType, targetId, createdAt: favorite.createdAt },
      target
    });
  } catch (error) {
    next(error);
  }
});

router.delete('/me/favorites/:targetType/:targetId', authenticate, async (req, res, next) => {
  try {
    const parsed = favoriteSchema.safeParse({
      targetType: req.params.targetType,
      targetId: req.params.targetId
    });
    if (!parsed.success) return res.status(400).json({ message: 'Favori invalide.' });
    await Favorite.destroy({
      where: { userId: req.user.id, targetType: parsed.data.targetType, targetId: parsed.data.targetId }
    });
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

module.exports = router;
module.exports.favoriteSchema = favoriteSchema;
