const express = require('express');
const compression = require('compression');
const cors = require('cors');
const helmet = require('helmet');
const crypto = require('node:crypto');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const swaggerUi = require('swagger-ui-express');
const { apiErrorResponse, requestLanguage } = require('./utils/apiErrors');
const { authenticate, allowRoles } = require('./middleware/authorization');
const { loadEnvironment, assertRequiredEnvironment } = require('./config/environment');
loadEnvironment();
const sequelize = require('./config/database');
const { User } = require('./models');
const runMigrations = require('./migrate');
const { logError } = require('./utils/errorLogging');
const { cleanupExpiredRevokedSessions } = require('./utils/sessionRevocation');
const { processDueReminders } = require('./utils/reminders');
const { processReturnDeadlines } = require('./utils/returns/service');
const {
  ensureLocalStorageDirectories,
  getLocalStorageDirectory
} = require('./utils/documentStorage');
const {
  refreshMysteryBoxStatuses,
  releaseExpiredMysteryBoxReservations
} = require('./utils/mysteryBoxService');

const path = require('path');
const http = require('node:http');
const app = express();
let reminderTimer;
let mysteryBoxTimer;
let returnTimer;
let paymentTimer;
let sessionRevocationTimer;
app.disable('x-powered-by');
// Derrière un reverse proxy, `req.ip` (limiteurs, journalisation) et
// `req.secure` ne sont corrects qu'avec `trust proxy`. Désactivé par défaut :
// aucune confiance dans `X-Forwarded-*` tant que `TRUST_PROXY` n'est pas fourni.
app.set('trust proxy', require('./utils/trustProxy').resolveTrustProxy({
  value: process.env.TRUST_PROXY,
  nodeEnv: process.env.NODE_ENV
}));

/*
 * The Android and iOS apps are not web pages: the Capacitor WebView serves the
 * bundle from a local origin. Those two constants are fixed by the platform
 * (androidScheme: 'https' → https://localhost, iosScheme: 'capacitor' →
 * capacitor://localhost) and are never used by a browser. Without them the app
 * gets a CORS error on every API call, even though the website works.
 */
const nativeAppOrigins = ['https://localhost', 'capacitor://localhost'];

function parseOrigins(value) {
  return String(value || '').split(',').map((origin) => origin.trim()).filter(Boolean);
}

/*
 * Les origines de développement ne sont autorisées qu'hors production : un
 * serveur local ne doit jamais pouvoir appeler l'API de production depuis un
 * navigateur. Les applications natives gardent leurs origines fixes.
 */
function resolveCorsOrigins({
  nodeEnv = process.env.NODE_ENV,
  clientUrl = process.env.CLIENT_URL,
  clientDomain = process.env.CLIENT_DOMAIN,
  adminUrl = process.env.ADMIN_URL
} = {}) {
  const development = nodeEnv !== 'production';
  const clientDevelopmentOrigins = development
    ? ['http://localhost:8080', 'http://127.0.0.1:8080']
    : [];
  const adminDevelopmentOrigins = development
    ? ['http://localhost:8081', 'http://127.0.0.1:8081']
    : [];
  return {
    clientOrigins: [...new Set([
      ...clientDevelopmentOrigins,
      ...nativeAppOrigins,
      ...parseOrigins(clientUrl || clientDomain)
    ])],
    adminOrigins: [...new Set([
      ...adminDevelopmentOrigins,
      ...parseOrigins(adminUrl)
    ])]
  };
}

const { clientOrigins, adminOrigins } = resolveCorsOrigins();
// HSTS : `HSTS_MAX_AGE` permet la montée progressive (300 s en préprod, puis
// 180 j, puis 1 an — docs/securite-http.md § 3.6). `HSTS_INCLUDE_SUBDOMAINS=false`
// retire les sous-domaines tant qu'ils ne sont pas tous servis en HTTPS.
const configuredHstsMaxAge = Number(process.env.HSTS_MAX_AGE);
const hstsMaxAge = Number.isSafeInteger(configuredHstsMaxAge) && configuredHstsMaxAge > 0
  ? configuredHstsMaxAge
  : 31536000;
