/*
 * Minimal IndexedDB layer for the offline mode.
 *
 * The mobile app keeps its catalogue, story parts and purchased PDFs on the
 * device. IndexedDB is used instead of localStorage because a PDF is binary
 * and can reach 20 MiB (see STORAGE_MAX_UPLOAD_BYTES in the API).
 *
 * Every helper is a no-op when IndexedDB is missing (unit tests, some private
 * modes): the app then behaves online-only instead of crashing.
 */

export const HTTP_STORE = 'http';
export const FILE_STORE = 'files';

const DB_NAME = 'hikayat-offline';
const DB_VERSION = 1;

export type StoredEntry<T> = {
  key: string;
  value: T;
  savedAt: number;
  bytes?: number;
};

let opening: Promise<IDBDatabase | null> | null = null;

function openDatabase(): Promise<IDBDatabase | null> {
  if (opening) return opening;
  opening = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(HTTP_STORE)) db.createObjectStore(HTTP_STORE, { keyPath: 'key' });
      if (!db.objectStoreNames.contains(FILE_STORE)) db.createObjectStore(FILE_STORE, { keyPath: 'key' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
  return opening;
}

function withStore<T>(
  store: string,
  mode: IDBTransactionMode,
  run: (objectStore: IDBObjectStore) => IDBRequest<T>
): Promise<T | null> {
  return openDatabase().then((db) => {
    if (!db) return null;
    return new Promise<T | null>((resolve) => {
      let transaction: IDBTransaction;
      try {
        transaction = db.transaction(store, mode);
      } catch {
        resolve(null);
        return;
      }
      const request = run(transaction.objectStore(store));
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => resolve(null);
      transaction.onabort = () => resolve(null);
    });
  });
}

export function readEntry<T>(store: string, key: string): Promise<StoredEntry<T> | null> {
  return withStore<StoredEntry<T>>(store, 'readonly', (objectStore) => objectStore.get(key));
}

function performWrite(store: string, run: (objectStore: IDBObjectStore) => void): Promise<boolean> {
  return openDatabase().then((db) => {
    if (!db) return false;
    return new Promise<boolean>((resolve) => {
      let transaction: IDBTransaction;
      try {
        transaction = db.transaction(store, 'readwrite');
        run(transaction.objectStore(store));
      } catch {
        resolve(false);
        return;
      }
      // `complete` is the only event that proves the write reached the disk.
      transaction.oncomplete = () => resolve(true);
      transaction.onerror = () => resolve(false);
      transaction.onabort = () => resolve(false);
    });
  });
}

export function writeEntry<T>(store: string, entry: StoredEntry<T>): Promise<boolean> {
  return performWrite(store, (objectStore) => objectStore.put(entry));
}

export function deleteEntry(store: string, key: string): Promise<boolean> {
  return performWrite(store, (objectStore) => objectStore.delete(key));
}

export function readAllEntries<T>(store: string): Promise<Array<StoredEntry<T>>> {
  return withStore<Array<StoredEntry<T>>>(store, 'readonly', (objectStore) => objectStore.getAll())
    .then((result) => result || []);
}

export function readKeys(store: string): Promise<string[]> {
  return withStore<IDBValidKey[]>(store, 'readonly', (objectStore) => objectStore.getAllKeys())
    .then((result) => (result || []).map(String));
}

export function clearStore(store: string): Promise<boolean> {
  return performWrite(store, (objectStore) => objectStore.clear());
}


