import type {
  BookRecord,
  LanguageCode,
  ParsedBookCommand,
  ReaderSettings,
} from '../types/audiobook';
import {
  directAnswerBookQuestion,
  directExplainPassage,
  directParseNaturalCommand,
  directRecognizeScannedPage,
  directSummarizePages,
  directSynthesizeSpeechPcm,
  directTranslateBatch,
  shouldUseDirectGemini,
} from './directGemini';
import { getCachedTranslations, saveCachedTranslations } from './libraryStore';
import { findRelevantPages } from './pdfParser';

/**
 * Wraps raw 16-bit LE mono PCM chunks into a standard RIFF WAV Blob for IndexedDB caching and HTML5 playback.
 */
export function wrapPcm16AsWavBlob(chunks: Uint8Array[], sampleRate = 24000): Blob {
  let totalDataBytes = 0;
  for (const c of chunks) totalDataBytes += c.byteLength;

  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + totalDataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byteRate
  view.setUint16(32, 2, true); // blockAlign
  view.setUint16(34, 16, true); // bitsPerSample
  writeStr(36, 'data');
  view.setUint32(40, totalDataBytes, true);

  return new Blob([header, ...chunks.map((c) => c.slice().buffer)], { type: 'audio/wav' });
}

async function parseErrorResponse(res: Response, fallback: string): Promise<Error> {
  let message = fallback;
  let isDailyQuota = false;
  try {
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const data = await res.json();
      if (typeof data?.error === 'string' && data.error.trim()) {
        message = data.error;
      }
      if (data?.isDailyQuota) isDailyQuota = true;
    } else {
      const txt = (await res.text()).trim();
      if (txt) message = txt.slice(0, 300);
    }
  } catch {
    // ignore parse errors
  }
  const err = new Error(message) as Error & { status?: number; isDailyQuota?: boolean };
  err.status = res.status;
  err.isDailyQuota = isDailyQuota;
  return err;
}

async function postJson<T>(url: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    throw await parseErrorResponse(res, `Request failed (${res.status})`);
  }
  return (await res.json()) as T;
}

export async function parseNaturalCommand(params: {
  command: string;
  book: BookRecord;
  currentPage: number;
  currentLanguage: LanguageCode;
  isPlaying: boolean;
}): Promise<ParsedBookCommand> {
  const currentPageObj =
    params.book.pages.find((p) => p.pageNumber === params.currentPage) || params.book.pages[0];

  if (shouldUseDirectGemini()) {
    return directParseNaturalCommand({
      command: params.command,
      currentPage: params.currentPage,
      totalPages: params.book.totalPages,
      currentLanguage: params.currentLanguage,
      bookLanguage: params.book.sourceLanguage,
      chapters: params.book.chapters,
      currentChapterTitle: currentPageObj?.chapterTitle || '',
      isPlaying: params.isPlaying,
    });
  }

  return postJson<ParsedBookCommand>('/api/gemini/command', {
    command: params.command,
    currentPage: params.currentPage,
    totalPages: params.book.totalPages,
    currentLanguage: params.currentLanguage,
    bookLanguage: params.book.sourceLanguage,
    chapters: params.book.chapters,
    currentChapterTitle: currentPageObj?.chapterTitle || '',
    isPlaying: params.isPlaying,
  });
}

export interface TranslationProgress {
  completedPages: number;
  totalPages: number;
  currentPageNumber: number;
  fromCacheCount: number;
}

/**
 * Explicit Translation-Before-Narration workflow:
 * 1. Retrieves exact requested pages from the book.
 * 2. Loads any previously cached translations from IndexedDB.
 * 3. Translates remaining pages in small batches via direct browser Gemini API (on GitHub Pages
 *    or when a personal key is saved) or via the server endpoint on AI Studio.
 * 4. Caches translated pages persistently.
 * 5. Completes ALL requested pages before returning so narration starts smoothly without drift.
 */
