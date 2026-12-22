import type {
  BookRecord,
  LanguageCode,
  NarrationSegment,
  ReaderSettings,
} from '../types/audiobook';
import { synthesizeSpeechBlob } from './aiClient';
import {
  getCachedAudioBlob,
  makeAudioCacheKey,
  saveCachedAudioBlob,
} from './libraryStore';
import { splitParagraphIntoSentences } from '../utils/readAlong';

export type PlaybackStatus = 'idle' | 'buffering' | 'playing' | 'paused' | 'error';

export interface EngineSnapshot {
  status: PlaybackStatus;
  segmentIndex: number;
  totalSegments: number;
  currentSegment: NarrationSegment | null;
  bufferedAhead: number;
  bufferedSecondsAhead: number;
  isBufferingAhead: boolean;
  currentTime: number;
  duration: number;
  errorMessage: string | null;
  assistantSpeaking: boolean;
}

interface CachedAudioItem {
  url: string;
  blob: Blob;
  durationSeconds: number;
}

function estimateDurationSeconds(text: string, language: LanguageCode): number {
  const charsPerSec = language === 'hi' ? 13 : 14.5;
  return Math.max(4, Math.round(text.length / charsPerSec));
}

async function measureWavDurationSeconds(blob: Blob, fallbackSeconds: number): Promise<number> {
  try {
    if (blob.size < 44) return fallbackSeconds;
    const headerBuf = await blob.slice(0, 44).arrayBuffer();
    const view = new DataView(headerBuf);
    const riff =
      String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
    if (riff !== 'RIFF') return fallbackSeconds;
    const byteRate = view.getUint32(28, true);
    if (!byteRate || byteRate <= 0) return fallbackSeconds;
    const dataBytes = Math.max(0, blob.size - 44);
    const secs = dataBytes / byteRate;
    return Number.isFinite(secs) && secs > 0.5 ? secs : fallbackSeconds;
  } catch {
    return fallbackSeconds;
  }
}

function splitParagraphIntoChunks(text: string, maxChunkChars = 650): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxChunkChars) return [cleaned];

  const sentences = splitParagraphIntoSentences(cleaned).map((s) => s.text.trim()).filter(Boolean);
  const chunks: string[] = [];
  let buffer = '';

  for (const sentence of sentences) {
    if ((buffer + ' ' + sentence).trim().length <= maxChunkChars) {
      buffer = buffer ? `${buffer} ${sentence}` : sentence;
    } else {
      if (buffer) chunks.push(buffer);
      if (sentence.length <= maxChunkChars) {
        buffer = sentence;
      } else {
        const words = sentence.split(/\s+/);
        let sub = '';
        for (const w of words) {
          if ((sub + ' ' + w).trim().length > maxChunkChars && sub) {
            chunks.push(sub);
            sub = w;
          } else {
            sub = sub ? `${sub} ${w}` : w;
          }
        }
        buffer = sub;
      }
    }
  }
  if (buffer) chunks.push(buffer);
  return chunks;
}

function isUnreadablePlaceholderParagraph(text: string): boolean {
  return /^\[Page \d+ (contains no selectable text|could not be extracted|could not be read).*\]$/.test(
    text.trim()
  );
}

/**
 * Generates a fallback book-cover PNG data URL when a PDF has no rendered cover thumbnail
 * so mobile lock-screen Media Session controls always show crisp cover art.
 */
