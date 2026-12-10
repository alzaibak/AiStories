const router = require('express').Router();
const { User } = require('../models');
const { verify, preferencesUrl } = require('../utils/unsubscribe');

const COPY = {
  fr: {
    title: 'Vos e-mails sont à jour',
    done: 'Vous ne recevrez plus les annonces et nouveautés. Les messages liés à vos commandes, dons et votre compte restent envoyés.',
    invalid: 'Ce lien n’est plus valide.',
    invalidBody: 'Ouvrez votre compte pour gérer vos préférences d’e-mail.',
    account: 'Gérer mes e-mails',
    noAccount: 'Aucun compte ne correspond à ce lien.'
  },
  en: {
    title: 'Your email preferences are updated',
    done: 'You will no longer receive announcements and new releases. Messages about your orders, donations and account will still be sent.',
    invalid: 'This link is no longer valid.',
    invalidBody: 'Open your account to manage your email preferences.',
    account: 'Manage my emails',
    noAccount: 'No account matches this link.'
  },
  ar: {
    title: 'تم تحديث تفضيلات البريد',
    done: 'لن تصلك إعلانات الإصدارات الجديدة بعد الآن. تبقى رسائل الطلبات والتبرعات والحساب مفعّلة.',
    invalid: 'هذا الرابط لم يعد صالحًا.',
    invalidBody: 'افتح حسابك لإدارة تفضيلات البريد.',
    account: 'إدارة رسائلي',
    noAccount: 'لا يوجد حساب مطابق لهذا الرابط.'
  }
};

function page(language, { title, message, accountUrl }) {
  const copy = COPY[language] || COPY.fr;
  const dir = language === 'ar' ? 'rtl' : 'ltr';
  return `<!DOCTYPE html>
<html lang="${language}" dir="${dir}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f2f6f4;font-family:'Segoe UI',Roboto,Arial,sans-serif;color:#12241f}
  main{max-width:30rem;margin:1rem;padding:2rem;background:#fff;border:1px solid #e3ece7;border-radius:1rem;text-align:center}
  h1{font-size:1.25rem;margin:0 0 .75rem}p{line-height:1.7;color:#3f544d;margin:0 0 1.25rem}
  a{display:inline-block;padding:.75rem 1.25rem;border-radius:.75rem;background:#14a36f;color:#fff;text-decoration:none;font-weight:700}
</style></head>
<body><main><h1>${title}</h1><p>${message}</p>${accountUrl ? `<a href="${accountUrl}">${copy.account}</a>` : ''}</main></body>
</html>`;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

async function applyUnsubscribe(token) {
  const claims = verify(token);
  if (!claims) return { ok: false, reason: 'invalid' };
  const user = await User.findByPk(claims.userId, { attributes: ['id', 'language', 'emailPreferences'] });
  if (!user) return { ok: false, reason: 'missing' };
  const next = { ...(user.emailPreferences || {}), [claims.category]: false };
  await user.update({ emailPreferences: next });
  return { ok: true, user };
}

// RFC 8058 one-click: the mail client POSTs here without opening a page.
router.post('/email/unsubscribe', async (req, res, next) => {
  try {
    const token = String(req.query.token || req.body?.token || '');
    const result = await applyUnsubscribe(token);
    if (!result.ok) return res.status(result.reason === 'missing' ? 404 : 400).end();
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

router.get('/email/unsubscribe', async (req, res, next) => {
  try {
    const token = String(req.query.token || '');
    const result = await applyUnsubscribe(token);
    const language = ['ar', 'en', 'fr'].includes(result.user?.language) ? result.user.language : 'fr';
    const copy = COPY[language];
    if (!result.ok) {
      return res.status(result.reason === 'missing' ? 404 : 400).send(page(language, {
        title: copy.invalid,
        message: result.reason === 'missing' ? copy.noAccount : copy.invalidBody,
        accountUrl: null
      }));
    }
    return res.send(page(language, {
      title: copy.title,
      message: copy.done,
      accountUrl: escapeHtml(preferencesUrl(language))
    }));
  } catch (error) {
    next(error);
  }
});

module.exports = router;
module.exports.applyUnsubscribe = applyUnsubscribe;
