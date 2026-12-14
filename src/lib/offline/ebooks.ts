/*
 * Purchased e-books on the device.
 *
 * A reader may download a purchased PDF once (the API consumes the quota when
 * it returns the file URL). The file is kept in IndexedDB so it can be opened
 * again later without another network call and without spending the quota a
 * second time. On a phone the file is also copied to the app storage and
 * handed to the system share sheet, because a WebView cannot "download" a
 * blob like a desktop browser does.
 *
 * A stored copy belongs to one account and one language: reader A must never
 * see reader B's PDF on the same phone, and buying the French then the English
 * version must not overwrite the first file.
 */

import { FILE_STORE, readEntry, writeEntry, readAllEntries } from './db';
import { isNativeApp } from './runtime';
import { api } from '@/lib/api';

export type OfflineEbookMeta = {
  slug: string;
  title: string;
  savedAt: number;
  bytes: number;
  ownerId: number | null;
  language: string | null;
};

/*
 * Bytes are stored as an ArrayBuffer, not as a Blob: every WebView can clone an
 * ArrayBuffer, while Blob cloning is uneven. The PDF type is kept to rebuild
 * the Blob on read.
 */
type StoredEbook = OfflineEbookMeta & { data: ArrayBuffer; type: string };

const keyFor = (slug: string, ownerId: number | null, language: string | null) =>
  `ebook:${ownerId ?? 'guest'}:${slug}:${language || 'default'}`;

/** Reads a Blob with the API the WebView provides (jsdom only has FileReader). */
async function blobToBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer();
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error || new Error('Could not read the e-book.'));
    reader.readAsArrayBuffer(blob);
  });
}

function toBlob(stored: StoredEbook): Blob {
  return new Blob([stored.data], { type: stored.type || 'application/pdf' });
}

/**
 * Capacitor Filesystem writes a string as base64 bytes on native when no
 * encoding is given. A Blob is web-only, so the native copy must be base64.
 */
async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blobToBuffer(blob));
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function metaOf(stored: StoredEbook): OfflineEbookMeta {
  return {
    slug: stored.slug,
    title: stored.title,
    savedAt: stored.savedAt,
    bytes: stored.bytes,
    ownerId: stored.ownerId ?? null,
    language: stored.language ?? null
  };
}

export async function saveEbookOffline(
  slug: string,
  blob: Blob,
  meta: { title?: string; ownerId?: number | null; language?: string | null } = {}
): Promise<boolean> {
  if (!blob || blob.size === 0) return false;
  const data = await blobToBuffer(blob);
  if (!data.byteLength) return false;
  const now = Date.now();
  const ownerId = meta.ownerId ?? null;
  const language = meta.language ?? null;
  return writeEntry<StoredEbook>(FILE_STORE, {
    key: keyFor(slug, ownerId, language),
    savedAt: now,
    bytes: data.byteLength,
    value: {
      slug,
      title: meta.title || slug,
      savedAt: now,
      bytes: data.byteLength,
      ownerId,
      language,
      data,
      type: blob.type || 'application/pdf'
    }
  });
}

/**
 * Returns the saved copy for one account. With no language, the most recently
 * saved version of that book is returned (a reader owns one version at a time).
 */
export async function getOfflineEbook(
  slug: string,
  ownerId: number | null = null,
  language?: string | null
): Promise<{ blob: Blob; meta: OfflineEbookMeta } | null> {
  if (language) {
    const entry = await readEntry<StoredEbook>(FILE_STORE, keyFor(slug, ownerId, language));
    const stored = entry?.value;
    if (!stored?.data?.byteLength) return null;
    if ((stored.ownerId ?? null) !== ownerId) return null;
    return { blob: toBlob(stored), meta: metaOf(stored) };
  }
  const entries = await readAllEntries<StoredEbook>(FILE_STORE);
  const matches = entries
    .map((entry) => entry.value)
    .filter((value) => value?.data?.byteLength
      && value.slug === slug
      && (value.ownerId ?? null) === ownerId);
  if (!matches.length) return null;
  const newest = matches.sort((left, right) => right.savedAt - left.savedAt)[0];
  return { blob: toBlob(newest), meta: metaOf(newest) };
}

export async function hasOfflineEbook(slug: string, ownerId: number | null = null): Promise<boolean> {
  return (await getOfflineEbook(slug, ownerId)) !== null;
}

/**
 * Fetches a PDF from the URL returned by `/books/:slug/download`. Relative
 * paths go through the authenticated API client; absolute signed URLs are
 * fetched directly.
 */
export async function fetchEbookBlob(url: string): Promise<Blob> {
  if (/^https?:/i.test(url)) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`E-book download failed (${response.status}).`);
    return response.blob();
  }
  return api.getBlob(url);
}

function downloadInBrowser(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
}

/**
 * Gives the file to the user. On a phone it is written to the app's private
 * documents folder and opened through the system share sheet.
 */
export async function deliverEbook(blob: Blob, filename: string, title: string): Promise<'shared' | 'downloaded'> {
  if (isNativeApp()) {
    try {
      const { Filesystem, Directory } = await import('@capacitor/filesystem');
      const safeName = (filename || 'ebook.pdf').replace(/[^\w.-]+/g, '-');
      const path = `Hikayat/${safeName}`;
      await Filesystem.writeFile({ path, data: await blobToBase64(blob), directory: Directory.Data, recursive: true });
      const { uri } = await Filesystem.getUri({ path, directory: Directory.Data });
      const { Share } = await import('@capacitor/share');
      await Share.share({ title, url: uri, dialogTitle: title });
      return 'shared';
    } catch {
      /* Fall through: the in-app copy is still on the device. */
    }
  }
  downloadInBrowser(blob, filename);
  return 'downloaded';
}
