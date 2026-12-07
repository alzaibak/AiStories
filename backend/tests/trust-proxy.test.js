const fetch = require('./support/localFetch');

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const express = require('express');
const { app } = require('../index');
const { parseTrustProxy, resolveTrustProxy } = require('../utils/trustProxy');

test('TRUST_PROXY est désactivé par défaut', () => {
  for (const value of [undefined, null, '', '   ', '0', 'false', 'FALSE']) {
    assert.equal(parseTrustProxy(value), false, `valeur ${JSON.stringify(value)}`);
  }
  assert.equal(app.get('trust proxy'), false, 'sans TRUST_PROXY, l’app ne fait confiance à aucun proxy');
});

test('TRUST_PROXY accepte un nombre de sauts ou une liste de proxys', () => {
  assert.equal(parseTrustProxy('1'), 1);
  assert.equal(parseTrustProxy('2'), 2);
  assert.deepEqual(parseTrustProxy('loopback, 10.0.0.0/8'), ['loopback', '10.0.0.0/8']);
  assert.equal(parseTrustProxy('true'), true);
});

test('TRUST_PROXY=true est refusé en production, accepté ailleurs', () => {
  assert.throws(
    () => resolveTrustProxy({ value: 'true', nodeEnv: 'production' }),
    (error) => error.code === 'TRUST_PROXY_PERMISSIVE'
      && /TRUST_PROXY=true est refusé/.test(error.message)
      && /TRUST_PROXY=1/.test(error.message)
      && /plages/.test(error.message)
  );
  assert.throws(() => resolveTrustProxy({ value: 'TRUE', nodeEnv: 'PRODUCTION' }), /refusé/);

  // Les autres valeurs gardent le comportement actuel, en production comme ailleurs.
  assert.equal(resolveTrustProxy({ value: '1', nodeEnv: 'production' }), 1);
  assert.deepEqual(
    resolveTrustProxy({ value: 'loopback,10.0.0.0/8', nodeEnv: 'production' }),
    ['loopback', '10.0.0.0/8']
  );
  assert.equal(resolveTrustProxy({ value: undefined, nodeEnv: 'production' }), false);
  assert.equal(resolveTrustProxy({ value: 'false', nodeEnv: 'production' }), false);
  assert.equal(resolveTrustProxy({ value: 'true', nodeEnv: 'development' }), true);
  assert.equal(resolveTrustProxy({ value: 'true', nodeEnv: undefined }), true);
});

test('l’application refuse de démarrer en production avec TRUST_PROXY=true', () => {
  const result = spawnSync(process.execPath, ['-e', "require('./index')"], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, NODE_ENV: 'production', TRUST_PROXY: 'true' },
    encoding: 'utf8',
    timeout: 90000
  });

  assert.notEqual(result.status, 0, 'le démarrage doit échouer');
  assert.match(result.stderr, /TRUST_PROXY=true est refusé quand NODE_ENV=production/);
  assert.match(result.stderr, /TRUST_PROXY=1/);
  assert.match(result.stderr, /plages de confiance/);
});

test('sans trust proxy, un X-Forwarded-* forgé est ignoré', async (context) => {
  const probe = express();
  probe.set('trust proxy', parseTrustProxy(undefined));
  probe.get('/', (req, res) => res.json({ ip: req.ip, secure: req.secure }));

  const server = probe.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  context.after(() => new Promise((resolve) => server.close(resolve)));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/`, {
    headers: { 'x-forwarded-for': '203.0.113.9', 'x-forwarded-proto': 'https' }
  });
  const body = await response.json();
  assert.match(body.ip, /127\.0\.0\.1|::1/);
  assert.equal(body.secure, false);
});

test('avec TRUST_PROXY=1, req.ip et req.secure suivent les en-têtes du proxy', async (context) => {
  const probe = express();
  probe.set('trust proxy', parseTrustProxy('1'));
  probe.get('/', (req, res) => res.json({ ip: req.ip, secure: req.secure }));

  const server = probe.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  context.after(() => new Promise((resolve) => server.close(resolve)));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/`, {
    headers: { 'x-forwarded-for': '203.0.113.9', 'x-forwarded-proto': 'https' }
  });
  const body = await response.json();
  assert.equal(body.ip, '203.0.113.9');
  assert.equal(body.secure, true);
});

const CSP_REPORT_BODY = JSON.stringify({
  'csp-report': {
    'document-uri': 'https://www.dipahnt.fr/histoires?token=abc',
    'violated-directive': 'script-src',
    'blocked-uri': 'https://cdn.example.test/fichier.js'
  }
});