const hstsIncludeSubDomains = process.env.HSTS_INCLUDE_SUBDOMAINS !== 'false';

// Les réponses de l'API sont des données (JSON, PDF, redirections), jamais des
// documents exécutables : CSP fermée par défaut, et aucun cadrage autorisé.
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      'default-src': ["'none'"],
      'base-uri': ["'none'"],
      'frame-ancestors': ["'none'"],
      'form-action': ["'none'"]
    }
  },
  crossOriginOpenerPolicy: { policy: 'same-origin' },
  referrerPolicy: { policy: 'no-referrer' },
  frameguard: { action: 'deny' },
  strictTransportSecurity: {
    maxAge: hstsMaxAge,
    includeSubDomains: hstsIncludeSubDomains,
    preload: false
  }
}));

// Helmet ne pose pas Permissions-Policy : rien de tout cela n'est utilisé par l'API.
app.use((req, res, next) => {
  res.setHeader(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), usb=(), payment=(self), interest-cohort=()'
  );
  next();
});

// Toutes les réponses varient selon l'origine : sans cet en-tête, un cache
// partagé peut resservir à une origine autorisée une réponse sans ACAO (ou
// l'inverse) et casser le CORS de façon intermittente.
app.use((req, res, next) => {
  res.vary('Origin');
  // `compression` ne pose `Vary: Accept-Encoding` que lorsqu'il écrit un corps :
  // un 304 doit varier aussi, sinon un cache partagé peut mélanger les variantes
  // dès que P7 (Cache-Control public) sera en place. Les fichiers statiques
  // publics, servis tels quels en `immutable`, n'ont pas besoin de cette variance.
  if (!req.path.startsWith('/uploads/public')) res.vary('Accept-Encoding');
  next();
});

// Les réponses JSON partaient en clair : la liste des histoires pèse 5,5 kB,
// l'index OpenAPI 78 kB. Sans compression ici, tout dépend du reverse proxy, qui
// n'est pas garanti. Le seuil d'1 kB évite de payer du CPU pour `/health` ou
// `/plans`. Le filtre par défaut de `compression` laisse de côté ce qui est déjà
// compressé (images, PDF, octet-stream) et compresse le SVG.
app.use(compression({ threshold: 1024 }));

const corsMethods = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
const corsAllowedHeaders = [
  'Authorization',
  'Content-Type',
  'Accept',
  'Accept-Language',
  'X-CSRF-Token',
  'X-Request-Id',
  'Idempotency-Key'
];
const corsExposedHeaders = ['X-Request-Id', 'Retry-After', 'X-Download-Remaining'];
const corsStaticOptions = {
  methods: corsMethods,
  allowedHeaders: corsAllowedHeaders,
  exposedHeaders: corsExposedHeaders,
  maxAge: 600
};

