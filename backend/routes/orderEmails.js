const express = require('express');
const { Op } = require('sequelize');
const { StoreOrder, User } = require('../models');
const { authenticate, allowRoles } = require('../middleware/authorization');
const { recordAudit } = require('../utils/audit');
const {
  getShippedEmailStatuses,
  resendShippedEmail,
  serializeShippedEmail
} = require('../utils/orderShippedEmail');

const router = express.Router();
const admins = [authenticate, allowRoles('ADMIN', 'SUPER_ADMIN')];

function parseOrderId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

router.get('/admin/store-orders/shipped-email-statuses', ...admins, async (req, res, next) => {
  try {
    const raw = req.query.orderIds ?? req.query.ids ?? '';
    const ids = [...new Set(
      String(raw)
        .split(',')
        .map((value) => parseOrderId(value.trim()))
        .filter(Boolean)
    )].slice(0, 100);
    if (!ids.length) return res.json({ statuses: {} });
    const orders = await StoreOrder.findAll({
      where: { id: { [Op.in]: ids } },
      attributes: ['id', 'userId']
    });
    const statuses = await getShippedEmailStatuses(orders);
    res.set('Cache-Control', 'private, no-store');
    res.json({ statuses });
  } catch (error) {
    next(error);
  }
});

router.post('/admin/store-orders/:id/resend-shipped-email', ...admins, async (req, res, next) => {
  try {
    const orderId = parseOrderId(req.params.id);
    if (!orderId) {
      return res.status(400).json({ message: 'Identifiant de commande invalide.', code: 'INVALID_ID' });
    }
    const order = await StoreOrder.findByPk(orderId);
    if (!order) {
      return res.status(404).json({ message: 'Commande introuvable.', code: 'ORDER_NOT_FOUND' });
    }
    if (!order.shippedAt && !['shipped', 'delivered'].includes(order.fulfillmentStatus)) {
      return res.status(409).json({
        message: 'La commande n’est pas encore expédiée.',
        code: 'ORDER_NOT_SHIPPED'
      });
    }
    if (!order.userId) {
      return res.status(409).json({ message: 'Aucun client lié à cette commande.', code: 'EMAIL_MISSING' });
    }
    const reader = await User.findByPk(order.userId, { attributes: ['id', 'email'] });
    if (!reader?.email) {
      return res.status(409).json({ message: 'Le client n’a pas d’adresse e-mail.', code: 'EMAIL_MISSING' });
    }
    const reminder = await resendShippedEmail(order);
    await recordAudit(req, 'RESEND_ORDER_SHIPPED_EMAIL', 'StoreOrder', order.id, { queued: true });
    res.json({
      orderId: order.id,
      queued: true,
      shippedEmail: serializeShippedEmail(reminder)
    });
  } catch (error) {
    next(error);
  }
});

module.exports = { router };
