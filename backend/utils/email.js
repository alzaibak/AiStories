const nodemailer = require('nodemailer');
const { localizedEmail } = require('./emailAuthentication');
const { composeEmail, textToEmailHtml, templateCopy } = require('./emailLayout');
const { recordEmailDelivery } = require('./emailDeliveries');
const { preferencesUrl: buildPreferencesUrl } = require('./unsubscribe');

const AUTH_TEMPLATE_PURPOSES = {
  verification_code: 'REGISTER',
  password_reset: 'PASSWORD_RESET',
  admin_login: 'ADMIN_LOGIN',
  admin_invitation: 'ADMIN_REGISTER'
};

const SAMPLE_CODES = {
  ADMIN_LOGIN: '28158343',
  ADMIN_REGISTER: '28158343',
  PASSWORD_RESET: '281583',
  REGISTER: '281583'
};

/**
 * Development never reaches a real inbox unless it is explicitly asked to:
 * `EMAIL_TEST_MODE=smtp` keeps the QA capture server working.
 */
function usesDevelopmentTransport() {
  return process.env.NODE_ENV === 'development' && process.env.EMAIL_TEST_MODE !== 'smtp';
}

function createTransport() {
  const host = process.env.SMTP_HOST;
  const from = process.env.SMTP_FROM;
  const developmentTransport = usesDevelopmentTransport();
  const missingSettings = [
    ['SMTP_FROM', from],
    ...(developmentTransport ? [] : [['SMTP_HOST', host]])
  ].filter(([, value]) => !value?.trim()).map(([name]) => name);
  if (missingSettings.length) {
    const error = new Error(
      `Configuration e-mail incomplète : ${missingSettings.join(', ')}. Vérifiez backend/.env et redémarrez l’API.`
    );
    error.status = 503;
    error.code = 'EMAIL_SERVICE_UNAVAILABLE';
    throw error;
  }
  if (developmentTransport) {
    return {
      from: from || 'Islamic Stories <no-reply@localhost>',
      developmentTransport,
      transporter: nodemailer.createTransport({ jsonTransport: true })
    };
  }
  const port = Number(process.env.SMTP_PORT) || 587;
  const auth = process.env.SMTP_USER && process.env.SMTP_PASSWORD
    ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD }
    : undefined;
  return {
    from,
    developmentTransport,
    transporter: nodemailer.createTransport({
      host,
      port,
      secure: process.env.SMTP_SECURE === 'true' || port === 465,
      // A slow relay must never hold the HTTP request open (M8).
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
      ...(auth ? { auth } : {})
    })
  };
}

async function deliverEmail({
  to,
  subject,
  html,
  text,
  purpose,
  userId = null,
  templateCode = null,
  unsubscribeUrl = null,
  attachments = []
}) {
  const { from, transporter, developmentTransport } = createTransport();
  const headers = {};
  if (unsubscribeUrl) {
    headers['List-Unsubscribe'] = `<${unsubscribeUrl}>`;
    headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
  }
  const replyTo = process.env.EMAIL_REPLY_TO || process.env.SUPPORT_EMAIL || undefined;
  try {
    const result = await transporter.sendMail({
      from,
      to,
      subject,
      html,
      ...(text ? { text } : {}),
      ...(attachments.length ? { attachments } : {}),
      ...(replyTo ? { replyTo } : {}),
      ...(Object.keys(headers).length ? { headers } : {})
    });
    await recordEmailDelivery({
      userId,
      recipient: to,
      templateCode,
      purpose,
      status: 'sent',
      providerMessageId: result.messageId || null
    });
    if (developmentTransport) {
      console.info(`[email:test] ${purpose || templateCode || 'message'} rendu en local (aucun envoi réel).`);
    } else {
      console.info(`E-mail ${purpose || templateCode || 'message'} envoyé (SMTP ${result.messageId ? 'accepted' : 'sent'}).`);
    }
  } catch (cause) {
    await recordEmailDelivery({
      userId,
      recipient: to,
      templateCode,
      purpose,
      status: 'failed',
      errorCode: cause.code || cause.responseCode || 'SMTP_ERROR'
    });
    console.error(`Échec d'envoi e-mail (${purpose || templateCode || 'message'}); code SMTP: ${cause.code || 'inconnu'}.`);
    const error = new Error('Le service e-mail est temporairement indisponible.');
    error.status = 503;
    error.code = 'EMAIL_SERVICE_UNAVAILABLE';
    error.cause = cause;
    throw error;
  }
}

function safeVariables(variables = {}) {
  return Object.fromEntries(Object.entries(variables).map(([key, value]) => [
    key,
    String(value ?? '').replace(/[\r\n]+/g, ' ').trim()
  ]));
}

