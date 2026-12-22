import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronUp,
  Languages,
  Loader2,
  Pause,
  Play,
  SlidersHorizontal,
} from 'lucide-react';
import type { BookRecord, LanguageCode, ReadingRange } from '../types/audiobook';

interface ListeningModePanelProps {
  book: BookRecord;
  currentPage: number;
  activeRange: ReadingRange | null;
  isContinuousMode: boolean;
  activeLanguage: LanguageCode;
  isTranslating: boolean;
  isPlaying: boolean;
  isLoadingAudio: boolean;
  onSelectLanguage: (language: LanguageCode) => void;
  onTogglePlayContinuous: () => void;
  onStartCustomRange: (startPage: number, endPage: number, language: LanguageCode) => void;
}

export function ListeningModePanel({
  book,
  currentPage,
  activeRange,
  isContinuousMode,
  activeLanguage,
  isTranslating,
  isPlaying,
  isLoadingAudio,
  onSelectLanguage,
  onTogglePlayContinuous,
  onStartCustomRange,
}: ListeningModePanelProps) {
  const [rangeMenuOpen, setRangeMenuOpen] = useState(false);
  const [rangeStart, setRangeStart] = useState<string>(String(currentPage));
  const [rangeEnd, setRangeEnd] = useState<string>(
    String(Math.min(book.totalPages, currentPage + 9))
  );

  useEffect(() => {
    const start = Math.max(1, Math.min(book.totalPages, currentPage || 1));
    setRangeStart(String(start));
    setRangeEnd(String(Math.min(book.totalPages, start + 9)));
  }, [book.id, book.totalPages, currentPage]);

  const clampPage = (val: string, fallback: number) => {
    const n = Number(val);
    if (!Number.isFinite(n) || n < 1) return fallback;
    return Math.max(1, Math.min(book.totalPages, Math.floor(n)));
  };

  const parsedStart = clampPage(rangeStart, currentPage);
  const parsedEnd = Math.max(parsedStart, clampPage(rangeEnd, parsedStart));

  const currentChapter =
    book.chapters.find((ch) => currentPage >= ch.startPage && currentPage <= ch.endPage) ||
    book.chapters[0];

  const handleRangeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setRangeStart(String(parsedStart));
    setRangeEnd(String(parsedEnd));
    setRangeMenuOpen(false);
    onStartCustomRange(parsedStart, parsedEnd, activeLanguage);
  };

  const applyPreset = (count: number) => {
    const s = currentPage;
    const e = Math.min(book.totalPages, s + count - 1);
    setRangeStart(String(s));
    setRangeEnd(String(e));
  };

  const applyChapter = () => {
    if (!currentChapter) return;
    setRangeStart(String(currentChapter.startPage));
    setRangeEnd(String(currentChapter.endPage));
  };

  const isBusy = isTranslating || isLoadingAudio;
  const playLabel = isTranslating
    ? 'Translating...'
    : isLoadingAudio
      ? 'Preparing...'
      : isPlaying
        ? 'Pause'
        : `Play from Page ${currentPage}`;

  return (
    <section
      aria-label="Reading language and playback controls"
      className="rounded-2xl bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#E3CCB8] dark:border-[#3B302B] shadow-[0_1px_3px_rgba(51,48,46,0.05)] overflow-hidden"
    >
      <div className="p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center gap-3">
        {/* Single English / Hindi Switch */}
        <div
          role="group"
          aria-label="Reading language"
          className="grid grid-cols-2 rounded-xl bg-[#F2DFCE] dark:bg-[#1A1513] p-1 border border-[#DFC7B2] dark:border-[#3B302B] sm:w-[232px] shrink-0"
        >
          <button
            type="button"
            disabled={isTranslating}
            onClick={() => onSelectLanguage('en')}
            aria-pressed={activeLanguage === 'en'}
            className={`min-h-[42px] px-3 rounded-lg text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60 ${
              activeLanguage === 'en'
                ? 'bg-[#FFF7F0] dark:bg-[#312824] text-[#990F3D] dark:text-[#F07A9E] shadow-xs'
                : 'text-[#4A433E] dark:text-[#D2C4B8] hover:text-[#1A1817] dark:hover:text-[#FFF1E5]'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5 shrink-0" />
            <span>English</span>
          </button>
          <button
            type="button"
            disabled={isTranslating}
            onClick={() => onSelectLanguage('hi')}
            aria-pressed={activeLanguage === 'hi'}
            className={`min-h-[42px] px-3 rounded-lg text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60 ${
              activeLanguage === 'hi'
                ? 'bg-[#FFF7F0] dark:bg-[#312824] text-[#990F3D] dark:text-[#F07A9E] shadow-xs'
                : 'text-[#4A433E] dark:text-[#D2C4B8] hover:text-[#1A1817] dark:hover:text-[#FFF1E5]'
            }`}
          >
            <Languages className="w-3.5 h-3.5 shrink-0" />
            <span>हिन्दी</span>
          </button>
        </div>

        {/* Single Primary Play / Pause Button + Optional Page Range Menu Toggle */}
        <div className="flex items-center gap-2 flex-1 min-w-0">
          <button
            type="button"
            onClick={onTogglePlayContinuous}
            disabled={isTranslating}
            className="flex-1 min-h-[46px] px-5 py-2.5 rounded-xl bg-[#990F3D] hover:bg-[#7D0C31] dark:bg-[#C42B5B] dark:hover:bg-[#D63B6C] text-[#FFF7F0] text-sm sm:text-[15px] font-semibold inline-flex items-center justify-center gap-2 transition-colors shadow-xs active:scale-[0.99] cursor-pointer disabled:opacity-60"
          >
            {isBusy ? (
              <Loader2 className="w-4 h-4 animate-spin shrink-0" />
            ) : isPlaying ? (
              <Pause className="w-4 h-4 fill-current shrink-0" />
            ) : (
              <Play className="w-4 h-4 fill-current shrink-0" />
            )}
            <span className="truncate">{playLabel}</span>
          </button>

          <button
            type="button"
            onClick={() => setRangeMenuOpen((prev) => !prev)}
            aria-expanded={rangeMenuOpen}
            aria-label="Choose a specific page range"
            title="Optional: play a specific page range"
            className={`min-h-[46px] px-3 sm:px-3.5 rounded-xl border text-xs sm:text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-colors shrink-0 whitespace-nowrap cursor-pointer ${
              rangeMenuOpen || (!isContinuousMode && activeRange)
                ? 'bg-[#F2DFCE] dark:bg-[#312824] border-[#990F3D]/45 dark:border-[#E05A80]/55 text-[#990F3D] dark:text-[#F07A9E]'
                : 'bg-[#FFF1E5] dark:bg-[#1A1513] border-[#D8C1AD] dark:border-[#4A3D36] text-[#3A3430] dark:text-[#E6D6C8] hover:bg-[#F2DFCE] dark:hover:bg-[#312824]'
            }`}
          >
            <SlidersHorizontal className="w-4 h-4 shrink-0" />
            <span className="hidden xs:inline sm:inline">
              {!isContinuousMode && activeRange
                ? `p. ${activeRange.startPage}–${activeRange.endPage}`
                : 'Page range'}
            </span>
            {rangeMenuOpen ? (
              <ChevronUp className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 shrink-0" />
            )}
          </button>
        </div>
      </div>

      {/* Optional Custom Page Range Menu */}
      {rangeMenuOpen && (
        <form
          onSubmit={handleRangeSubmit}
          className="px-4 py-3.5 border-t border-[#E3CCB8] dark:border-[#3B302B] bg-[#F7E8DB]/70 dark:bg-[#1D1715] space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[#3A3430] dark:text-[#E6D6C8]">
              Play a specific page range ({activeLanguage === 'hi' ? 'Hindi' : 'English'})
            </span>
            <span className="text-xs font-mono tabular-nums text-[#4A433E] dark:text-[#D2C4B8]">
              {book.totalPages} pages total
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5">
              <label htmlFor="range-start-page" className="text-xs font-medium text-[#4A433E] dark:text-[#D2C4B8]">
                Pages
              </label>
              <input
                id="range-start-page"
                type="number"
                inputMode="numeric"
                min={1}
                max={book.totalPages}
                value={rangeStart}
                onChange={(e) => setRangeStart(e.target.value)}
                aria-label="Start page"
                className="w-16 min-h-[42px] px-2 rounded-xl bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#D8C1AD] dark:border-[#4A3D36] text-base sm:text-sm font-mono tabular-nums text-center text-[#1A1817] dark:text-[#FFF1E5] focus:outline-none focus:border-[#990F3D] dark:focus:border-[#E05A80]"
              />
              <span className="text-xs text-[#4A433E] dark:text-[#D2C4B8]">to</span>
              <input
                id="range-end-page"
                type="number"
                inputMode="numeric"
                min={1}
                max={book.totalPages}
                value={rangeEnd}
                onChange={(e) => setRangeEnd(e.target.value)}
                aria-label="End page"
                className="w-16 min-h-[42px] px-2 rounded-xl bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#D8C1AD] dark:border-[#4A3D36] text-base sm:text-sm font-mono tabular-nums text-center text-[#1A1817] dark:text-[#FFF1E5] focus:outline-none focus:border-[#990F3D] dark:focus:border-[#E05A80]"
              />
            </div>

            <div className="flex items-center gap-1 text-xs">
              <button
                type="button"
                onClick={() => applyPreset(5)}
                className="min-h-[42px] px-3 rounded-xl text-[#3A3430] dark:text-[#E6D6C8] hover:bg-[#EFDAC7] dark:hover:bg-[#312824] font-medium transition-colors whitespace-nowrap cursor-pointer"
              >
                +5p
              </button>
              <button
                type="button"
                onClick={() => applyPreset(10)}
                className="min-h-[42px] px-3 rounded-xl text-[#3A3430] dark:text-[#E6D6C8] hover:bg-[#EFDAC7] dark:hover:bg-[#312824] font-medium transition-colors whitespace-nowrap cursor-pointer"
              >
                +10p
              </button>
              {currentChapter && (
                <button
                  type="button"
                  onClick={applyChapter}
                  className="min-h-[42px] px-3 rounded-xl text-[#3A3430] dark:text-[#E6D6C8] hover:bg-[#EFDAC7] dark:hover:bg-[#312824] font-medium transition-colors whitespace-nowrap cursor-pointer"
                >
                  Chapter
                </button>
              )}
            </div>

            <button
              type="submit"
              disabled={isTranslating}
              className="w-full sm:w-auto sm:ml-auto min-h-[42px] px-4 py-2 rounded-xl bg-[#262A33] hover:bg-[#17191F] dark:bg-[#FFF1E5] dark:hover:bg-[#F2DFCE] text-[#FFF7F0] dark:text-[#1A1817] text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5 fill-current shrink-0" />
              <span>
                Play {parsedStart}–{parsedEnd}
              </span>
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
