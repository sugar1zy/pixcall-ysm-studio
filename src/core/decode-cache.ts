// Versioned, bounded IndexedDB cache for decoded project files. It is deliberately best-effort:
// cache failures never replace the decoder as the source of truth.
import type { DecodedFile } from "./decoder-protocol.ts";

const DB_NAME = "ysm-studio-cache-v1";
const STORE = "decoded-projects";
const MAX_ENTRIES = 3;
const MAX_ENTRY_BYTES = 96 * 1024 * 1024;

interface CachedDecode {
  key: string;
  runtimeVersion: string;
  used: number;
  created: number;
  totalBytes: number;
  files: DecodedFile[];
}
export interface CacheHit { files: DecodedFile[]; totalBytes: number; created: number; }

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}
function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}
function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: "key" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
  });
}

async function keyFor(bytes: Uint8Array, runtimeVersion: string): Promise<string | null> {
  if (!globalThis.crypto?.subtle) return null;
  const digest = await crypto.subtle.digest("SHA-256", bytes.slice().buffer);
  const hex = Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
  return `${runtimeVersion}:${hex}`;
}

/** Reads one decoded entry and refreshes its LRU timestamp. Returns null on miss or any cache error. */
export async function readDecodeCache(bytes: Uint8Array, runtimeVersion: string): Promise<CacheHit | null> {
  let db: IDBDatabase | null = null;
  try {
    const key = await keyFor(bytes, runtimeVersion);
    if (!key) return null;
    db = await openDb();
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    const entry = await requestResult(store.get(key)) as CachedDecode | undefined;
    if (!entry || entry.runtimeVersion !== runtimeVersion || entry.key !== key) { tx.abort(); return null; }
    // A partial/legacy cached result must never masquerade as a successful decode.
    if (!Array.isArray(entry.files) || !entry.files.some((file) => String(file.path).toLowerCase().endsWith("ysm.json"))) {
      store.delete(key); tx.abort(); return null;
    }
    entry.used = Date.now();
    store.put(entry);
    await transactionDone(tx);
    return { files: entry.files, totalBytes: entry.totalBytes, created: entry.created };
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/** Stores one successful decode if bounded, then enforces version + LRU limits. */
export async function writeDecodeCache(bytes: Uint8Array, runtimeVersion: string, files: DecodedFile[]): Promise<boolean> {
  let db: IDBDatabase | null = null;
  try {
    const key = await keyFor(bytes, runtimeVersion);
    if (!key) return false;
    const totalBytes = files.reduce((sum, file) => sum + file.bytes.byteLength, 0);
    if (totalBytes <= 0 || totalBytes > MAX_ENTRY_BYTES) return false;
    db = await openDb();
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    const now = Date.now();
    const entry: CachedDecode = {
      key, runtimeVersion, used: now, created: now, totalBytes,
      files: files.map((file) => ({ path: file.path, bytes: file.bytes.slice() })),
    };
    store.put(entry);
    const all = await requestResult(store.getAll()) as CachedDecode[];
    const current = all.filter((candidate) => candidate.runtimeVersion === runtimeVersion)
      .sort((a, b) => b.used - a.used);
    const keep = new Set(current.slice(0, MAX_ENTRIES).map((candidate) => candidate.key));
    for (const candidate of all) if (candidate.runtimeVersion !== runtimeVersion || !keep.has(candidate.key)) store.delete(candidate.key);
    await transactionDone(tx);
    return true;
  } catch {
    return false;
  } finally {
    db?.close();
  }
}
