const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const zlib = require('node:zlib');

// La grosse réponse de test vient de la documentation OpenAPI, absente en
// production sauf activation explicite : le test doit rester vrai en CI.
process.env.API_DOCS_ENABLED = 'true';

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
  return server.address().port;
}

/** Requête brute : `fetch` décompresse et masque les octets réellement reçus. */
function getRaw(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, path, method: 'GET', headers }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({
        status: response.statusCode,
        headers: response.headers,
        body: Buffer.concat(chunks)
      }));
    });
    request.on('error', reject);
    request.end();
  });
}

function decoded(body, encoding) {
  if (encoding === 'gzip') return zlib.gunzipSync(body);
  if (encoding === 'br') return zlib.brotliDecompressSync(body);
  return body;
}

test('une réponse JSON de plus d\u2019un kilooctet est compressée et reste valide', async (context) => {
  const port = await startTestServer(context);
  const plain = await getRaw(port, '/api/v1/openapi.json');
  const compressed = await getRaw(port, '/api/v1/openapi.json', { 'accept-encoding': 'gzip, br' });

  assert.equal(plain.status, 200);
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(compressed.status, 200);
  assert.match(compressed.headers['content-encoding'], /^(gzip|br)$/);
  assert.match(compressed.headers.vary, /accept-encoding/i);
  assert.ok(
    compressed.body.length < plain.body.length / 2,
    `compression attendue : ${compressed.body.length} octets contre ${plain.body.length}`
  );

  const payload = JSON.parse(decoded(compressed.body, compressed.headers['content-encoding']).toString('utf8'));
  assert.equal(typeof payload.openapi, 'string');
});

test('un 304 annonce aussi la variance sur l\u2019encodage', async (context) => {
  const port = await startTestServer(context);
  const first = await getRaw(port, '/api/v1/openapi.json', { 'accept-encoding': 'gzip' });
  const cached = await getRaw(port, '/api/v1/openapi.json', {
    'accept-encoding': 'gzip',
    'if-none-match': first.headers.etag
  });

  assert.equal(cached.status, 304);
  assert.match(cached.headers.vary, /accept-encoding/i);
  assert.equal(cached.body.length, 0);
});

test('une petite réponse JSON n\u2019est pas compressée', async (context) => {
  const port = await startTestServer(context);
  const response = await getRaw(port, '/api/v1/health', { 'accept-encoding': 'gzip, br' });

  assert.equal(response.status, 200);
  assert.equal(response.headers['content-encoding'], undefined);
  assert.deepEqual(JSON.parse(response.body.toString('utf8')), {
    status: 'ok',
    service: 'islamic-stories-api'
  });
});
