const fetch = require('./support/localFetch');

const test = require('node:test');
const assert = require('node:assert/strict');
const { app } = require('../index');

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

function postReport(apiUrl, body, contentType = 'application/csp-report') {
  return fetch(`${apiUrl}/api/v1/csp-report`, {
    method: 'POST',
    headers: { 'content-type': contentType },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  });
}

test('un rapport CSP historique est accepté sans authentification et journalisé nettoyé', async (context) => {
  const apiUrl = await startTestServer(context);
  const logged = [];
  const originalWarn = console.warn;
  console.warn = (...args) => logged.push(args.join(' '));
  try {
    const response = await postReport(apiUrl, {
      'csp-report': {
        'document-uri': 'https://www.dipahnt.fr/fr/stories?token=secret#fragment',
        'violated-directive': 'script-src',
        'effective-directive': 'script-src-elem',
        'blocked-uri': 'https://cdn.example.test/vendor.js',
        'source-file': 'https://www.dipahnt.fr/assets/index.js',
        'line-number': 42,
        disposition: 'report',
        'script-sample': `x${'y'.repeat(400)}`
      }
    });

    assert.equal(response.status, 204);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('access-control-allow-credentials'), null);

    const line = logged.find((entry) => entry.startsWith('[csp-report]'));
    assert.ok(line, 'la violation doit être journalisée');
    const report = JSON.parse(line.replace('[csp-report] ', ''));
    assert.equal(report.violatedDirective, 'script-src');
    assert.equal(report.effectiveDirective, 'script-src-elem');
    assert.equal(report.blockedUri, 'https://cdn.example.test/vendor.js');
    assert.equal(report.line, 42);
    assert.equal(report.documentUri, 'https://www.dipahnt.fr/fr/stories');
    assert.ok(!line.includes('token=secret'), 'les paramètres d’URL ne doivent pas être journalisés');
    assert.ok(!line.includes('#fragment'));
    assert.ok(report.sample.length <= 120, 'un extrait de script est tronqué');
  } finally {
    console.warn = originalWarn;
  }
});

test('le format Reporting API (reports+json) est accepté, y compris plusieurs rapports', async (context) => {
  const apiUrl = await startTestServer(context);
  const logged = [];
  const originalWarn = console.warn;
  console.warn = (...args) => logged.push(args.join(' '));
  try {
    const response = await postReport(apiUrl, [
      { type: 'csp-violation', url: 'https://www.dipahnt.fr/ar', body: { 'effective-directive': 'img-src', 'blocked-uri': 'https://tracker.example/p.gif' } },
      { type: 'csp-violation', url: 'https://www.dipahnt.fr/ar', body: { 'effective-directive': 'frame-src', 'blocked-uri': 'https://www.youtube.com/embed/x' } }
    ], 'application/reports+json');

    assert.equal(response.status, 204);
    const lines = logged.filter((entry) => entry.startsWith('[csp-report]'));
    assert.equal(lines.length, 2);
    assert.ok(lines.some((line) => line.includes('img-src')));
    assert.ok(lines.some((line) => line.includes('frame-src')));
  } finally {
    console.warn = originalWarn;
  }
});

test('un corps illisible est refusé sans journaliser de violation', async (context) => {
  const apiUrl = await startTestServer(context);
  const logged = [];
  const originalWarn = console.warn;
  console.warn = (...args) => logged.push(args.join(' '));
  try {
    for (const body of ['{}', JSON.stringify({ hello: 'world' }), JSON.stringify({ 'csp-report': 'nope' })]) {
      const response = await postReport(apiUrl, body);
      assert.equal(response.status, 400);
    }
    assert.equal(logged.filter((entry) => entry.startsWith('[csp-report]')).length, 0);
  } finally {
    console.warn = originalWarn;
  }
});

test('un rapport trop volumineux est refusé', async (context) => {
  const apiUrl = await startTestServer(context);
  const oversized = JSON.stringify({
    'csp-report': {
      'document-uri': 'https://www.dipahnt.fr/',
      'violated-directive': 'script-src',
      'blocked-uri': `https://example.test/${'a'.repeat(20 * 1024)}`
    }
  });
  const response = await postReport(apiUrl, oversized);
  assert.equal(response.status, 413);
});
