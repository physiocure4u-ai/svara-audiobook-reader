import React, { useEffect, useState } from 'react';
import { BookOpen, Languages, Loader2, Play, ShieldCheck } from 'lucide-react';
import type { BookRecord, LanguageCode, ReadingRange } from '../types/audiobook';

const MAX_TRANSLATE_PAGES = 15;

interface ListeningModePanelProps {
  book: BookRecord;
  currentPage: number;
  activeRange: ReadingRange | null;
  activeLanguage: LanguageCode;
  isTranslating: boolean;
  isPlaying: boolean;
  onStartOriginalRange: (startPage: number, endPage: number) => void;
  onStartTranslatedRange: (startPage: number, endPage: number, targetLanguage: LanguageCode) => void;
}

export function ListeningModePanel({
  book,
  currentPage,
  activeRange,
  activeLanguage,
  isTranslating,
  isPlaying,
  onStartOriginalRange,
  onStartTranslatedRange,
}: ListeningModePanelProps) {
  const sourceLang: LanguageCode = book.sourceLanguage;
  const targetLang: LanguageCode = sourceLang === 'en' ? 'hi' : 'en';
  const sourceLangName = sourceLang === 'hi' ? 'Hindi' : 'English';
  const targetLangName = targetLang === 'hi' ? 'Hindi' : 'English';

  const defaultEnd = Math.min(book.totalPages, currentPage + 4);

  const [origStart, setOrigStart] = useState<string>(String(currentPage));
  const [origEnd, setOrigEnd] = useState<string>(String(Math.min(book.totalPages, currentPage + 9)));

  const [transStart, setTransStart] = useState<string>(String(currentPage));
  const [transEnd, setTransEnd] = useState<string>(String(defaultEnd));

  useEffect(() => {
    const start = Math.max(1, Math.min(book.totalPages, book.bookmark.pageNumber || 1));
    setOrigStart(String(start));
    setOrigEnd(String(Math.min(book.totalPages, start + 9)));
    setTransStart(String(start));
    setTransEnd(String(Math.min(book.totalPages, start + 4)));
  }, [book.id, book.totalPages, book.bookmark.pageNumber]);

  const clampPage = (val: string, fallback: number) => {
    const n = Number(val);
    if (!Number.isFinite(n) || n < 1) return fallback;
    return Math.max(1, Math.min(book.totalPages, Math.floor(n)));
  };

  const parsedOrigStart = clampPage(origStart, currentPage);
  const parsedOrigEnd = Math.max(parsedOrigStart, clampPage(origEnd, parsedOrigStart));

  const parsedTransStart = clampPage(transStart, currentPage);
  const rawTransEnd = Math.max(parsedTransStart, clampPage(transEnd, parsedTransStart));
  const transExceedsLimit = rawTransEnd - parsedTransStart + 1 > MAX_TRANSLATE_PAGES;
  const safeTransEnd = Math.min(
    book.totalPages,
    parsedTransStart + MAX_TRANSLATE_PAGES - 1,
    rawTransEnd
  );

  const currentChapter =
    book.chapters.find((ch) => currentPage >= ch.startPage && currentPage <= ch.endPage) ||
    book.chapters[0];

  const isOriginalActive = activeLanguage === sourceLang;
  const isTranslatedActive = activeLanguage === targetLang;

  const handleOrigSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setOrigStart(String(parsedOrigStart));
    setOrigEnd(String(parsedOrigEnd));
    onStartOriginalRange(parsedOrigStart, parsedOrigEnd);
  };

  const handleTransSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setTransStart(String(parsedTransStart));
    setTransEnd(String(safeTransEnd));
    onStartTranslatedRange(parsedTransStart, safeTransEnd, targetLang);
  };

  const applyOrigPreset = (count: number) => {
    const s = currentPage;
    const e = Math.min(book.totalPages, s + count - 1);
    setOrigStart(String(s));
    setOrigEnd(String(e));
  };

  const applyOrigChapter = () => {
    if (!currentChapter) return;
    setOrigStart(String(currentChapter.startPage));
    setOrigEnd(String(currentChapter.endPage));
  };

  const applyTransPreset = (count: number) => {
    const s = currentPage;
    const e = Math.min(book.totalPages, s + Math.min(count, MAX_TRANSLATE_PAGES) - 1);
    setTransStart(String(s));
    setTransEnd(String(e));
  };

  return (
    <section
      aria-label="Choose reading language and page range"
      className="rounded-2xl bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#E3CCB8] dark:border-[#3B302B] shadow-[0_1px_3px_rgba(51,48,46,0.05)] overflow-hidden"
    >
      <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-[#E3CCB8] dark:divide-[#3B302B]">
        {/* OPTION 1: READ IN ORIGINAL LANGUAGE */}
        <form
          onSubmit={handleOrigSubmit}
          className={`p-4 sm:p-5 flex flex-col justify-between gap-3.5 transition-colors ${
            isOriginalActive ? 'bg-[#990F3D]/[0.055] dark:bg-[#E05A80]/[0.08]' : ''
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <BookOpen className="w-4 h-4 text-[#990F3D] dark:text-[#F07A9E] shrink-0" />
              <h2 className="text-sm font-semibold text-[#1A1817] dark:text-[#FFF1E5] truncate">
                1. Read in Original ({sourceLangName})
              </h2>
            </div>
            <span className="text-xs text-[#7A7069] dark:text-[#A59487] font-mono tabular-nums shrink-0">
              {isOriginalActive && activeRange
                ? isPlaying
                  ? 'Playing'
                  : 'Active'
                : `${book.totalPages} pages`}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-xs text-[#66605C] dark:text-[#B8A89B]">Pages</span>
              <input
                type="number"
                min={1}
                max={book.totalPages}
                value={origStart}
                onChange={(e) => setOrigStart(e.target.value)}
                aria-label={`Original ${sourceLangName} start page`}
                className="w-16 min-h-[40px] px-2 rounded-lg bg-[#FFF1E5] dark:bg-[#1A1513] border border-[#D8C1AD] dark:border-[#4A3D36] text-sm font-mono tabular-nums text-center text-[#1A1817] dark:text-[#FFF1E5] focus:outline-none focus:border-[#990F3D] dark:focus:border-[#E05A80]"
              />
              <span className="text-xs text-[#807771]">–</span>
              <input
                type="number"
                min={1}
                max={book.totalPages}
                value={origEnd}
                onChange={(e) => setOrigEnd(e.target.value)}
                aria-label={`Original ${sourceLangName} end page`}
                className="w-16 min-h-[40px] px-2 rounded-lg bg-[#FFF1E5] dark:bg-[#1A1513] border border-[#D8C1AD] dark:border-[#4A3D36] text-sm font-mono tabular-nums text-center text-[#1A1817] dark:text-[#FFF1E5] focus:outline-none focus:border-[#990F3D] dark:focus:border-[#E05A80]"
              />
            </div>

            <div className="flex items-center gap-1 text-xs">
              <button
                type="button"
                onClick={() => applyOrigPreset(5)}
                className="min-h-[36px] px-2.5 rounded-lg text-[#4D4744] dark:text-[#D8C7B8] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] font-medium transition-colors whitespace-nowrap cursor-pointer"
              >
                +5p
              </button>
              <button
                type="button"
                onClick={() => applyOrigPreset(10)}
                className="min-h-[36px] px-2.5 rounded-lg text-[#4D4744] dark:text-[#D8C7B8] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] font-medium transition-colors whitespace-nowrap cursor-pointer"
              >
                +10p
              </button>
              {currentChapter && (
                <button
                  type="button"
                  onClick={applyOrigChapter}
                  className="min-h-[36px] px-2.5 rounded-lg text-[#4D4744] dark:text-[#D8C7B8] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] font-medium transition-colors whitespace-nowrap cursor-pointer"
                >
                  Chapter
                </button>
              )}
            </div>

            <button
              type="submit"
              disabled={isTranslating}
              className="sm:ml-auto min-h-[40px] px-4 py-2 rounded-xl bg-[#990F3D] hover:bg-[#7D0C31] dark:bg-[#C42B5B] dark:hover:bg-[#D63B6C] text-[#FFF7F0] text-xs sm:text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5 fill-current shrink-0" />
              <span>
                Play {parsedOrigStart}–{parsedOrigEnd}
              </span>
            </button>
          </div>
        </form>

        {/* OPTION 2: TRANSLATE TO HINDI (OR ENGLISH) & PLAY */}
        <form
          onSubmit={handleTransSubmit}
          className={`p-4 sm:p-5 flex flex-col justify-between gap-3.5 transition-colors ${
            isTranslatedActive ? 'bg-[#990F3D]/[0.055] dark:bg-[#E05A80]/[0.08]' : ''
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <Languages className="w-4 h-4 text-[#990F3D] dark:text-[#F07A9E] shrink-0" />
              <h2 className="text-sm font-semibold text-[#1A1817] dark:text-[#FFF1E5] truncate">
                2. Translate to {targetLangName} & Play
              </h2>
            </div>
            <span className="text-xs text-[#7A7069] dark:text-[#A59487] font-mono tabular-nums shrink-0">
              {isTranslatedActive && activeRange
                ? isPlaying
                  ? 'Playing'
                  : 'Active'
                : `Max ${MAX_TRANSLATE_PAGES}p/batch`}
            </span>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5">
                <span className="text-xs text-[#66605C] dark:text-[#B8A89B]">Pages</span>
                <input
                  type="number"
                  min={1}
                  max={book.totalPages}
                  value={transStart}
                  onChange={(e) => setTransStart(e.target.value)}
                  aria-label={`Translate to ${targetLangName} start page`}
                  className="w-16 min-h-[40px] px-2 rounded-lg bg-[#FFF1E5] dark:bg-[#1A1513] border border-[#D8C1AD] dark:border-[#4A3D36] text-sm font-mono tabular-nums text-center text-[#1A1817] dark:text-[#FFF1E5] focus:outline-none focus:border-[#990F3D] dark:focus:border-[#E05A80]"
                />
                <span className="text-xs text-[#807771]">–</span>
                <input
                  type="number"
                  min={1}
                  max={book.totalPages}
                  value={transEnd}
                  onChange={(e) => setTransEnd(e.target.value)}
                  aria-label={`Translate to ${targetLangName} end page`}
                  className="w-16 min-h-[40px] px-2 rounded-lg bg-[#FFF1E5] dark:bg-[#1A1513] border border-[#D8C1AD] dark:border-[#4A3D36] text-sm font-mono tabular-nums text-center text-[#1A1817] dark:text-[#FFF1E5] focus:outline-none focus:border-[#990F3D] dark:focus:border-[#E05A80]"
                />
              </div>

              <div className="flex items-center gap-1 text-xs">
                <button
                  type="button"
                  onClick={() => applyTransPreset(3)}
                  className="min-h-[36px] px-2.5 rounded-lg text-[#4D4744] dark:text-[#D8C7B8] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] font-medium transition-colors whitespace-nowrap cursor-pointer"
                >
                  +3p
                </button>
                <button
                  type="button"
                  onClick={() => applyTransPreset(5)}
                  className="min-h-[36px] px-2.5 rounded-lg text-[#4D4744] dark:text-[#D8C7B8] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] font-medium transition-colors whitespace-nowrap cursor-pointer"
                >
                  +5p
                </button>
                <button
                  type="button"
                  onClick={() => applyTransPreset(10)}
                  className="min-h-[36px] px-2.5 rounded-lg text-[#4D4744] dark:text-[#D8C7B8] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] font-medium transition-colors whitespace-nowrap cursor-pointer"
                >
                  +10p
                </button>
              </div>

              <button
                type="submit"
                disabled={isTranslating}
                className="sm:ml-auto min-h-[40px] px-4 py-2 rounded-xl bg-[#262A33] hover:bg-[#17191F] dark:bg-[#FFF1E5] dark:hover:bg-[#F2DFCE] text-[#FFF7F0] dark:text-[#1A1817] text-xs sm:text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
              >
                {isTranslating ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                ) : (
                  <Languages className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>
                  {isTranslating
                    ? 'Translating...'
                    : `${targetLangName} ${parsedTransStart}–${safeTransEnd}`}
                </span>
              </button>
            </div>

            {transExceedsLimit && (
              <p className="text-[11px] text-[#990F3D] dark:text-[#F07A9E] inline-flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                <span>
                  Translates up to {MAX_TRANSLATE_PAGES} pages at a time (Pages {parsedTransStart}–
                  {safeTransEnd}).
                </span>
              </p>
            )}
          </div>
        </form>
      </div>
    </section>
  );
}
