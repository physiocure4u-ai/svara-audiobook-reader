export type LanguageCode = 'en' | 'hi';

export type NarrationStyleId =
  | 'natural_storyteller'
  | 'warm_conversational'
  | 'calm_literary'
  | 'expressive_dramatic'
  | 'clear_academic';

export type TtsQuality = 'fast' | 'studio';

export interface VoiceOption {
  id: string;
  label: string;
  tone: string;
  gender: 'Female' | 'Male';
}

export const GEMINI_VOICES: VoiceOption[] = [
  { id: 'Kore', label: 'Kore', tone: 'Warm, clear literary narrator', gender: 'Female' },
  { id: 'Zephyr', label: 'Zephyr', tone: 'Bright, conversational storyteller', gender: 'Female' },
  { id: 'Aoede', label: 'Aoede', tone: 'Expressive, lyrical & poised', gender: 'Female' },
  { id: 'Leda', label: 'Leda', tone: 'Gentle, calm evening reading', gender: 'Female' },
  { id: 'Puck', label: 'Puck', tone: 'Lively, engaging & articulate', gender: 'Male' },
  { id: 'Charon', label: 'Charon', tone: 'Deep, grounded documentary tone', gender: 'Male' },
  { id: 'Fenrir', label: 'Fenrir', tone: 'Rich, resonant dramatic voice', gender: 'Male' },
  { id: 'Orus', label: 'Orus', tone: 'Measured, crisp non-fiction voice', gender: 'Male' },
];

export const NARRATION_STYLES: { id: NarrationStyleId; label: string; prompt: string }[] = [
  {
    id: 'natural_storyteller',
    label: 'Natural Storyteller',
    prompt:
      'Natural, warm audiobook narrator with expressive intonation, realistic breathing pauses at punctuation, subtle emphasis on key ideas, and smooth human pacing.',
  },
  {
    id: 'warm_conversational',
    label: 'Warm & Conversational',
    prompt:
      'Friendly, intimate conversational reader speaking naturally to a single listener, relaxed rhythm, clear phrasing, and gentle warmth.',
  },
  {
    id: 'calm_literary',
    label: 'Calm Literary',
    prompt:
      'Unrushed, soothing evening audiobook narration with poise, soft cadence, thoughtful pauses between sentences, and understated emotion.',
  },
  {
    id: 'expressive_dramatic',
    label: 'Expressive & Dramatic',
    prompt:
      'Richly expressive, emotionally nuanced audiobook performance with vivid phrasing, natural dialogue inflection, and compelling rhythm.',
  },
  {
    id: 'clear_academic',
    label: 'Clear Non-Fiction',
    prompt:
      'Articulate, engaging non-fiction and documentary narrator with crisp pronunciation, steady clarity, and intelligent emphasis.',
  },
];

export const PLAYBACK_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3] as const;

export function formatSpeedLabel(speed: number): string {
  return `${Number(speed.toFixed(2))}x`;
}

export interface BookChapter {
  index: number;
  title: string;
  startPage: number;
  endPage: number;
}

export interface BookPage {
  pageNumber: number;
  text: string;
  paragraphs: string[];
  chapterIndex: number;
  chapterTitle: string;
  needsOcr?: boolean;
  ocrRecognized?: boolean;
  ocrFailed?: boolean;
}

export interface ReadingRange {
  startPage: number;
  endPage: number;
  label: string;
  language: LanguageCode;
}

export interface BookBookmark {
  pageNumber: number;
  paragraphIndex: number;
  sentenceIndex?: number;
  segmentIndex: number;
  language: LanguageCode;
  updatedAt: number;
  range?: ReadingRange | null;
}

export interface BookOcrSummary {
  scannedPages: number;
  recognizedPages: number;
  unreadablePages: number;
}

export interface BookRecord {
  id: string;
  title: string;
  author: string;
  fileName: string;
  fileSize: number;
  totalPages: number;
  sourceLanguage: LanguageCode;
  coverDataUrl: string | null;
  chapters: BookChapter[];
  pages: BookPage[];
  bookmark: BookBookmark;
  addedAt: number;
  lastOpenedAt: number;
  driveFileId?: string | null;
  isScannedPdf?: boolean;
  ocrSummary?: BookOcrSummary;
}

export interface BookSummaryItem {
  id: string;
  title: string;
  author: string;
  fileName: string;
  fileSize?: number;
  totalPages: number;
  sourceLanguage: LanguageCode;
  coverDataUrl: string | null;
  bookmark: BookBookmark;
  lastOpenedAt: number;
  driveFileId?: string | null;
}

export interface NarrationSegment {
  id: string;
  pageNumber: number;
  chapterIndex: number;
  chapterTitle: string;
  paragraphIndex: number;
  endParagraphIndex?: number;
  startSentenceIndex?: number;
  originalText: string;
  spokenText: string;
  language: LanguageCode;
}

export interface ResearchSource {
  title?: string;
  url: string;
}

export interface AssistantMessage {
  id: string;
  role: 'user' | 'assistant';
  source: 'text' | 'voice';
  text: string;
  language?: LanguageCode;
  meta?: string;
  timestamp: number;
  canSpeak?: boolean;
  isSpeaking?: boolean;
  sources?: ResearchSource[];
  usedWebSearch?: boolean;
}

export type ParsedBookCommand =
  | {
      intent: 'read_range';
      startPage: number;
      endPage: number;
      language: LanguageCode;
      translateFirst: boolean;
      chapterIndex?: number | null;
      reply: string;
    }
  | {
      intent: 'summarize_range';
      startPage: number;
      endPage: number;
      language: LanguageCode;
      readAloud: boolean;
      resumeAfter: boolean;
      reply: string;
    }
  | {
      intent: 'explain_passage';
      pageNumber: number;
      language: LanguageCode;
      simplicity: 'simple' | 'detailed';
      readAloud: boolean;
      resumeAfter: boolean;
      reply: string;
    }
  | {
      intent: 'answer_question';
      question: string;
      language: LanguageCode;
      readAloud: boolean;
      resumeAfter: boolean;
      reply: string;
    }
  | {
      intent: 'playback_control';
      control:
        | 'resume'
        | 'pause'
        | 'stop'
        | 'next_page'
        | 'prev_page'
        | 'goto_page'
        | 'switch_language';
      pageNumber?: number | null;
      language?: LanguageCode | null;
      reply: string;
    }
  | {
      intent: 'clarify';
      language: LanguageCode;
      reply: string;
    };

export interface ReaderSettings {
  voice: string;
  language: LanguageCode;
  speed: number;
  style: NarrationStyleId;
  quality: TtsQuality;
  theme: 'light' | 'dark';
}

export const DEFAULT_SETTINGS: ReaderSettings = {
  voice: 'Kore',
  language: 'en',
  speed: 1.0,
  style: 'natural_storyteller',
  quality: 'fast',
  theme: 'light',
};
