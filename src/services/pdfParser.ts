import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import type { BookChapter, BookPage, BookRecord, LanguageCode } from '../types/audiobook';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

export interface PdfParseProgress {
  stage: 'loading' | 'cover' | 'outline' | 'pages' | 'finalizing';
  currentPage: number;
  totalPages: number;
  percent: number;
}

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

interface TextLine {
  y: number;
  height: number;
  text: string;
}

function extractParagraphsFromTextItems(items: any[]): string[] {
  const lines: TextLine[] = [];

  for (const rawItem of items) {
    if (!rawItem || typeof rawItem.str !== 'string') continue;
    const str = rawItem.str;
    if (!str.trim() && !rawItem.hasEOL) continue;

    const transform = rawItem.transform || [1, 0, 0, 12, 0, 0];
    const y = Math.round(transform[5] * 10) / 10;
    const height = Math.max(8, Math.abs(transform[3]) || Math.abs(transform[0]) || 12);

    const lastLine = lines[lines.length - 1];
    if (lastLine && Math.abs(lastLine.y - y) <= Math.max(3, height * 0.45)) {
      const needsSpace =
        lastLine.text.length > 0 &&
        !lastLine.text.endsWith(' ') &&
        !lastLine.text.endsWith('-') &&
        !str.startsWith(' ') &&
        !/^[,.;:!?)\]}]/.test(str);
      lastLine.text += (needsSpace ? ' ' : '') + str;
      lastLine.height = Math.max(lastLine.height, height);
    } else if (str.trim()) {
      lines.push({ y, height, text: str.trim() });
    }
  }

  if (lines.length === 0) return [];

  // Calculate median line gap to detect paragraph breaks
  const gaps: number[] = [];
  for (let i = 1; i < lines.length; i++) {
    const gap = lines[i - 1].y - lines[i].y;
    if (gap > 0 && gap < 80) gaps.push(gap);
  }
  gaps.sort((a, b) => a - b);
  const medianGap = gaps.length > 0 ? gaps[Math.floor(gaps.length / 2)] : 15;
  const paragraphGapThreshold = Math.max(medianGap * 1.45, 20);

  const paragraphs: string[] = [];
  let current = '';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const text = line.text.replace(/\s+/g, ' ').trim();
    if (!text) continue;

    // Skip isolated standalone page numbers at very top/bottom
    if ((i === 0 || i === lines.length - 1) && /^\d{1,4}$/.test(text)) {
      continue;
    }

    if (!current) {
      current = text;
      continue;
    }

    const prevLine = lines[i - 1];
    const gap = prevLine.y - line.y;
    const isHeadingLike =
      /^(chapter|part|section|prologue|epilogue|introduction|preface|अध्याय|भाग)\b/i.test(text) &&
      text.length < 90;
    const prevEndsSentence = /[.!?"'”’।]$/.test(current);
    const bigFontShift = Math.abs(line.height - prevLine.height) > 3.5;

    if (gap > paragraphGapThreshold || isHeadingLike || bigFontShift || (prevEndsSentence && current.length > 420)) {
      paragraphs.push(current.trim());
      current = text;
    } else if (current.endsWith('-') && /^[a-z]/.test(text)) {
      current = current.slice(0, -1) + text;
    } else {
      current += ' ' + text;
    }
  }

  if (current.trim()) {
    paragraphs.push(current.trim());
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
    // Deduplicate same starting page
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
    // Chunk large books without explicit headings into clean 15-page sections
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

  // Ensure page 1 is covered if Chapter 1 starts after front matter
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

export async function parsePdfFile(
  file: File,
  onProgress?: (progress: PdfParseProgress) => void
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

  const pages: BookPage[] = [];
  let languageSample = '';

  for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
    let paragraphs: string[] = [];
    let pageText = '';
    try {
      const page = await pdf.getPage(pageNum);
      const textContent = await page.getTextContent();
      paragraphs = extractParagraphsFromTextItems(textContent.items as any[]);
      pageText = paragraphs.join('\n\n');
      page.cleanup();
    } catch {
      paragraphs = [`[Page ${pageNum} could not be extracted.]`];
      pageText = '';
    }

    if (languageSample.length < 3000 && pageText) {
      languageSample += ' ' + pageText.slice(0, 600);
    }

    pages.push({
      pageNumber: pageNum,
      text: pageText,
      paragraphs: paragraphs.length > 0 ? paragraphs : [`[Page ${pageNum} contains no selectable text.]`],
      chapterIndex: 0,
      chapterTitle: '',
    });

    if (pageNum % 8 === 0 || pageNum === totalPages) {
      const percent = 12 + Math.round((pageNum / totalPages) * 84);
      onProgress?.({ stage: 'pages', currentPage: pageNum, totalPages, percent });
      // Yield to browser UI thread for responsiveness on large PDFs
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  onProgress?.({ stage: 'finalizing', currentPage: totalPages, totalPages, percent: 98 });

  if (chapters.length === 0) {
    chapters = detectChaptersFromPages(pages, totalPages);
  }

  // Assign chapter index & title to each page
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
      segmentIndex: 0,
      language: sourceLanguage,
      updatedAt: now,
      range: null,
    },
    addedAt: now,
    lastOpenedAt: now,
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

  // Check if user explicitly referenced page numbers in the question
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

  scored.sort((a, b) => b.score - a.score || Math.abs(a.page.pageNumber - currentPage) - Math.abs(b.page.pageNumber - currentPage));

  const selected = scored
    .slice(0, maxPages)
    .map((s) => s.page)
    .sort((a, b) => a.pageNumber - b.pageNumber);

  return selected.map((p) => ({
    pageNumber: p.pageNumber,
    text: p.text.slice(0, 3200),
  }));
}