export async function translateRangeBeforeNarration(
  book: BookRecord,
  startPage: number,
  endPage: number,
  targetLanguage: LanguageCode,
  onProgress?: (progress: TranslationProgress) => void,
  signal?: AbortSignal
): Promise<Map<number, string[]>> {
  const clampedStart = Math.max(1, Math.min(book.totalPages, startPage));
  const clampedEnd = Math.max(clampedStart, Math.min(book.totalPages, endPage));

  const pageNumbers: number[] = [];
  for (let p = clampedStart; p <= clampedEnd; p++) {
    pageNumbers.push(p);
  }

  // If book is already in the target language, return original paragraphs immediately
  if (book.sourceLanguage === targetLanguage) {
    const directMap = new Map<number, string[]>();
    for (const num of pageNumbers) {
      const page = book.pages[num - 1];
      if (page) directMap.set(num, page.paragraphs);
    }
    return directMap;
  }

  const cachedMap = await getCachedTranslations(book.id, targetLanguage, pageNumbers);
  const resultMap = new Map<number, string[]>(cachedMap);
  const missingPageNumbers = pageNumbers.filter((num) => !resultMap.has(num));

  let completedCount = cachedMap.size;
  onProgress?.({
    completedPages: completedCount,
    totalPages: pageNumbers.length,
    currentPageNumber: missingPageNumbers[0] ?? clampedEnd,
    fromCacheCount: cachedMap.size,
  });

  if (missingPageNumbers.length === 0) {
    return resultMap;
  }

  const batches: number[][] = [];
  for (let i = 0; i < missingPageNumbers.length; i += 2) {
    batches.push(missingPageNumbers.slice(i, i + 2));
  }

  let cursor = 0;
  const runWorker = async () => {
    while (cursor < batches.length) {
      if (signal?.aborted) throw new DOMException('Translation cancelled', 'AbortError');
      const batchNums = batches[cursor++];
      const payloadPages = batchNums.map((num) => {
        const page = book.pages[num - 1];
        return {
          pageNumber: num,
          paragraphs: page ? page.paragraphs : [],
        };
      });

      const response = shouldUseDirectGemini()
        ? await directTranslateBatch({
            pages: payloadPages,
            sourceLanguage: book.sourceLanguage,
            targetLanguage,
            bookTitle: book.title,
            signal,
          })
        : await postJson<{ pages?: { pageNumber: number; paragraphs: string[] }[] }>(
            '/api/gemini/translate',
            {
              pages: payloadPages,
              sourceLanguage: book.sourceLanguage,
              targetLanguage,
              bookTitle: book.title,
            },
            signal
          );

      const translatedPages = Array.isArray(response.pages) ? response.pages : [];
      const toCache: { pageNumber: number; paragraphs: string[] }[] = [];

      for (const reqPage of payloadPages) {
        const matched = translatedPages.find((tp) => tp.pageNumber === reqPage.pageNumber);
        const paras =
          matched && Array.isArray(matched.paragraphs) && matched.paragraphs.length > 0
            ? matched.paragraphs
            : reqPage.paragraphs;
        resultMap.set(reqPage.pageNumber, paras);
        toCache.push({ pageNumber: reqPage.pageNumber, paragraphs: paras });
        completedCount++;
        onProgress?.({
          completedPages: Math.min(pageNumbers.length, completedCount),
          totalPages: pageNumbers.length,
          currentPageNumber: reqPage.pageNumber,
          fromCacheCount: cachedMap.size,
        });
      }

      if (toCache.length > 0) {
        await saveCachedTranslations(book.id, targetLanguage, toCache);
      }
    }
  };

  await runWorker();

  return resultMap;
}