app.use(cors((req, callback) => {
  const requestOrigin = req.header('Origin');
  // Sans Origin (client non navigateur), aucun en-tête CORS n'est nécessaire :
  // surtout pas `*`, que `origin: true` renverrait ici.
  if (!requestOrigin) {
    return callback(null, { ...corsStaticOptions, origin: false, credentials: false });
  }
  const isAdminApi = req.path.startsWith('/api/admin') || req.path.startsWith('/api/v1/admin');
  const isIdentity = req.path === '/api/v1/auth/me' || req.path === '/api/v1/auth/logout';
  const allowed = isAdminApi
    ? adminOrigins.includes(requestOrigin)
    : isIdentity
      ? clientOrigins.includes(requestOrigin) || adminOrigins.includes(requestOrigin)
      : clientOrigins.includes(requestOrigin);
  callback(null, {
    ...corsStaticOptions,
    origin: allowed ? requestOrigin : false,
    credentials: allowed
  });
}));
app.use((req, res, next) => {
  if (req.url === '/api/admin' || req.url.startsWith('/api/admin/')) {
    req.url = req.url.replace(/^\/api\/admin(?=\/|$)/, '/api/v1/admin');
  }
  next();
});
app.use('/api/v1', rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  standardHeaders: 'draft-8',
  legacyHeaders: false
}));
function authenticationRateLimit() {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { message: 'Trop de tentatives. Réessayez dans quelques minutes.' }
  });
}
// Limiteur par compte (empreinte SHA-256 de l'e-mail) en plus du limiteur IP :
// une attaque distribuée sur un même compte reste bloquée.
function loginAccountRateLimit() {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => {
      const email = String(req.body?.email || '').trim().toLowerCase();
      if (!email) return `ip:${ipKeyGenerator(req.ip)}`;
      return `email:${crypto.createHash('sha256').update(email).digest('hex')}`;
    },
    message: { message: 'Trop de tentatives. Réessayez dans quelques minutes.', code: 'RATE_LIMITED' }
  });
}
function codeSendingRateLimit() {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { message: 'Trop de demandes de code. Réessayez dans quelques minutes.' }
  });
}
function sensitiveActionRateLimit(limit = 20, options = {}) {
  return rateLimit({
    windowMs: 60 * 1000,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { message: 'Trop de tentatives. Réessayez dans une minute.', code: 'RATE_LIMITED' },
    ...options
  });
}

// Les webhooks sont authentifiés par leur signature, pas par un quota : un pic
// légitime (fin d'essais, factures groupées) ne doit jamais recevoir de 429, que
// Stripe interpréterait comme un échec et rejouerait plus tard.
const PAYMENT_WEBHOOK_PATHS = new Set([
  '/api/v1/payments/webhook',
  '/api/v1/payments/paypal/webhook'
]);
function isPaymentWebhookRequest(req) {
  return PAYMENT_WEBHOOK_PATHS.has(String(req.originalUrl || req.url || '').split('?')[0]);
}
app.use('/api/v1/payments', sensitiveActionRateLimit(20, { skip: isPaymentWebhookRequest }));
app.use('/api/v1/cart', sensitiveActionRateLimit(60));
app.use('/api/v1/donation-campaigns', sensitiveActionRateLimit(20));
app.use('/api/v1/donations', sensitiveActionRateLimit(20));
app.use('/api/v1/downloads', sensitiveActionRateLimit(30));
app.use('/api/v1/auth/login', authenticationRateLimit(), loginAccountRateLimit());
app.use('/api/v1/auth/password/request-code', codeSendingRateLimit());
app.use('/api/v1/reader/auth/register/request-code', codeSendingRateLimit());
app.use('/api/v1/quizzes', rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-8',
  legacyHeaders: false
}));
app.use('/api/v1/story-requests', rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'Trop de demandes. Réessayez plus tard.', code: 'RATE_LIMITED' }
}));
app.use('/api/v1/me/export-data', sensitiveActionRateLimit(10));
app.use('/api/v1/me/account', sensitiveActionRateLimit(5));
app.use('/api/v1/me/favorites', sensitiveActionRateLimit(60));
app.use('/api/v1/contact', sensitiveActionRateLimit(5));
app.use('/api/v1/newsletter', sensitiveActionRateLimit(10));
app.use('/api/v1/auth/email/request-code', codeSendingRateLimit());
app.use('/api/v1/admin/auth/register/request-code', codeSendingRateLimit());
app.use('/api/v1/admin/auth/invitations', codeSendingRateLimit());
app.use('/api/v1/admin/auth/login', authenticationRateLimit(), loginAccountRateLimit());
app.use('/api/v1/admin/auth/2fa/verify', authenticationRateLimit());
app.use('/api/v1/admin/2fa', sensitiveActionRateLimit(10));

const paymentRoutes = require('./routes/payments');
app.post('/api/v1/payments/webhook', express.raw({ type: 'application/json' }), paymentRoutes.stripeWebhookHandler);
app.post('/api/v1/payments/paypal/webhook', express.raw({ type: 'application/json' }), paymentRoutes.paypalWebhookHandler);

