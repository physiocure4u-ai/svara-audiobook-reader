import { Languages, Play } from 'lucide-react';
import type { BookRecord, LanguageCode } from '../types/audiobook';

interface ChaptersViewProps {
  book: BookRecord | null;
  currentPage: number;
  onReadChapter: (chapterIndex: number, language: LanguageCode) => void;
}

export function ChaptersView({ book, currentPage, onReadChapter }: ChaptersViewProps) {
  if (!book) {
    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-20 text-center space-y-2">
        <p className="font-serif text-xl text-[#1A1817] dark:text-[#FFF1E5]">No book open</p>
        <p className="text-sm text-[#4A433E] dark:text-[#D2C4B8]">
          Open a PDF from your Library to browse chapters.
        </p>
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-9 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 border-b border-[#E3CCB8] dark:border-[#3B302B] pb-5">
        <div className="space-y-1">
          <h1 className="font-serif text-2xl sm:text-3xl font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
            Chapters
          </h1>
          <p className="text-xs text-[#4A433E] dark:text-[#D2C4B8] tabular-nums">
            {book.title} · {book.chapters.length}{' '}
            {book.chapters.length === 1 ? 'section' : 'chapters'} · {book.totalPages} pages
          </p>
        </div>
        <span className="text-xs font-mono tabular-nums text-[#990F3D] dark:text-[#F07A9E]">
          Bookmark: Page {currentPage}
        </span>
      </div>

      <div className="divide-y divide-[#E6D1BE] dark:divide-[#3B302B] rounded-2xl border border-[#E3CCB8] dark:border-[#3B302B] bg-[#FFF7F0] dark:bg-[#241D1A] shadow-[0_1px_3px_rgba(51,48,46,0.05)] overflow-hidden">
        {book.chapters.map((chapter) => {
          const isCurrent =
            currentPage >= chapter.startPage && currentPage <= chapter.endPage;
          const pageCount = chapter.endPage - chapter.startPage + 1;

          return (
            <div
              key={chapter.index}
              className={`p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-colors ${
                isCurrent ? 'bg-[#990F3D]/[0.06] dark:bg-[#E05A80]/[0.1]' : ''
              }`}
            >
              <div className="min-w-0 space-y-1">
                <div className="flex items-baseline gap-3">
                  <span className="font-mono text-xs tabular-nums text-[#4A433E] dark:text-[#D2C4B8] shrink-0">
                    {String(chapter.index + 1).padStart(2, '0')}
                  </span>
                  <h2 className="text-[15px] font-semibold text-[#1A1817] dark:text-[#FFF1E5] truncate">
                    {chapter.title}
                  </h2>
                </div>
                <p className="text-xs text-[#4A433E] dark:text-[#D2C4B8] pl-7 tabular-nums">
                  Pages {chapter.startPage}–{chapter.endPage} · {pageCount}{' '}
                  {pageCount === 1 ? 'page' : 'pages'}
                  {isCurrent ? ' · Currently reading' : ''}
                </p>
              </div>

              <div className="grid grid-cols-2 sm:flex items-center gap-2 sm:pl-0 shrink-0">
                <button
                  type="button"
                  onClick={() => onReadChapter(chapter.index, 'en')}
                  className="min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D4BCA7] dark:border-[#4D3F38] bg-[#FFF1E5]/70 dark:bg-[#1A1513] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] text-[#1A1817] dark:text-[#FFF1E5] text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  English
                </button>
                <button
                  type="button"
                  onClick={() => onReadChapter(chapter.index, 'hi')}
                  className="min-h-[44px] px-3.5 py-2 rounded-xl bg-[#990F3D] hover:bg-[#7D0C31] dark:bg-[#C42B5B] dark:hover:bg-[#D63B6C] text-[#FFF7F0] text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Languages className="w-3.5 h-3.5" />
                  Hindi
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
