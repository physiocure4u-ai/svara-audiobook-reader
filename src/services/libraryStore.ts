import { openDB, type IDBPDatabase } from 'idb';
import type {
  BookBookmark,
  BookRecord,
  BookSummaryItem,
  LanguageCode,
  ReaderSettings,
} from '../types/audiobook';
import { DEFAULT_SETTINGS } from '../types/audiobook';

const DB_NAME = 'svara-audiobook-db';
const DB_VERSION = 2;
const SETTINGS_KEY = 'svara_reader_settings_v1';
const LAST_ACTIVE_BOOK_KEY = 'svara_last_active_book_v1';
// Keep cached WAV audio compact (~20-25 MB max) so browsers never evict the entire
// IndexedDB database (books + bookmarks + translations) when the app is closed.
const MAX_CACHED_AUDIO_ITEMS = 15;

interface TranslationEntry {
  key: string;
  bookId: string;
  language: LanguageCode;
  pageNumber: number;
  paragraphs: string[];
  updatedAt: number;
}

interface AudioCacheEntry {
  key: string;
  blob: Blob;
  updatedAt: number;
}

let dbPromise: Promise<IDBPDatabase> | null = null;

function getDb() {
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('books')) {
          db.createObjectStore('books', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('translations')) {
          const store = db.createObjectStore('translations', { keyPath: 'key' });
          store.createIndex('byBookLang', ['bookId', 'language']);
        }
        if (!db.objectStoreNames.contains('audioCache')) {
          db.createObjectStore('audioCache', { keyPath: 'key' });
        }
      },
    });
  }
  return dbPromise;
}

export function translationKey(bookId: string, language: LanguageCode, pageNumber: number): string {
  return `${bookId}::${language}::v2::${pageNumber}`;
}

export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
      const already = await navigator.storage.persisted?.();
      if (already) return true;
      return await navigator.storage.persist();
    }
  } catch {
    // ignore unsupported environments
  }
  return false;
}

export async function saveBook(book: BookRecord): Promise<void> {
  void requestPersistentStorage();
  const db = await getDb();
  await db.put('books', book);
}

export async function getBook(bookId: string): Promise<BookRecord | undefined> {
  const db = await getDb();
  return db.get('books', bookId);
}

export async function findExistingBookByFile(
  fileName: string,
  fileSize: number
): Promise<BookRecord | undefined> {
  try {
    const db = await getDb();
    const all = (await db.getAll('books')) as BookRecord[];
    return all.find((b) => b.fileName === fileName && b.fileSize === fileSize);
  } catch {
    return undefined;
  }
}

export async function touchBookOpened(bookId: string): Promise<void> {
  try {
    const db = await getDb();
    const book = (await db.get('books', bookId)) as BookRecord | undefined;
    if (!book) return;
    book.lastOpenedAt = Date.now();
    await db.put('books', book);
  } catch {
    // ignore storage errors
  }
}

export async function listBooks(): Promise<BookSummaryItem[]> {
  try {
    const db = await getDb();
    const all = (await db.getAll('books')) as BookRecord[];
    return all
      .map((b) => ({
        id: b.id,
        title: b.title,
        author: b.author,
        fileName: b.fileName,
        totalPages: b.totalPages,
        sourceLanguage: b.sourceLanguage,
        coverDataUrl: b.coverDataUrl,
        bookmark: b.bookmark,
        lastOpenedAt: b.lastOpenedAt,
      }))
      .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
  } catch {
    return [];
  }
}

export async function updateBookBookmark(bookId: string, bookmark: BookBookmark): Promise<void> {
  try {
    const db = await getDb();
    const book = (await db.get('books', bookId)) as BookRecord | undefined;
    if (!book) return;
    book.bookmark = bookmark;
    book.lastOpenedAt = Date.now();
    await db.put('books', book);
  } catch {
    // ignore storage errors
  }
}

export async function deleteBook(bookId: string): Promise<void> {
  const db = await getDb();
  await db.delete('books', bookId);
  // Also clean up cached translations for this book
  const tx = db.transaction('translations', 'readwrite');
  const allKeys = await tx.store.getAllKeys();
  for (const key of allKeys) {
    if (typeof key === 'string' && key.startsWith(`${bookId}::`)) {
      await tx.store.delete(key);
    }
  }
  await tx.done;
}

