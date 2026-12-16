/**
 * Origines autorisées pour les images et sous-titres externes.
 *
 * La CSP ne contient plus de wildcard `https:` : seules les origines média
 * explicites sont autorisées côté navigateur. Les mêmes origines sont donc
 * imposées côté serveur pour refuser une URL qui serait bloquée par la CSP.
 *
 * Origines prises en compte :
 * - l'origine API de production (`https://api.dipahnt.fr`) ;
 * - `PUBLIC_MEDIA_BASE_URL` et `API_PUBLIC_URL` lorsqu'elles sont configurées ;
 * - `MEDIA_ALLOWED_ORIGINS`, liste d'origines complètes séparées par des virgules
 *   (par exemple un CDN d'images/sous-titres).
 */
const DEFAULT_MEDIA_ORIGINS = ['https://api.dipahnt.fr'];

function normalizeOrigin(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    if (url.username || url.password) return null;
    return url.origin.toLowerCase();
  } catch {
    return null;
  }
}

function allowedMediaOrigins() {
  const origins = new Set(DEFAULT_MEDIA_ORIGINS);
  for (const key of ['PUBLIC_MEDIA_BASE_URL', 'API_PUBLIC_URL']) {
    const origin = normalizeOrigin(process.env[key]);
    if (origin) origins.add(origin);
  }
  for (const entry of String(process.env.MEDIA_ALLOWED_ORIGINS || '').split(',')) {
    const origin = normalizeOrigin(entry);
    if (origin) origins.add(origin);
  }
  return origins;
}

/**
 * Chemin relatif servi par l'application elle-même (`'self'` dans la CSP).
 * Les chemins commençant par `//` sont des URLs protocol-relative et sont
 * donc refusés.
 */
function isSameOriginMediaPath(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return false;
  if (/[\s\\\x00-\x1f\x7f]/.test(value)) return false;
  const pathname = value.split(/[?#]/, 1)[0];
  if (!/^\/(?:uploads|media-assets)\//.test(pathname)) return false;
  return !pathname.split('/').includes('..');
}

function isAllowedMediaUrl(value, { allowData = false } = {}) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (allowData && /^data:image\/(?:png|svg\+xml|jpeg|webp);base64,/i.test(trimmed)) return true;
  if (isSameOriginMediaPath(trimmed)) return true;

  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return false;
  }
  if (!['http:', 'https:'].includes(url.protocol)) return false;
  if (url.username || url.password) return false;
  return allowedMediaOrigins().has(url.origin.toLowerCase());
}

function isAllowedImageUrl(value, options) {
  return isAllowedMediaUrl(value, options);
}

const RASTER_DATA_IMAGE_PATTERN = /^data:image\/(?:png|jpeg|webp);base64,/i;

/**
 * Images raster uniquement (PNG, JPEG, WebP) : les badges n'acceptent ni SVG
 * ni autre format de données. Les chemins ou URLs qui pointent explicitement
 * vers un fichier .svg sont aussi refusés.
 */
function isAllowedBadgeImageUrl(value, { allowData = false } = {}) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (/^data:/i.test(trimmed)) return Boolean(allowData && RASTER_DATA_IMAGE_PATTERN.test(trimmed));
  if (!isAllowedImageUrl(trimmed)) return false;
  let pathname;
  try {
    pathname = new URL(trimmed, 'https://local.invalid').pathname;
    pathname = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  return !/\.svg$/i.test(pathname);
}

module.exports = {
  DEFAULT_MEDIA_ORIGINS,
  allowedMediaOrigins,
  isAllowedMediaUrl,
  isAllowedImageUrl,
  isAllowedBadgeImageUrl,
  isSameOriginMediaPath
};