// Les couvertures et images publiques sont affichées par www et l'admin, qui
// sont d'autres origines. Helmet pose `Cross-Origin-Resource-Policy:
// same-origin` sur toute l'API, ce qui les bloquerait en `<img>`. On l'ouvre
// uniquement sur ce montage statique — le reste de l'API garde `same-origin`.
app.use('/uploads/public', (req, res, next) => {
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  next();
}, express.static(path.join(__dirname, 'public_uploads'), {
  maxAge: '30d',
  immutable: true,
  fallthrough: true
}));
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

// Swagger n'a pas à être public en production : il expose tout l'inventaire des
// routes, y compris /admin. `API_DOCS_ENABLED=true` le réactive explicitement.
function apiDocsEnabled() {
  return process.env.API_DOCS_ENABLED === 'true' || process.env.NODE_ENV !== 'production';
}

// Swagger UI injecte ses scripts et styles en ligne : la CSP fermée de l'API les
// bloquerait, d'où une politique dédiée à ces deux routes seulement.
function allowSwaggerInlineAssets(req, res, next) {
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'self'; frame-ancestors 'none'"
  );
  next();
}

app.use(['/api/v1/docs', '/api/v1/openapi.json'], (req, res, next) => {
  if (apiDocsEnabled()) return next();
  return res.status(404).json({ message: 'Route API introuvable.' });
});

const openApiDocument = require('./openapi');
app.get('/api/v1/openapi.json', (req, res) => res.json(openApiDocument));
app.use('/api/v1/docs', allowSwaggerInlineAssets, swaggerUi.serve, swaggerUi.setup(openApiDocument));
app.get('/api/v1/health', (req, res) => res.json({ status: 'ok', service: 'islamic-stories-api' }));

// Sonde de disponibilité : vérifie la base sans exposer de détail interne.
app.get('/api/v1/health/ready', async (req, res) => {
  try {
    await sequelize.authenticate();
    res.set('Cache-Control', 'no-store');
    res.json({ status: 'ready', service: 'islamic-stories-api' });
  } catch {
    res.status(503).json({ status: 'not_ready', service: 'islamic-stories-api' });
  }
});

// Fraîcheur de la dernière sauvegarde (scripts/backup-all.cjs).
// 200 = copie récente et réussie ; 503 = failed, stale, missing ou unreadable.
// Route réservée aux administrateurs : elle expose l'état interne des copies.
app.get('/api/v1/health/backup', authenticate, allowRoles('ADMIN', 'SUPER_ADMIN'), (req, res) => {
  const health = require('./services/backupHealth').readBackupHealth();
  res.set('Cache-Control', 'private, no-store');
  res.status(health.ok ? 200 : 503).json({
    status: health.ok ? 'ok' : 'error',
    reason: health.reason,
    lastBackup: health.lastBackup,
    ageHours: health.ageHours
  });
});

// Rapports de violation CSP envoyés par le navigateur (CSP appliquée).
app.use('/api/v1', require('./routes/cspReports'));

app.use('/api/v1', require('./routes/emailPreferences'));
app.use('/api/v1', require('./routes/legal'));
app.use('/api/v1', require('./routes/privacy'));
app.use('/api/v1', require('./routes/siteSettings'));
app.use('/api/v1', require('./routes/contact'));
app.use('/api/v1', require('./routes/newsletter'));
app.use('/api/v1', require('./routes/favorites'));
app.use('/api/v1', require('./routes/adminExtras'));
app.use('/api/v1', require('./routes/documents').router);
app.use('/api/v1', require('./routes/twoFactor'));
app.use('/api/v1', require('./routes/roleAuthentication'));
app.use('/api/v1', require('./routes/cart'));
app.use('/api/v1', require('./routes/orderEmails').router);
app.use('/api/v1', paymentRoutes.router);
app.use('/api/v1', require('./routes/mysteryBox'));
app.use('/api/v1', require('./routes/returns'));
app.use('/api/v1', require('./routes/refunds'));
app.use('/api/v1', require('./routes/badges'));
app.use('/api/v1', require('./routes/library'));
app.use('/api/v1', require('./routes/security'));
app.use('/api/v1', require('./routes/donationPlans'));
app.use('/api/v1', require('./routes/storyPlatform'));