function buildFallbackArtworkDataUrl(title: string, author: string): string | null {
  try {
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 512;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.fillStyle = '#FFF1E5';
    ctx.fillRect(0, 0, 512, 512);
    ctx.fillStyle = '#990F3D';
    ctx.fillRect(0, 0, 512, 18);
    ctx.fillRect(0, 494, 512, 18);

    ctx.fillStyle = '#1A1817';
    ctx.font = '600 38px Georgia, serif';
    const words = (title || 'Kahaanibaaz').split(/\s+/);
    const lines: string[] = [];
    let cur = '';
    for (const w of words) {
      const next = cur ? `${cur} ${w}` : w;
      if (ctx.measureText(next).width > 420 && cur) {
        lines.push(cur);
        cur = w;
      } else {
        cur = next;
      }
      if (lines.length >= 4) break;
    }
    if (cur && lines.length < 5) lines.push(cur);

    let y = 175;
    for (const line of lines) {
      ctx.fillText(line, 46, y);
      y += 50;
    }

    ctx.fillStyle = '#4A433E';
    ctx.font = '500 22px sans-serif';
    ctx.fillText((author || 'Kahaanibaaz Audiobook').slice(0, 34), 46, 430);

    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

export interface BuildSegmentsOptions {
  startParagraphIndex?: number;
  startSentenceIndex?: number;
  segmentIdOffset?: number;
}

/**
 * Builds continuous narration segments sized for fast startup and seamless background pre-buffering.
 * Supports starting cleanly from any specific paragraph and sentence index on `startPage`
 * while keeping subsequent paragraphs intact so previously saved audio cache is reused.
 */
export function buildNarrationSegments(
  book: BookRecord,
  startPage: number,
  endPage: number,
  language: LanguageCode,
  translatedParagraphs?: Map<number, string[]>,
  options?: BuildSegmentsOptions
): NarrationSegment[] {
  const s = Math.max(1, Math.min(book.totalPages, startPage));
  const e = Math.max(s, Math.min(book.totalPages, endPage));
  const segments: NarrationSegment[] = [];

  const FAST_START_CHARS = 420;
  const STEADY_SEGMENT_CHARS = 650;

  let pendingSpoken = '';
  let pendingOriginal = '';
  let pendingPageNum = s;
  let pendingChapterIndex = 0;
  let pendingChapterTitle = '';
  let pendingStartIdx = -1;
  let pendingEndIdx = -1;
  let pendingStartSentenceIdx: number | undefined = undefined;
  let segCounter = options?.segmentIdOffset ?? 0;

  const getCurrentLimit = () => (segments.length === 0 ? FAST_START_CHARS : STEADY_SEGMENT_CHARS);

  const flushPending = () => {
    if (!pendingSpoken.trim() || pendingStartIdx < 0) return;
    segments.push({
      id: `${book.id}_p${pendingPageNum}_g${segCounter++}_${language}`,
      pageNumber: pendingPageNum,
      chapterIndex: pendingChapterIndex,
      chapterTitle: pendingChapterTitle,
      paragraphIndex: pendingStartIdx,
      endParagraphIndex: pendingEndIdx,
      startSentenceIndex: pendingStartSentenceIdx,
      originalText: pendingOriginal.trim(),
      spokenText: pendingSpoken.trim(),
      language,
    });
    pendingSpoken = '';
    pendingOriginal = '';
    pendingStartIdx = -1;
    pendingEndIdx = -1;
    pendingStartSentenceIdx = undefined;
  };

  const customStartPara = Math.max(0, options?.startParagraphIndex ?? 0);
  const customStartSent = Math.max(0, options?.startSentenceIndex ?? 0);

  for (let pageNum = s; pageNum <= e; pageNum++) {
    const page = book.pages[pageNum - 1];
    if (!page) continue;

    const translatedParas = translatedParagraphs?.get(pageNum);
    const paraCount = Math.max(page.paragraphs.length, translatedParas?.length || 0);

    // Flush at page boundary so each page's saved audio stays cleanly cacheable per page
    if (pendingSpoken) {
      flushPending();
    }

    const firstPara = pageNum === s ? Math.min(customStartPara, Math.max(0, paraCount - 1)) : 0;

    for (let pIdx = firstPara; pIdx < paraCount; pIdx++) {
      let originalPara = (page.paragraphs[pIdx] || '').trim();
      let spokenPara = (
        translatedParas && translatedParas[pIdx] ? translatedParas[pIdx] : originalPara
      ).trim();

      if (!spokenPara || isUnreadablePlaceholderParagraph(spokenPara)) {
        continue;
      }

      // If starting mid-paragraph from a specific tapped sentence, slice cleanly at that sentence boundary
      let sentenceOffsetForThisPara: number | undefined = undefined;
      if (pageNum === s && pIdx === firstPara && customStartSent > 0) {
        const sentences = splitParagraphIntoSentences(spokenPara);
        if (customStartSent < sentences.length) {
          const sliceFrom = sentences[customStartSent].startChar;
          spokenPara = spokenPara.slice(sliceFrom).trim();
          sentenceOffsetForThisPara = customStartSent;
          const origSentences = splitParagraphIntoSentences(originalPara);
          if (customStartSent < origSentences.length) {
            originalPara = originalPara.slice(origSentences[customStartSent].startChar).trim();
          }
        }
      }

      if (!spokenPara) continue;

      // Flush the custom mid-paragraph starter as its own segment so the NEXT paragraph
      // starts fresh and hits previously saved IndexedDB audio!
      const isCustomSentenceStart = sentenceOffsetForThisPara !== undefined && sentenceOffsetForThisPara > 0;
      const limit = getCurrentLimit();

      if (spokenPara.length > limit || isCustomSentenceStart) {
        flushPending();
        const chunks = splitParagraphIntoChunks(spokenPara, limit);
        chunks.forEach((chunk, chunkIdx) => {
          segments.push({
            id: `${book.id}_p${pageNum}_g${segCounter++}_${language}`,
            pageNumber: pageNum,
            chapterIndex: page.chapterIndex,
            chapterTitle: page.chapterTitle,
            paragraphIndex: pIdx,
            endParagraphIndex: pIdx,
            startSentenceIndex: chunkIdx === 0 ? sentenceOffsetForThisPara : undefined,
            originalText: originalPara,
            spokenText: chunk,
            language,
          });
        });
        continue;
      }

      if (pendingSpoken && pendingSpoken.length + 2 + spokenPara.length > limit) {
        flushPending();
      }

      if (pendingStartIdx < 0) {
        pendingPageNum = pageNum;
        pendingChapterIndex = page.chapterIndex;
        pendingChapterTitle = page.chapterTitle;
        pendingStartIdx = pIdx;
        pendingEndIdx = pIdx;
        pendingStartSentenceIdx = sentenceOffsetForThisPara;
      } else if (pageNum === pendingPageNum) {
        pendingEndIdx = pIdx;
      }

      pendingSpoken = pendingSpoken ? `${pendingSpoken}\n\n${spokenPara}` : spokenPara;
      pendingOriginal = pendingOriginal ? `${pendingOriginal}\n\n${originalPara}` : originalPara;
    }
  }

  flushPending();
  return segments;
}

// Pre-buffer up to 10 minutes ahead using 2 parallel background workers so next parts
// are already waiting in RAM as Blob URLs when the screen is locked!
const TARGET_BUFFER_SECONDS = 600;
const MAX_PREFETCH_SEGMENTS = 18;
const MAX_CONCURRENT_CONNECTIONS = 2;
const WORKER_SPACING_MS = 300;

// Tiny 44-byte valid silent WAV used solely to unlock the persistent <audio> element on first tap
const SILENT_UNLOCK_WAV =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

/**
 * Lock-screen-safe, gapless audiobook playback engine built strictly on a single persistent
 * HTMLAudioElement (`bookAudio`) + full Media Session API:
 * - Plays every narration segment through a standard HTML5 <audio> element so iOS Safari and
 *   Android Chrome keep playing with the screen locked or when switching apps.
 * - Synchronous Blob URL handoff inside the `'ended'` event handler when the next segment is
 *   already pre-buffered in RAM, so the next part starts automatically while locked.
 * - Instant playback speed changes (0.5x to 3x) via `playbackRate` without regenerating audio.
 * - Persistent IndexedDB audio caching so replaying any page reuses saved audio immediately.
 * - Supports seamless `appendSegments()` for continuous book playback without gaps.
 */
export class AudiobookPlaybackEngine {
  private bookAudio: HTMLAudioElement;
  private assistantAudio: HTMLAudioElement;
  private segments: NarrationSegment[] = [];
  private currentIndex = 0;
  private status: PlaybackStatus = 'idle';
  private errorMessage: string | null = null;
  private settings: ReaderSettings;
  private bookMeta: { title: string; author: string; coverDataUrl: string | null } | null = null;
  private fallbackArtworkUrl: string | null = null;

  private runId = 0;
  private audioCache = new Map<string, CachedAudioItem>();
  private inFlightFetches = new Map<string, Promise<CachedAudioItem>>();

  private sessionAbort: AbortController = new AbortController();
  private htmlAudioTicker: ReturnType<typeof setInterval> | null = null;
  private rateLimitTimer: ReturnType<typeof setTimeout> | null = null;

  private activeWorkerCount = 0;
  private workersEnabled = false;

  // Channel B: Assistant replies (summaries, explanations, Q&A)
  private assistantSpeaking = false;
  private assistantRunId = 0;
  private assistantAbort: AbortController | null = null;

  private onSnapshot: (snap: EngineSnapshot) => void;
  private onBookmarkAdvance: (seg: NarrationSegment, index: number) => void;
  private onRangeFinished: () => void;
  private onNearEnd?: (remainingSegments: number, lastLoadedPage: number) => void;

  constructor(callbacks: {
    initialSettings: ReaderSettings;
    onSnapshot: (snap: EngineSnapshot) => void;
    onBookmarkAdvance: (seg: NarrationSegment, index: number) => void;
    onRangeFinished: () => void;
    onNearEnd?: (remainingSegments: number, lastLoadedPage: number) => void;
  }) {
    this.settings = callbacks.initialSettings;
    this.onSnapshot = callbacks.onSnapshot;
    this.onBookmarkAdvance = callbacks.onBookmarkAdvance;
    this.onRangeFinished = callbacks.onRangeFinished;
    this.onNearEnd = callbacks.onNearEnd;

    this.bookAudio = document.createElement('audio');
    this.bookAudio.preload = 'auto';
    this.bookAudio.setAttribute('playsinline', 'true');
    (this.bookAudio as any).preservesPitch = true;
    (this.bookAudio as any).webkitPreservesPitch = true;

    this.assistantAudio = document.createElement('audio');
    this.assistantAudio.preload = 'auto';
    this.assistantAudio.setAttribute('playsinline', 'true');
    (this.assistantAudio as any).preservesPitch = true;

    this.bookAudio.addEventListener('ended', () => {
      if (this.status === 'playing') {
        this.handleSegmentEndedSync();
      }
    });

    this.bookAudio.addEventListener('timeupdate', () => {
      if (this.status === 'playing') {
        this.updateMediaSessionPositionState();
        this.emitSnapshot();
      }
    });

    this.bookAudio.addEventListener('loadedmetadata', () => {
      this.bookAudio.playbackRate = this.settings.speed;
      this.updateMediaSessionPositionState();
      this.emitSnapshot();
    });

    // Keep state synced if OS lock screen or Bluetooth headset pauses/resumes audio directly
    this.bookAudio.addEventListener('pause', () => {
      if (this.status === 'playing' && !this.bookAudio.ended) {
        this.status = 'paused';
        this.clearTimers();
        this.updateMediaSessionMetadata();
        this.emitSnapshot();
      }
    });

    this.bookAudio.addEventListener('play', () => {
      if (this.status === 'paused' && this.segments.length > 0 && !this.isSilentUnlockSrc()) {
        this.status = 'playing';
        this.bookAudio.playbackRate = this.settings.speed;
        this.startHtmlAudioTicker(this.runId);
        this.updateMediaSessionMetadata();
        this.emitSnapshot();
      }
    });

    this.bookAudio.addEventListener('error', () => {
      if ((this.status === 'playing' || this.status === 'buffering') && !this.isSilentUnlockSrc()) {
        this.status = 'error';
        this.errorMessage = 'Audio playback encountered an interruption. Tap Retry to continue.';
        this.emitSnapshot();
      }
    });

    this.registerMediaSessionHandlers();
  }

  private isSilentUnlockSrc(): boolean {
    return this.bookAudio.src.startsWith('data:audio/wav;base64,UklGRig');
  }

  private registerMediaSessionHandlers() {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const trySet = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try {
        ms.setActionHandler(action, handler);
      } catch {
        // Browser does not support this specific action
      }
    };

    trySet('play', () => {
      void this.resume();
    });
    trySet('pause', () => {
      this.pause();
    });
    trySet('previoustrack', () => {
      void this.skipPrevious();
    });
    trySet('nexttrack', () => {
      void this.skipNext();
    });
    trySet('seekbackward', (details) => {
      const offset = details?.seekOffset || 15;
      if (this.bookAudio.currentTime > offset) {
        this.bookAudio.currentTime = Math.max(0, this.bookAudio.currentTime - offset);
        this.updateMediaSessionPositionState();
        this.emitSnapshot();
      } else {
        void this.skipPrevious();
      }
    });
    trySet('seekforward', (details) => {
      const offset = details?.seekOffset || 15;
      const dur = this.getPlaybackDuration();
      if (dur > 0 && this.bookAudio.currentTime + offset < dur - 1) {
        this.bookAudio.currentTime = this.bookAudio.currentTime + offset;
        this.updateMediaSessionPositionState();
        this.emitSnapshot();
      } else {
        void this.skipNext();
      }
    });
    trySet('seekto', (details) => {
      if (typeof details?.seekTime === 'number' && Number.isFinite(details.seekTime)) {
        const dur = this.getPlaybackDuration();
        this.bookAudio.currentTime = Math.max(0, Math.min(dur || details.seekTime, details.seekTime));
        this.updateMediaSessionPositionState();
        this.emitSnapshot();
      }
    });
    trySet('stop', () => {
      this.stop();
    });
  }

  private updateMediaSessionMetadata() {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const seg = this.segments[this.currentIndex];
    if (!seg || !this.bookMeta) return;

    const artworkSrc = this.bookMeta.coverDataUrl || this.fallbackArtworkUrl;
    const artworkType = artworkSrc?.startsWith('data:image/png') ? 'image/png' : 'image/jpeg';

    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: this.bookMeta.title,
        artist: `Page ${seg.pageNumber} · ${seg.chapterTitle || this.bookMeta.author}`,
        album: seg.language === 'hi' ? 'Kahaanibaaz (Hindi)' : 'Kahaanibaaz Audiobook',
        artwork: artworkSrc
          ? [
              { src: artworkSrc, sizes: '340x440', type: artworkType },
              { src: artworkSrc, sizes: '512x512', type: artworkType },
            ]
          : [],
      });
      navigator.mediaSession.playbackState =
        this.status === 'playing' ? 'playing' : this.status === 'paused' ? 'paused' : 'none';
      this.updateMediaSessionPositionState();
    } catch {
      // ignore unsupported MediaMetadata errors
    }
  }

  private updateMediaSessionPositionState() {
    if (
      typeof navigator === 'undefined' ||
      !('mediaSession' in navigator) ||
      typeof navigator.mediaSession.setPositionState !== 'function'
    ) {
      return;
    }
    try {
      const duration = this.getPlaybackDuration();
      const position = this.getPlaybackCurrentTime();
      if (Number.isFinite(duration) && duration > 0) {
        navigator.mediaSession.setPositionState({
          duration,
          playbackRate: Math.max(0.5, Math.min(3, this.settings.speed || 1)),
          position: Math.max(0, Math.min(duration, position)),
        });
      }
    } catch {
      // ignore invalid position state errors during src transitions
    }
  }

  public updateSettings(next: ReaderSettings) {
    const voiceOrQualityChanged =
      next.voice !== this.settings.voice ||
      next.style !== this.settings.style ||
      next.quality !== this.settings.quality;

    const speedChanged = Math.abs(next.speed - this.settings.speed) > 0.001;
    this.settings = next;

    // Apply speed immediately on the active <audio> element without regenerating audio!
    this.bookAudio.playbackRate = next.speed;
    (this.bookAudio as any).preservesPitch = true;
    this.assistantAudio.playbackRate = Math.min(2.0, Math.max(0.75, next.speed));

    if (speedChanged) {
      this.updateMediaSessionPositionState();
      this.emitSnapshot();
    }

    if (voiceOrQualityChanged) {
      this.resetSessionAbort();
      this.clearMemoryCache();
      if (this.status === 'playing' || (this.status === 'paused' && this.workersEnabled)) {
        this.workersEnabled = true;
        this.ensureParallelBufferWorkers();
      }
    }
  }

  public setBookMeta(meta: { title: string; author: string; coverDataUrl: string | null }) {
    this.bookMeta = meta;
    this.fallbackArtworkUrl = meta.coverDataUrl
      ? null
      : buildFallbackArtworkDataUrl(meta.title, meta.author);
    this.updateMediaSessionMetadata();
  }

  public loadSegments(segments: NarrationSegment[], startIndex = 0, autoPlay = false) {
    this.runId++;
    this.workersEnabled = false;
    this.resetSessionAbort();
    this.clearMemoryCache();
    this.clearTimers();
    this.bookAudio.pause();
    this.segments = segments;
    this.currentIndex = Math.max(0, Math.min(segments.length - 1, startIndex));
    this.errorMessage = null;
    this.status = segments.length > 0 ? 'paused' : 'idle';
    this.updateMediaSessionMetadata();
    this.emitSnapshot();

    if (autoPlay && segments.length > 0) {
      void this.playIndex(this.currentIndex);
    }
  }

  /**
   * Appends upcoming narration segments seamlessly to the active continuous queue
   * without interrupting current playback or discarding buffered audio.
   */
  public appendSegments(newSegments: NarrationSegment[]) {
    if (newSegments.length === 0) return;
    const existingIds = new Set(this.segments.map((s) => s.id));
    const unique = newSegments.filter((s) => !existingIds.has(s.id));
    if (unique.length === 0) return;
    this.segments = [...this.segments, ...unique];
    this.emitSnapshot();
    if (this.workersEnabled) {
      this.ensureParallelBufferWorkers();
    }
  }

  public getCurrentSegment(): NarrationSegment | null {
    return this.segments[this.currentIndex] ?? null;
  }

  public getCurrentIndex(): number {
    return this.currentIndex;
  }

  public getSegments(): NarrationSegment[] {
    return this.segments;
  }

  public isPlayingOrBuffering(): boolean {
    return this.status === 'playing' || this.status === 'buffering';
  }

  /**
   * Unlocks the persistent HTMLAudioElement synchronously inside a user tap
   * so background & lock-screen playback and automatic next-part handoffs work on mobile Safari/Chrome.
   */
  public unlockAudioForMobile() {
    try {
      if (!this.bookAudio.src) {
        this.bookAudio.src = SILENT_UNLOCK_WAV;
        const p = this.bookAudio.play();
        if (p) {
          p.then(() => {
            if (this.status !== 'playing' && this.isSilentUnlockSrc()) {
              this.bookAudio.pause();
            }
          }).catch(() => {});
        }
      }
    } catch {
      // ignore unlock errors
    }
  }

  public async playIndex(index: number, rateLimitRetryCount = 0) {
    if (this.segments.length === 0) return;
    this.stopAssistantSpeech();
    this.clearTimers();

    const clamped = Math.max(0, Math.min(this.segments.length - 1, index));
    const seg = this.segments[clamped];
    const myRunId = ++this.runId;

    this.currentIndex = clamped;
    this.errorMessage = null;
    this.workersEnabled = true;
    this.onBookmarkAdvance(seg, clamped);
    this.notifyNearEndIfNeeded();

    // 1. RAM FAST PATH: Already pre-buffered in RAM -> swap src & play synchronously!
    const readyCached = this.audioCache.get(seg.id);
    if (readyCached) {
      await this.playCachedItem(readyCached, clamped, myRunId);
      return;
    }

    // 2. INDEXEDDB SAVED AUDIO PATH: Reuse stored audio without regenerating!
    const cacheKey = this.makeCacheKey(seg);
    const persistedBlob = await getCachedAudioBlob(cacheKey);
    if (myRunId !== this.runId) return;
    if (persistedBlob) {
      const durationSeconds = await measureWavDurationSeconds(
        persistedBlob,
        estimateDurationSeconds(seg.spokenText, seg.language)
      );
      if (myRunId !== this.runId) return;
      const item: CachedAudioItem = {
        url: URL.createObjectURL(persistedBlob),
        blob: persistedBlob,
        durationSeconds,
      };
      this.audioCache.set(seg.id, item);
      await this.playCachedItem(item, clamped, myRunId);
      return;
    }

    // 3. GENERATE OR AWAIT IN-FLIGHT PREFETCH -> Play via standard HTMLAudioElement!
    this.status = 'buffering';
    this.bookAudio.pause();
    this.updateMediaSessionMetadata();
    this.emitSnapshot();

    // Kick off background worker for upcoming segments right away while this one generates!
    this.ensureParallelBufferWorkers();

    try {
      const item = await this.getOrFetchAudio(seg);
      if (myRunId !== this.runId) return;
      await this.playCachedItem(item, clamped, myRunId);
    } catch (err: any) {
      if (myRunId !== this.runId) return;
      console.error('[Playback Error]', err);
      const isDailyQuota = Boolean(err?.isDailyQuota);
      const isRateLimit =
        !isDailyQuota &&
        (err?.status === 429 || String(err?.message || '').toLowerCase().includes('rate limit'));

      if (isRateLimit && rateLimitRetryCount < 1) {
        this.status = 'buffering';
        this.errorMessage =
          'Voice rate limit reached — pausing briefly and retrying automatically in 8 seconds...';
        this.emitSnapshot();
        this.rateLimitTimer = setTimeout(() => {
          if (myRunId === this.runId) {
            void this.playIndex(clamped, rateLimitRetryCount + 1);
          }
        }, 8000);
        return;
      }

      this.status = 'error';
      this.errorMessage =
        err?.name === 'AbortError'
          ? 'Audio generation was interrupted. Tap Play to continue.'
          : err?.message || 'Could not generate voice audio for this passage.';
      this.emitSnapshot();
    }
  }

  /**
   * Synchronous zero-await track handoff on `'ended'` whenever the next segment is already in RAM.
   * Keeping src assignment + play() synchronous inside the 'ended' event keeps iOS/Android
   * lock-screen and background playback alive seamlessly across parts!
   */
  private handleSegmentEndedSync() {
    if (this.currentIndex < this.segments.length - 1) {
      const nextIdx = this.currentIndex + 1;
      const nextSeg = this.segments[nextIdx];
      const nextReady = this.audioCache.get(nextSeg.id);

      if (nextReady) {
        const myRunId = ++this.runId;
        this.currentIndex = nextIdx;
        this.errorMessage = null;
        this.workersEnabled = true;
        this.onBookmarkAdvance(nextSeg, nextIdx);
        this.notifyNearEndIfNeeded();

        this.bookAudio.src = nextReady.url;
        this.bookAudio.playbackRate = this.settings.speed;
        (this.bookAudio as any).preservesPitch = true;

        const playPromise = this.bookAudio.play();
        this.status = 'playing';
        this.startHtmlAudioTicker(myRunId);
        this.evictOldCacheEntries(nextIdx);
        this.updateMediaSessionMetadata();
        this.emitSnapshot();
        this.ensureParallelBufferWorkers();

        if (playPromise) {
          playPromise.catch((err) => {
            if (myRunId !== this.runId) return;
            console.error('[Lock-screen Next Track Play Error]', err);
            this.status = 'paused';
            this.errorMessage = 'Tap Play to continue reading.';
            this.updateMediaSessionMetadata();
            this.emitSnapshot();
          });
        }
        return;
      }

      // Not yet in RAM (checking IndexedDB or awaiting in-flight prefetch)
      void this.playIndex(nextIdx);
    } else {
      this.workersEnabled = false;
      this.status = 'paused';
      this.clearTimers();
      this.updateMediaSessionMetadata();
      this.emitSnapshot();
      this.onRangeFinished();
    }
  }

  private async playCachedItem(item: CachedAudioItem, segIdx: number, myRunId: number) {
    try {
      this.bookAudio.src = item.url;
      this.bookAudio.playbackRate = this.settings.speed;
      (this.bookAudio as any).preservesPitch = true;

      await this.bookAudio.play();
      if (myRunId !== this.runId) {
        this.bookAudio.pause();
        return;
      }

      this.status = 'playing';
      this.errorMessage = null;
      this.startHtmlAudioTicker(myRunId);
      this.evictOldCacheEntries(segIdx);
      this.updateMediaSessionMetadata();
      this.emitSnapshot();
      this.ensureParallelBufferWorkers();
    } catch (err: any) {
      if (myRunId !== this.runId) return;
      this.status = 'error';
      this.errorMessage = err?.message || 'Could not start audio playback. Tap Play to continue.';
      this.emitSnapshot();
    }
  }

  private startHtmlAudioTicker(expectedRunId: number) {
    if (this.htmlAudioTicker) clearInterval(this.htmlAudioTicker);
    this.htmlAudioTicker = setInterval(() => {
      if (expectedRunId !== this.runId || this.status !== 'playing') {
        if (this.htmlAudioTicker) {
          clearInterval(this.htmlAudioTicker);
          this.htmlAudioTicker = null;
        }
        return;
      }
      this.emitSnapshot();
    }, 150);
  }

  public async resume() {
    if (this.segments.length === 0) return;
    this.stopAssistantSpeech();

    if (
      this.status === 'paused' &&
      this.bookAudio.src &&
      !this.isSilentUnlockSrc() &&
      !this.bookAudio.ended &&
      this.bookAudio.readyState >= 2
    ) {
      try {
        this.bookAudio.playbackRate = this.settings.speed;
        (this.bookAudio as any).preservesPitch = true;
        await this.bookAudio.play();
        this.status = 'playing';
        this.workersEnabled = true;
        this.startHtmlAudioTicker(this.runId);
        this.updateMediaSessionMetadata();
        this.emitSnapshot();
        this.ensureParallelBufferWorkers();
        return;
      } catch {
        // Fall back to fresh playIndex
      }
    }

    await this.playIndex(this.currentIndex);
  }

  public pause() {
    this.runId++;
    this.clearTimers();
    this.bookAudio.pause();
    this.status = this.segments.length > 0 ? 'paused' : 'idle';
    if (this.segments.length > 0) {
      this.workersEnabled = true;
    }
    this.updateMediaSessionMetadata();
    this.emitSnapshot();
    if (this.workersEnabled) {
      this.ensureParallelBufferWorkers();
    }
  }

  public stop() {
    this.runId++;
    this.workersEnabled = false;
    this.clearTimers();
    this.resetSessionAbort();
    this.stopAssistantSpeech();
    this.bookAudio.pause();
    try {
      this.bookAudio.currentTime = 0;
    } catch {
      // ignore if not seekable
    }
    this.status = this.segments.length > 0 ? 'paused' : 'idle';
    this.updateMediaSessionMetadata();
    this.emitSnapshot();
  }

  public async skipNext() {
    if (this.currentIndex < this.segments.length - 1) {
      await this.playIndex(this.currentIndex + 1);
    }
  }

  public async skipPrevious() {
    const curTime = this.getPlaybackCurrentTime();
    if (curTime > 4) {
      try {
        this.bookAudio.currentTime = 0;
      } catch {
        // ignore
      }
      this.updateMediaSessionPositionState();
      this.emitSnapshot();
      return;
    }
    if (this.currentIndex > 0) {
      await this.playIndex(this.currentIndex - 1);
    }
  }

  public async jumpToPage(pageNumber: number, autoPlay = true) {
    const idx = this.segments.findIndex((s) => s.pageNumber >= pageNumber);
    if (idx === -1) return false;
    if (autoPlay) {
      await this.playIndex(idx);
    } else {
      this.currentIndex = idx;
      this.status = 'paused';
      this.onBookmarkAdvance(this.segments[idx], idx);
      this.updateMediaSessionMetadata();
      this.emitSnapshot();
    }
    return true;
  }

  private notifyNearEndIfNeeded() {
    if (!this.onNearEnd || this.segments.length === 0) return;
    const remaining = this.segments.length - 1 - this.currentIndex;
    if (remaining <= 6) {
      const lastSeg = this.segments[this.segments.length - 1];
      this.onNearEnd(remaining, lastSeg.pageNumber);
    }
  }

  private clearTimers() {
    if (this.rateLimitTimer) {
      clearTimeout(this.rateLimitTimer);
      this.rateLimitTimer = null;
    }
    if (this.htmlAudioTicker) {
      clearInterval(this.htmlAudioTicker);
      this.htmlAudioTicker = null;
    }
  }

  private resetSessionAbort() {
    this.sessionAbort.abort();
    this.sessionAbort = new AbortController();
    this.inFlightFetches.clear();
  }

  private ensureParallelBufferWorkers() {
    if (!this.workersEnabled || (this.status !== 'playing' && this.status !== 'paused' && this.status !== 'buffering')) {
      return;
    }

    while (this.activeWorkerCount < MAX_CONCURRENT_CONNECTIONS) {
      const nextIdx = this.findNextUnfetchedSegmentIndex();
      if (nextIdx === -1) break;
      this.spawnBufferWorker();
    }
  }

  private spawnBufferWorker() {
    this.activeWorkerCount++;
    const sessionSignal = this.sessionAbort.signal;

    const runWorker = async () => {
      try {
        while (
          this.workersEnabled &&
          (this.status === 'playing' || this.status === 'paused' || this.status === 'buffering') &&
          !sessionSignal.aborted
        ) {
          const { bufferedSeconds } = this.inspectBufferAhead();
          if (bufferedSeconds >= TARGET_BUFFER_SECONDS) break;

          const nextIdx = this.findNextUnfetchedSegmentIndex();
          if (nextIdx === -1) break;

          const seg = this.segments[nextIdx];
          if (!seg) break;

          this.emitSnapshot();

          try {
            await this.getOrFetchAudio(seg);
            if (sessionSignal.aborted) break;
            this.emitSnapshot();
          } catch (err: any) {
            if (sessionSignal.aborted || err?.name === 'AbortError' || err?.isDailyQuota) {
              break;
            }
            await new Promise((r) => setTimeout(r, 2500));
            if (sessionSignal.aborted || !this.workersEnabled) break;
            break;
          }

          await new Promise((r) => setTimeout(r, WORKER_SPACING_MS));
        }
      } finally {
        this.activeWorkerCount = Math.max(0, this.activeWorkerCount - 1);
        this.emitSnapshot();
      }
    };

    void runWorker();
  }

  private findNextUnfetchedSegmentIndex(): number {
    const { bufferedSeconds } = this.inspectBufferAhead();
    if (bufferedSeconds >= TARGET_BUFFER_SECONDS) return -1;

    const startIdx = this.status === 'paused' ? this.currentIndex : this.currentIndex + 1;
    const maxIdx = Math.min(this.segments.length - 1, this.currentIndex + MAX_PREFETCH_SEGMENTS);
    for (let i = startIdx; i <= maxIdx; i++) {
      const seg = this.segments[i];
      if (seg && !this.audioCache.has(seg.id) && !this.inFlightFetches.has(seg.id)) {
        return i;
      }
    }
    return -1;
  }

  private inspectBufferAhead(): {
    bufferedCount: number;
    bufferedSeconds: number;
  } {
    let bufferedCount = 0;
    let bufferedSeconds = 0;

    if (this.status === 'playing') {
      const curDur = this.getPlaybackDuration();
      const curTime = this.getPlaybackCurrentTime();
      if (curDur > curTime) {
        bufferedSeconds += curDur - curTime;
      }
    } else if (this.status === 'paused') {
      const curSeg = this.segments[this.currentIndex];
      const cachedCur = curSeg ? this.audioCache.get(curSeg.id) : undefined;
      if (cachedCur) {
        const curTime = this.getPlaybackCurrentTime();
        bufferedCount++;
        bufferedSeconds += Math.max(0, cachedCur.durationSeconds - curTime);
      }
    }

    const maxIdx = Math.min(this.segments.length - 1, this.currentIndex + MAX_PREFETCH_SEGMENTS);
    for (let i = this.currentIndex + 1; i <= maxIdx; i++) {
      const seg = this.segments[i];
      const cached = this.audioCache.get(seg.id);
      if (cached) {
        bufferedCount++;
        bufferedSeconds += cached.durationSeconds;
      }
    }

    return { bufferedCount, bufferedSeconds };
  }

  private makeCacheKey(seg: NarrationSegment): string {
    return makeAudioCacheKey(
      this.settings.voice,
      seg.language,
      this.settings.style,
      seg.spokenText
    );
  }

  private async getOrFetchAudio(seg: NarrationSegment): Promise<CachedAudioItem> {
    const existing = this.audioCache.get(seg.id);
    if (existing) return existing;

    const inflight = this.inFlightFetches.get(seg.id);
    if (inflight) return inflight;

    const cacheKey = this.makeCacheKey(seg);
    const estSeconds = estimateDurationSeconds(seg.spokenText, seg.language);
    const signal = this.sessionAbort.signal;

    const fetchPromise = (async () => {
      try {
        const cachedBlob = await getCachedAudioBlob(cacheKey);
        if (cachedBlob) {
          const durationSeconds = await measureWavDurationSeconds(cachedBlob, estSeconds);
          const item: CachedAudioItem = {
            url: URL.createObjectURL(cachedBlob),
            blob: cachedBlob,
            durationSeconds,
          };
          this.audioCache.set(seg.id, item);
          return item;
        }

        const blob = await synthesizeSpeechBlob(
          seg.spokenText,
          {
            voice: this.settings.voice,
            style: this.settings.style,
            quality: this.settings.quality,
          },
          seg.language,
          signal
        );
        void saveCachedAudioBlob(cacheKey, blob);
        const durationSeconds = await measureWavDurationSeconds(blob, estSeconds);
        const item: CachedAudioItem = {
          url: URL.createObjectURL(blob),
          blob,
          durationSeconds,
        };
        this.audioCache.set(seg.id, item);
        return item;
      } finally {
        this.inFlightFetches.delete(seg.id);
      }
    })();

    this.inFlightFetches.set(seg.id, fetchPromise);
    return fetchPromise;
  }

  private evictOldCacheEntries(currentIdx: number) {
    const keepIds = new Set<string>();
    const minKeep = Math.max(0, currentIdx - 2);
    const maxKeep = Math.min(this.segments.length - 1, currentIdx + MAX_PREFETCH_SEGMENTS + 2);
    for (let i = minKeep; i <= maxKeep; i++) {
      keepIds.add(this.segments[i].id);
    }
    for (const [id, item] of this.audioCache.entries()) {
      if (!keepIds.has(id)) {
        URL.revokeObjectURL(item.url);
        this.audioCache.delete(id);
      }
    }
  }

  public clearMemoryCache() {
    const activeSegId = this.status === 'playing' ? this.segments[this.currentIndex]?.id : null;
    for (const [id, item] of this.audioCache.entries()) {
      if (id !== activeSegId) {
        URL.revokeObjectURL(item.url);
        this.audioCache.delete(id);
      }
    }
    this.inFlightFetches.clear();
  }

  private getPlaybackCurrentTime(): number {
    return Number.isFinite(this.bookAudio.currentTime) ? this.bookAudio.currentTime : 0;
  }

  private getPlaybackDuration(): number {
    if (Number.isFinite(this.bookAudio.duration) && this.bookAudio.duration > 0) {
      return this.bookAudio.duration;
    }
    const curSeg = this.segments[this.currentIndex];
    const cachedCur = curSeg ? this.audioCache.get(curSeg.id) : undefined;
    if (cachedCur) {
      return cachedCur.durationSeconds;
    }
    return 0;
  }

  public async speakAssistantText(
    text: string,
    language: LanguageCode,
    options?: { resumeBookAfter?: boolean }
  ) {
    const wasPlayingBook = this.isPlayingOrBuffering();
    if (wasPlayingBook) {
      this.pause();
    }

    this.stopAssistantSpeech();
    const myAssistRun = ++this.assistantRunId;
    this.assistantAbort = new AbortController();
    this.assistantSpeaking = true;
    this.emitSnapshot();

    const chunks = splitParagraphIntoChunks(text, 750);

    try {
      for (let i = 0; i < chunks.length; i++) {
        if (myAssistRun !== this.assistantRunId) return;

        const blob = await synthesizeSpeechBlob(
          chunks[i],
          { voice: this.settings.voice, style: 'warm_conversational', quality: 'fast' },
          language,
          this.assistantAbort?.signal
        );
        if (myAssistRun !== this.assistantRunId) return;

        const url = URL.createObjectURL(blob);
        try {
          await new Promise<void>((resolve, reject) => {
            const onEnd = () => {
              cleanup();
              resolve();
            };
            const onErr = () => {
              cleanup();
              reject(new Error('Assistant audio playback failed'));
            };
            const cleanup = () => {
              this.assistantAudio.removeEventListener('ended', onEnd);
              this.assistantAudio.removeEventListener('error', onErr);
            };
            this.assistantAudio.addEventListener('ended', onEnd);
            this.assistantAudio.addEventListener('error', onErr);
            this.assistantAudio.src = url;
            this.assistantAudio.playbackRate = Math.min(2.0, Math.max(0.85, this.settings.speed));
            this.assistantAudio.play().catch((e) => {
              cleanup();
              reject(e);
            });
          });
        } finally {
          URL.revokeObjectURL(url);
        }
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        console.error('[Assistant Speech Error]', err);
      }
    } finally {
      if (myAssistRun === this.assistantRunId) {
        this.assistantSpeaking = false;
        this.emitSnapshot();
        if (options?.resumeBookAfter && this.segments.length > 0) {
          void this.resume();
        }
      }
    }
  }

  public stopAssistantSpeech() {
    this.assistantRunId++;
    this.assistantAbort?.abort();
    this.assistantAbort = null;
    this.assistantAudio.pause();
    try {
      this.assistantAudio.currentTime = 0;
    } catch {
      // ignore
    }
    if (this.assistantSpeaking) {
      this.assistantSpeaking = false;
      this.emitSnapshot();
    }
  }

  public destroy() {
    this.stop();
    this.clearMemoryCache();
    this.bookAudio.removeAttribute('src');
    this.assistantAudio.removeAttribute('src');
  }

  private emitSnapshot() {
    const { bufferedCount, bufferedSeconds } = this.inspectBufferAhead();
    this.onSnapshot({
      status: this.status,
      segmentIndex: this.currentIndex,
      totalSegments: this.segments.length,
      currentSegment: this.segments[this.currentIndex] ?? null,
      bufferedAhead: bufferedCount,
      bufferedSecondsAhead: Math.round(bufferedSeconds),
      isBufferingAhead: this.activeWorkerCount > 0 || this.inFlightFetches.size > 0,
      currentTime: this.getPlaybackCurrentTime(),
      duration: this.getPlaybackDuration(),
      errorMessage: this.errorMessage,
      assistantSpeaking: this.assistantSpeaking,
    });
  }
}
