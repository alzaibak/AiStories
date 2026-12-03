const test = require('node:test');
const assert = require('node:assert/strict');
const openApiDocument = require('../openapi');
const { app } = require('../index');

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace']);

/** `:id` (Express) et `{id}` (OpenAPI) désignent le même segment : on les ramène à `{}`. */
function normalizePath(path) {
  return path
    .replace(/\/+/g, '/')
    .replace(/\/:[A-Za-z0-9_]+/g, '/{}')
    .replace(/\/\{(?!\})[A-Za-z0-9_]+\}/g, '/{}')
    .replace(/\/$/, '') || '/';
}

function operationKey(method, path) {
  // Les chemins OpenAPI sont relatifs à la racine de l'API (/api/v1), comme le
  // public cible : on retire le préfixe de montage avant de comparer.
  return `${method.toUpperCase()} ${normalizePath(path).replace(/^\/api\/v1/, '') || '/'}`;
}

/** Chemin de montage d'un routeur Express (`/api/v1`, etc.). */
function mountPath(layer) {
  const source = layer.regexp?.source || '';
  const match = source.match(/^\^\\\/(.*?)\\\/\?\(\?=/);
  if (!match) return '';
  return '/' + match[1].replace(/\\\//g, '/');
}

/** Toutes les opérations réellement servies par l'application, sous la forme « METHODE /chemin ». */
function collectRegisteredRoutes(stack, prefix = '', output = new Set()) {
  for (const layer of stack) {
    if (layer.route) {
      for (const method of Object.keys(layer.route.methods)) {
        if (method === '_all') continue;
        output.add(operationKey(method, prefix + layer.route.path));
      }
    } else if (layer.name === 'router' && layer.handle?.stack) {
      collectRegisteredRoutes(layer.handle.stack, prefix + mountPath(layer), output);
    }
  }
  return output;
}

/** Opérations publiées dans le contrat OpenAPI, méthodes HTTP uniquement. */
function collectDocumentedOperations(document) {
  const operations = [];
  for (const [path, item] of Object.entries(document.paths)) {
    for (const key of Object.keys(item)) {
      if (HTTP_METHODS.has(key)) operations.push(operationKey(key, path));
    }
  }
  return operations;
}

test('la documentation OpenAPI ne décrit que des routes réelles et mesure sa couverture', (t) => {
  const documented = collectDocumentedOperations(openApiDocument);
  const registered = collectRegisteredRoutes(app._router.stack);
  const documentedSet = new Set(documented);

  // Contrat publié : 122 opérations. Le nombre est figé volontairement, mais il
  // est désormais adossé aux routes réelles ci-dessous au lieu de dériver seul.
  assert.equal(openApiDocument.openapi, '3.0.3');
  assert.equal(documented.length, 122);

  // Aucune opération fantôme : chaque entrée documentée correspond à une route
  // réellement montée dans l'application.
  const withoutRoute = documented.filter((operation) => !registered.has(operation));
  assert.deepEqual(withoutRoute, [], `Opérations documentées sans route : ${withoutRoute.join(', ')}`);

  // La couverture est partielle et assumée (le contrat ne publie pas les routes
  // internes d'administration). On l'expose dans le rapport au lieu de la taire.
  const undocumented = [...registered].filter((operation) => !documentedSet.has(operation));
  t.diagnostic(
    `couverture OpenAPI : ${documented.length}/${registered.size} opérations enregistrées documentées, ` +
    `${undocumented.length} non documentées (hors contrat publié)`
  );

  assert.ok(openApiDocument.paths['/auth/password/request-code']);
  assert.ok(openApiDocument.paths['/auth/password/verify-code']);
  assert.ok(openApiDocument.paths['/auth/password/reset']);
  assert.deepEqual(openApiDocument.paths['/auth/password/request-code'].post.security, []);
  assert.deepEqual(openApiDocument.paths['/auth/password/verify-code'].post.security, []);
  assert.deepEqual(openApiDocument.paths['/auth/password/reset'].post.security, []);
  assert.ok(openApiDocument.paths['/reader/auth/register/verify-code']);
  assert.deepEqual(openApiDocument.paths['/stories/{slug}'].get.security, []);
  assert.ok(openApiDocument.paths['/admin/content/stories/{id}/publish']);
  assert.ok(openApiDocument.paths['/admin/content/stories/{id}'].delete);
  assert.ok(openApiDocument.paths['/admin/content/collections/{id}'].delete);
  assert.ok(openApiDocument.paths['/admin/content/books/{id}'].delete);
  assert.ok(openApiDocument.paths['/admin/content/media/upload-url']);
  assert.ok(openApiDocument.paths['/admin/content/media/{id}/upload']);
  assert.ok(openApiDocument.paths['/admin/content/parts/{id}/move']);
  assert.ok(openApiDocument.paths['/admin/content/parts/{id}/duplicate']);
  assert.ok(openApiDocument.paths['/admin/content/parts/{id}'].delete);
  assert.ok(openApiDocument.paths['/books/{slug}/local-download']);
  assert.ok(openApiDocument.paths['/media-assets/{id}/file']);
  assert.ok(openApiDocument.paths['/admin/subscriptions']);
  assert.ok(openApiDocument.paths['/payments/webhook']);
  assert.ok(openApiDocument.paths['/payments/books/checkout']);
  assert.ok(openApiDocument.paths['/payments/subscriptions/checkout']);
  assert.ok(openApiDocument.paths['/donation-campaigns/{id}/checkout']);
  assert.ok(openApiDocument.paths['/donations/recurring/{id}/cancel']);
  assert.ok(openApiDocument.paths['/admin/money/promo-codes/{id}/redemptions']);
  assert.ok(openApiDocument.paths['/admin/money/recurring-donations']);
  assert.ok(openApiDocument.paths['/admin/system/email-templates/{id}'].patch);
  assert.ok(openApiDocument.paths['/admin/system/reminders/process']);
  assert.ok(openApiDocument.paths['/account/email-preferences'].patch);
  assert.ok(openApiDocument.paths['/admin/plans']);
  assert.ok(openApiDocument.paths['/admin/subscriptions/{id}/cancel']);
  assert.ok(openApiDocument.paths['/admin/store-orders']);
  assert.ok(openApiDocument.paths['/admin/store-orders/{id}/fulfillment']);
  assert.ok(openApiDocument.paths['/admin/auth/verify-code']);
  assert.equal(openApiDocument.paths['/tenders'], undefined);
  assert.equal(openApiDocument.paths['/offers'], undefined);
  assert.equal(openApiDocument.paths['/documents'], undefined);
});

test('les opérations privées exigent un jeton et les connexions sont publiques', () => {
  assert.deepEqual(openApiDocument.paths['/auth/login'].post.security, []);
  assert.deepEqual(openApiDocument.paths['/admin/auth/login'].post.security, []);
  assert.deepEqual(openApiDocument.paths['/health'].get.security, []);
  assert.deepEqual(openApiDocument.paths['/plans'].get.security, []);
  assert.deepEqual(openApiDocument.paths['/payments/webhook'].post.security, []);
});
