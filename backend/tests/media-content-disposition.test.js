const fetch = require('./support/localFetch');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const jwt = require('jsonwebtoken');

const { app } = require('../index');
const { MediaAsset, User } = require('../models');
const { getLocalStorageDirectory } = require('../utils/documentStorage');

// Un éditeur est privilégié : `canAccessMedia` répond « accessible » sans
// interroger histoire, partie ou livre.
const EDITOR = {
  id: 7,
  role: 'EDITOR',
  status: 'ACTIVE',
  emailVerifiedAt: new Date(),
  tokenVersion: 0,
  mustChangePassword: false,
  language: 'fr'
};

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'media-disposition-'));
const PDF_KEY = 'local/private-story-media/disposition-test-pdf';
const IMAGE_KEY = 'local/private-story-media/disposition-test-image';

let server;
let baseUrl;
let token;
const originals = {};

test.before(async () => {
  process.env.STORAGE_DRIVER = 'local';
  process.env.STORAGE_LOCAL_DIRECTORY = tempRoot;
  process.env.JWT_SECRET_KEY = 'test-secret-media-disposition';

  fs.mkdirSync(path.join(tempRoot, 'private-story-media'), { recursive: true });
  fs.writeFileSync(path.join(tempRoot, 'private-story-media', 'disposition-test-pdf'), '%PDF-1.4\ntest\n%%EOF\n');
  fs.writeFileSync(path.join(tempRoot, 'private-story-media', 'disposition-test-image'), Buffer.from('image'));

  originals.userFindByPk = User.findByPk;
  originals.mediaFindByPk = MediaAsset.findByPk;
  User.findByPk = async () => EDITOR;
  token = jwt.sign(
    { id: EDITOR.id, role: EDITOR.role, status: EDITOR.status, tokenVersion: 0, jti: 'media-content-disposition' },
    process.env.JWT_SECRET_KEY
  );
  MediaAsset.findByPk = async (id) => ({
    id: Number(id),
    storageKey: Number(id) === 1 ? PDF_KEY : IMAGE_KEY,
    mimeType: Number(id) === 1 ? 'application/pdf' : 'image/webp',
    depictionPolicyConfirmed: true,
    metadata: {},
    mediaType: Number(id) === 1 ? 'ebook' : 'image'
  });

  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/v1/media-assets`;
});

test.after(async () => {
  User.findByPk = originals.userFindByPk;
  MediaAsset.findByPk = originals.mediaFindByPk;
  // Par précaution : aucune connexion ne doit rester ouverte à la sortie du
  // processus (assertion libuv `!(handle->flags & UV_HANDLE_CLOSING)`).
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

test('un PDF privé est servi en pièce jointe', async () => {
  const response = await fetch(`${baseUrl}/1/file`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-disposition'), 'attachment');
  assert.equal(response.headers.get('content-type'), 'application/pdf');
  assert.equal(await response.text(), '%PDF-1.4\ntest\n%%EOF\n');

  // Le PDF n'est jamais encadré par le site : ProfilePage le récupère en blob
  // (`URL.createObjectURL` + « télécharger ») et les réponses `https` sont
  // ouvertes en navigation de haut niveau. `X-Frame-Options: DENY` et
  // `frame-ancestors 'none'` ne gênent donc ni le téléchargement ni l'ouverture.
  // Si un aperçu PDF en iframe est ajouté un jour, assouplir ces deux en-têtes
  // sur cette seule route (pas sur toute l'API).
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
  assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
});

test('une image privée reste affichable en ligne', async () => {
  const response = await fetch(`${baseUrl}/2/file`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-disposition'), 'inline');
  assert.equal(response.headers.get('content-type'), 'image/webp');
});

test('le stockage local pointe bien sur le dossier temporaire du test', () => {
  assert.equal(getLocalStorageDirectory(), path.resolve(tempRoot));
});
