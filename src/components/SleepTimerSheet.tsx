import React, { useEffect } from 'react';
import { Check, Moon, Timer, TimerOff, X } from 'lucide-react';

export type SleepTimerMinutes = 30 | 60 | 90;

const SLEEP_OPTIONS: { minutes: SleepTimerMinutes; label: string; sublabel: string }[] = [
  { minutes: 30, label: 'Stop after 30 minutes', sublabel: 'Short wind-down' },
  { minutes: 60, label: 'Stop after 60 minutes', sublabel: 'Standard bedtime session' },
  { minutes: 90, label: 'Stop after 90 minutes', sublabel: 'Extended night listening' },
];

export function formatRemainingTime(totalSeconds: number): string {
  const safe = Math.max(0, Math.ceil(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

interface SleepTimerSheetProps {
  open: boolean;
  activeDurationMin: SleepTimerMinutes | null;
  remainingSeconds: number | null;
  onSelectMinutes: (minutes: SleepTimerMinutes) => void;
  onCancelTimer: () => void;
  onClose: () => void;
}

export function SleepTimerSheet({
  open,
  activeDurationMin,
  remainingSeconds,
  onSelectMinutes,
  onCancelTimer,
  onClose,
}: SleepTimerSheetProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const isRunning = remainingSeconds !== null && remainingSeconds > 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#1A1513]/60 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sleep-timer-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-[#FFF7F0] dark:bg-[#241D1A] border-t sm:border border-[#E3CCB8] dark:border-[#3B302B] shadow-2xl overflow-hidden pb-safe">
        {/* Mobile grab handle */}
        <div className="sm:hidden pt-3 pb-1 flex justify-center" aria-hidden="true">
          <div className="w-10 h-1.5 rounded-full bg-[#D8C1AD] dark:bg-[#4A3D36]" />
        </div>

        {/* Header */}
        <div className="px-5 sm:px-6 pt-3 sm:pt-5 pb-4 border-b border-[#EAD7C6] dark:border-[#3B302B] flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#F2DFCE] dark:bg-[#312621] border border-[#DFC7B2] dark:border-[#4A3D36] flex items-center justify-center text-[#990F3D] dark:text-[#F07A9E] shrink-0">
              <Moon className="w-5 h-5" />
            </div>
            <div>
              <h2
                id="sleep-timer-title"
                className="font-serif text-lg sm:text-xl font-semibold text-[#1A1817] dark:text-[#FFF1E5]"
              >
                Sleep Timer
              </h2>
              <p className="text-xs text-[#4A433E] dark:text-[#D2C4B8] mt-0.5">
                {isRunning
                  ? `Narration will automatically pause in ${formatRemainingTime(remainingSeconds)}`
                  : 'Automatically pause your audiobook if you fall asleep.'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close sleep timer"
            className="min-h-[44px] min-w-[44px] -mr-2 -mt-1 rounded-xl text-[#4A433E] dark:text-[#D2C4B8] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] inline-flex items-center justify-center cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Three Requested Options: 30, 60, 90 minutes */}
        <div className="p-4 sm:p-6 space-y-2.5">
          {SLEEP_OPTIONS.map((opt) => {
            const isSelected = isRunning && activeDurationMin === opt.minutes;
            return (
              <button
                key={opt.minutes}
                type="button"
                onClick={() => {
                  onSelectMinutes(opt.minutes);
                  onClose();
                }}
                className={`w-full min-h-[56px] px-4 py-3 rounded-2xl border text-left flex items-center justify-between gap-3 transition-colors active:scale-[0.99] cursor-pointer ${
                  isSelected
                    ? 'bg-[#990F3D] dark:bg-[#C42B5B] border-[#990F3D] dark:border-[#C42B5B] text-[#FFF7F0]'
                    : 'bg-[#FFF1E5] dark:bg-[#1A1513] border-[#D8C1AD] dark:border-[#4A3D36] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] text-[#1A1817] dark:text-[#FFF1E5]'
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <Timer
                    className={`w-5 h-5 shrink-0 ${
                      isSelected ? 'text-[#FFF7F0]' : 'text-[#990F3D] dark:text-[#F07A9E]'
                    }`}
                  />
                  <div className="min-w-0">
                    <p className="text-sm sm:text-[15px] font-semibold leading-snug">
                      {opt.label}
                    </p>
                    <p
                      className={`text-xs ${
                        isSelected
                          ? 'text-[#FFF7F0]/90'
                          : 'text-[#4A433E] dark:text-[#D2C4B8]'
                      }`}
                    >
                      {opt.sublabel}
                    </p>
                  </div>
                </div>

                {isSelected ? (
                  <span className="inline-flex items-center gap-1.5 text-xs font-mono tabular-nums font-semibold shrink-0">
                    {formatRemainingTime(remainingSeconds!)}
                    <Check className="w-4 h-4" />
                  </span>
                ) : (
                  <span className="text-xs font-mono tabular-nums font-medium text-[#4A433E] dark:text-[#D2C4B8] shrink-0">
                    {opt.minutes} min
                  </span>
                )}
              </button>
            );
          })}

          {isRunning && (
            <button
              type="button"
              onClick={() => {
                onCancelTimer();
                onClose();
              }}
              className="w-full min-h-[48px] mt-1 px-4 py-2.5 rounded-2xl border border-[#E6B8B3] dark:border-red-900/60 bg-[#FCE8E6] dark:bg-red-950/35 hover:bg-[#F8D5D1] dark:hover:bg-red-950/55 text-[#8A1C1C] dark:text-red-300 text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <TimerOff className="w-4 h-4" />
              Turn off sleep timer
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
