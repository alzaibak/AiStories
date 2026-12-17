import fs from 'node:fs';

export const DEFAULT_API_ORIGIN = 'https://api.dipahnt.fr';
export const API_ORIGIN_TOKEN = '__API_ORIGIN__';

function normalizeOrigin(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    if (url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * Origine de l'API inscrite dans la CSP au moment du build. Elle vient de
 * l'environnement (`API_PUBLIC_URL`, `PUBLIC_MEDIA_BASE_URL` ou `VITE_API_URL`)
 * et retombe sur la valeur de production connue si rien n'est défini.
 */
export function resolveApiOrigin(env = process.env) {
  for (const key of ['API_PUBLIC_URL', 'PUBLIC_MEDIA_BASE_URL', 'VITE_API_URL']) {
    const origin = normalizeOrigin(env[key]);
    if (origin) return origin;
  }
  return DEFAULT_API_ORIGIN;
}

export function renderCspHeaders(content, env = process.env) {
  return content.split(API_ORIGIN_TOKEN).join(resolveApiOrigin(env));
}

export function rewriteCspHeadersFile(filePath, env = process.env) {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, 'utf8');
  if (!content.includes(API_ORIGIN_TOKEN)) return;
  fs.writeFileSync(filePath, renderCspHeaders(content, env));
}
