const { SecurityEvent, User } = require('../models');

const SEVERITIES = ['info', 'warning', 'high', 'critical'];
const SENSITIVE_METADATA_KEY = /(password|passwd|secret|token|authorization|cookie|session|email|phone|address)/i;
const MAX_METADATA_KEYS = 30;
const MAX_METADATA_DEPTH = 3;
const MAX_METADATA_STRING = 500;

function sanitizeMetadataValue(value, depth = 0) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value.slice(0, MAX_METADATA_STRING);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (depth >= MAX_METADATA_DEPTH) return null;
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((entry) => sanitizeMetadataValue(entry, depth + 1));
  }
  if (typeof value === 'object') {
    const result = {};
    for (const [key, entry] of Object.entries(value).slice(0, MAX_METADATA_KEYS)) {
      if (typeof key !== 'string' || !key || key.length > 80) continue;
      result[key] = SENSITIVE_METADATA_KEY.test(key)
        ? '[redacted]'
        : sanitizeMetadataValue(entry, depth + 1);
    }
    return result;
  }
  return null;
}

/**
 * Un journal de sécurité ne doit jamais conserver un secret, un jeton ou une
 * donnée personnelle brute, même si un appelant en a passé par erreur.
 */
function sanitizeMetadata(metadata) {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return {};
  return sanitizeMetadataValue(metadata, 0);
}

function requestIp(req) {
  return String(req?.ip || req?.headers?.['x-forwarded-for'] || '').split(',')[0].trim().slice(0, 64) || null;
}

function safeRoute(req) {
  const original = req?.originalUrl || req?.url || '';
  return String(original).split('?')[0].slice(0, 255) || 'unknown';
}

/**
 * Never throw from a security log: the caller is already handling a rejected
 * request, and a logging failure must not turn a 403 into a 500.
 */
async function logSecurityEvent(req, {
  type,
  severity = 'warning',
  reason,
  metadata = {},
  userId = null
} = {}) {
  try {
    const actorId = userId || req?.user?.id || null;
    const event = await SecurityEvent.create({
      userId: actorId,
      ip: requestIp(req),
      route: safeRoute(req),
      method: String(req?.method || 'UNKNOWN').slice(0, 10),
      type: String(type || 'security_event').slice(0, 80),
      severity: SEVERITIES.includes(severity) ? severity : 'warning',
      reason: String(reason || 'Blocked request').slice(0, 1000),
      metadata: sanitizeMetadata(metadata)
    });
    if (['high', 'critical'].includes(event.severity)) {
      await alertAdmins(event);
    }
    return event;
  } catch (error) {
    console.error('Security event could not be recorded:', error.message);
    return null;
  }
}

async function alertAdmins(event) {
  const configured = String(process.env.SECURITY_ALERT_EMAIL || '').trim();
  if (!configured) {
    console.warn(`[SECURITY ${event.severity}] ${event.type}: ${event.reason}`);
    return;
  }
  try {
    const { sendTemplateEmail, deliverEmail } = require('./email');
    const { composeEmail, textToEmailHtml } = require('./emailLayout');
    const admins = await User.findAll({
      where: { role: ['ADMIN', 'SUPER_ADMIN'] },
      attributes: ['email', 'language'],
      limit: 20
    });
    const recipients = [...new Set([configured, ...admins.map((admin) => admin.email)])];
    const variables = {
      type: event.type,
      severity: event.severity,
      reason: event.reason,
      route: `${event.method} ${event.route}`,
      date: event.createdAt.toISOString()
    };
    const adminOrigin = (process.env.ADMIN_URL || '').split(',')[0].trim().replace(/\/$/, '');
    const actionUrl = adminOrigin ? `${adminOrigin}/fr/admin/system/security` : null;
    await Promise.all(recipients.map(async (email) => {
      const sent = await sendTemplateEmail({
        templateCode: 'security_alert',
        to: email,
        language: 'fr',
        variables: { ...variables, ...(actionUrl ? { actionUrl } : {}) },
        purpose: 'security alert'
      }).catch(() => false);
      if (sent) return true;
      // The template may be missing or disabled: an alert must still go out.
      const bodyText = [
        `Événement : ${variables.type}`,
        `Gravité : ${variables.severity}`,
        `Route : ${variables.route}`,
        `Date : ${variables.date}`,
        `Motif : ${variables.reason}`,
        '',
        'Aucune action automatique n’a été prise.'
      ].join('\n');
      const message = composeEmail({
        language: 'fr',
        preheader: variables.type,
        title: 'Alerte de sécurité',
        bodyHtml: textToEmailHtml(bodyText, 'fr'),
        ...(actionUrl ? { actionUrl, actionLabel: 'Ouvrir le journal de sécurité' } : {})
      });
      return deliverEmail({
        to: email,
        purpose: 'security alert (fallback)',
        templateCode: 'security_alert',
        subject: `[${variables.severity}] Alerte de sécurité — ${variables.type}`,
        html: message.html,
        text: message.text
      }).catch(() => false);
    }));
  } catch (error) {
    console.error('Security alert email could not be sent:', error.message);
  }
}

module.exports = { logSecurityEvent, requestIp, sanitizeMetadata };
