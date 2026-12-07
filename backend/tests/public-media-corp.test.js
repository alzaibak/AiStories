const fetch = require('./support/localFetch');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { app } = require('../index');

const coversDirectory = path.join(__dirname, '..', 'public_uploads', 'covers');
const fileName = `corp-test-${process.pid}.png`;
const filePath = path.join(coversDirectory, fileName);

let server;
let baseUrl;

test.before(async () => {
  fs.mkdirSync(coversDirectory, { recursive: true });
  // Un PNG minimal : le contenu n'a pas d'importance, seuls les en-têtes comptent.
  fs.writeFileSync(filePath, Buffer.from('89504e470d0a1a0a', 'hex'));

  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(filePath, { force: true });
});

test('une image publique est lisible depuis une autre origine (CORP cross-origin)', async () => {
  const response = await fetch(`${baseUrl}/uploads/public/covers/${fileName}`, {
    headers: { origin: 'https://www.example.test' }
  });

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.equal(
    response.headers.get('cross-origin-resource-policy'),
    'cross-origin',
    'sans cela, le navigateur bloque l’image en <img> depuis www ou l’admin'
  );
  assert.match(response.headers.get('cache-control'), /max-age=2592000/);
});

test('le reste de l’API garde une politique de ressource same-origin', async () => {
  for (const path of ['/api/v1/health', '/api/v1/openapi.json']) {
    const response = await fetch(`${baseUrl}${path}`);
    assert.equal(response.status, 200, path);
    assert.equal(
      response.headers.get('cross-origin-resource-policy'),
      'same-origin',
      `${path} ne doit pas être ouvert au cross-origin`
    );
  }
});

test('une image publique inconnue reste un 404, pas une fuite de dossier', async () => {
  const response = await fetch(`${baseUrl}/uploads/public/covers/inconnue-${process.pid}.png`);
  assert.equal(response.status, 404);
  const body = await response.json();
  assert.equal(body.message, 'Route API introuvable.');
});