app.use((req, res) => res.status(404).json({ message: 'Route API introuvable.' }));

app.use((error, req, res, next) => {
  const logDetails = { method: req.method, route: (req.originalUrl || req.url || '').split('?')[0] };
  const requestId = req.headers['x-request-id'];
  if (typeof requestId === 'string' && requestId.trim()) logDetails.requestId = requestId.trim().slice(0, 100);
  logError('Erreur API :', error, logDetails);
  if (res.headersSent) return next(error);
  const response = apiErrorResponse(error, requestLanguage(req));
  res.status(response.status).json(response.body);
});

// Keep-alive du serveur HTTP : le client du site (undici) jette ses sockets
// inactives au bout d'environ 4 s, alors que Node fermait une socket inactive
// après 5 s (+ 1 s de marge). Dans cet écart, le client réutilisait une socket
// que le serveur venait de fermer : la requête échouait en ECONNRESET. 0 laisse
// la fermeture au client, qui ne réutilise jamais une socket morte.
// Couvert par tests/server-keepalive.test.js.
const KEEP_ALIVE_TIMEOUT_MS = 0;

/** Applique le réglage keep-alive au serveur HTTP de l'API. */
function configureHttpServer(server) {
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
  return server;
}

/**
 * Serveur HTTP de l'API : le seul chemin qui applique le réglage keep-alive,
 * utilisé par `startServer()` comme par les tests qui l'écoutent en local.
 */
function createApiServer() {
  return configureHttpServer(http.createServer(app));
}

async function startServer() {
  // Échoue tôt et clairement si la configuration manque, avant toute connexion
  // MySQL ou migration.
  assertRequiredEnvironment();
  await sequelize.authenticate();
  await runMigrations('up');
  // Créé au démarrage : les PDF vendus et les médias privés vivent ici, en dehors
  // de tout dossier statique. Un échec d’écriture doit arrêter le serveur tout de suite.
  await ensureLocalStorageDirectories();
  console.info(`Stockage privé local prêt : ${getLocalStorageDirectory()}`);
  try {
    await runSessionRevocationCleanup();
  } catch (error) {
    logError('Échec du nettoyage des sessions révoquées au démarrage :', error);
  }
  const port = Number(process.env.PORT) || 5000;
  const server = createApiServer();
  server.listen(port, '0.0.0.0', () => console.info(`API Islamic Stories à l’écoute sur le port ${port}.`));
  startReminderScheduler();
  startMysteryBoxScheduler();
  startReturnScheduler();
  startPaymentScheduler();
  startSessionRevocationCleanupScheduler();
  return server;
}

async function runSessionRevocationCleanup() {
  const result = await cleanupExpiredRevokedSessions(User);
  if (result.entries) {
    console.info(`Sessions révoquées : ${result.entries} entrée(s) expirée(s) supprimée(s) sur ${result.users} compte(s).`);
  }
  return result;
}

function startSessionRevocationCleanupScheduler() {
  if (sessionRevocationTimer) return sessionRevocationTimer;
  const interval = Number(process.env.SESSION_REVOCATION_CLEANUP_INTERVAL_MS || 86400000);
  if (!Number.isInteger(interval) || interval < 60000 || interval > 604800000) {
    throw new Error('SESSION_REVOCATION_CLEANUP_INTERVAL_MS must be between 60000 and 604800000.');
  }
  let running = false;
  sessionRevocationTimer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await runSessionRevocationCleanup();
    } catch (error) {
      logError('Échec du nettoyage périodique des sessions révoquées :', error);
    } finally {
      running = false;
    }
  }, interval);
  sessionRevocationTimer.unref();
  return sessionRevocationTimer;
}