export async function getCachedTranslations(
  bookId: string,
  language: LanguageCode,
  pageNumbers: number[]
): Promise<Map<number, string[]>> {
  const db = await getDb();
  const map = new Map<number, string[]>();
  const tx = db.transaction('translations', 'readonly');
  for (const pageNum of pageNumbers) {
    const entry = (await tx.store.get(translationKey(bookId, language, pageNum))) as
      | TranslationEntry
      | undefined;
    if (entry?.paragraphs?.length) {
      map.set(pageNum, entry.paragraphs);
    }
  }
  await tx.done;
  return map;
}

export async function saveCachedTranslations(
  bookId: string,
  language: LanguageCode,
  pages: { pageNumber: number; paragraphs: string[] }[]
): Promise<void> {
  const db = await getDb();
  const tx = db.transaction('translations', 'readwrite');
  const now = Date.now();
  for (const page of pages) {
    const entry: TranslationEntry = {
      key: translationKey(bookId, language, page.pageNumber),
      bookId,
      language,
      pageNumber: page.pageNumber,
      paragraphs: page.paragraphs,
      updatedAt: now,
    };
    await tx.store.put(entry);
  }
  await tx.done;
}

export function makeAudioCacheKey(
  voice: string,
  language: LanguageCode,
  style: string,
  text: string
): string {
  // Fast deterministic FNV-1a 64-bit-like dual hash so identical passages reuse saved WAV audio
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x85ebca6b);
  }
  return `${voice}:${language}:${style}:${text.length}:${(h1 >>> 0).toString(36)}_${(h2 >>> 0).toString(36)}`;
}

export async function getCachedAudioBlob(key: string): Promise<Blob | null> {
  try {
    const db = await getDb();
    const entry = (await db.get('audioCache', key)) as AudioCacheEntry | undefined;
    return entry?.blob instanceof Blob ? entry.blob : null;
  } catch {
    return null;
  }
}

export async function saveCachedAudioBlob(key: string, blob: Blob): Promise<void> {
  try {
    const db = await getDb();
    await db.put('audioCache', {
      key,
      blob,
      updatedAt: Date.now(),
    } satisfies AudioCacheEntry);

    // Prune oldest entries if cache grows beyond cap
    const all = (await db.getAll('audioCache')) as AudioCacheEntry[];
    if (all.length > MAX_CACHED_AUDIO_ITEMS) {
      all.sort((a, b) => a.updatedAt - b.updatedAt);
      const toDelete = all.slice(0, all.length - MAX_CACHED_AUDIO_ITEMS);
      const tx = db.transaction('audioCache', 'readwrite');
      for (const item of toDelete) {
        await tx.store.delete(item.key);
      }
      await tx.done;
    }
  } catch {
    // Ignore IndexedDB quota/storage errors gracefully
  }
}

export async function pruneAudioCache(): Promise<void> {
  try {
    const db = await getDb();
    const all = (await db.getAll('audioCache')) as AudioCacheEntry[];
    if (all.length > MAX_CACHED_AUDIO_ITEMS) {
      all.sort((a, b) => a.updatedAt - b.updatedAt);
      const toDelete = all.slice(0, all.length - MAX_CACHED_AUDIO_ITEMS);
      const tx = db.transaction('audioCache', 'readwrite');
      for (const item of toDelete) {
        await tx.store.delete(item.key);
      }
      await tx.done;
    }
  } catch {
    // ignore storage errors
  }
}

export function getLastActiveBookId(): string | null {
  try {
    return localStorage.getItem(LAST_ACTIVE_BOOK_KEY);
  } catch {
    return null;
  }
}

export function setLastActiveBookId(bookId: string | null): void {
  try {
    if (bookId) {
      localStorage.setItem(LAST_ACTIVE_BOOK_KEY, bookId);
    } else {
      localStorage.removeItem(LAST_ACTIVE_BOOK_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function loadReaderSettings(): ReaderSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveReaderSettings(settings: ReaderSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage errors
  }
}
