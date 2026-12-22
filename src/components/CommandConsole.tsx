import React, { useEffect, useState } from 'react';
import {
  ArrowUp,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Globe,
  Loader2,
  Mic,
  MicOff,
  Play,
  Search,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import type { AssistantMessage, LanguageCode } from '../types/audiobook';
import type { LiveConnectionState } from '../services/liveVoiceClient';

interface CommandConsoleProps {
  messages: AssistantMessage[];
  isProcessingCommand: boolean;
  assistantSpeaking: boolean;
  liveState: LiveConnectionState;
  liveError: string | null;
  liveInputPreview: string;
  liveOutputPreview: string;
  micLevel: number;
  currentPage: number;
  totalPages: number;
  onSubmitCommand: (commandText: string) => void;
  onToggleLiveMic: () => void;
  onSpeakMessage: (text: string, language: LanguageCode) => void;
  onStopAssistantSpeech: () => void;
  onResumeBook: () => void;
  onClearMessages: () => void;
}

const QUICK_PROMPTS = [
  { label: 'What is this book about?', command: 'What is this book about?' },
  {
    label: 'Sections & pages left',
    command: 'How many sections or chapters are in this book and how many pages are left?',
  },
  {
    label: 'Explain paragraph (Hindi)',
    command: 'Explain the current paragraph in simple Hindi.',
  },
  {
    label: 'Summary of last 5 pages',
    command: 'Summarise the previous 5 pages in Hindi and read the summary aloud.',
  },
];

function getSourceLabel(source: { title?: string; url: string }): string {
  if (source.title && source.title.trim()) {
    return source.title.trim().slice(0, 46);
  }
  try {
    return new URL(source.url).hostname.replace(/^www\./, '');
  } catch {
    return 'Web source';
  }
}

export function CommandConsole({
  messages,
  isProcessingCommand,
  assistantSpeaking,
  liveState,
  liveError,
  liveInputPreview,
  liveOutputPreview,
  micLevel,
  currentPage,
  onSubmitCommand,
  onToggleLiveMic,
  onSpeakMessage,
  onStopAssistantSpeech,
  onResumeBook,
  onClearMessages,
}: CommandConsoleProps) {
  const [input, setInput] = useState('');
  const [expanded, setExpanded] = useState(false);

  const isLiveActive =
    liveState === 'connecting' || liveState === 'listening' || liveState === 'speaking';

  // Auto-open when user invokes Voice Mic or Explain Paragraph from elsewhere
  useEffect(() => {
    if (isLiveActive || isProcessingCommand || liveError) {
      setExpanded(true);
    }
  }, [isLiveActive, isProcessingCommand, liveError]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || isProcessingCommand) return;
    setInput('');
    onSubmitCommand(trimmed);
  };

  // Collapsed single button state
  if (!expanded) {
    return (
      <section aria-label="Ask and Research">
        <button
          type="button"
          onClick={() => setExpanded(true)}
          aria-expanded={false}
          className="w-full min-h-[48px] px-4 py-3 rounded-2xl bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#E3CCB8] dark:border-[#3B302B] hover:bg-[#F2DFCE]/75 dark:hover:bg-[#312824] shadow-[0_1px_3px_rgba(51,48,46,0.05)] flex items-center justify-between gap-3 transition-colors cursor-pointer"
        >
          <span className="inline-flex items-center gap-2.5 text-sm font-semibold text-[#1A1817] dark:text-[#FFF1E5] min-w-0">
            <Search className="w-4 h-4 text-[#990F3D] dark:text-[#F07A9E] shrink-0" />
            <span className="truncate">Ask &amp; Research</span>
            {messages.length > 0 && (
              <span className="text-xs font-medium text-[#990F3D] dark:text-[#F07A9E] tabular-nums">
                ({messages.filter((m) => m.role === 'assistant').length})
              </span>
            )}
          </span>
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#4A433E] dark:text-[#D2C4B8] shrink-0">
            <span className="hidden sm:inline">Book + Web</span>
            <ChevronDown className="w-4 h-4" />
          </span>
        </button>
      </section>
    );
  }

  return (
    <section
      aria-label="Ask and Research"
      className="rounded-2xl bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#E3CCB8] dark:border-[#3B302B] shadow-[0_1px_3px_rgba(51,48,46,0.05)] overflow-hidden"
    >
      {/* Header with Collapse Toggle */}
      <button
        type="button"
        onClick={() => setExpanded(false)}
        aria-expanded={true}
        className="w-full px-4 pt-3 pb-2 flex items-center justify-between gap-2 text-left hover:bg-[#F2DFCE]/55 dark:hover:bg-[#312824]/55 transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2 text-sm font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
          <Search className="w-4 h-4 text-[#990F3D] dark:text-[#F07A9E]" />
          <span>Ask &amp; Research</span>
        </div>
        <span className="text-xs font-medium text-[#4A433E] dark:text-[#D2C4B8] inline-flex items-center gap-1.5">
          <Globe className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Book + Google Search</span>
          <ChevronUp className="w-4 h-4 ml-1" />
        </span>
      </button>

      {/* Type or Speak Input Row */}
      <form
        onSubmit={handleSubmit}
        className="px-3 sm:px-3.5 pb-3 pt-1 flex items-center gap-2 border-b border-[#EAD7C6] dark:border-[#3B302B]"
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask about the book, a term, or speak a command..."
          className="flex-1 min-w-0 min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FFF1E5] dark:bg-[#1A1513] border border-[#D8C1AD] dark:border-[#4A3D36] text-base sm:text-sm text-[#1A1817] dark:text-[#FFF1E5] placeholder:text-[#665E57] dark:placeholder:text-[#B8A89B] focus:outline-none focus:border-[#990F3D] dark:focus:border-[#E05A80]"
        />

        <button
          type="button"
          onClick={onToggleLiveMic}
          aria-label={isLiveActive ? 'Stop speaking question' : 'Speak a question'}
          title={isLiveActive ? 'Stop voice assistant' : 'Speak a question in English or Hindi'}
          className={`min-h-[44px] px-3 sm:px-3.5 rounded-xl inline-flex items-center justify-center gap-1.5 text-xs font-medium transition-colors shrink-0 whitespace-nowrap cursor-pointer ${
            isLiveActive
              ? 'bg-[#B91C1C] hover:bg-[#991B1B] text-white'
              : 'border border-[#D8C1AD] dark:border-[#4A3D36] bg-[#FFF1E5] dark:bg-[#1A1513] text-[#1A1817] dark:text-[#FFF1E5] hover:bg-[#F2DFCE] dark:hover:bg-[#312824]'
          }`}
        >
          {liveState === 'connecting' ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : isLiveActive ? (
            <MicOff className="w-4 h-4" />
          ) : (
            <Mic className="w-4 h-4 text-[#990F3D] dark:text-[#F07A9E]" />
          )}
          <span className="hidden sm:inline">{isLiveActive ? 'Stop' : 'Speak'}</span>
        </button>

        <button
          type="submit"
          disabled={!input.trim() || isProcessingCommand}
          aria-label="Ask Kahaanibaaz"
          className="min-h-[44px] px-3.5 rounded-xl bg-[#990F3D] hover:bg-[#7D0C31] dark:bg-[#C42B5B] dark:hover:bg-[#D63B6C] text-[#FFF7F0] text-xs font-medium inline-flex items-center justify-center gap-1 transition-colors shrink-0 whitespace-nowrap cursor-pointer disabled:opacity-40"
        >
          {isProcessingCommand ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <>
              <span className="hidden sm:inline">Ask</span>
              <ArrowUp className="w-4 h-4" />
            </>
          )}
        </button>
      </form>

      {/* Quick Prompts Row */}
      <div className="px-3 sm:px-3.5 py-2 flex items-center gap-1.5 overflow-x-auto no-scrollbar bg-[#F7E8DB]/70 dark:bg-[#1D1715]">
        {QUICK_PROMPTS.map((item) => (
          <button
            key={item.label}
            type="button"
            disabled={isProcessingCommand}
            onClick={() => onSubmitCommand(item.command)}
            className="min-h-[40px] px-3 py-1.5 rounded-xl text-xs font-medium text-[#3A3430] dark:text-[#DFD2C7] hover:bg-[#FFF7F0] dark:hover:bg-[#2C2420] hover:text-[#1A1817] dark:hover:text-[#FFF1E5] transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* Live Voice Banner */}
      {(isLiveActive || liveError) && (
        <div className="px-4 py-3 bg-[#262A33] text-[#FFF1E5] space-y-2 border-t border-white/[0.08]">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="flex items-end gap-0.5 h-4 shrink-0" aria-hidden="true">
                {[0.4, 0.85, 1, 0.65].map((mult, idx) => (
                  <span
                    key={idx}
                    className="w-1 rounded-full bg-[#F07A9E] transition-transform duration-75 origin-bottom"
                    style={{
                      height: '16px',
                      transform: `scaleY(${Math.max(0.2, Math.min(1, micLevel * mult + (liveState === 'speaking' ? 0.45 : 0.15)))})`,
                    }}
                  />
                ))}
              </div>
              <span className="text-xs font-medium truncate">
                {liveError
                  ? liveError
                  : liveState === 'connecting'
                    ? 'Connecting voice research assistant...'
                    : liveState === 'speaking'
                      ? 'Kahaanibaaz answering — interrupt anytime'
                      : 'Listening — ask any question about this book or anything on your mind'}
              </span>
            </div>

            {isLiveActive && (
              <button
                type="button"
                onClick={onToggleLiveMic}
                className="text-xs font-medium text-[#FFF1E5]/90 hover:text-white px-2.5 py-1 rounded-lg bg-white/15 whitespace-nowrap shrink-0 cursor-pointer"
              >
                End Voice
              </button>
            )}
          </div>

          {(liveInputPreview || liveOutputPreview) && (
            <div className="text-xs space-y-1 pt-1 border-t border-white/10">
              {liveInputPreview && (
                <p className="text-[#F2E3D5]">
                  <span className="text-[#D2C4B8] mr-1.5">You:</span>
                  {liveInputPreview}
                </p>
              )}
              {liveOutputPreview && (
                <p className="text-[#FFD6E3]">
                  <span className="text-[#F07A9E] mr-1.5">Kahaanibaaz:</span>
                  {liveOutputPreview}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {/* Assistant Replies & Researched Answers */}
      {messages.length > 0 && (
        <div className="p-4 space-y-3 border-t border-[#EAD7C6] dark:border-[#3B302B] bg-[#F7E8DB]/55 dark:bg-[#1D1715]">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[#4A433E] dark:text-[#D2C4B8]">
              Answers · Bookmark stays on Page {currentPage}
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              {assistantSpeaking && (
                <button
                  type="button"
                  onClick={onStopAssistantSpeech}
                  className="min-h-[38px] text-xs font-medium text-[#B91C1C] dark:text-red-300 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg hover:bg-red-100/60 dark:hover:bg-red-950/30 cursor-pointer"
                >
                  <Square className="w-3 h-3 fill-current" />
                  Stop reply
                </button>
              )}
              <button
                type="button"
                onClick={onResumeBook}
                className="min-h-[38px] text-xs font-medium text-[#990F3D] dark:text-[#F07A9E] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg hover:bg-[#990F3D]/10 dark:hover:bg-[#E05A80]/15 whitespace-nowrap cursor-pointer"
              >
                <Play className="w-3 h-3 fill-current" />
                Resume Page {currentPage}
              </button>
              <button
                type="button"
                onClick={onClearMessages}
                aria-label="Clear assistant messages"
                className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg text-[#4A433E] dark:text-[#D2C4B8] hover:text-[#1A1817] dark:hover:text-[#FFF1E5] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
            {messages.slice(-6).map((msg) => (
              <div
                key={msg.id}
                className={`rounded-xl px-3.5 py-2.5 text-sm leading-relaxed ${
                  msg.role === 'user'
                    ? 'bg-[#EFDAC7] dark:bg-[#332A25] text-[#1A1817] dark:text-[#FFF1E5] ml-8'
                    : 'bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#E3CCB8] dark:border-[#3B302B] text-[#262321] dark:text-[#F2E3D5] mr-2'
                }`}
              >
                {msg.meta && (
                  <p className="text-[11px] font-mono text-[#4A433E] dark:text-[#D2C4B8] mb-1 flex items-center gap-1.5">
                    {msg.usedWebSearch && (
                      <Globe className="w-3 h-3 text-[#990F3D] dark:text-[#F07A9E] shrink-0" />
                    )}
                    <span>{msg.meta}</span>
                  </p>
                )}
                <p className="whitespace-pre-line">{msg.text}</p>

                {/* Grounded Google Search Source Links */}
                {msg.role === 'assistant' && msg.sources && msg.sources.length > 0 && (
                  <div className="mt-2.5 pt-2 border-t border-[#EAD7C6] dark:border-[#3B302B] flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-medium text-[#4A433E] dark:text-[#D2C4B8] mr-0.5">
                      Sources:
                    </span>
                    {msg.sources.map((src, sIdx) => (
                      <a
                        key={`${src.url}_${sIdx}`}
                        href={src.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#F2DFCE] dark:bg-[#312824] hover:bg-[#990F3D]/12 dark:hover:bg-[#E05A80]/20 text-[11px] font-medium text-[#262321] dark:text-[#F2E3D5] hover:text-[#990F3D] dark:hover:text-[#F07A9E] transition-colors max-w-[220px] truncate"
                      >
                        <span className="truncate">{getSourceLabel(src)}</span>
                        <ExternalLink className="w-2.5 h-2.5 shrink-0 opacity-80" />
                      </a>
                    ))}
                  </div>
                )}

                {msg.role === 'assistant' && msg.canSpeak && (
                  <div className="mt-2 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onSpeakMessage(msg.text, msg.language || 'en')}
                      className="text-xs font-medium text-[#990F3D] dark:text-[#F07A9E] hover:underline inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Volume2 className="w-3.5 h-3.5" />
                      Read reply aloud
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
