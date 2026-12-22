import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import type { BookChapter, BookPage, BookRecord, LanguageCode } from '../types/audiobook';
import { recognizeScannedPageImage } from './aiClient';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

export interface PdfParseProgress {
  stage: 'loading' | 'cover' | 'outline' | 'pages' | 'ocr' | 'finalizing';
  currentPage: number;
  totalPages: number;
  percent: number;
  detail?: string;
}

const MAX_INITIAL_OCR_PAGES = 10;

function detectLanguage(sampleText: string): LanguageCode {
  const devanagariMatches = sampleText.match(/[\u0900-\u097F]/g) || [];
  const latinMatches = sampleText.match(/[A-Za-z]/g) || [];
  if (devanagariMatches.length > 40 && devanagariMatches.length > latinMatches.length * 0.25) {
    return 'hi';
  }
  return 'en';
}

function cleanFileNameToTitle(fileName: string): string {
  return fileName
    .replace(/\.pdf$/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

interface PositionedLine {
  y: number;
  relY: number; // 0 = bottom edge, 1 = top edge
  height: number;
  text: string;
}

interface RawPageExtraction {
  pageNumber: number;
  pageHeight: number;
  medianFontHeight: number;
  lines: PositionedLine[];
}

/**
 * Normalizes a header/footer candidate so running titles with changing page numbers
 * (e.g., "Chapter 3  42" vs "Chapter 3  44") match reliably across pages.
 */
function normalizeRunningEdgeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/\b(?:page|p\.?|pg\.?)\s*\d+\b/gi, '#')
    .replace(/\d+/g, '#')
    .replace(/[|•·—–\-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isStandalonePageNumber(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  // Arabic page numbers: "12", "- 12 -", "— 12 —", "[12]", "Page 12", "Page 12 of 240", "12 / 240"
  if (/^[\[(—–\-\s]*\d{1,4}[\])—–\-\s]*$/.test(t)) return true;
  if (/^(?:page|pg\.?|p\.?)\s*\d{1,4}(?:\s*(?:of|\/)\s*\d{1,4})?$/i.test(t)) return true;
  if (/^\d{1,4}\s*(?:\/|of)\s*\d{1,4}$/i.test(t)) return true;
  // Standalone Roman numeral page numbers in front matter (i..lx)
  if (/^[ivxlcdm]{1,6}$/i.test(t) && t.length <= 5) return true;
  return false;
}

/**
 * Strips inline footnote reference markers from clean book prose:
 * - Unicode superscripts (¹, ², ³, etc.)
 * - Dagger/section markers (†, ‡, §)
 * - Bracketed numeric citations ([1], [12], [1, 2], [1-3])
 * - Trailing asterisk footnote markers after punctuation or words
 */
export function cleanFootnoteMarkersFromText(text: string): string {
  return (
    text
      // Remove Unicode superscript digits & footnote symbols attached to words/punctuation
      .replace(/[\u00B9\u00B2\u00B3\u2070\u2074-\u2079]+/g, '')
      .replace(/([A-Za-z\u0900-\u097F.,;:!?"”’)])[\u2020\u2021\u00A7]+/g, '$1')
      // Remove bracketed numeric citations: [1], [12], [1,2], [1–3]
      .replace(/\s*\[\s*\d{1,3}(?:\s*[,–\-]\s*\d{1,3})*\s*\]/g, '')
      // Remove footnote asterisks immediately following sentence punctuation or words
      .replace(/([.,;:!?"”’)])\*+(?=\s|$)/g, '$1')
      .replace(/([A-Za-z\u0900-\u097F]{2,})\*+(?=[\s.,;:!?]|$)/g, '$1')
      // Collapse stray extra spaces before punctuation
      .replace(/\s+([.,;:!?])/g, '$1')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

/**
 * Extracts raw positioned lines from a PDF page while filtering out inline superscript
 * footnote numbers right at the PDF.js item level (smaller font + raised baseline).
 */
function extractRawPageLines(
  items: any[],
  pageNumber: number,
  pageHeight: number
): RawPageExtraction {
  // First pass: measure median body font height on this page
  const fontHeights: number[] = [];
  for (const rawItem of items) {
    if (!rawItem || typeof rawItem.str !== 'string') continue;
    if (rawItem.str.trim().length < 2) continue;
    const transform = rawItem.transform || [1, 0, 0, 12, 0, 0];
    const h = Math.max(6, Math.abs(transform[3]) || Math.abs(transform[0]) || 12);
    fontHeights.push(h);
  }
  fontHeights.sort((a, b) => a - b);
  const medianFontHeight =
    fontHeights.length > 0 ? fontHeights[Math.floor(fontHeights.length / 2)] : 12;

  const lines: PositionedLine[] = [];

  for (const rawItem of items) {
    if (!rawItem || typeof rawItem.str !== 'string') continue;
    const str = rawItem.str;
    const trimmed = str.trim();
    if (!trimmed && !rawItem.hasEOL) continue;

    const transform = rawItem.transform || [1, 0, 0, 12, 0, 0];
    const y = Math.round(transform[5] * 10) / 10;
    const height = Math.max(5, Math.abs(transform[3]) || Math.abs(transform[0]) || 12);
    const relY = pageHeight > 0 ? Math.max(0, Math.min(1, y / pageHeight)) : 0.5;

    const lastLine = lines[lines.length - 1];

    // Detect & skip inline superscript footnote numbers/markers (smaller height + slightly higher Y)
    if (
      trimmed &&
      lastLine &&
      height <= medianFontHeight * 0.8 &&
      y > lastLine.y + 1.2 &&
      y <= lastLine.y + Math.max(10, lastLine.height * 0.95) &&
      /^(\d{1,3}|[*†‡§]+|\[?\d{1,3}\]?)$/.test(trimmed)
    ) {
      continue;
    }

    if (lastLine && Math.abs(lastLine.y - y) <= Math.max(3, Math.max(lastLine.height, height) * 0.45)) {
      const needsSpace =
        lastLine.text.length > 0 &&
        !lastLine.text.endsWith(' ') &&
        !lastLine.text.endsWith('-') &&
        !str.startsWith(' ') &&
        !/^[,.;:!?)\]}]/.test(str);
      lastLine.text += (needsSpace ? ' ' : '') + str;
      lastLine.height = Math.max(lastLine.height, height);
    } else if (trimmed) {
      lines.push({ y, relY, height, text: trimmed });
    }
  }

  return { pageNumber, pageHeight, medianFontHeight, lines };
}

/**
 * Analyzes top and bottom margin lines across all pages to identify repeating running
 * headers and running footers (book title, author name, chapter headers, copyright footers).
 */
function detectRepeatedHeadersAndFooters(rawPages: RawPageExtraction[]): {
  repeatedHeaders: Set<string>;
  repeatedFooters: Set<string>;
} {
  const headerCounts = new Map<string, number>();
  const footerCounts = new Map<string, number>();

  for (const page of rawPages) {
    if (page.lines.length === 0) continue;

    const seenOnPageHeader = new Set<string>();
    const seenOnPageFooter = new Set<string>();

    // Inspect top 2 lines if in top 16% of page
    for (let i = 0; i < Math.min(2, page.lines.length); i++) {
      const line = page.lines[i];
      if (line.relY >= 0.84 && line.text.length <= 110) {
        const norm = normalizeRunningEdgeText(line.text);
        if (norm && norm.length >= 2 && !seenOnPageHeader.has(norm)) {
          seenOnPageHeader.add(norm);
          headerCounts.set(norm, (headerCounts.get(norm) || 0) + 1);
        }
      }
    }

    // Inspect bottom 2 lines if in bottom 16% of page
    for (let i = Math.max(0, page.lines.length - 2); i < page.lines.length; i++) {
      const line = page.lines[i];
      if (line.relY <= 0.16 && line.text.length <= 110) {
        const norm = normalizeRunningEdgeText(line.text);
        if (norm && norm.length >= 2 && !seenOnPageFooter.has(norm)) {
          seenOnPageFooter.add(norm);
          footerCounts.set(norm, (footerCounts.get(norm) || 0) + 1);
        }
      }
    }
  }

  const minPages = rawPages.length >= 8 ? 3 : rawPages.length >= 4 ? 2 : 999;
  const repeatedHeaders = new Set<string>();
  const repeatedFooters = new Set<string>();

  headerCounts.forEach((count, key) => {
    if (count >= minPages) repeatedHeaders.add(key);
  });
  footerCounts.forEach((count, key) => {
    if (count >= minPages) repeatedFooters.add(key);
  });

  return { repeatedHeaders, repeatedFooters };
}

/**
 * Converts a page's positioned lines into clean narration-ready paragraphs,
 * stripping repeated headers, footers, page numbers, bottom footnote blocks, and inline footnote markers.
 */
function buildCleanParagraphsFromRawPage(
  rawPage: RawPageExtraction,
  repeatedHeaders: Set<string>,
  repeatedFooters: Set<string>
): string[] {
  const { lines, medianFontHeight } = rawPage;
  if (lines.length === 0) return [];

  // Filter out headers, footers, page numbers, and small-font footnote blocks at bottom
  const filtered: PositionedLine[] = [];
  let inBottomFootnoteBlock = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const text = line.text.replace(/\s+/g, ' ').trim();
    if (!text) continue;

    const isNearTop = i <= 1 || line.relY >= 0.86;
    const isNearBottom = i >= lines.length - 2 || line.relY <= 0.14;

    if ((isNearTop || isNearBottom) && isStandalonePageNumber(text)) {
      continue;
    }

    const norm = normalizeRunningEdgeText(text);
    if (isNearTop && line.relY >= 0.84 && repeatedHeaders.has(norm)) {
      continue;
    }
    if (isNearBottom && line.relY <= 0.16 && repeatedFooters.has(norm)) {
      continue;
    }

    // Detect bottom-of-page footnote blocks (bottom 24% of page, noticeably smaller font)
    if (line.relY <= 0.24 && line.height <= medianFontHeight * 0.84) {
      const startsFootnote = /^(?:\d{1,3}[.)]?\s|[*†‡§]\s|\[\d{1,3}\]\s|note\s*\d|see\s+also)/i.test(
        text
      );
      if (startsFootnote || inBottomFootnoteBlock) {
        inBottomFootnoteBlock = true;
        continue;
      }
    } else if (line.relY > 0.24) {
      inBottomFootnoteBlock = false;
    }

    // Skip horizontal divider rules above footnotes ("_______" or "-------")
    if (/^[_\-—–=\s]{4,}$/.test(text)) {
      if (line.relY <= 0.28) inBottomFootnoteBlock = true;
      continue;
    }

    filtered.push({ ...line, text });
  }

  if (filtered.length === 0) return [];

  // Calculate median line gap to detect paragraph breaks
  const gaps: number[] = [];
  for (let i = 1; i < filtered.length; i++) {
    const gap = filtered[i - 1].y - filtered[i].y;
    if (gap > 0 && gap < 80) gaps.push(gap);
  }
  gaps.sort((a, b) => a - b);
  const medianGap = gaps.length > 0 ? gaps[Math.floor(gaps.length / 2)] : 15;
  const paragraphGapThreshold = Math.max(medianGap * 1.45, 20);

  const paragraphs: string[] = [];
  let current = '';

  for (let i = 0; i < filtered.length; i++) {
    const line = filtered[i];
    const text = line.text;

    if (!current) {
      current = text;
      continue;
    }

    const prevLine = filtered[i - 1];
    const gap = prevLine.y - line.y;
    const isHeadingLike =
      /^(chapter|part|section|prologue|epilogue|introduction|preface|अध्याय|भाग)\b/i.test(text) &&
      text.length < 90;
    const prevEndsSentence = /[.!?"'”’।]$/.test(current);
    const bigFontShift = Math.abs(line.height - prevLine.height) > 3.5;

    if (
      gap > paragraphGapThreshold ||
      isHeadingLike ||
      bigFontShift ||
      (prevEndsSentence && current.length > 420)
    ) {
      paragraphs.push(cleanFootnoteMarkersFromText(current));
      current = text;
    } else if (current.endsWith('-') && /^[a-z]/.test(text)) {
      current = current.slice(0, -1) + text;
    } else {
      current += ' ' + text;
    }
  }

  if (current.trim()) {
    paragraphs.push(cleanFootnoteMarkersFromText(current));
  }

  return paragraphs.filter((p) => p.length > 0);
}

async function renderCoverThumbnail(pdf: pdfjsLib.PDFDocumentProxy): Promise<string | null> {
  try {
    const page = await pdf.getPage(1);
    const baseViewport = page.getViewport({ scale: 1 });
    const targetWidth = 340;
    const scale = Math.min(2, targetWidth / Math.max(1, baseViewport.width));
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({
      canvasContext: ctx,
      viewport,
      canvas,
    } as any).promise;

    const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
    page.cleanup();
    return dataUrl;
  } catch {
    return null;
  }
}

/**
 * Renders a single PDF page to a crisp base64 JPEG suitable for Gemini OCR text recognition.
 */
async function renderPageToOcrBase64(
  pdf: pdfjsLib.PDFDocumentProxy,
  pageNumber: number
): Promise<string | null> {
  try {
    const page = await pdf.getPage(pageNumber);
    const baseViewport = page.getViewport({ scale: 1 });
    const targetWidth = 1150;
    const scale = Math.max(1.1, Math.min(2.0, targetWidth / Math.max(1, baseViewport.width)));
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      page.cleanup();
      return null;
    }

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({
      canvasContext: ctx,
      viewport,
      canvas,
    } as any).promise;

    const dataUrl = canvas.toDataURL('image/jpeg', 0.78);
    page.cleanup();
    const commaIdx = dataUrl.indexOf(',');
    return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  } catch {
    return null;
  }
}

/**
 * Recognizes text on a specific page of a stored scanned PDF Blob (used for on-demand background OCR).
 */
export async function ocrSinglePageFromPdfBlob(
  pdfBlob: Blob,
  pageNumber: number,
  signal?: AbortSignal
): Promise<{ readable: boolean; paragraphs: string[] }> {
  const arrayBuffer = await pdfBlob.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(arrayBuffer),
    verbosity: 0,
  });
  const pdf = await loadingTask.promise;
  try {
    const base64 = await renderPageToOcrBase64(pdf, pageNumber);
    if (!base64) return { readable: false, paragraphs: [] };
    const result = await recognizeScannedPageImage(base64, pageNumber, signal);
    const cleaned = result.paragraphs
      .map((p) => cleanFootnoteMarkersFromText(p))
      .filter((p) => p.length > 0);
    return {
      readable: result.readable && cleaned.length > 0,
      paragraphs: cleaned,
    };
  } finally {
    await pdf.cleanup();
  }
}

async function resolveOutlineChapters(
  pdf: pdfjsLib.PDFDocumentProxy,
  totalPages: number
): Promise<BookChapter[]> {
  try {
    const outline = await pdf.getOutline();
    if (!outline || outline.length === 0) return [];

    const rawEntries: { title: string; startPage: number }[] = [];

    const walk = async (items: any[], depth = 0) => {
      for (const item of items) {
        if (!item?.title) continue;
        try {
          let dest = item.dest;
          if (typeof dest === 'string') {
            dest = await pdf.getDestination(dest);
          }
          if (Array.isArray(dest) && dest[0]) {
            const pageIndex = await pdf.getPageIndex(dest[0]);
            const pageNum = Math.max(1, Math.min(totalPages, pageIndex + 1));
            if (depth <= 1) {
              rawEntries.push({ title: String(item.title).trim(), startPage: pageNum });
            }
          }
        } catch {
          // skip unresolvable outline node
        }
        if (depth === 0 && Array.isArray(item.items) && item.items.length > 0 && rawEntries.length < 60) {
          await walk(item.items, depth + 1);
        }
      }
    };

    await walk(outline, 0);
    if (rawEntries.length === 0) return [];

    rawEntries.sort((a, b) => a.startPage - b.startPage);
    const deduped: { title: string; startPage: number }[] = [];
    for (const entry of rawEntries) {
      if (deduped.length === 0 || deduped[deduped.length - 1].startPage !== entry.startPage) {
        deduped.push(entry);
      }
    }

    return deduped.map((entry, idx) => ({
      index: idx,
      title: entry.title,
      startPage: entry.startPage,
      endPage:
        idx < deduped.length - 1
          ? Math.max(entry.startPage, deduped[idx + 1].startPage - 1)
          : totalPages,
    }));
  } catch {
    return [];
  }
}

function detectChaptersFromPages(pages: BookPage[], totalPages: number): BookChapter[] {
  const detected: { title: string; startPage: number }[] = [];
  const headingRegex =
    /^(chapter\s+(?:\d+|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b[^\n]{0,80}|part\s+(?:\d+|[ivxlcdm]+)\b[^\n]{0,80}|prologue\b[^\n]{0,60}|epilogue\b[^\n]{0,60}|introduction\b[^\n]{0,60}|अध्याय\s*\d+[^\n]{0,60})/i;

  for (const page of pages) {
    const candidates = page.paragraphs.slice(0, 3);
    for (const para of candidates) {
      const trimmed = para.trim();
      if (trimmed.length >= 4 && trimmed.length <= 100 && headingRegex.test(trimmed)) {
        if (
          detected.length === 0 ||
          detected[detected.length - 1].startPage !== page.pageNumber
        ) {
          detected.push({ title: trimmed, startPage: page.pageNumber });
        }
        break;
      }
    }
  }

  if (detected.length === 0) {
    const sectionSize = totalPages > 40 ? 15 : totalPages;
    const sections: BookChapter[] = [];
    let idx = 0;
    for (let start = 1; start <= totalPages; start += sectionSize) {
      const end = Math.min(totalPages, start + sectionSize - 1);
      sections.push({
        index: idx,
        title: totalPages > 40 ? `Section ${idx + 1} (Pages ${start}–${end})` : 'Full Book',
        startPage: start,
        endPage: end,
      });
      idx++;
    }
    return sections;
  }

  if (detected[0].startPage > 1) {
    detected.unshift({ title: 'Front Matter', startPage: 1 });
  }

  return detected.map((entry, idx) => ({
    index: idx,
    title: entry.title,
    startPage: entry.startPage,
    endPage:
      idx < detected.length - 1
        ? Math.max(entry.startPage, detected[idx + 1].startPage - 1)
        : totalPages,
  }));
}

function countMeaningfulChars(text: string): number {
  const matches = text.match(/[A-Za-z0-9\u0900-\u097F]/g);
  return matches ? matches.length : 0;
}

export async function parsePdfFile(
  file: File,
  onProgress?: (progress: PdfParseProgress) => void,
  options?: { driveFileId?: string | null }
): Promise<BookRecord> {
  onProgress?.({ stage: 'loading', currentPage: 0, totalPages: 1, percent: 2 });

  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(arrayBuffer),
    verbosity: 0,
  });
  const pdf = await loadingTask.promise;
  const totalPages = pdf.numPages;

  let metaTitle = '';
  let metaAuthor = '';
  try {
    const metadata = await pdf.getMetadata();
    const info = (metadata?.info || {}) as Record<string, any>;
    if (typeof info.Title === 'string' && info.Title.trim().length > 1) {
      metaTitle = info.Title.trim();
    }
    if (typeof info.Author === 'string' && info.Author.trim().length > 1) {
      metaAuthor = info.Author.trim();
    }
  } catch {
    // fallback to filename
  }

  onProgress?.({ stage: 'cover', currentPage: 1, totalPages, percent: 8 });
  const coverDataUrl = await Promise.race([
    renderCoverThumbnail(pdf),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000)),
  ]);

  onProgress?.({ stage: 'outline', currentPage: 1, totalPages, percent: 12 });
  let chapters = await resolveOutlineChapters(pdf, totalPages);

  // Pass 1: extract positioned lines for every page so we can strip repeating headers/footers cleanly
  const rawPages: RawPageExtraction[] = [];
  for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
    try {
      const page = await pdf.getPage(pageNum);
      const viewport = page.getViewport({ scale: 1 });
      const textContent = await page.getTextContent();
      rawPages.push(extractRawPageLines(textContent.items as any[], pageNum, viewport.height));
      page.cleanup();
    } catch {
      rawPages.push({ pageNumber: pageNum, pageHeight: 792, medianFontHeight: 12, lines: [] });
    }

    if (pageNum % 10 === 0 || pageNum === totalPages) {
      const percent = 12 + Math.round((pageNum / totalPages) * 56);
      onProgress?.({ stage: 'pages', currentPage: pageNum, totalPages, percent });
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  // Pass 2: identify repeated running headers & footers across pages, then build clean paragraphs
  const { repeatedHeaders, repeatedFooters } = detectRepeatedHeadersAndFooters(rawPages);

  const pages: BookPage[] = [];
  const scannedPageNumbers: number[] = [];

  for (const rawPage of rawPages) {
    const paragraphs = buildCleanParagraphsFromRawPage(rawPage, repeatedHeaders, repeatedFooters);
    const pageText = paragraphs.join('\n\n');
    const meaningfulChars = countMeaningfulChars(pageText);

    // Flag pages with very little text as likely scanned (excluding possible pure cover page 1 if book has text elsewhere)
    const looksScanned = meaningfulChars < 30;
    if (looksScanned) {
      scannedPageNumbers.push(rawPage.pageNumber);
    }

    pages.push({
      pageNumber: rawPage.pageNumber,
      text: pageText,
      paragraphs:
        paragraphs.length > 0
          ? paragraphs
          : [`[Page ${rawPage.pageNumber} contains no selectable text.]`],
      chapterIndex: 0,
      chapterTitle: '',
      needsOcr: looksScanned,
    });
  }

  // Determine whether this PDF is scanned (at least 45% of pages have no selectable text, or single-page scan)
  const isScannedPdf =
    scannedPageNumbers.length > 0 &&
    (scannedPageNumbers.length / Math.max(1, totalPages) >= 0.45 ||
      pages.every((p) => countMeaningfulChars(p.text) < 30));

  let recognizedPages = 0;
  let unreadablePages = 0;

  if (isScannedPdf) {
    // Recognize the initial batch of scanned pages right away so listening can start immediately
    const initialBatch = scannedPageNumbers.slice(0, MAX_INITIAL_OCR_PAGES);
    for (let i = 0; i < initialBatch.length; i++) {
      const pNum = initialBatch[i];
      const percent = 70 + Math.round(((i + 1) / Math.max(1, initialBatch.length)) * 24);
      onProgress?.({
        stage: 'ocr',
        currentPage: pNum,
        totalPages: initialBatch.length,
        percent,
        detail: `Scanned PDF detected — recognising text on page ${pNum} (${i + 1} of ${initialBatch.length})...`,
      });

      try {
        const base64 = await renderPageToOcrBase64(pdf, pNum);
        if (base64) {
          const ocrResult = await recognizeScannedPageImage(base64, pNum);
          const pageObj = pages[pNum - 1];
          if (ocrResult.readable && ocrResult.paragraphs.length > 0) {
            const cleaned = ocrResult.paragraphs
              .map((p) => cleanFootnoteMarkersFromText(p))
              .filter(Boolean);
            pageObj.paragraphs = cleaned;
            pageObj.text = cleaned.join('\n\n');
            pageObj.needsOcr = false;
            pageObj.ocrRecognized = true;
            pageObj.ocrFailed = false;
            recognizedPages++;
          } else {
            pageObj.needsOcr = false;
            pageObj.ocrFailed = true;
            pageObj.paragraphs = [
              `[Page ${pNum} could not be read — it may be blank, an image, or too blurry to recognise.]`,
            ];
            pageObj.text = '';
            unreadablePages++;
          }
        } else {
          pages[pNum - 1].needsOcr = false;
          pages[pNum - 1].ocrFailed = true;
          unreadablePages++;
        }
      } catch {
        // Leave remaining OCR pages marked as failed so user gets an honest warning
        pages[pNum - 1].needsOcr = false;
        pages[pNum - 1].ocrFailed = true;
        unreadablePages++;
      }
    }
  } else {
    // Not a scanned PDF — clear needsOcr flags on isolated blank/illustration pages
    for (const p of pages) {
      p.needsOcr = false;
    }
  }

  onProgress?.({ stage: 'finalizing', currentPage: totalPages, totalPages, percent: 98 });

  // Collect language sample AFTER OCR so scanned Hindi/English PDFs detect language properly
  let languageSample = '';
  for (const p of pages) {
    if (languageSample.length >= 3000) break;
    if (p.text) languageSample += ' ' + p.text.slice(0, 600);
  }

  if (chapters.length === 0) {
    chapters = detectChaptersFromPages(pages, totalPages);
  }

  for (const page of pages) {
    const ch =
      chapters.find((c) => page.pageNumber >= c.startPage && page.pageNumber <= c.endPage) ||
      chapters[0];
    page.chapterIndex = ch ? ch.index : 0;
    page.chapterTitle = ch ? ch.title : 'Full Book';
  }

  const sourceLanguage = detectLanguage(languageSample);
  const title = metaTitle || cleanFileNameToTitle(file.name);
  const id = `book_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const now = Date.now();

  await pdf.cleanup();
  onProgress?.({ stage: 'finalizing', currentPage: totalPages, totalPages, percent: 100 });

  return {
    id,
    title,
    author: metaAuthor || 'PDF Document',
    fileName: file.name,
    fileSize: file.size,
    totalPages,
    sourceLanguage,
    coverDataUrl,
    chapters,
    pages,
    bookmark: {
      pageNumber: 1,
      paragraphIndex: 0,
      sentenceIndex: 0,
      segmentIndex: 0,
      language: sourceLanguage,
      updatedAt: now,
      range: null,
    },
    addedAt: now,
    lastOpenedAt: now,
    driveFileId: options?.driveFileId ?? null,
    isScannedPdf,
    ocrSummary: isScannedPdf
      ? {
          scannedPages: scannedPageNumbers.length,
          recognizedPages,
          unreadablePages,
        }
      : undefined,
  };
}

/**
 * Client-side relevant page retrieval so Q&A never sends an entire large book.
 * Always includes the current page + neighbors plus top keyword-scored pages.
 */
export function findRelevantPages(
  book: BookRecord,
  query: string,
  currentPage: number,
  maxPages = 6
): { pageNumber: number; text: string }[] {
  const stopWords = new Set([
    'the', 'and', 'for', 'that', 'with', 'this', 'from', 'what', 'about', 'into',
    'have', 'does', 'when', 'where', 'which', 'their', 'there', 'would', 'could',
    'should', 'please', 'tell', 'explain', 'book', 'page', 'pages', 'chapter',
    'kya', 'hai', 'mein', 'aur', 'par', 'batao', 'isme', 'iska',
  ]);

  const tokens = query
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !stopWords.has(t));

  const explicitPages = new Set<number>();
  const pageMentions = query.matchAll(/\bpage\s*(\d{1,4})\b/gi);
  for (const m of pageMentions) {
    const num = Number(m[1]);
    if (num >= 1 && num <= book.totalPages) explicitPages.add(num);
  }

  const scored = book.pages.map((page) => {
    let score = 0;
    if (explicitPages.has(page.pageNumber)) score += 50;
    if (page.pageNumber === currentPage) score += 12;
    if (Math.abs(page.pageNumber - currentPage) === 1) score += 6;

    const lower = page.text.toLowerCase();
    for (const token of tokens) {
      if (lower.includes(token)) {
        score += 4;
      }
    }
    return { page, score };
  });

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      Math.abs(a.page.pageNumber - currentPage) - Math.abs(b.page.pageNumber - currentPage)
  );

  const selected = scored
    .slice(0, maxPages)
    .map((s) => s.page)
    .sort((a, b) => a.pageNumber - b.pageNumber);

  return selected.map((p) => ({
    pageNumber: p.pageNumber,
    text: p.text.slice(0, 3200),
  }));
}
