import React, { useRef, useState } from 'react';
import { BookOpen, Cloud, FileUp, HardDrive, Loader2, Play, Trash2 } from 'lucide-react';
import type { BookSummaryItem } from '../types/audiobook';
import { BookCover } from './BookCover';
import type { PdfParseProgress } from '../services/pdfParser';
import type { SyncedBookProgress } from '../services/googleDrive';

interface LibraryViewProps {
  books: BookSummaryItem[];
  activeBookId: string | null;
  parseProgress: PdfParseProgress | null;
  isDriveConnected: boolean;
  remoteResumeOffer?: SyncedBookProgress | null;
  isResumingRemote?: boolean;
  onResumeRemoteBook?: (remote: SyncedBookProgress) => void;
  onOpenGoogleDrive: () => void;
  onSelectPdfFile: (file: File) => void;
  onLoadSampleBook: () => void;
  onOpenBook: (bookId: string) => void;
  onDeleteBook: (bookId: string) => void;
}

export function LibraryView({
  books,
  activeBookId,
  parseProgress,
  isDriveConnected,
  remoteResumeOffer,
  isResumingRemote,
  onResumeRemoteBook,
  onOpenGoogleDrive,
  onSelectPdfFile,
  onLoadSampleBook,
  onOpenBook,
  onDeleteBook,
}: LibraryViewProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<BookSummaryItem | null>(null);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onSelectPdfFile(file);
      e.target.value = '';
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file && (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf'))) {
      onSelectPdfFile(file);
    }
  };

  const featuredBook =
    books.find((b) => b.id === activeBookId) || (books.length > 0 ? books[0] : null);
  const shelfBooks = featuredBook ? books.filter((b) => b.id !== featuredBook.id) : books;

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDragging(false);
      }}
      onDrop={handleDrop}
      className={`max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-9 space-y-8 transition-colors ${
        isDragging ? 'ring-2 ring-[#990F3D]/40 rounded-3xl bg-[#F2DFCE]/60 dark:bg-[#2E241F]' : ''
      }`}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="application/pdf,.pdf"
        onChange={handleFileChange}
        className="hidden"
      />

      {/* Minimal Single-Line Header + Clean Action Row */}
      <section className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-6 border-b border-[#DFC7B2] dark:border-[#3B302B]">
        <div className="min-w-0">
          <h1 className="font-serif text-2xl sm:text-3xl font-semibold tracking-tight text-[#1A1817] dark:text-[#FFF1E5]">
            Your Audiobooks
          </h1>
          <p className="text-sm text-[#4A433E] dark:text-[#D2C4B8] mt-0.5">
            Open any PDF to listen in English or Hindi.
          </p>
        </div>

        <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onOpenGoogleDrive}
            className="col-span-2 sm:col-span-1 min-h-[46px] sm:min-h-[44px] px-4 py-2 rounded-xl bg-[#990F3D] hover:bg-[#7D0C31] dark:bg-[#C42B5B] dark:hover:bg-[#D63B6C] text-[#FFF7F0] text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-xs"
          >
            <HardDrive className="w-4 h-4 shrink-0" />
            <span>{isDriveConnected ? 'Google Drive' : 'Open from Google Drive'}</span>
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="min-h-[44px] px-3.5 sm:px-4 py-2 rounded-xl border border-[#D4BCA7] dark:border-[#4A3D36] bg-[#FFF7F0] dark:bg-[#241D1A] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] text-[#1A1817] dark:text-[#FFF1E5] text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <FileUp className="w-4 h-4 shrink-0" />
            <span>Local PDF</span>
          </button>
          <button
            type="button"
            onClick={onLoadSampleBook}
            className="min-h-[44px] px-3.5 py-2 rounded-xl border border-[#DFC7B2] dark:border-[#3B302B] hover:bg-[#FFF7F0] dark:hover:bg-[#241D1A] text-[#3A3430] dark:text-[#E6D6C8] text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <BookOpen className="w-4 h-4 shrink-0" />
            <span>Sample Book</span>
          </button>
        </div>
      </section>

      {/* Resume From Another Device (Google Drive Sync) */}
      {remoteResumeOffer && onResumeRemoteBook && (
        <section className="rounded-2xl bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#990F3D]/35 dark:border-[#E05A80]/45 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 shadow-[0_2px_8px_rgba(51,48,46,0.05)]">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[#990F3D]/10 dark:bg-[#E05A80]/15 flex items-center justify-center text-[#990F3D] dark:text-[#F07A9E] shrink-0">
              <Cloud className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-[#1A1817] dark:text-[#FFF1E5] truncate">
                Continue &ldquo;{remoteResumeOffer.title}&rdquo; from Google Drive
              </p>
              <p className="text-xs text-[#4A433E] dark:text-[#D2C4B8] mt-0.5">
                Synced at Page {remoteResumeOffer.pageNumber} ·{' '}
                {remoteResumeOffer.language === 'hi' ? 'Hindi' : 'English'} ·{' '}
                {remoteResumeOffer.speed}x
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isResumingRemote}
            onClick={() => onResumeRemoteBook(remoteResumeOffer)}
            className="min-h-[44px] px-4 py-2 rounded-xl bg-[#990F3D] hover:bg-[#7D0C31] dark:bg-[#C42B5B] dark:hover:bg-[#D63B6C] text-[#FFF7F0] text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
          >
            {isResumingRemote ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Play className="w-3.5 h-3.5 fill-current" />
            )}
            <span>{isResumingRemote ? 'Opening...' : 'Open & Resume'}</span>
          </button>
        </section>
      )}

      {/* Active PDF Extraction Progress */}
      {parseProgress && (
        <section className="rounded-2xl bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#E3CCB8] dark:border-[#3B302B] p-5 space-y-3 shadow-[0_1px_3px_rgba(51,48,46,0.05)]">
          <div className="flex items-center justify-between text-sm gap-3">
            <span className="font-medium text-[#1A1817] dark:text-[#FFF1E5]">
              {parseProgress.detail
                ? parseProgress.detail
                : parseProgress.stage === 'ocr'
                  ? `Recognising scanned page ${parseProgress.currentPage} of ${parseProgress.totalPages}...`
                  : parseProgress.stage === 'pages'
                    ? `Preparing page ${parseProgress.currentPage} of ${parseProgress.totalPages}...`
                    : parseProgress.stage === 'cover'
                      ? 'Rendering book cover...'
                      : parseProgress.stage === 'outline'
                        ? 'Detecting chapters...'
                        : 'Opening your audiobook...'}
            </span>
            <span className="font-mono text-xs tabular-nums text-[#4A433E] dark:text-[#D2C4B8] shrink-0">
              {parseProgress.percent}%
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-[#F2DFCE] dark:bg-[#3B302B] overflow-hidden">
            <div
              className="h-full bg-[#990F3D] dark:bg-[#E05A80] transition-[width] duration-150"
              style={{ width: `${parseProgress.percent}%` }}
            />
          </div>
        </section>
      )}

      {/* Empty Library State */}
      {books.length === 0 && !parseProgress ? (
        <section className="py-16 sm:py-24 text-center space-y-5">
          <div className="w-16 h-16 mx-auto rounded-2xl bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#E3CCB8] dark:border-[#3B302B] flex items-center justify-center shadow-xs">
            <BookOpen className="w-7 h-7 text-[#990F3D] dark:text-[#F07A9E]" />
          </div>
          <div className="space-y-1.5 max-w-md mx-auto">
            <h2 className="font-serif text-xl font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
              Your shelf is ready
            </h2>
            <p className="text-sm text-[#4A433E] dark:text-[#D2C4B8]">
              Choose a PDF from Google Drive, open a local file from your device, or try the sample
              book above.
            </p>
          </div>
        </section>
      ) : null}

      {/* Continue Listening Hero Spotlight */}
      {featuredBook && (
        <section className="space-y-4">
          <div className="flex items-baseline justify-between">
            <h2 className="font-serif text-lg sm:text-xl font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
              Continue Listening
            </h2>
            <span className="text-xs font-mono tabular-nums text-[#4A433E] dark:text-[#D2C4B8]">
              {books.length} {books.length === 1 ? 'title' : 'titles'} in library
            </span>
          </div>

          {(() => {
            const pct = Math.min(
              100,
              Math.max(
                1,
                Math.round(
                  (featuredBook.bookmark.pageNumber / Math.max(1, featuredBook.totalPages)) * 100
                )
              )
            );
            return (
              <div className="rounded-2xl bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#E3CCB8] dark:border-[#3B302B] p-5 sm:p-7 shadow-[0_2px_10px_rgba(51,48,46,0.05)] flex flex-col sm:flex-row items-start sm:items-center gap-6 sm:gap-8">
                <button
                  type="button"
                  onClick={() => onOpenBook(featuredBook.id)}
                  className="shrink-0 group cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#990F3D] rounded-xl transition-transform duration-200 hover:-translate-y-0.5"
                  aria-label={`Open ${featuredBook.title}`}
                >
                  <BookCover
                    coverDataUrl={featuredBook.coverDataUrl}
                    title={featuredBook.title}
                    author={featuredBook.author}
                    size="lg"
                  />
                </button>

                <div className="flex-1 min-w-0 w-full space-y-4">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#4A433E] dark:text-[#D2C4B8] tabular-nums">
                      <span>
                        Page {featuredBook.bookmark.pageNumber} of {featuredBook.totalPages}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{pct}% complete</span>
                      <span aria-hidden="true">·</span>
                      <span>{featuredBook.bookmark.language === 'hi' ? 'Hindi' : 'English'}</span>
                    </div>
                    <h3 className="font-serif text-xl sm:text-2xl font-semibold text-[#1A1817] dark:text-[#FFF1E5] leading-snug line-clamp-2">
                      {featuredBook.title}
                    </h3>
                    {featuredBook.author && featuredBook.author !== 'Unknown Author' && (
                      <p className="text-sm text-[#4A433E] dark:text-[#D2C4B8] truncate">
                        {featuredBook.author}
                      </p>
                    )}
                  </div>

                  {/* Thin Book Progress Track */}
                  <div className="max-w-md space-y-1.5">
                    <div className="h-1.5 rounded-full bg-[#EFE0D2] dark:bg-[#3B302B] overflow-hidden">
                      <div
                        className="h-full bg-[#990F3D] dark:bg-[#E05A80] rounded-full"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>

                  <div className="flex items-center gap-2.5 pt-1">
                    <button
                      type="button"
                      onClick={() => onOpenBook(featuredBook.id)}
                      className="flex-1 sm:flex-none min-h-[46px] sm:min-h-[44px] px-5 py-2.5 rounded-xl bg-[#262A33] hover:bg-[#17191F] dark:bg-[#FFF1E5] dark:hover:bg-[#F2DFCE] text-[#FFF7F0] dark:text-[#1A1817] text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Play className="w-4 h-4 fill-current shrink-0" />
                      <span>Resume Listening</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingDelete(featuredBook)}
                      aria-label={`Remove ${featuredBook.title} from library`}
                      className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl text-[#4A433E] dark:text-[#D2C4B8] hover:text-[#B91C1C] dark:hover:text-red-400 hover:bg-[#F2DFCE] dark:hover:bg-[#312824] transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })()}
        </section>
      )}

      {/* Portrait Bookshelf Grid for Remaining Saved Books */}
      {shelfBooks.length > 0 && (
        <section className="space-y-4">
          <h2 className="font-serif text-lg sm:text-xl font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
            All Books
          </h2>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-5 sm:gap-6">
            {shelfBooks.map((book) => {
              const pct = Math.min(
                100,
                Math.max(
                  1,
                  Math.round((book.bookmark.pageNumber / Math.max(1, book.totalPages)) * 100)
                )
              );

              return (
                <div key={book.id} className="group flex flex-col gap-2.5">
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => onOpenBook(book.id)}
                      className="block w-full text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#990F3D] rounded-xl transition-transform duration-200 group-hover:-translate-y-1"
                    >
                      <BookCover
                        coverDataUrl={book.coverDataUrl}
                        title={book.title}
                        author={book.author}
                        size="shelf"
                      />
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingDelete(book)}
                      aria-label={`Remove ${book.title}`}
                      className="absolute top-2 right-2 w-10 h-10 rounded-full bg-[#1A1817]/75 hover:bg-[#B91C1C] text-[#FFF1E5] backdrop-blur-xs opacity-90 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 transition-opacity inline-flex items-center justify-center cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>

                  {/* Progress Hairline */}
                  <div className="h-1 rounded-full bg-[#E6D1BE] dark:bg-[#3B302B] overflow-hidden">
                    <div
                      className="h-full bg-[#990F3D] dark:bg-[#E05A80]"
                      style={{ width: `${pct}%` }}
                    />
                  </div>

                  <button
                    type="button"
                    onClick={() => onOpenBook(book.id)}
                    className="text-left space-y-0.5 min-w-0 cursor-pointer"
                  >
                    <h3 className="font-serif text-sm sm:text-[15px] font-semibold text-[#1A1817] dark:text-[#FFF1E5] line-clamp-2 leading-snug group-hover:text-[#990F3D] dark:group-hover:text-[#F07A9E] transition-colors">
                      {book.title}
                    </h3>
                    <p className="text-xs text-[#4A433E] dark:text-[#D2C4B8] tabular-nums">
                      Page {book.bookmark.pageNumber}/{book.totalPages} ·{' '}
                      {book.bookmark.language === 'hi' ? 'Hindi' : 'English'}
                    </p>
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Delete Confirmation Modal */}
      {pendingDelete && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#1A1513]/60 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-sm rounded-2xl bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#E3CCB8] dark:border-[#3B302B] p-6 space-y-4 shadow-2xl">
            <h3 className="font-serif text-lg font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
              Remove from library?
            </h3>
            <p className="text-sm text-[#3A3430] dark:text-[#DFD2C7]">
              “{pendingDelete.title}” and its saved bookmark will be removed from this browser.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPendingDelete(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D4BCA7] dark:border-[#4A3D36] text-sm font-medium text-[#1A1817] dark:text-[#FFF1E5] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  onDeleteBook(pendingDelete.id);
                  setPendingDelete(null);
                }}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[#B91C1C] hover:bg-[#991B1B] text-white text-sm font-medium cursor-pointer"
              >
                Remove
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
