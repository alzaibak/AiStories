'use strict';

/**
 * Réglage keep-alive du serveur de production (index.js → startServer()).
 *
 * Le client HTTP du site (undici) jette ses sockets inactives au bout d'environ
 * 4 s ; avec le défaut Node (5 s + 1 s de marge), le serveur fermait une socket
 * que le client croyait vivante et la requête suivante échouait en ECONNRESET.
 * Le correctif ne vivait que dans tests/media-quota-routes.test.js sur un
 * serveur de test : ce fichier couvre le serveur réellement démarré par l'API.
 *
 * Une seule attente de 6,5 s sert de contrôle : une socket laissée sur le
 * serveur de production reste vivante et sert une seconde requête, tandis
 * qu'une socket laissée sur un serveur au défaut Node est fermée par le
 * serveur — c'est exactement le comportement d'avant le correctif.
 *
 * Aucun accès MySQL : le serveur de production est construit et écouté en
 * local, sans `startServer()` (qui migre la base et lance les planificateurs).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');

const {
  app,
  KEEP_ALIVE_TIMEOUT_MS,
  createApiServer,
  startServer
} = require('../index');

// Défaut Node : 5000 ms de keep-alive + 1000 ms de marge avant la fermeture.
const IDLE_BEYOND_DEFAULT_MS = 6500;
const HEALTH_BODY = '{"status":"ok","service":"islamic-stories-api"}';
const HEALTH_BYTES = Buffer.byteLength(HEALTH_BODY);
const HEALTH_REQUEST = 'GET /api/v1/health HTTP/1.1\r\n'
  + 'Host: 127.0.0.1\r\n'
  + 'Connection: keep-alive\r\n\r\n';

/** Écoute un serveur sur un port libre de la boucle locale. */
function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

function connect(port) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.setEncoding('latin1');
    socket.once('connect', () => resolve(socket));
    socket.once('error', reject);
  });
}

/** Lit une réponse HTTP complète (Content-Length) sur une socket keep-alive. */
function readResponse(socket) {
  return new Promise((resolve, reject) => {
    let raw = '';
    const cleanup = () => {
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
    };
    const onData = (chunk) => {
      raw += chunk;
      const headerEnd = raw.indexOf('\r\n\r\n');
      if (headerEnd === -1) return;
      const head = raw.slice(0, headerEnd);
      const status = Number((head.match(/^HTTP\/1\.1 (\d{3})/) || [])[1]);
      const length = Number((head.match(/\r\nContent-Length: (\d+)/i) || [])[1] || 0);
      if (raw.length < headerEnd + 4 + length) return;
      cleanup();
      resolve({ status, head, body: raw.slice(headerEnd + 4, headerEnd + 4 + length) });
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    const onClose = () => {
      cleanup();
      reject(new Error('Socket fermée par le serveur avant la réponse.'));
    };
    socket.on('data', onData);
    socket.once('error', onError);
    socket.once('close', onClose);
  });
}

test('the production server keeps an idle socket open past the Node default', async (t) => {
  // Le réglage lui-même : 0, et non les 5 s par défaut.
  assert.equal(KEEP_ALIVE_TIMEOUT_MS, 0);

  // Câblage : startServer() construit son serveur avec createApiServer().
  assert.match(String(startServer), /createApiServer\(\)/);

  // Le serveur de production et son réglage, sans ouvrir de port public.
  const production = createApiServer();
  assert.equal(production.keepAliveTimeout, 0, 'startServer() applique le réglage keep-alive');

  // Témoin : le défaut Node, c'est-à-dire le comportement d'avant le correctif.
  const control = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': HEALTH_BYTES });
    res.end(HEALTH_BODY);
  });
  assert.equal(control.keepAliveTimeout, 5000, 'le défaut Node reste la référence');

  const [productionPort, controlPort] = await Promise.all([listen(production), listen(control)]);
  const closed = { production: false, control: false };
  let productionSocket;
  let controlSocket;
  t.after(async () => {
    if (productionSocket) productionSocket.destroy();
    if (controlSocket) controlSocket.destroy();
    await Promise.all([closeServer(production), closeServer(control)]);
  });

  productionSocket = await connect(productionPort);
  controlSocket = await connect(controlPort);
  productionSocket.once('close', () => { closed.production = true; });
  controlSocket.once('close', () => { closed.control = true; });

  productionSocket.write(HEALTH_REQUEST);
  const health = await readResponse(productionSocket);
  assert.equal(health.status, 200);
  assert.deepEqual(JSON.parse(health.body), JSON.parse(HEALTH_BODY));

  controlSocket.write(HEALTH_REQUEST);
  const controlAnswer = await readResponse(controlSocket);
  assert.equal(controlAnswer.status, 200);

  // Une seule attente, juste après la fermeture par défaut (5 s + 1 s de marge).
  await new Promise((resolve) => setTimeout(resolve, IDLE_BEYOND_DEFAULT_MS));

  assert.equal(closed.control, true, 'le défaut Node ferme bien la socket inactive');
  assert.equal(closed.production, false, 'le serveur de production la garde ouverte');

  // La socket de production est réutilisée telle quelle, comme le fait undici :
  // la réponse doit arriver sur la même socket, sans ECONNRESET.
  productionSocket.write(HEALTH_REQUEST);
  const reused = await readResponse(productionSocket);
  assert.equal(reused.status, 200);
  assert.deepEqual(JSON.parse(reused.body), JSON.parse(HEALTH_BODY));
  assert.equal(closed.production, false);
});
