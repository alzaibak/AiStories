const fetch = require('./support/localFetch');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const jwt = require('jsonwebtoken');

const downloads = require('../utils/bookDownloads');
const contentAccess = require('../utils/contentAccess');
const { SAMPLE_EBOOK_STORAGE_KEY } = require('../utils/sampleEbook');

// Le rejet de releaseDownload ne doit jamais devenir un unhandledRejection :
// une panne SQL pendant un téléchargement interrompu ne doit pas tuer l'API.
downloads.consumeDownload = async () => ({
  allowed: true,
  unlimited: false,
  entitlementId: 77,
  contentLanguage: 'fr',
  remaining: 0
});
downloads.releaseDownload = async () => {
  throw new Error('simulation de panne SQL');
};
contentAccess.canAccessBook = async () => true;

const { app } = require('../index');
const { getLocalStorageDirectory } = require('../utils/documentStorage');
const { Book, User } = require('../models');

const localPdfKey = 'local/release-rejection-test.pdf';
const temporaryPdf = path.join(getLocalStorageDirectory(), 'release-rejection-test.pdf');
const LARGE_BYTES = 2 * 1024 * 1024;

let server;
let localServer;
let baseUrl;
let token;
let originalFindUser;
let originalFindBook;
let previousSecret;

test.before(async () => {
  previousSecret = process.env.JWT_SECRET_KEY;
  process.env.JWT_SECRET_KEY = 'test-secret-for-release-download-rejection';
  fs.mkdirSync(path.dirname(temporaryPdf), { recursive: true });
  fs.writeFileSync(temporaryPdf, Buffer.alloc(LARGE_BYTES, 0x61));
  originalFindUser = User.findByPk;
  originalFindBook = Book.findOne;
  User.findByPk = async () => ({
    id: 42,
    role: 'READER',
    status: 'ACTIVE',
    emailVerifiedAt: new Date(),
    tokenVersion: 0,
    mustChangePassword: false,
    language: 'fr'
  });
  Book.findOne = async ({ where }) => ({
    id: where.slug === 'sample-book' ? 502 : 501,
    slug: where.slug,
    format: 'ebook',
    status: 'published',
    isPublished: true,
    fileStorageKey: where.slug === 'sample-book' ? SAMPLE_EBOOK_STORAGE_KEY : localPdfKey,
    bookFiles: where.slug === 'sample-book' ? null : { fr: { key: localPdfKey, name: 'test.pdf' } }
  });
  localServer = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    localServer.once('listening', resolve);
    localServer.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${localServer.address().port}/api/v1/books`;
  token = jwt.sign(
    { id: 42, role: 'READER', status: 'ACTIVE', tokenVersion: 0, jti: 'download-release-rejection' },
    process.env.JWT_SECRET_KEY
  );
});

test.after(async () => {
  User.findByPk = originalFindUser;
  Book.findOne = originalFindBook;
  if (previousSecret === undefined) delete process.env.JWT_SECRET_KEY;
  else process.env.JWT_SECRET_KEY = previousSecret;
  fs.rmSync(temporaryPdf, { force: true });
  await new Promise((resolve) => localServer.close(resolve));
  if (server) await new Promise((resolve) => server.close(resolve));
});

function abortMidTransfer(slug, route) {
  return new Promise((resolve, reject) => {
    const target = new URL(`${baseUrl}/${slug}/${route}`);
    const request = http.get({
      hostname: target.hostname,
      port: target.port,
      path: `${target.pathname}${target.search}`,
      headers: { authorization: `Bearer ${token}` }
    }, (response) => {
      if (response.statusCode !== 200) {
        reject(new Error(`statut inattendu : ${response.statusCode}`));
        response.resume();
        return;
      }
      response.once('data', () => {
        response.destroy();
        resolve();
      });
    });
    request.on('error', reject);
  });
}

test('un échec de releaseDownload sur transfert interrompu ne produit aucun rejet non géré', async () => {
  const unhandled = [];
  const onUnhandled = (reason) => { unhandled.push(reason); };
  process.on('unhandledRejection', onUnhandled);
  try {
    await abortMidTransfer('local-book', 'local-download');
    await abortMidTransfer('sample-book', 'sample-download');
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.deepEqual(unhandled, [], 'releaseDownload doit absorber ses rejets');
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});
