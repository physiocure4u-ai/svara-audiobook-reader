import type {
  BookRecord,
  LanguageCode,
  ParsedBookCommand,
  ReaderSettings,
} from '../types/audiobook';
import { getCachedTranslations, saveCachedTranslations } from './libraryStore';
import { findRelevantPages } from './pdfParser';
import {
  answerBookQuestionBrowser,
  explainPassageBrowser,
  parseNaturalCommandBrowser,
  streamSpeechPcmBrowser,
  summarizePagesBrowser,
  synthesizeSpeechBlobBrowser,
  translatePagesBatchBrowser,
  wrapPcm16AsWavBlob,
} from './geminiBrowser';

export { wrapPcm16AsWavBlob };

export async function parseNaturalCommand(params: {
  command: string;
  book: BookRecord;
  currentPage: number;
  currentLanguage: LanguageCode;
  isPlaying: boolean;
}): Promise<ParsedBookCommand> {
  const currentPageObj =
    params.book.pages.find((p) => p.pageNumber === params.currentPage) || params.book.pages[0];

  return parseNaturalCommandBrowser({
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
 * 3. Translates remaining pages in small batches via the browser-stored Gemini API key.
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

      const response = await translatePagesBatchBrowser({
        pages: payloadPages,
        sourceLanguage: book.sourceLanguage,
        targetLanguage,
        bookTitle: book.title,
        signal,
      });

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

  return summarizePagesBrowser({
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
  return explainPassageBrowser({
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

  const res = await answerBookQuestionBrowser({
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

export async function synthesizeSpeechBlob(
  text: string,
  settings: Pick<ReaderSettings, 'voice' | 'style' | 'quality'>,
  language: LanguageCode,
  signal?: AbortSignal
): Promise<Blob> {
  return synthesizeSpeechBlobBrowser(text, settings, language, signal);
}

export async function streamSpeechPcm(
  text: string,
  settings: Pick<ReaderSettings, 'voice' | 'style' | 'quality'>,
  language: LanguageCode,
  onPcmChunk: (pcmBytes: Uint8Array, sampleRate: number) => void,
  signal?: AbortSignal
): Promise<{ wavBlob: Blob; sampleRate: number; durationSeconds: number }> {
  return streamSpeechPcmBrowser(text, settings, language, onPcmChunk, signal);
}
