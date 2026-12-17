const router = require('express').Router();
const { Op } = require('sequelize');
const {
  Story,
  Book,
  User,
  StoreOrder,
  Donation,
  ContactMessage,
  NewsletterSubscriber,
  SecurityEvent,
  AuditLog
} = require('../models');
const { authenticate, allowRoles } = require('../middleware/authorization');
const { sanitizeMetadata } = require('../utils/securityEvents');

/*
 * Compléments d'administration : statistiques du tableau de bord et journal
 * des actions administrateur (table `audit_logs` déjà existante).
 */
const admins = [authenticate, allowRoles('ADMIN', 'SUPER_ADMIN')];

async function safeCount(model, options) {
  try {
    if (!model || typeof model.count !== 'function') return 0;
    return await model.count(options);
  } catch {
    return 0;
  }
}

async function safeSum(model, field, options) {
  try {
    if (!model || typeof model.sum !== 'function') return 0;
    const total = await model.sum(field, options);
    return Number(total) || 0;
  } catch {
    return 0;
  }
}

router.get('/admin/dashboard/stats', ...admins, async (req, res, next) => {
  try {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [
      stories, publishedStories, books, publishedBooks, users, readers,
      orders, paidOrders, revenue, donations, donationTotal,
      newMessages, confirmedSubscribers, securityEvents24h
    ] = await Promise.all([
      safeCount(Story),
      safeCount(Story, { where: { status: 'published' } }),
      safeCount(Book),
      safeCount(Book, { where: { status: 'published' } }),
      safeCount(User),
      safeCount(User, { where: { role: 'READER' } }),
      safeCount(StoreOrder),
      safeCount(StoreOrder, { where: { status: { [Op.in]: ['paid', 'fulfilled', 'shipped', 'delivered'] } } }),
      safeSum(StoreOrder, 'total', { where: { status: { [Op.in]: ['paid', 'fulfilled', 'shipped', 'delivered'] } } }),
      safeCount(Donation),
      safeSum(Donation, 'amount', { where: { status: 'paid' } }),
      safeCount(ContactMessage, { where: { status: 'new' } }),
      safeCount(NewsletterSubscriber, { where: { status: 'confirmed' } }),
      safeCount(SecurityEvent, { where: { createdAt: { [Op.gte]: since } } })
    ]);
    res.set('Cache-Control', 'private, no-store');
    res.json({
      stories, publishedStories, books, publishedBooks, users, readers,
      orders, paidOrders, revenue, donations, donationTotal,
      newMessages, confirmedSubscribers, securityEvents24h,
      generatedAt: new Date().toISOString()
    });
  } catch (error) {
    next(error);
  }
});

router.get('/admin/action-logs', ...admins, async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25));
    const where = {};
    if (typeof req.query.action === 'string' && req.query.action.trim()) {
      where.action = req.query.action.trim().slice(0, 120);
    }
    if (typeof req.query.entityType === 'string' && req.query.entityType.trim()) {
      where.entityType = req.query.entityType.trim().slice(0, 80);
    }
    const result = await AuditLog.findAndCountAll({
      where,
      order: [['createdAt', 'DESC']],
      limit,
      offset: (page - 1) * limit
    });
    res.set('Cache-Control', 'private, no-store');
    res.json({
      items: result.rows.map((row) => ({
        id: row.id,
        userId: row.userId,
        action: row.action,
        entityType: row.entityType,
        entityId: row.entityId,
        ipAddress: row.ipAddress,
        metadata: sanitizeMetadata(row.metadata),
        createdAt: row.createdAt
      })),
      total: result.count,
      page,
      limit
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