async function postCspReport(baseUrl, clientIp) {
  return fetch(`${baseUrl}/api/v1/csp-report`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': clientIp },
    body: CSP_REPORT_BODY
  });
}

test('sans TRUST_PROXY, tous les clients partagent le compteur du limiteur', async (context) => {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  context.after(() => new Promise((resolve) => server.close(resolve)));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  // Le limiteur CSP autorise 60 rapports par minute : les 60 premiers passent.
  for (let index = 0; index < 60; index += 1) {
    const response = await postCspReport(baseUrl, '203.0.113.10');
    assert.equal(response.status, 204, `requête ${index + 1}`);
  }

  // Un second X-Forwarded-For différent ne crée pas de nouveau compteur :
  // sans trust proxy, req.ip reste l'adresse de la connexion TCP.
  const secondClient = await postCspReport(baseUrl, '198.51.100.20');
  assert.equal(secondClient.status, 429);
});

test('avec TRUST_PROXY=1, chaque IP cliente a son propre compteur', () => {
  const script = [
    "const { app } = require('./index');",
    `const body = ${JSON.stringify(CSP_REPORT_BODY)};`,
    "const post = (base, ip) => fetch(base, {",
    "  method: 'POST',",
    "  headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },",
    '  body',
    '});',
    "const server = app.listen(0, '127.0.0.1', async () => {",
    "  const base = 'http://127.0.0.1:' + server.address().port + '/api/v1/csp-report';",
    '  const statuses = [];',
    "  for (let index = 0; index < 61; index += 1) statuses.push((await post(base, '203.0.113.10')).status);",
    "  const secondClient = await post(base, '198.51.100.20');",
    '  console.log(JSON.stringify({',
    '    firstSixty: statuses.slice(0, 60),',
    '    sixtyFirst: statuses[60],',
    '    secondClient: secondClient.status',
    '  }));',
    '  server.close();',
    '});'
  ].join('\n');

  const result = spawnSync(process.execPath, ['-e', script], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, TRUST_PROXY: '1', NODE_ENV: 'test' },
    encoding: 'utf8',
    timeout: 120000
  });

  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout.trim().split('\n').pop());
  assert.ok(output.firstSixty.every((status) => status === 204), 'les 60 premiers rapports de la première IP passent');
  assert.equal(output.sixtyFirst, 429, 'le 61e rapport de la première IP est limité');
  assert.equal(output.secondClient, 204, 'la seconde IP dispose de son propre compteur');
});

test('l’application démarre et répond en production avec TRUST_PROXY=1, HSTS inclus', () => {
  const script = [
    "const { app } = require('./index');",
    "const server = app.listen(0, '127.0.0.1', async () => {",
    "  const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/v1/health');",
    '  console.log(JSON.stringify({',
    '    status: response.status,',
    "    hsts: response.headers.get('strict-transport-security'),",
    "    frameOptions: response.headers.get('x-frame-options')",
    '  }));',
    '  server.close();',
    '});'
  ].join('\n');

  const result = spawnSync(process.execPath, ['-e', script], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, NODE_ENV: 'production', TRUST_PROXY: '1' },
    encoding: 'utf8',
    timeout: 90000
  });

  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout.trim().split('\n').pop());
  assert.equal(output.status, 200, 'l’API répond en production');
  assert.equal(output.hsts, 'max-age=31536000; includeSubDomains', 'HSTS est émis au démarrage nominal');
  assert.equal(output.frameOptions, 'DENY');
});

test('TRUST_PROXY et HSTS_* sont lus au démarrage de l’application', () => {
  const script = [
    "const { app } = require('./index');",
    "const server = app.listen(0, '127.0.0.1', async () => {",
    "  const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/v1/health');",
    "  console.log(JSON.stringify({",
    "    trust: app.get('trust proxy'),",
    "    hsts: response.headers.get('strict-transport-security')",
    '  }));',
    '  server.close();',
    '});'
  ].join('\n');

  const result = spawnSync(process.execPath, ['-e', script], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      TRUST_PROXY: '2',
      HSTS_MAX_AGE: '300',
      HSTS_INCLUDE_SUBDOMAINS: 'false',
      NODE_ENV: 'test'
    },
    encoding: 'utf8',
    timeout: 90000
  });

  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout.trim().split('\n').pop());
  assert.equal(output.trust, 2);
  assert.equal(output.hsts, 'max-age=300', 'HSTS_MAX_AGE pilote la montée progressive');
});