function startPaymentScheduler() {
  if (paymentTimer) return paymentTimer;
  const interval = Number(process.env.PAYMENT_RECONCILE_INTERVAL_MS || 600000);
  if (!Number.isInteger(interval) || interval < 60000 || interval > 3600000) {
    throw new Error('PAYMENT_RECONCILE_INTERVAL_MS must be between 60000 and 3600000.');
  }
  let running = false;
  paymentTimer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const result = await paymentRoutes.reconcileStalePayments({ olderThanMinutes: 10 });
      if (result.orders || result.donations) {
        console.info(`Stripe reconciliation: ${result.orders} order(s), ${result.donations} donation(s).`);
      }
    } catch (error) {
      logError('Scheduled Stripe reconciliation failed:', error);
    } finally {
      running = false;
    }
  }, interval);
  paymentTimer.unref();
  return paymentTimer;
}

function startReminderScheduler() {
  if (reminderTimer) return reminderTimer;
  const interval = Number(process.env.REMINDER_POLL_INTERVAL_MS || 60000);
  if (!Number.isInteger(interval) || interval < 5000 || interval > 3600000) {
    throw new Error('REMINDER_POLL_INTERVAL_MS must be between 5000 and 3600000.');
  }
  let running = false;
  reminderTimer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const { processed, sent } = await processDueReminders();
      if (processed) console.info(`Rappels traités : ${processed}; e-mails envoyés : ${sent}.`);
    } catch (error) {
      logError('Échec du traitement automatique des rappels :', error);
    } finally {
      running = false;
    }
  }, interval);
  reminderTimer.unref();
  return reminderTimer;
}

function startMysteryBoxScheduler() {
  if (mysteryBoxTimer) return mysteryBoxTimer;
  const interval = Number(process.env.MYSTERY_BOX_POLL_INTERVAL_MS || 60000);
  if (!Number.isInteger(interval) || interval < 5000 || interval > 3600000) {
    throw new Error('MYSTERY_BOX_POLL_INTERVAL_MS must be between 5000 and 3600000.');
  }
  let running = false;
  mysteryBoxTimer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const transitions = await refreshMysteryBoxStatuses();
      const released = await releaseExpiredMysteryBoxReservations();
      if (transitions.activated || transitions.ended) {
        console.info(`Mystery Box : ${transitions.activated} activée(s), ${transitions.ended} terminée(s).`);
      }
      if (released) console.info(`Mystery Box : ${released} réservation(s) libérée(s).`);
    } catch (error) {
      logError('Échec du traitement automatique des Mystery Box :', error);
    } finally {
      running = false;
    }
  }, interval);
  mysteryBoxTimer.unref();
  return mysteryBoxTimer;
}

function startReturnScheduler() {
  if (returnTimer) return returnTimer;
  const interval = Number(process.env.RETURN_POLL_INTERVAL_MS || 300000);
  if (!Number.isInteger(interval) || interval < 5000 || interval > 3600000) {
    throw new Error('RETURN_POLL_INTERVAL_MS must be between 5000 and 3600000.');
  }
  let running = false;
  returnTimer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const result = await processReturnDeadlines();
      if (result.expired || result.reminded) {
        console.info(`Retours : ${result.expired} expiré(s), ${result.reminded} rappel(s) envoyé(s).`);
      }
    } catch (error) {
      logError('Échec du traitement automatique des retours :', error);
    } finally {
      running = false;
    }
  }, interval);
  returnTimer.unref();
  return returnTimer;
}

if (require.main === module) {
  startServer().catch((error) => {
    logError('Impossible de démarrer l’API :', error);
    process.exitCode = 1;
  });
}

module.exports = {
  app,
  resolveCorsOrigins,
  KEEP_ALIVE_TIMEOUT_MS,
  createApiServer,
  startServer,
  startReminderScheduler,
  startMysteryBoxScheduler,
  startReturnScheduler,
  startSessionRevocationCleanupScheduler
};