function fillTemplate(text, variables) {
  return String(text || '').replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key) => variables[key] || '');
}

/**
 * Builds the subject and HTML for a stored template. Authentication templates always render the
 * designed code email so the message stays readable even when the editable body is a single line.
 */
function composeTemplateMessage({
  template,
  templateCode,
  language = 'fr',
  variables = {},
  unsubscribeUrl = null,
  preferencesUrl = buildPreferencesUrl(language)
}) {
  const content = template?.translations?.[language] || template?.translations?.ar;
  if (!content?.subject?.trim() || !content?.body?.trim()) return null;

  const safe = safeVariables(variables);
  const authPurpose = AUTH_TEMPLATE_PURPOSES[templateCode];
  if (authPurpose) {
    const message = localizedEmail(
      language,
      safe.code || SAMPLE_CODES[authPurpose],
      authPurpose,
      safe.actionUrl
    );
    return {
      ...message,
      subject: fillTemplate(content.subject, safe).trim() || message.subject
    };
  }

  const subject = fillTemplate(content.subject, safe).trim();
  // A template that advertises a button must receive its URL: never send it
  // button-less because a caller forgot the variable.
  if (/\{\{\s*actionUrl\s*\}\}/.test(content.body) && !safe.actionUrl) {
    const error = new Error(`The "${templateCode}" email template expects an action URL, but none was provided.`);
    error.code = 'EMAIL_ACTION_URL_MISSING';
    throw error;
  }
  const copy = templateCopy(templateCode, language);
  const body = fillTemplate(content.body.replace(/\{\{\s*actionUrl\s*\}\}/g, ' '), safe).trim();

  return {
    subject,
    ...composeEmail({
      language,
      preheader: subject,
      title: copy.title || subject,
      bodyText: body.replace(/\n{3,}/g, '\n\n'),
      bodyHtml: textToEmailHtml(body, language),
      actionUrl: safe.actionUrl,
      actionLabel: copy.action,
      ...(unsubscribeUrl ? { unsubscribeUrl } : {}),
      ...(preferencesUrl ? { preferencesUrl } : {})
    })
  };
}

async function sendTemplateEmail({
  templateCode,
  to,
  language,
  variables = {},
  purpose = templateCode,
  userId = null,
  preferenceCategory = null,
  unsubscribeUrl = null,
  preferencesUrl = null,
  attachments = []
}) {
  // Préférences d'e-mail : les envois marketing et rappels respectent le
  // choix du compte avant tout chargement de modèle ou envoi SMTP.
  if (userId && (preferenceCategory === 'marketing' || preferenceCategory === 'reminders')) {
    try {
      const { User } = require('../models');
      if (User && typeof User.findByPk === 'function') {
        const recipient = await User.findByPk(userId, { attributes: ['id', 'emailPreferences'] });
        if (recipient && recipient.emailPreferences?.[preferenceCategory] === false) return false;
      }
    } catch {
      /* La vérification de préférence ne doit jamais bloquer un envoi transactionnel. */
    }
  }
  const { EmailTemplate } = require('../models');
  const template = await EmailTemplate.findOne({ where: { code: templateCode, isActive: true } });
  if (!template) return false;
  const message = composeTemplateMessage({
    template,
    templateCode,
    language,
    variables,
    unsubscribeUrl,
    preferencesUrl
  });
  if (!message) return false;

  await deliverEmail({
    to,
    subject: message.subject,
    html: message.html,
    text: message.text,
    purpose,
    userId,
    templateCode,
    unsubscribeUrl: preferenceCategory === 'transactional' ? null : unsubscribeUrl,
    attachments
  });
  return true;
}

async function sendAuthenticationCode({ email, code, language, purpose, actionUrl }) {
  const templateCode = {
    REGISTER: 'verification_code',
    EMAIL_REGISTRATION: 'verification_code',
    PASSWORD_RESET: 'password_reset',
    ADMIN_LOGIN: 'admin_login',
    ADMIN_REGISTER: 'admin_invitation'
  }[purpose];
  if (templateCode && await sendTemplateEmail({
    templateCode,
    to: email,
    language,
    variables: { code, actionUrl },
    purpose
  })) return;

  const message = localizedEmail(language, code, purpose, actionUrl);
  await deliverEmail({
    to: email,
    subject: message.subject,
    html: message.html,
    text: message.text,
    purpose,
    templateCode: templateCode || 'authentication_code'
  });
}

module.exports = {
  sendAuthenticationCode,
  sendTemplateEmail,
  deliverEmail,
  composeTemplateMessage,
  createTransport,
  usesDevelopmentTransport
};
