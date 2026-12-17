const fetch = require('./support/localFetch');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { app, resolveCorsOrigins } = require('../index');

async function startTestServer(context) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  context.after(() => new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  }));
  return `http://127.0.0.1:${server.address().port}`;
}

function firstClientOrigin() {
  return (process.env.CLIENT_URL || process.env.CLIENT_DOMAIN || 'http://localhost:8080')
    .split(',')[0]
    .trim();
}

test('l’API ferme sa CSP, interdit le cadrage et déclare Permissions-Policy', async (context) => {
  const apiUrl = await startTestServer(context);
  const response = await fetch(`${apiUrl}/api/v1/health`);

  assert.equal(response.status, 200);
  const csp = response.headers.get('content-security-policy');
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.ok(!csp.includes("script-src 'self'"), 'aucun script autorisé sur les réponses API');
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  assert.match(response.headers.get('strict-transport-security'), /max-age=31536000/);
  assert.equal(response.headers.get('x-powered-by'), null);
  assert.equal(
    response.headers.get('permissions-policy'),
    'camera=(), microphone=(), geolocation=(), usb=(), payment=(self), interest-cohort=()'
  );
});

test('le CORS n’annonce que les méthodes et en-têtes nécessaires', async (context) => {
  const apiUrl = await startTestServer(context);
  const origin = firstClientOrigin();

  const preflight = await fetch(`${apiUrl}/api/v1/payments/books/checkout`, {
    method: 'OPTIONS',
    headers: {
      origin,
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'authorization, content-type, idempotency-key, x-csrf-token'
    }
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
  assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true');
  assert.equal(preflight.headers.get('access-control-max-age'), '600');
  const allowedHeaders = preflight.headers.get('access-control-allow-headers').toLowerCase();
  for (const header of ['authorization', 'content-type', 'idempotency-key', 'x-csrf-token']) {
    assert.ok(allowedHeaders.includes(header), `${header} doit être autorisé`);
  }
  const allowedMethods = preflight.headers.get('access-control-allow-methods');
  assert.ok(!allowedMethods.includes('TRACE'));
  const exposed = preflight.headers.get('access-control-expose-headers').toLowerCase();
  assert.ok(exposed.includes('x-download-remaining'));

  // Une méthode non annoncée n'apparaît pas dans le préflight : le navigateur
  // refuse alors la requête réelle.
  const tracePreflight = await fetch(`${apiUrl}/api/v1/health`, {
    method: 'OPTIONS',
    headers: { origin, 'access-control-request-method': 'TRACE' }
  });
  const traceMethods = tracePreflight.headers.get('access-control-allow-methods') || '';
  assert.ok(!traceMethods.includes('TRACE'));
  assert.ok(!traceMethods.includes('CONNECT'));
});

test('Vary: Origin est annoncé sur toutes les réponses, y compris celles refusées', async (context) => {
  const apiUrl = await startTestServer(context);
  const origin = firstClientOrigin();
  const cases = [
    ['origine autorisée', { origin }, 'GET', '/api/v1/health'],
    ['origine refusée', { origin: 'https://untrusted.example' }, 'GET', '/api/v1/health'],
    ['sans origine', {}, 'GET', '/api/v1/health'],
    ['préflight autorisé', { origin, 'access-control-request-method': 'POST' }, 'OPTIONS', '/api/v1/payments/books/checkout'],
    ['préflight refusé', { origin: 'https://untrusted.example', 'access-control-request-method': 'POST' }, 'OPTIONS', '/api/v1/payments/books/checkout']
  ];

  for (const [label, headers, method, path] of cases) {
    const response = await fetch(`${apiUrl}${path}`, { method, headers });
    assert.ok(response.status < 500, `${label} : statut inattendu ${response.status}`);
    const vary = response.headers.get('vary') || '';
    assert.ok(vary.toLowerCase().includes('origin'), `${label} : Vary doit citer Origin (reçu ${JSON.stringify(vary)})`);
    if (label === 'origine refusée' || label === 'préflight refusé') {
      assert.equal(response.headers.get('access-control-allow-origin'), null, `${label} : aucune origine ne doit être autorisée`);
    }
  }
});

test('une requête sans Origin ne reçoit jamais Access-Control-Allow-Origin: *', async (context) => {
  const apiUrl = await startTestServer(context);
  const response = await fetch(`${apiUrl}/api/v1/health`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('access-control-allow-origin'), null);
});

function cspFromHeaders(file) {
  const content = fs.readFileSync(path.join(__dirname, '..', '..', 'public', file), 'utf8')
    .replaceAll('__API_ORIGIN__', 'https://api.dipahnt.fr');
  const match = content.match(/^\s*Content-Security-Policy:\s*(.+)$/m);
  assert.ok(match, `${file} doit contenir une Content-Security-Policy appliquée`);
  return match[1];
}

function directive(policy, name) {
  const entry = policy.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name} `));
  assert.ok(entry, `directive ${name} absente`);
  return entry.slice(name.length).trim().split(/\s+/);
}

test('les en-têtes statiques appliquent la CSP au lieu de la laisser en Report-Only', () => {
  for (const file of ['_headers', '_headers.admin']) {
    const content = fs.readFileSync(path.join(__dirname, '..', '..', 'public', file), 'utf8');
    assert.match(content, /^\s*Content-Security-Policy:/m, `${file} doit appliquer la CSP`);
    assert.doesNotMatch(content, /Content-Security-Policy-Report-Only:/, `${file} ne doit plus être en Report-Only`);
  }
});

test('la CSP publique autorise les ressources légitimes sans ouvrir les scripts', () => {
  const policy = cspFromHeaders('_headers');
  for (const source of ['https://js.stripe.com', 'https://*.js.stripe.com', 'https://checkout.stripe.com']) {
    assert.ok(directive(policy, 'script-src').includes(source), `script-src doit autoriser ${source}`);
  }
  for (const source of [
    'https://www.youtube-nocookie.com',
    'https://player.vimeo.com',
    'https://js.stripe.com',
    'https://hooks.stripe.com',
    'https://checkout.stripe.com'
  ]) {
    assert.ok(directive(policy, 'frame-src').includes(source), `frame-src doit autoriser ${source}`);
  }
  for (const source of ['https://api.dipahnt.fr', 'https://api.stripe.com', 'https://checkout.stripe.com']) {
    assert.ok(directive(policy, 'connect-src').includes(source), `connect-src doit autoriser ${source}`);
  }
  for (const name of ['img-src', 'media-src']) {
    const sources = directive(policy, name);
    assert.ok(sources.includes('https://api.dipahnt.fr'), `${name} doit autoriser l’origine API`);
    assert.equal(sources.includes('https:'), false, `${name} ne doit pas autoriser tout HTTPS`);
  }
  assert.deepEqual(directive(policy, 'script-src-attr'), ["'none'"]);
  assert.deepEqual(directive(policy, 'object-src'), ["'none'"]);
});

test('la CSP admin autorise les images externes sans scripts ni cadres tiers', () => {
  const policy = cspFromHeaders('_headers.admin');
  assert.deepEqual(directive(policy, 'script-src'), ["'self'"]);
  const imageSources = directive(policy, 'img-src');
  assert.ok(imageSources.includes('https://api.dipahnt.fr'), 'img-src doit autoriser l’origine API');
  assert.equal(imageSources.includes('https:'), false, 'img-src ne doit pas autoriser tout HTTPS');
  const mediaSources = directive(policy, 'media-src');
  assert.ok(mediaSources.includes('https://api.dipahnt.fr'));
  assert.equal(mediaSources.includes('https:'), false, 'media-src ne doit pas autoriser tout HTTPS');
  assert.equal(policy.includes('stripe.com'), false, 'l’admin ne charge pas Stripe');
  assert.deepEqual(directive(policy, 'script-src-attr'), ["'none'"]);
});

test('les en-têtes CSP lisent l’origine de l’API depuis le build', async () => {
  for (const file of ['_headers', '_headers.admin']) {
    const raw = fs.readFileSync(path.join(__dirname, '..', '..', 'public', file), 'utf8');
    assert.ok(raw.includes('__API_ORIGIN__'), `${file} doit utiliser le jeton d’origine API`);
    assert.doesNotMatch(
      raw,
      /^\s*(?:Content-Security-Policy|.*(?:img-src|connect-src|media-src|report-uri)):[^\n]*https:\/\/api\.dipahnt\.fr/m,
      `${file} ne doit pas coder l’origine API en dur dans la CSP`
    );
  }
  const { renderCspHeaders } = await import('../../scripts/csp-headers.mjs');
  const rendered = renderCspHeaders(
    'img-src __API_ORIGIN__; report-uri __API_ORIGIN__/api/v1/csp-report',
    { API_PUBLIC_URL: 'https://api.example.test/api/v1' }
  );
  assert.equal(rendered, 'img-src https://api.example.test; report-uri https://api.example.test/api/v1/csp-report');
});

test('les origines de développement ne sont pas autorisées en production', () => {
  const production = resolveCorsOrigins({
    nodeEnv: 'production',
    clientUrl: 'https://www.example.test',
    adminUrl: 'https://admin.example.test'
  });
  assert.equal(production.clientOrigins.includes('http://localhost:8080'), false);
  assert.equal(production.clientOrigins.includes('http://127.0.0.1:8080'), false);
  assert.equal(production.adminOrigins.includes('http://localhost:8081'), false);
  assert.equal(production.adminOrigins.includes('http://127.0.0.1:8081'), false);
  assert.ok(production.clientOrigins.includes('https://www.example.test'));
  assert.ok(production.adminOrigins.includes('https://admin.example.test'));
  assert.ok(production.clientOrigins.includes('https://localhost'), 'les applications natives gardent leur origine');

  const development = resolveCorsOrigins({
    nodeEnv: 'development',
    clientUrl: 'https://www.example.test',
    adminUrl: 'https://admin.example.test'
  });
  assert.ok(development.clientOrigins.includes('http://localhost:8080'));
  assert.ok(development.adminOrigins.includes('http://localhost:8081'));
});

test('Swagger est fermé en production et reste ouvert hors production', async (context) => {
  const apiUrl = await startTestServer(context);
  const previousNodeEnv = process.env.NODE_ENV;
  const previousDocsFlag = process.env.API_DOCS_ENABLED;
  delete process.env.API_DOCS_ENABLED;
  try {
    const openResponse = await fetch(`${apiUrl}/api/v1/openapi.json`);
    assert.equal(openResponse.status, 200);

    const docsResponse = await fetch(`${apiUrl}/api/v1/docs/`);
    assert.equal(docsResponse.status, 200);
    const docsCsp = docsResponse.headers.get('content-security-policy');
    assert.match(docsCsp, /script-src 'self' 'unsafe-inline'/, 'Swagger a besoin de ses scripts inline');

    process.env.NODE_ENV = 'production';
    for (const path of ['/api/v1/openapi.json', '/api/v1/docs/', '/api/v1/docs/swagger-ui-bundle.js']) {
      const response = await fetch(`${apiUrl}${path}`);
      assert.equal(response.status, 404, `${path} doit être fermé en production`);
      const body = await response.json();
      assert.equal(body.message, 'Route API introuvable.');
    }

    process.env.API_DOCS_ENABLED = 'true';
    const forced = await fetch(`${apiUrl}/api/v1/openapi.json`);
    assert.equal(forced.status, 200, 'API_DOCS_ENABLED=true réactive la documentation');
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousDocsFlag === undefined) delete process.env.API_DOCS_ENABLED;
    else process.env.API_DOCS_ENABLED = previousDocsFlag;
  }
});
