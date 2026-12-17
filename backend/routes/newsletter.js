const crypto = require('node:crypto');
const router = require('express').Router();
const { z } = require('zod');
const { NewsletterSubscriber, User } = require('../models');
const { authenticate, allowRoles } = require('../middleware/authorization');
const { validateBody } = require('../middleware/validation');
const { deliverEmail } = require('../utils/email');
const { composeEmail, textToEmailHtml } = require('../utils/emailLayout');
const { clientOrigin } = require('../utils/unsubscribe');

/*
 * Newsletter avec double confirmation (double opt-in).
 * - l'inscription renvoie toujours la même réponse générique ;
 * - le lien de confirmation porte un jeton aléatoire dont seule l'empreinte
 *   SHA-256 est stockée ;
 * - le lien de désinscription est signé (HMAC) et coupe aussi les e-mails
 *   marketing dans `users.emailPreferences`.
 */
const subscribeSchema = z.object({
  email: z.string().trim().email().max(255),
  language: z.enum(['ar', 'en', 'fr']).default('ar')
}).strict();

const TOKEN_TTL_MS = 48 * 60 * 60 * 1000;
const GENERIC_SUBSCRIBE_MESSAGE = 'Si cette adresse peut être confirmée, un e-mail vient d’être envoyé.';

const COPY = {
  ar: {
    confirmSubject: 'أكّد اشتراكك في الرسائل البريدية',
    confirmTitle: 'أكّد اشتراكك',
    confirmIntro: 'اضغط على الزر أدناه لتأكيد اشتراكك في أخبار المشروع والقصص الجديدة.',
    confirmAction: 'تأكيد الاشتراك',
    welcomeSubject: 'تم تأكيد اشتراكك',
    welcomeTitle: 'مرحبًا بك في القائمة البريدية',
    welcomeBody: 'تم تأكيد اشتراكك. يمكنك إلغاء الاشتراك في أي وقت من هذا الرابط:',
    confirmedTitle: 'تم تأكيد الاشتراك',
    confirmedBody: 'شكرًا لك، أصبح اشتراكك في الرسائل البريدية مفعّلًا.',
    invalidTitle: 'رابط غير صالح',
    invalidBody: 'هذا الرابط غير صالح أو انتهت صلاحيته.',
    unsubscribedTitle: 'تم إلغاء الاشتراك',
    unsubscribedBody: 'لن تصلك رسائلنا الإخبارية بعد الآن.'
  },
  en: {
    confirmSubject: 'Confirm your newsletter subscription',
    confirmTitle: 'Confirm your subscription',
    confirmIntro: 'Press the button below to confirm your subscription to news and new stories.',
    confirmAction: 'Confirm subscription',
    welcomeSubject: 'Your subscription is confirmed',
    welcomeTitle: 'Welcome to the newsletter',
    welcomeBody: 'Your subscription is confirmed. You can unsubscribe at any time from this link:',
    confirmedTitle: 'Subscription confirmed',
    confirmedBody: 'Thank you, your newsletter subscription is now active.',
    invalidTitle: 'Invalid link',
    invalidBody: 'This link is invalid or has expired.',
    unsubscribedTitle: 'Unsubscribed',
    unsubscribedBody: 'You will no longer receive our newsletter.'
  },
  fr: {
    confirmSubject: 'Confirmez votre inscription à la newsletter',
    confirmTitle: 'Confirmez votre inscription',
    confirmIntro: 'Appuyez sur le bouton ci-dessous pour confirmer votre inscription aux actualités et aux nouvelles histoires.',
    confirmAction: 'Confirmer l’inscription',
    welcomeSubject: 'Votre inscription est confirmée',
    welcomeTitle: 'Bienvenue dans la newsletter',
    welcomeBody: 'Votre inscription est confirmée. Vous pouvez vous désinscrire à tout moment depuis ce lien :',
    confirmedTitle: 'Inscription confirmée',
    confirmedBody: 'Merci, votre inscription à la newsletter est active.',
    invalidTitle: 'Lien invalide',
    invalidBody: 'Ce lien est invalide ou a expiré.',
    unsubscribedTitle: 'Désinscription confirmée',
    unsubscribedBody: 'Vous ne recevrez plus notre newsletter.'
  }
};

