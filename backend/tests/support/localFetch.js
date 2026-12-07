'use strict';

/**
 * Client HTTP pour les tests qui joignent un serveur local (127.0.0.1).
 *
 * `fetch` utilise le dispatcher global d'undici, qui garde des sockets
 * keep-alive vers le serveur de test. Ces sockets survivent à
 * `server.close()` et sont encore en cours de fermeture quand le lanceur
 * termine : sous Windows, `--test-force-exit` coupe alors le processus en
 * plein `uv_async_send` et libuv affiche
 * `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\win\async.c`.
 *
 * Ici chaque appel ouvre sa propre connexion (`agent: false`) et la referme
 * avec la réponse : plus aucun handle en attente à la fin des tests.
 *
 * La promesse rendue imite la surface de `Response` utilisée par les suites
 * (`status`, `ok`, `url`, `headers.get/has`, `text()`, `json()`,
 * `arrayBuffer()`), plus `buffer` pour les octets bruts.
 */

const crypto = require('node:crypto');
const http = require('node:http');

function headerEntries(headers) {
  if (!headers) return [];
  if (Array.isArray(headers)) return headers;
  if (typeof headers.forEach === 'function') {
    const entries = [];
    headers.forEach((value, name) => entries.push([name, value]));
    return entries;
  }
  return Object.entries(headers);
}

function isFormData(body) {
  return Boolean(body) && typeof body.entries === 'function' && typeof body.append === 'function';
}

/** Sérialise un corps `fetch` en octets envoyables par `http.request`. */
async function serializeBody(body) {
  if (body === undefined || body === null) return { payload: null, contentType: null };
  if (Buffer.isBuffer(body) || typeof body === 'string') return { payload: body, contentType: null };
  if (!isFormData(body)) return { payload: JSON.stringify(body), contentType: 'application/json' };

  const boundary = `----test${crypto.randomUUID()}`;
  const parts = [];
  for (const [name, value] of body.entries()) {
    if (value && typeof value.arrayBuffer === 'function') {
      const bytes = Buffer.from(await value.arrayBuffer());
      const filename = value.name || 'fichier';
      const type = value.type || 'application/octet-stream';
      parts.push(Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="${filename}"\r\n` +
        `Content-Type: ${type}\r\n\r\n`
      ));
      parts.push(bytes, Buffer.from('\r\n'));
    } else {
      parts.push(Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`
      ));
    }
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

function headerValue(raw, name) {
  const value = raw[String(name).toLowerCase()];
  if (value === undefined) return null;
  return Array.isArray(value) ? value.join(', ') : String(value);
}

async function localFetch(url, options = {}) {
  const target = new URL(url);
  const { payload, contentType } = await serializeBody(options.body);
  const headers = {};
  for (const [name, value] of headerEntries(options.headers)) headers[name] = value;
  if (payload !== null
    && headers['content-length'] === undefined
    && headers['Content-Length'] === undefined) {
    headers['Content-Length'] = Buffer.byteLength(payload);
  }
  if (contentType
    && headers['content-type'] === undefined
    && headers['Content-Type'] === undefined) {
    headers['Content-Type'] = contentType;
  }

  const streaming = typeof options.onFirstChunk === 'function';
  return new Promise((resolve, reject) => {
    const request = http.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || undefined,
      path: `${target.pathname}${target.search}`,
      method: options.method || 'GET',
      agent: false,
      headers
    }, (response) => {
      const chunks = [];
      let firstChunkDone = false;
      let settled = false;
      let destroyedByCallback = false;
      // Permet de savoir si le callback a provoqué l'interruption.
      const origDestroy = response.destroy.bind(response);
      response.destroy = (...args) => {
        destroyedByCallback = true;
        return origDestroy(...args);
      };

      const finish = (wasInterrupted) => {
        if (settled) return;
        settled = true;
        const buffer = Buffer.concat(chunks);
        const text = buffer.toString('utf8');
        resolve({
          status: response.statusCode,
          ok: response.statusCode >= 200 && response.statusCode < 300,
          url: target.toString(),
          buffer,
          interrupted: wasInterrupted,
          headers: {
            get: (name) => headerValue(response.headers, name),
            has: (name) => String(name).toLowerCase() in response.headers,
            raw: response.headers
          },
          text: async () => text,
          json: async () => JSON.parse(text),
          arrayBuffer: async () => buffer
        });
      };

      response.on('data', (chunk) => {
        chunks.push(chunk);
        if (!firstChunkDone && streaming) {
          firstChunkDone = true;
          try { options.onFirstChunk(chunk, response); } catch (e) { /* ignoré */ }
        }
      });
      response.on('error', (err) => {
        if (settled) return;
        if (streaming && destroyedByCallback) return;
        reject(err);
      });
      response.on('end', () => finish(false));
      if (streaming) {
        response.on('close', () => {
          if (response.complete || settled) return;
          finish(true);
        });
      }
    });
    if (options.signal) {
      const abort = () => request.destroy(
        Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })
      );
      if (options.signal.aborted) abort();
      else options.signal.addEventListener('abort', abort, { once: true });
      request.on('close', () => options.signal.removeEventListener?.('abort', abort));
    }
    request.on('error', reject);
    request.end(payload === null ? undefined : payload);
  });
}

module.exports = localFetch;
module.exports.localFetch = localFetch;
