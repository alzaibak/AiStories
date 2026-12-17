const router = require('express').Router();
const { Op } = require('sequelize');
const { SecurityEvent, User } = require('../models');
const { authenticate, allowRoles } = require('../middleware/authorization');
const { sanitizeMetadata } = require('../utils/securityEvents');

const admins = [authenticate, allowRoles('ADMIN', 'SUPER_ADMIN')];
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

function invalidDateError(field) {
  const error = new Error(`Le paramètre ${field} doit être une date ISO 8601 valide.`);
  error.status = 400;
  error.code = 'INVALID_DATE';
  return error;
}

function parseDateQuery(value, field) {
  if (typeof value !== 'string') throw invalidDateError(field);
  const normalized = value.trim();
  if (!ISO_DATE_PATTERN.test(normalized)) throw invalidDateError(field);
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) throw invalidDateError(field);
  // Vérifie le jour réel (2026-02-31 serait sinon reporté au mois suivant).
  const [year, month, day] = normalized.slice(0, 10).split('-').map(Number);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw invalidDateError(field);
  }
  return date;
}

router.get('/admin/security-events', ...admins, async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const where = {};
    if (req.query.type) where.type = String(req.query.type);
    if (req.query.severity) where.severity = String(req.query.severity);
    if (req.query.userId) {
      const userId = Number(req.query.userId);
      if (Number.isSafeInteger(userId) && userId > 0) where.userId = userId;
    }
    const from = req.query.from !== undefined ? parseDateQuery(req.query.from, 'from') : null;
    const to = req.query.to !== undefined ? parseDateQuery(req.query.to, 'to') : null;
    if (from && to && from > to) {
      const error = new Error('Le paramètre from doit précéder to.');
      error.status = 400;
      error.code = 'INVALID_DATE_RANGE';
      throw error;
    }
    if (from || to) {
      where.createdAt = {};
      if (from) where.createdAt[Op.gte] = from;
      if (to) where.createdAt[Op.lte] = to;
    }
    const result = await SecurityEvent.findAndCountAll({
      where,
      include: [{ model: User, as: 'user', attributes: ['id', 'firstName', 'lastName', 'email'], required: false }],
      order: [['createdAt', 'DESC']],
      limit,
      offset: (page - 1) * limit
    });
    res.set('Cache-Control', 'private, no-store');
    res.json({
      items: result.rows.map((event) => ({
        id: event.id,
        type: event.type,
        severity: event.severity,
        reason: event.reason,
        route: event.route,
        method: event.method,
        ip: event.ip,
        createdAt: event.createdAt,
        metadata: sanitizeMetadata(event.metadata),
        user: event.user ? {
          id: event.user.id,
          name: `${event.user.firstName} ${event.user.lastName}`.trim(),
          email: event.user.email
        } : null
      })),
      total: result.count,
      page,
      limit
    });
  } catch (error) {
    next(error);
  }
});

router.get('/admin/security-events/summary', ...admins, async (req, res, next) => {
  try {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [critical, high, total] = await Promise.all([
      SecurityEvent.count({ where: { severity: 'critical', createdAt: { [Op.gte]: since } } }),
      SecurityEvent.count({ where: { severity: 'high', createdAt: { [Op.gte]: since } } }),
      SecurityEvent.count({ where: { createdAt: { [Op.gte]: since } } })
    ]);
    res.set('Cache-Control', 'private, no-store');
    res.json({ last24Hours: { critical, high, total } });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
