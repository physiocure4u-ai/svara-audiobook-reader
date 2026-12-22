import { useState } from 'react';
import { BookOpen } from 'lucide-react';

interface BookCoverProps {
  coverDataUrl: string | null;
  title: string;
  author?: string;
  size?: 'sm' | 'md' | 'lg' | 'xl' | 'shelf';
}

export function BookCover({ coverDataUrl, title, author, size = 'md' }: BookCoverProps) {
  const [imgFailed, setImgFailed] = useState(false);

  const dims =
    size === 'sm'
      ? 'w-14 h-20 rounded-lg'
      : size === 'lg'
        ? 'w-28 h-40 sm:w-32 sm:h-44 rounded-xl'
        : size === 'xl'
          ? 'w-32 h-44 sm:w-44 sm:h-60 lg:w-48 lg:h-64 rounded-2xl'
          : size === 'shelf'
            ? 'w-full aspect-[3/4] rounded-xl'
            : 'w-20 h-28 rounded-xl';

  if (coverDataUrl && !imgFailed) {
    return (
      <div
        className={`${dims} relative shrink-0 overflow-hidden bg-[#F2DFCE] dark:bg-[#2A221E] ring-1 ring-[#33302E]/15 dark:ring-[#FFF1E5]/10 shadow-[0_10px_28px_-8px_rgba(51,48,46,0.28)] dark:shadow-[0_14px_34px_-8px_rgba(0,0,0,0.65)]`}
      >
        <img
          src={coverDataUrl}
          alt={`Cover of ${title}`}
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="w-full h-full object-cover object-top"
        />
        {/* Subtle physical book-spine lighting crease */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-0 w-3 bg-gradient-to-r from-black/22 via-white/10 to-transparent"
        />
      </div>
    );
  }

  return (
    <div
      className={`${dims} relative shrink-0 flex flex-col justify-between p-3.5 bg-gradient-to-br from-[#5B132A] via-[#3A121F] to-[#1F1413] text-[#FFF1E5] ring-1 ring-[#FFF1E5]/10 shadow-[0_10px_28px_-8px_rgba(51,48,46,0.35)] overflow-hidden`}
      aria-label={`Cover of ${title}`}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 left-0 w-3 bg-gradient-to-r from-black/35 via-white/10 to-transparent"
      />
      <div className="relative z-10 flex items-center justify-between">
        <BookOpen className="w-4 h-4 text-[#F2B8C9]/85" />
      </div>
      <div className="relative z-10 min-w-0 space-y-1">
        <p
          className={`font-serif leading-snug font-semibold text-[#FFF1E5] line-clamp-3 ${
            size === 'xl' || size === 'shelf' ? 'text-sm sm:text-base' : 'text-[11px]'
          }`}
        >
          {title}
        </p>
        {author && size !== 'sm' && (
          <p className="text-[11px] text-[#E6C7B3]/80 truncate">{author}</p>
        )}
      </div>
    </div>
  );
}