function pickLanguage(language) {
  return ['ar', 'en', 'fr'].includes(language) ? language : 'ar';
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function tokenSecret() {
  return process.env.NEWSLETTER_TOKEN_SECRET
    || process.env.EMAIL_UNSUBSCRIBE_SECRET
    || process.env.JWT_SECRET_KEY
    || '';
}

function signSubscriberToken(userId, issuedAt = Date.now()) {
  const secret = tokenSecret();
  if (!secret) return null;
  const payload = `${Number(userId)}.${Math.floor(issuedAt / 1000)}`;
  const mac = crypto.createHmac('sha256', secret).update(`newsletter:${payload}`).digest('base64url');
  return `${Buffer.from(payload, 'utf8').toString('base64url')}.${mac}`;
}

function verifySubscriberToken(token, now = Date.now()) {
  const secret = tokenSecret();
  if (!secret || typeof token !== 'string' || token.length > 500) return null;
  const [encoded, mac] = token.split('.');
  if (!encoded || !mac) return null;
  let payload;
  try {
    payload = Buffer.from(encoded, 'base64url').toString('utf8');
  } catch {
    return null;
  }
  const expected = crypto.createHmac('sha256', secret).update(`newsletter:${payload}`).digest('base64url');
  const actualBuffer = Buffer.from(mac);
  const expectedBuffer = Buffer.from(expected);
  if (actualBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(actualBuffer, expectedBuffer)) return null;
  const [rawId, rawIssued] = payload.split('.');
  const id = Number(rawId);
  const issued = Number(rawIssued);
  if (!Number.isSafeInteger(id) || id < 1 || !Number.isFinite(issued)) return null;
  if (now - issued * 1000 > 180 * 24 * 60 * 60 * 1000) return null;
  return { subscriberId: id };
}

function publicBaseUrl() {
  const origin = (process.env.API_PUBLIC_URL || clientOrigin() || '').replace(/\/$/, '');
  return origin ? `${origin}/api/v1` : '';
}

function page(language, { title, message }) {
  const dir = language === 'ar' ? 'rtl' : 'ltr';
  return `<!DOCTYPE html>
<html lang="${language}" dir="${dir}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f2f6f4;font-family:'Segoe UI',Roboto,Arial,sans-serif;color:#12241f}
  main{max-width:30rem;margin:1rem;padding:2rem;background:#fff;border:1px solid #e3ece7;border-radius:1rem;text-align:center}
  h1{font-size:1.25rem;margin:0 0 .75rem}p{line-height:1.7;color:#3f544d;margin:0}
</style></head>
<body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></main></body>
</html>`;
}

async function updateUserMarketingPreference(email, enabled) {
  try {
    if (!User || typeof User.findOne !== 'function') return;
    const user = await User.findOne({ where: { email: String(email).toLowerCase() }, attributes: ['id', 'emailPreferences'] });
    if (!user) return;
    await user.update({
      emailPreferences: {
        ...(user.emailPreferences || {}),
        marketing: enabled,
        newsletter: enabled
      }
    });
  } catch {
    /* best effort: la newsletter fonctionne même sans compte */
  }
}

async function sendConfirmationEmail(email, language, confirmUrl) {
  const copy = COPY[language];
  const message = composeEmail({
    language,
    preheader: copy.confirmSubject,
    title: copy.confirmTitle,
    bodyText: copy.confirmIntro,
    actionUrl: confirmUrl,
    actionLabel: copy.confirmAction
  });
  await deliverEmail({
    to: email,
    subject: copy.confirmSubject,
    html: message.html,
    text: message.text,
    purpose: 'newsletter-confirm',
    templateCode: 'newsletter_confirm'
  });
}

router.post('/newsletter/subscribe', validateBody(subscribeSchema), async (req, res, next) => {
  try {
    const email = req.body.email.toLowerCase();
    const language = pickLanguage(req.body.language);
    let subscriber = await NewsletterSubscriber.findOne({ where: { email } });
    if (subscriber?.status === 'confirmed') {
      return res.status(202).json({ message: GENERIC_SUBSCRIBE_MESSAGE });
    }
    const token = crypto.randomBytes(32).toString('hex');
    const values = {
      email,
      language,
      status: 'pending',
      confirmTokenHash: hashToken(token),
      confirmExpiresAt: new Date(Date.now() + TOKEN_TTL_MS),
      unsubscribedAt: null
    };
    if (subscriber) {
      await subscriber.update(values);
    } else {
      subscriber = await NewsletterSubscriber.create(values);
    }
    const base = publicBaseUrl();
    const confirmUrl = base ? `${base}/newsletter/confirm?token=${encodeURIComponent(token)}` : '';
    if (confirmUrl) {
      try {
        await sendConfirmationEmail(email, language, confirmUrl);
      } catch (error) {
        console.error('Newsletter confirmation e-mail failed:', error.message);
      }
    }
    res.status(202).json({ message: GENERIC_SUBSCRIBE_MESSAGE });
  } catch (error) {
    next(error);
  }
});

router.get('/newsletter/confirm', async (req, res, next) => {
  try {
    const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    if (!token || token.length > 200) {
      const copy = COPY.fr;
      return res.status(400).send(page('fr', { title: copy.invalidTitle, message: copy.invalidBody }));
    }
    const subscriber = await NewsletterSubscriber.findOne({ where: { confirmTokenHash: hashToken(token) } });
    if (!subscriber || subscriber.status === 'confirmed'
      || !subscriber.confirmExpiresAt || new Date(subscriber.confirmExpiresAt).getTime() < Date.now()) {
      const language = pickLanguage(subscriber?.language);
      const copy = COPY[language];
      return res.status(subscriber?.status === 'confirmed' ? 200 : 400).send(
        page(language, subscriber?.status === 'confirmed'
          ? { title: copy.confirmedTitle, message: copy.confirmedBody }
          : { title: copy.invalidTitle, message: copy.invalidBody })
      );
    }
    await subscriber.update({
      status: 'confirmed',
      confirmedAt: new Date(),
      confirmTokenHash: null,
      confirmExpiresAt: null,
      unsubscribedAt: null
    });
    await updateUserMarketingPreference(subscriber.email, true);
    const copy = COPY[pickLanguage(subscriber.language)];
    // E-mail de bienvenue avec lien de désinscription signé (best effort).
    try {
      const unsubscribeToken = signSubscriberToken(subscriber.id);
      const base = publicBaseUrl();
      const unsubscribeUrl = base && unsubscribeToken
        ? `${base}/newsletter/unsubscribe?token=${encodeURIComponent(unsubscribeToken)}`
        : '';
      if (unsubscribeUrl) {
        const message = composeEmail({
          language: subscriber.language,
          preheader: copy.welcomeSubject,
          title: copy.welcomeTitle,
          bodyText: copy.welcomeBody,
          note: unsubscribeUrl
        });
        await deliverEmail({
          to: subscriber.email,
          subject: copy.welcomeSubject,
          html: message.html,
          text: message.text,
          purpose: 'newsletter-welcome',
          templateCode: 'newsletter_welcome',
          unsubscribeUrl
        });
      }
    } catch (error) {
      console.error('Newsletter welcome e-mail failed:', error.message);
    }
    return res.send(page(subscriber.language, { title: copy.confirmedTitle, message: copy.confirmedBody }));
  } catch (error) {
    next(error);
  }
});

async function applyUnsubscribe(token) {
  const claims = verifySubscriberToken(token);
  if (!claims) return { ok: false, reason: 'invalid' };
  const subscriber = await NewsletterSubscriber.findByPk(claims.subscriberId);
  if (!subscriber) return { ok: false, reason: 'missing' };
  await subscriber.update({ status: 'unsubscribed', unsubscribedAt: new Date() });
  await updateUserMarketingPreference(subscriber.email, false);
  return { ok: true, subscriber };
}

router.post('/newsletter/unsubscribe', async (req, res, next) => {
  try {
    const token = String(req.query.token || req.body?.token || '');
    const result = await applyUnsubscribe(token);
    if (!result.ok) return res.status(result.reason === 'missing' ? 404 : 400).end();
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

router.get('/newsletter/unsubscribe', async (req, res, next) => {
  try {
    const token = String(req.query.token || '');
    const result = await applyUnsubscribe(token);
    if (!result.ok) {
      const copy = COPY.fr;
      return res.status(result.reason === 'missing' ? 404 : 400).send(
        page('fr', { title: copy.invalidTitle, message: copy.invalidBody })
      );
    }
    const language = pickLanguage(result.subscriber.language);
    const copy = COPY[language];
    return res.send(page(language, { title: copy.unsubscribedTitle, message: copy.unsubscribedBody }));
  } catch (error) {
    next(error);
  }
});

router.get('/admin/newsletter/subscribers', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), async (req, res, next) => {
  try {
    const pageNumber = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const where = {};
    if (req.query.status && ['pending', 'confirmed', 'unsubscribed'].includes(String(req.query.status))) {
      where.status = String(req.query.status);
    }
    const result = await NewsletterSubscriber.findAndCountAll({
      where,
      order: [['createdAt', 'DESC']],
      limit,
      offset: (pageNumber - 1) * limit
    });
    const [confirmed, pending, unsubscribed] = await Promise.all([
      NewsletterSubscriber.count({ where: { status: 'confirmed' } }),
      NewsletterSubscriber.count({ where: { status: 'pending' } }),
      NewsletterSubscriber.count({ where: { status: 'unsubscribed' } })
    ]);
    res.set('Cache-Control', 'private, no-store');
    res.json({ items: result.rows, total: result.count, page: pageNumber, limit, counts: { confirmed, pending, unsubscribed } });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
module.exports.subscribeSchema = subscribeSchema;
module.exports.hashToken = hashToken;
module.exports.signSubscriberToken = signSubscriberToken;
module.exports.verifySubscriberToken = verifySubscriberToken;
