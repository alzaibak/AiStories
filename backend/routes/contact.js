const router = require('express').Router();
const { Op } = require('sequelize');
const { z } = require('zod');
const { ContactMessage } = require('../models');
const { authenticate, allowRoles } = require('../middleware/authorization');
const { validateBody } = require('../middleware/validation');
const { deliverEmail } = require('../utils/email');
const { composeEmail, textToEmailHtml } = require('../utils/emailLayout');
const { recordAudit } = require('../utils/audit');
const { logSecurityEvent } = require('../utils/securityEvents');

/*
 * Formulaire de contact public + boîte de réception administrateur.
 * Le message est toujours enregistré en base avant l'essai d'e-mail : une
 * panne SMTP ne fait jamais perdre un message.
 */
const contactSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(255),
  subject: z.string().trim().min(2).max(200),
  message: z.string().trim().min(10).max(5000),
  language: z.enum(['ar', 'en', 'fr']).default('ar')
}).strict();

const contactStatusSchema = z.object({
  status: z.enum(['new', 'read', 'replied', 'archived'])
}).strict();

const COPY = {
  ar: {
    subject: 'رسالة جديدة من نموذج الاتصال',
    title: 'رسالة جديدة من نموذج الاتصال',
    note: 'أُرسلت هذه الرسالة من صفحة الاتصال.',
    footer: 'يمكن الرد مباشرة على عنوان المرسل.'
  },
  en: {
    subject: 'New message from the contact form',
    title: 'New message from the contact form',
    note: 'This message was sent from the contact page.',
    footer: 'You can reply directly to the sender address.'
  },
  fr: {
    subject: 'Nouveau message du formulaire de contact',
    title: 'Nouveau message du formulaire de contact',
    note: 'Ce message a été envoyé depuis la page de contact.',
    footer: 'Vous pouvez répondre directement à l’adresse de l’expéditeur.'
  }
};

function contactRecipient() {
  return (process.env.CONTACT_EMAIL || process.env.SUPPORT_EMAIL || process.env.EMAIL_REPLY_TO || '').trim();
}

router.post('/contact', validateBody(contactSchema), async (req, res, next) => {
  try {
    const saved = await ContactMessage.create({
      name: req.body.name,
      email: req.body.email,
      subject: req.body.subject,
      message: req.body.message,
      language: req.body.language,
      status: 'new'
    });
    const recipient = contactRecipient();
    if (recipient) {
      try {
        const copy = COPY[req.body.language] || COPY.fr;
        const bodyText = [
          `Nom : ${req.body.name}`,
          `E-mail : ${req.body.email}`,
          `Sujet : ${req.body.subject}`,
          '',
          req.body.message
        ].join('\n');
        const message = composeEmail({
          language: req.body.language,
          preheader: copy.subject,
          title: copy.title,
          bodyHtml: textToEmailHtml(bodyText, req.body.language),
          note: copy.footer,
          replyTo: req.body.email
        });
        await deliverEmail({
          to: recipient,
          subject: `${copy.subject} — ${req.body.subject}`,
          html: message.html,
          text: message.text,
          purpose: 'contact-message',
          templateCode: 'contact_message'
        });
      } catch (error) {
        console.error('Contact message stored but notification e-mail failed:', error.message);
      }
    }
    res.status(201).json({
      id: saved.id,
      message: 'Votre message a bien été envoyé. Nous vous répondrons dès que possible.'
    });
  } catch (error) {
    next(error);
  }
});

const admins = [authenticate, allowRoles('ADMIN', 'SUPER_ADMIN')];

router.get('/admin/contact-messages', ...admins, async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const where = {};
    if (req.query.status && ['new', 'read', 'replied', 'archived'].includes(String(req.query.status))) {
      where.status = String(req.query.status);
    }
    if (typeof req.query.q === 'string' && req.query.q.trim()) {
      const query = req.query.q.trim().slice(0, 100);
      where[Op.or] = [
        { name: { [Op.like]: `%${query}%` } },
        { email: { [Op.like]: `%${query}%` } },
        { subject: { [Op.like]: `%${query}%` } }
      ];
    }
    const result = await ContactMessage.findAndCountAll({
      where,
      order: [['createdAt', 'DESC']],
      limit,
      offset: (page - 1) * limit
    });
    const [newCount] = await Promise.all([
      ContactMessage.count({ where: { status: 'new' } })
    ]);
    res.set('Cache-Control', 'private, no-store');
    res.json({ items: result.rows, total: result.count, page, limit, newCount });
  } catch (error) {
    next(error);
  }
});

router.get('/admin/contact-messages/:id', ...admins, async (req, res, next) => {
  try {
    const message = await ContactMessage.findByPk(Number(req.params.id));
    if (!message) return res.status(404).json({ message: 'Message introuvable.' });
    res.set('Cache-Control', 'private, no-store');
    res.json(message);
  } catch (error) {
    next(error);
  }
});

router.patch('/admin/contact-messages/:id', ...admins, validateBody(contactStatusSchema), async (req, res, next) => {
  try {
    const message = await ContactMessage.findByPk(Number(req.params.id));
    if (!message) return res.status(404).json({ message: 'Message introuvable.' });
    await message.update({ status: req.body.status });
    await recordAudit(req, 'UPDATE_CONTACT_MESSAGE', 'ContactMessage', message.id, { status: message.status });
    res.json(message);
  } catch (error) {
    next(error);
  }
});

router.delete('/admin/contact-messages/:id', ...admins, async (req, res, next) => {
  try {
    const message = await ContactMessage.findByPk(Number(req.params.id));
    if (!message) return res.status(404).json({ message: 'Message introuvable.' });
    const id = message.id;
    await message.destroy();
    await recordAudit(req, 'DELETE_CONTACT_MESSAGE', 'ContactMessage', id);
    await logSecurityEvent(req, {
      type: 'contact_message_deleted',
      severity: 'info',
      reason: 'admin_delete',
      metadata: { messageId: id }
    });
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

module.exports = router;
module.exports.contactSchema = contactSchema;
module.exports.contactStatusSchema = contactStatusSchema;