export async function summarizeBookPages(params: {
  book: BookRecord;
  startPage: number;
  endPage: number;
  targetLanguage: LanguageCode;
  rangeLabel: string;
}): Promise<{ summary: string; language: LanguageCode }> {
  const s = Math.max(1, Math.min(params.book.totalPages, params.startPage));
  const e = Math.max(s, Math.min(params.book.totalPages, params.endPage));
  const slice = params.book.pages.slice(s - 1, e).map((p) => ({
    pageNumber: p.pageNumber,
    text: p.text,
  }));

  if (shouldUseDirectGemini()) {
    return directSummarizePages({
      pages: slice,
      targetLanguage: params.targetLanguage,
      bookTitle: params.book.title,
      rangeLabel: params.rangeLabel,
    });
  }

  return postJson<{ summary: string; language: LanguageCode }>('/api/gemini/summarize', {
    pages: slice,
    targetLanguage: params.targetLanguage,
    bookTitle: params.book.title,
    rangeLabel: params.rangeLabel,
  });
}

export async function explainBookPassage(params: {
  book: BookRecord;
  pageNumber: number;
  paragraph: string;
  targetLanguage: LanguageCode;
  simplicity: 'simple' | 'detailed';
}): Promise<{ explanation: string; language: LanguageCode }> {
  const page = params.book.pages[params.pageNumber - 1];
  const surroundingContext = page ? page.text.slice(0, 2600) : '';

  if (shouldUseDirectGemini()) {
    return directExplainPassage({
      paragraph: params.paragraph,
      surroundingContext,
      pageNumber: params.pageNumber,
      targetLanguage: params.targetLanguage,
      simplicity: params.simplicity,
      bookTitle: params.book.title,
    });
  }

  return postJson<{ explanation: string; language: LanguageCode }>('/api/gemini/explain', {
    paragraph: params.paragraph,
    surroundingContext,
    pageNumber: params.pageNumber,
    targetLanguage: params.targetLanguage,
    simplicity: params.simplicity,
    bookTitle: params.book.title,
  });
}

export async function answerBookQuestion(params: {
  book: BookRecord;
  question: string;
  currentPage: number;
  currentParagraphIndex?: number;
  targetLanguage: LanguageCode;
}): Promise<{
  answer: string;
  language: LanguageCode;
  pagesUsed: number[];
  sources: { title?: string; url: string }[];
  usedWebSearch: boolean;
}> {
  const relevantPages = findRelevantPages(params.book, params.question, params.currentPage, 6);

  const openingPages = params.book.pages
    .filter((p) => p.text.trim().length > 40)
    .slice(0, 2)
    .map((p) => `[Page ${p.pageNumber}]\n${p.text.slice(0, 2000)}`)
    .join('\n\n');

  const curPageObj = params.book.pages[params.currentPage - 1];
  const pIdx = Math.min(
    Math.max(0, params.currentParagraphIndex ?? 0),
    Math.max(0, (curPageObj?.paragraphs.length || 1) - 1)
  );
  const currentParagraph =
    curPageObj?.paragraphs[pIdx] || curPageObj?.text.slice(0, 1000) || '';

  const res = shouldUseDirectGemini()
    ? await directAnswerBookQuestion({
        question: params.question,
        relevantPages,
        bookOpeningExcerpt: openingPages,
        currentParagraph,
        chapters: params.book.chapters,
        currentPage: params.currentPage,
        totalPages: params.book.totalPages,
        bookTitle: params.book.title,
        author: params.book.author,
        targetLanguage: params.targetLanguage,
      })
    : await postJson<{
        answer: string;
        language: LanguageCode;
        sources?: { title?: string; url: string }[];
        usedWebSearch?: boolean;
      }>('/api/gemini/qa', {
        question: params.question,
        relevantPages,
        bookOpeningExcerpt: openingPages,
        currentParagraph,
        chapters: params.book.chapters,
        currentPage: params.currentPage,
        totalPages: params.book.totalPages,
        bookTitle: params.book.title,
        author: params.book.author,
        targetLanguage: params.targetLanguage,
      });

  return {
    answer: res.answer,
    language: res.language,
    pagesUsed: relevantPages.map((p) => p.pageNumber),
    sources: Array.isArray(res.sources) ? res.sources : [],
    usedWebSearch: Boolean(res.usedWebSearch),
  };
}

export async function recognizeScannedPageImage(
  imageBase64: string,
  pageNumber: number,
  signal?: AbortSignal
): Promise<{ readable: boolean; paragraphs: string[] }> {
  if (shouldUseDirectGemini()) {
    return directRecognizeScannedPage(imageBase64, pageNumber, signal);
  }

  const res = await postJson<{ readable?: boolean; paragraphs?: string[] }>(
    '/api/gemini/ocr',
    {
      imageBase64,
      mimeType: 'image/jpeg',
      pageNumber,
    },
    signal
  );

  const paragraphs = Array.isArray(res.paragraphs)
    ? res.paragraphs.map((p) => String(p || '').trim()).filter(Boolean)
    : [];

  return {
    readable: Boolean(res.readable) && paragraphs.length > 0,
    paragraphs,
  };
}

export async function synthesizeSpeechBlob(
  text: string,
  settings: Pick<ReaderSettings, 'voice' | 'style' | 'quality'>,
  language: LanguageCode,
  signal?: AbortSignal
): Promise<Blob> {
  if (shouldUseDirectGemini()) {
    const { chunks, sampleRate } = await directSynthesizeSpeechPcm({
      text,
      settings,
      language,
      signal,
    });
    return wrapPcm16AsWavBlob(chunks, sampleRate);
  }

  const res = await fetch('/api/gemini/tts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text,
      voice: settings.voice,
      style: settings.style,
      quality: settings.quality,
      language,
    }),
    signal,
  });

  if (!res.ok) {
    throw await parseErrorResponse(res, `Voice synthesis failed (${res.status})`);
  }

  return await res.blob();
}

export async function streamSpeechPcm(
  text: string,
  settings: Pick<ReaderSettings, 'voice' | 'style' | 'quality'>,
  language: LanguageCode,
  onPcmChunk: (pcmBytes: Uint8Array, sampleRate: number) => void,
  signal?: AbortSignal
): Promise<{ wavBlob: Blob; sampleRate: number; durationSeconds: number }> {
  if (shouldUseDirectGemini()) {
    const { chunks, sampleRate, totalBytes } = await directSynthesizeSpeechPcm({
      text,
      settings,
      language,
      onPcmChunk,
      signal,
    });
    const wavBlob = wrapPcm16AsWavBlob(chunks, sampleRate);
    return {
      wavBlob,
      sampleRate,
      durationSeconds: totalBytes / (sampleRate * 2),
    };
  }

  const res = await fetch('/api/gemini/tts-stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text,
      voice: settings.voice,
      style: settings.style,
      quality: settings.quality,
      language,
    }),
    signal,
  });

  if (!res.ok) {
    throw await parseErrorResponse(res, `Voice stream failed (${res.status})`);
  }

  const sampleRate = Number(res.headers.get('X-Sample-Rate')) || 24000;
  const reader = res.body?.getReader();
  if (!reader) {
    throw new Error('Streaming audio response body was unavailable.');
  }

  const collected: Uint8Array[] = [];
  let totalBytes = 0;
  let carryByte: number | null = null;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      let chunk: Uint8Array = value;
      if (carryByte !== null) {
        const merged = new Uint8Array(chunk.byteLength + 1);
        merged[0] = carryByte;
        merged.set(chunk, 1);
        carryByte = null;
        chunk = merged;
      }
      if (chunk.byteLength % 2 === 1) {
        carryByte = chunk[chunk.byteLength - 1];
        chunk = chunk.subarray(0, chunk.byteLength - 1);
      }
      if (chunk.byteLength > 0) {
        collected.push(chunk);
        totalBytes += chunk.byteLength;
        onPcmChunk(chunk, sampleRate);
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }

  if (totalBytes === 0) {
    throw new Error('Voice stream returned empty audio.');
  }

  const wavBlob = wrapPcm16AsWavBlob(collected, sampleRate);
  return {
    wavBlob,
    sampleRate,
    durationSeconds: totalBytes / (sampleRate * 2),
  };
}
