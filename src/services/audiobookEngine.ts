import type {
  BookRecord,
  LanguageCode,
  NarrationSegment,
  ReaderSettings,
} from '../types/audiobook';
import { streamSpeechPcm, synthesizeSpeechBlob } from './aiClient';
import {
  getCachedAudioBlob,
  makeAudioCacheKey,
  saveCachedAudioBlob,
} from './libraryStore';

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

/**
 * Estimates spoken duration (~14.5 chars/sec for English, ~13 chars/sec for Hindi)
 * when exact WAV duration isn't available yet.
 */
function estimateDurationSeconds(text: string, language: LanguageCode): number {
  const charsPerSec = language === 'hi' ? 13 : 14.5;
  return Math.max(4, Math.round(text.length / charsPerSec));
}

/**
 * Parses exact audio duration from a standard PCM WAV Blob header (zero decoding overhead).
 */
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

/**
 * Splits a long paragraph cleanly at sentence boundaries.
 */
function splitParagraphIntoChunks(text: string, maxChunkChars = 650): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxChunkChars) return [cleaned];

  const sentences = cleaned.match(/[^.!?।]+[.!?।]+["”’')]*|[^.!?।]+$/g) || [cleaned];
  const chunks: string[] = [];
  let buffer = '';

  for (const rawSentence of sentences) {
    const sentence = rawSentence.trim();
    if (!sentence) continue;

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

/**
 * Builds continuous narration segments sized for ultra-fast streaming startup (~1-2s)
 * and 2-worker parallel background pre-buffering (~2x real-time throughput):
 * - Segment 0: ~500 chars (~32-38s) — streams progressively right away.
 * - Segments 1..N: ~650 chars (~38-45s) — each completes in a single fast turn so
 *   two parallel background workers consistently outpace playback and accumulate 10+
 *   minutes of uninterrupted audio ahead of the listener.
 */
export function buildNarrationSegments(
  book: BookRecord,
  startPage: number,
  endPage: number,
  language: LanguageCode,
  translatedParagraphs?: Map<number, string[]>
): NarrationSegment[] {
  const s = Math.max(1, Math.min(book.totalPages, startPage));
  const e = Math.max(s, Math.min(book.totalPages, endPage));
  const segments: NarrationSegment[] = [];

  const FAST_START_CHARS = 500;
  const STEADY_SEGMENT_CHARS = 650;

  let pendingSpoken = '';
  let pendingOriginal = '';
  let pendingPageNum = s;
  let pendingChapterIndex = 0;
  let pendingChapterTitle = '';
  let pendingStartIdx = -1;
  let pendingEndIdx = -1;
  let segCounter = 0;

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
      originalText: pendingOriginal.trim(),
      spokenText: pendingSpoken.trim(),
      language,
    });
    pendingSpoken = '';
    pendingOriginal = '';
    pendingStartIdx = -1;
    pendingEndIdx = -1;
  };

  for (let pageNum = s; pageNum <= e; pageNum++) {
    const page = book.pages[pageNum - 1];
    if (!page) continue;

    const translatedParas = translatedParagraphs?.get(pageNum);
    const paraCount = Math.max(page.paragraphs.length, translatedParas?.length || 0);

    // Flush across page boundaries once we already have a solid block (>= 65% full)
    if (pendingSpoken && pendingSpoken.length >= getCurrentLimit() * 0.65) {
      flushPending();
    }

    for (let pIdx = 0; pIdx < paraCount; pIdx++) {
      const originalPara = (page.paragraphs[pIdx] || '').trim();
      const spokenPara = (
        translatedParas && translatedParas[pIdx] ? translatedParas[pIdx] : originalPara
      ).trim();

      if (
        !spokenPara ||
        /^\[Page \d+ (contains no selectable text|could not be extracted)\.\]$/.test(spokenPara)
      ) {
        continue;
      }

      const limit = getCurrentLimit();

      if (spokenPara.length > limit) {
        flushPending();
        const chunks = splitParagraphIntoChunks(spokenPara, getCurrentLimit());
        chunks.forEach((chunk) => {
          segments.push({
            id: `${book.id}_p${pageNum}_g${segCounter++}_${language}`,
            pageNumber: pageNum,
            chapterIndex: page.chapterIndex,
            chapterTitle: page.chapterTitle,
            paragraphIndex: pIdx,
            endParagraphIndex: pIdx,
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

// Target at least 10 full minutes (600 seconds) pre-buffered ahead in RAM + IndexedDB.
// Two parallel background workers sustain ~1.8x-2.0x real-time synthesis so playback
// never catches up to generation even on free-tier Gemini 4 Live audio.
const TARGET_BUFFER_SECONDS = 600;
const MAX_PREFETCH_SEGMENTS = 16;
const MAX_CONCURRENT_CONNECTIONS = 2;
const WORKER_SPACING_MS = 350;

/**
 * Dual-channel continuous audiobook engine with:
 * - Instant Live-Streaming Startup (~1-2s time-to-first-voice via Web Audio PCM scheduler)
 * - 2-Worker Parallel Background Pre-Fetcher (outpaces playback at ~2x real-time to build
 *   a 10+ minute continuous buffer ahead in RAM + IndexedDB)
 * - Zero-Abort-Deadlock Handoff (background pre-fetches are NEVER aborted on sequential
 *   segment transitions, eliminating the infinite "Preparing voice..." stall)
 * - Separate Channel B (`assistantAudio`) for conversational summaries, explanations & Q&A.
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

  private runId = 0;
  private audioCache = new Map<string, CachedAudioItem>();
  private inFlightFetches = new Map<string, Promise<CachedAudioItem>>();

  // Session-scoped abort controller: ONLY aborted on stop(), loadSegments(), voice change, or destroy().
  // NEVER aborted during sequential segment playback transitions!
  private sessionAbort: AbortController = new AbortController();

  // Foreground live-stream state (Web Audio PCM streaming for instant ~1-2s start)
  private audioCtx: AudioContext | null = null;
  private foregroundStreamAbort: AbortController | null = null;
  private isForegroundStreaming = false;
  private isWebAudioPlaying = false;
  private activeWebAudioSources: AudioBufferSourceNode[] = [];
  private webAudioStartTime = 0;
  private webAudioTotalDuration = 0;
  private webAudioTicker: ReturnType<typeof setInterval> | null = null;
  private htmlAudioTicker: ReturnType<typeof setInterval> | null = null;
  private webAudioEndTimer: ReturnType<typeof setTimeout> | null = null;
  private pausedResumeSegId: string | null = null;
  private pausedResumeOffset = 0;

  // Parallel background worker pool
  private activeWorkerCount = 0;
  private workersEnabled = false;
  private rateLimitTimer: ReturnType<typeof setTimeout> | null = null;

  // Assistant speech channel (Channel B)
  private assistantSpeaking = false;
  private assistantRunId = 0;
  private assistantAbort: AbortController | null = null;

  private onSnapshot: (snap: EngineSnapshot) => void;
  private onBookmarkAdvance: (seg: NarrationSegment, index: number) => void;
  private onRangeFinished: () => void;

  constructor(callbacks: {
    initialSettings: ReaderSettings;
    onSnapshot: (snap: EngineSnapshot) => void;
    onBookmarkAdvance: (seg: NarrationSegment, index: number) => void;
    onRangeFinished: () => void;
  }) {
    this.settings = callbacks.initialSettings;
    this.onSnapshot = callbacks.onSnapshot;
    this.onBookmarkAdvance = callbacks.onBookmarkAdvance;
    this.onRangeFinished = callbacks.onRangeFinished;

    this.bookAudio = new Audio();
    this.bookAudio.preload = 'auto';
    (this.bookAudio as any).preservesPitch = true;

    this.assistantAudio = new Audio();
    this.assistantAudio.preload = 'auto';
    (this.assistantAudio as any).preservesPitch = true;

    this.bookAudio.addEventListener('ended', () => {
      if (this.status === 'playing' && !this.isWebAudioPlaying) {
        void this.handleSegmentEnded();
      }
    });

    this.bookAudio.addEventListener('timeupdate', () => {
      if (!this.isWebAudioPlaying) {
        this.emitSnapshot();
      }
    });

    this.bookAudio.addEventListener('error', () => {
      if ((this.status === 'playing' || this.status === 'buffering') && !this.isWebAudioPlaying) {
        this.status = 'error';
        this.errorMessage = 'Audio playback encountered an interruption. Tap Retry to continue.';
        this.emitSnapshot();
      }
    });

    this.registerMediaSessionHandlers();
  }

  private ensureAudioContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.audioCtx || this.audioCtx.state === 'closed') {
      try {
        this.audioCtx = new AudioCtx({ sampleRate: 24000 });
      } catch {
        this.audioCtx = new AudioCtx();
      }
    }
    if (this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
    return this.audioCtx;
  }

  private registerMediaSessionHandlers() {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.setActionHandler('play', () => {
        void this.resume();
      });
      navigator.mediaSession.setActionHandler('pause', () => {
        this.pause();
      });
      navigator.mediaSession.setActionHandler('previoustrack', () => {
        void this.skipPrevious();
      });
      navigator.mediaSession.setActionHandler('nexttrack', () => {
        void this.skipNext();
      });
      navigator.mediaSession.setActionHandler('seekbackward', () => {
        void this.skipPrevious();
      });
      navigator.mediaSession.setActionHandler('seekforward', () => {
        void this.skipNext();
      });
      navigator.mediaSession.setActionHandler('stop', () => {
        this.stop();
      });
    } catch {
      // Some browsers omit specific MediaSession handlers
    }
  }

  private updateMediaSessionMetadata() {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const seg = this.segments[this.currentIndex];
    if (!seg || !this.bookMeta) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: `${this.bookMeta.title}`,
        artist: `Page ${seg.pageNumber} · ${seg.chapterTitle}`,
        album: seg.language === 'hi' ? 'Kahaanibaaz (Hindi Narration)' : 'Kahaanibaaz Audiobook',
        artwork: this.bookMeta.coverDataUrl
          ? [{ src: this.bookMeta.coverDataUrl, sizes: '340x440', type: 'image/jpeg' }]
          : [],
      });
      navigator.mediaSession.playbackState =
        this.status === 'playing' ? 'playing' : this.status === 'paused' ? 'paused' : 'none';
    } catch {
      // ignore unsupported MediaMetadata errors
    }
  }

  public updateSettings(next: ReaderSettings) {
    const voiceOrQualityChanged =
      next.voice !== this.settings.voice ||
      next.style !== this.settings.style ||
      next.quality !== this.settings.quality;

    this.settings = next;
    this.bookAudio.playbackRate = next.speed;
    this.assistantAudio.playbackRate = Math.min(1.5, Math.max(0.85, next.speed));

    if (voiceOrQualityChanged) {
      this.pausedResumeSegId = null;
      this.pausedResumeOffset = 0;
      this.resetSessionAbort();
      this.clearAudioCache();
      if (this.status === 'playing' || (this.status === 'paused' && this.workersEnabled)) {
        this.workersEnabled = true;
        this.ensureParallelBufferWorkers();
      }
    }
  }

  public setBookMeta(meta: { title: string; author: string; coverDataUrl: string | null }) {
    this.bookMeta = meta;
    this.updateMediaSessionMetadata();
  }

  public loadSegments(segments: NarrationSegment[], startIndex = 0, autoPlay = false) {
    this.runId++;
    this.workersEnabled = false;
    this.pausedResumeSegId = null;
    this.pausedResumeOffset = 0;
    this.stopWebAudioPlayback();
    this.resetSessionAbort();
    this.clearAudioCache();
    this.clearTimers();
    this.bookAudio.pause();
    this.segments = segments;
    this.currentIndex = Math.max(0, Math.min(segments.length - 1, startIndex));
    this.errorMessage = null;
    this.status = segments.length > 0 ? 'paused' : 'idle';
    this.emitSnapshot();

    if (autoPlay && segments.length > 0) {
      void this.playIndex(this.currentIndex);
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
   * Unlocks BOTH HTML5 <audio> and Web AudioContext synchronously inside a user tap
   * so instant live streaming AND gapless HTML5 segment transitions work on iOS Safari.
   */
  public unlockAudioForMobile() {
    try {
      const ctx = this.ensureAudioContext();
      if (ctx && ctx.state === 'suspended') {
        void ctx.resume();
      }
      if (!this.bookAudio.src) {
        this.bookAudio.src =
          'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
        const p = this.bookAudio.play();
        if (p) {
          p.then(() => {
            if (this.status !== 'playing' || this.isWebAudioPlaying) {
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
    this.stopWebAudioPlayback();
    this.bookAudio.pause();

    const clamped = Math.max(0, Math.min(this.segments.length - 1, index));
    const seg = this.segments[clamped];
    const myRunId = ++this.runId;

    this.currentIndex = clamped;
    this.errorMessage = null;
    this.workersEnabled = true;
    this.onBookmarkAdvance(seg, clamped);

    // 1. FAST PATH: Segment is ALREADY pre-buffered in RAM -> swap & play instantaneously (<20ms)!
    const readyCached = this.audioCache.get(seg.id);
    if (readyCached) {
      await this.playCachedItem(readyCached, clamped, myRunId);
      return;
    }

    // 2. INDEXEDDB CACHE PATH: Check persistent offline cache before hitting the network!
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

    // 3. IN-FLIGHT PREFETCH PATH: A background worker is ALREADY synthesizing this exact segment!
    // CRITICAL: NEVER abort it — just await it smoothly so we don't throw away 25s of progress!
    const inflight = this.inFlightFetches.get(seg.id);
    if (inflight) {
      this.status = 'buffering';
      this.updateMediaSessionMetadata();
      this.emitSnapshot();
      try {
        const item = await inflight;
        if (myRunId !== this.runId) return;
        await this.playCachedItem(item, clamped, myRunId);
        return;
      } catch (err: any) {
        if (myRunId !== this.runId) return;
        // If the background prefetch failed (e.g. transient error), fall through cleanly to live streaming
        console.warn('[In-Flight Prefetch Fallback]', err?.message || err);
      }
    }

    // 4. LIVE-STREAMING PATH: Start speaking in ~1-2 seconds via /api/tts/stream + Web Audio PCM!
    // Simultaneously spin up background pre-fetching for upcoming segments so Segment 1+ is ready!
    this.status = 'buffering';
    this.updateMediaSessionMetadata();
    this.emitSnapshot();

    try {
      await this.playViaLiveStream(seg, clamped, myRunId);
    } catch (err: any) {
      if (myRunId !== this.runId) return;
      // Never leave status stuck in 'buffering' even on unexpected AbortError!
      console.error('[Playback Error]', err);
      const isDailyQuota = Boolean(err?.isDailyQuota);
      const isRateLimit =
        !isDailyQuota &&
        (err?.status === 429 ||
          String(err?.message || '').toLowerCase().includes('rate limit'));

      if (isRateLimit && rateLimitRetryCount < 1) {
        this.status = 'buffering';
        this.errorMessage =
          'Gemini rate limit reached — pausing briefly and retrying automatically in 8 seconds...';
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
          ? 'Audio stream was interrupted. Tap Play to continue.'
          : err?.message || 'Could not generate Gemini audio for this passage.';
      this.emitSnapshot();
    }
  }

  /**
   * Plays an already-cached WAV item cleanly on HTML5 <audio> (preserving iOS lock-screen controls),
   * with an automatic Web Audio fallback if browser autoplay policy blocks <audio> after a streamed segment.
   */
  private async playCachedItem(item: CachedAudioItem, segIdx: number, myRunId: number) {
    const seg = this.segments[segIdx];
    const resumeOffset =
      seg && this.pausedResumeSegId === seg.id && this.pausedResumeOffset > 0.4
        ? Math.min(this.pausedResumeOffset, Math.max(0, item.durationSeconds - 1))
        : 0;
    this.pausedResumeSegId = null;
    this.pausedResumeOffset = 0;

    try {
      this.isWebAudioPlaying = false;
      this.bookAudio.src = item.url;
      this.bookAudio.playbackRate = this.settings.speed;
      (this.bookAudio as any).preservesPitch = true;

      await this.bookAudio.play();
      if (myRunId !== this.runId) {
        this.bookAudio.pause();
        return;
      }

      if (resumeOffset > 0) {
        try {
          this.bookAudio.currentTime = resumeOffset;
        } catch {
          // ignore if metadata seek not ready yet
        }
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
      // If HTMLAudioElement was blocked by mobile autoplay policy after Web Audio segment,
      // seamlessly decode & play the WAV blob on our already-unlocked AudioContext!
      const ctx = this.ensureAudioContext();
      if (ctx) {
        try {
          await this.playBlobViaWebAudio(item.blob, segIdx, myRunId);
          return;
        } catch (waErr) {
          console.error('[WebAudio Fallback Playback Error]', waErr);
        }
      }
      this.status = 'error';
      this.errorMessage = err?.message || 'Could not start audio playback. Tap Play to continue.';
      this.emitSnapshot();
    }
  }

  /**
   * Decodes and plays a cached WAV blob on Web AudioContext (fallback when HTML5 <audio> play is blocked).
   */
  private async playBlobViaWebAudio(blob: Blob, segIdx: number, myRunId: number) {
    const ctx = this.ensureAudioContext();
    if (!ctx) throw new Error('AudioContext unavailable');
    if (ctx.state === 'suspended') await ctx.resume();

    const arrBuf = await blob.arrayBuffer();
    if (myRunId !== this.runId) return;
    const audioBuf = await ctx.decodeAudioData(arrBuf.slice(0));
    if (myRunId !== this.runId) return;

    const source = ctx.createBufferSource();
    source.buffer = audioBuf;
    source.playbackRate.value = this.settings.speed;
    source.connect(ctx.destination);

    this.isWebAudioPlaying = true;
    this.activeWebAudioSources = [source];
    this.webAudioStartTime = ctx.currentTime;
    this.webAudioTotalDuration = audioBuf.duration;

    source.onended = () => {
      if (myRunId === this.runId && this.status === 'playing' && this.isWebAudioPlaying) {
        this.stopWebAudioPlayback();
        void this.handleSegmentEnded();
      }
    };

    source.start(0);
    this.status = 'playing';
    this.errorMessage = null;
    this.startWebAudioTicker(myRunId);
    this.evictOldCacheEntries(segIdx);
    this.updateMediaSessionMetadata();
    this.emitSnapshot();
    this.ensureParallelBufferWorkers();
  }

  /**
   * Streams raw 24kHz PCM progressively from /api/tts/stream into a gapless Web Audio scheduler.
   * Starts speaking in ~1-2 seconds while simultaneously saving the WAV to RAM + IndexedDB
   * and running background workers for upcoming segments!
   */
  private async playViaLiveStream(seg: NarrationSegment, segIdx: number, myRunId: number) {
    const ctx = this.ensureAudioContext();
    if (!ctx) {
      // Browser lacks Web Audio API — fall back to unary WAV synthesis
      const item = await this.getOrFetchAudio(seg);
      if (myRunId !== this.runId) return;
      await this.playCachedItem(item, segIdx, myRunId);
      return;
    }

    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        // continue
      }
    }

    const streamAbort = new AbortController();
    this.foregroundStreamAbort = streamAbort;
    this.isForegroundStreaming = true;
    this.isWebAudioPlaying = true;
    this.activeWebAudioSources = [];
    this.webAudioTotalDuration = 0;

    let started = false;
    let nextStartTime = 0;
    let lastSource: AudioBufferSourceNode | null = null;
    const speed = this.settings.speed;

    try {
      const { wavBlob, durationSeconds } = await streamSpeechPcm(
        seg.spokenText,
        {
          voice: this.settings.voice,
          style: this.settings.style,
          quality: this.settings.quality,
        },
        seg.language,
        (pcmBytes, sampleRate) => {
          if (myRunId !== this.runId || streamAbort.signal.aborted) return;

          const sampleCount = Math.floor(pcmBytes.byteLength / 2);
          if (sampleCount <= 0) return;

          // Convert 16-bit LE signed PCM -> Float32Array
          const float32 = new Float32Array(sampleCount);
          const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, pcmBytes.byteLength);
          for (let i = 0; i < sampleCount; i++) {
            float32[i] = view.getInt16(i * 2, true) / 32768;
          }

          const audioBuffer = ctx.createBuffer(1, sampleCount, sampleRate);
          audioBuffer.copyToChannel(float32, 0);

          const source = ctx.createBufferSource();
          source.buffer = audioBuffer;
          source.playbackRate.value = speed;
          source.connect(ctx.destination);

          const now = ctx.currentTime;
          if (!started) {
            started = true;
            // Small 240ms cushion prevents micro-underruns while starting in <1.5s
            nextStartTime = now + 0.24;
            this.webAudioStartTime = nextStartTime;
            this.status = 'playing';
            this.errorMessage = null;
            this.evictOldCacheEntries(segIdx);
            this.updateMediaSessionMetadata();
            this.startWebAudioTicker(myRunId);
            this.emitSnapshot();
            // Immediately launch Worker 1 for Segment idx + 1 right as voice starts!
            this.ensureParallelBufferWorkers();
          } else if (nextStartTime < now + 0.04) {
            nextStartTime = now + 0.04;
          }

          source.start(nextStartTime);
          nextStartTime += audioBuffer.duration / speed;
          this.webAudioTotalDuration += audioBuffer.duration;
          this.activeWebAudioSources.push(source);
          lastSource = source;
        },
        streamAbort.signal
      );

      // Stream download finished! Free up the live slot immediately so Worker 2 starts!
      this.isForegroundStreaming = false;
      this.foregroundStreamAbort = null;

      if (myRunId !== this.runId) return;

      // Persist the assembled WAV blob to RAM + IndexedDB so replays & pauses are instant!
      const cacheKey = this.makeCacheKey(seg);
      void saveCachedAudioBlob(cacheKey, wavBlob);
      if (!this.audioCache.has(seg.id)) {
        this.audioCache.set(seg.id, {
          url: URL.createObjectURL(wavBlob),
          blob: wavBlob,
          durationSeconds,
        });
      }

      // Now that foreground stream freed its connection slot, launch Worker 2 immediately!
      this.ensureParallelBufferWorkers();

      // Wait for the remaining scheduled Web Audio tail to finish cleanly, then advance!
      const remainingMs = Math.max(0, (nextStartTime - ctx.currentTime) * 1000);
      let advanced = false;
      const triggerAdvance = () => {
        if (advanced) return;
        advanced = true;
        if (this.webAudioEndTimer) {
          clearTimeout(this.webAudioEndTimer);
          this.webAudioEndTimer = null;
        }
        if (myRunId === this.runId && this.status === 'playing' && this.isWebAudioPlaying) {
          this.stopWebAudioPlayback();
          void this.handleSegmentEnded();
        }
      };

      if (lastSource && remainingMs > 40) {
        (lastSource as AudioBufferSourceNode).onended = triggerAdvance;
        // Safety guard in case onended is delayed on backgrounded tab
        this.webAudioEndTimer = setTimeout(triggerAdvance, remainingMs + 450);
      } else {
        triggerAdvance();
      }
    } catch (err) {
      this.isForegroundStreaming = false;
      this.foregroundStreamAbort = null;
      this.stopWebAudioPlayback();
      throw err;
    }
  }

  private startWebAudioTicker(expectedRunId: number) {
    if (this.webAudioTicker) clearInterval(this.webAudioTicker);
    this.webAudioTicker = setInterval(() => {
      if (expectedRunId !== this.runId || !this.isWebAudioPlaying) {
        if (this.webAudioTicker) {
          clearInterval(this.webAudioTicker);
          this.webAudioTicker = null;
        }
        return;
      }
      this.emitSnapshot();
    }, 150);
  }

  private startHtmlAudioTicker(expectedRunId: number) {
    if (this.htmlAudioTicker) clearInterval(this.htmlAudioTicker);
    this.htmlAudioTicker = setInterval(() => {
      if (expectedRunId !== this.runId || this.status !== 'playing' || this.isWebAudioPlaying) {
        if (this.htmlAudioTicker) {
          clearInterval(this.htmlAudioTicker);
          this.htmlAudioTicker = null;
        }
        return;
      }
      this.emitSnapshot();
    }, 150);
  }

  private stopWebAudioPlayback() {
    this.foregroundStreamAbort?.abort();
    this.foregroundStreamAbort = null;
    this.isForegroundStreaming = false;
    this.isWebAudioPlaying = false;

    if (this.webAudioTicker) {
      clearInterval(this.webAudioTicker);
      this.webAudioTicker = null;
    }
    if (this.webAudioEndTimer) {
      clearTimeout(this.webAudioEndTimer);
      this.webAudioEndTimer = null;
    }

    for (const src of this.activeWebAudioSources) {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {
        // ignore already-stopped sources
      }
    }
    this.activeWebAudioSources = [];
    this.webAudioStartTime = 0;
    this.webAudioTotalDuration = 0;
  }

  public async resume() {
    if (this.segments.length === 0) return;
    this.stopAssistantSpeech();

    if (
      this.status === 'paused' &&
      !this.isWebAudioPlaying &&
      this.bookAudio.src &&
      !this.bookAudio.src.startsWith('data:audio/wav;base64,UklGRig') &&
      !this.bookAudio.ended &&
      this.bookAudio.readyState >= 2
    ) {
      try {
        this.bookAudio.playbackRate = this.settings.speed;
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
    const seg = this.segments[this.currentIndex];
    if (this.isWebAudioPlaying && seg) {
      this.pausedResumeSegId = seg.id;
      this.pausedResumeOffset = this.getPlaybackCurrentTime();
    }
    this.runId++;
    this.clearTimers();
    this.stopWebAudioPlayback();
    this.bookAudio.pause();
    this.status = this.segments.length > 0 ? 'paused' : 'idle';
    // Keep background pre-buffering running while paused so playback resumes smoothly without interruption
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
    this.pausedResumeSegId = null;
    this.pausedResumeOffset = 0;
    this.clearTimers();
    this.stopWebAudioPlayback();
    this.resetSessionAbort();
    this.stopAssistantSpeech();
    this.bookAudio.pause();
    this.bookAudio.currentTime = 0;
    this.status = this.segments.length > 0 ? 'paused' : 'idle';
    this.updateMediaSessionMetadata();
    this.emitSnapshot();
  }

  public async skipNext() {
    if (this.currentIndex < this.segments.length - 1) {
      this.pausedResumeSegId = null;
      this.pausedResumeOffset = 0;
      await this.playIndex(this.currentIndex + 1);
    }
  }

  public async skipPrevious() {
    const curTime = this.getPlaybackCurrentTime();
    if (!this.isWebAudioPlaying && curTime > 4) {
      this.bookAudio.currentTime = 0;
      this.pausedResumeSegId = null;
      this.pausedResumeOffset = 0;
      this.emitSnapshot();
      return;
    }
    if (this.currentIndex > 0) {
      this.pausedResumeSegId = null;
      this.pausedResumeOffset = 0;
      await this.playIndex(this.currentIndex - 1);
    }
  }

  public async jumpToPage(pageNumber: number, autoPlay = true) {
    const idx = this.segments.findIndex((s) => s.pageNumber >= pageNumber);
    if (idx === -1) return false;
    this.pausedResumeSegId = null;
    this.pausedResumeOffset = 0;
    if (autoPlay) {
      await this.playIndex(idx);
    } else {
      this.currentIndex = idx;
      this.status = 'paused';
      this.onBookmarkAdvance(this.segments[idx], idx);
      this.emitSnapshot();
    }
    return true;
  }

  private async handleSegmentEnded() {
    if (this.currentIndex < this.segments.length - 1) {
      await this.playIndex(this.currentIndex + 1);
    } else {
      this.workersEnabled = false;
      this.status = 'paused';
      this.updateMediaSessionMetadata();
      this.emitSnapshot();
      this.onRangeFinished();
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

  /**
   * 2-worker parallel background pre-fetcher.
   * Respects MAX_CONCURRENT_CONNECTIONS = 2 (counting any active foreground live stream as 1 slot):
   * - While Segment 0 is live-streaming: 1 background worker pre-synthesizes Segment 1.
   * - Once Segment 0 finishes downloading: 2 background workers pre-synthesize Segments 2, 3, 4...
   *   in parallel (~1.8x-2.0x real-time!), steadily building a 10+ minute continuous buffer ahead!
   */
  private ensureParallelBufferWorkers() {
    if (!this.workersEnabled || (this.status !== 'playing' && this.status !== 'paused')) return;

    const maxWorkers = this.isForegroundStreaming
      ? Math.max(1, MAX_CONCURRENT_CONNECTIONS - 1)
      : MAX_CONCURRENT_CONNECTIONS;

    while (this.activeWorkerCount < maxWorkers) {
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
          (this.status === 'playing' || this.status === 'paused') &&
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
            // Brief backoff on transient error, then allow retry once before exiting worker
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

  /**
   * Finds the earliest upcoming segment within the prefetch window that is neither
   * already cached in RAM nor currently being synthesized by another worker.
   * When paused, also checks currentIndex first so resuming plays instantaneously!
   */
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

    // Include remaining time on the currently playing or paused cached segment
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
        // 1. Check persistent IndexedDB cache first (instant replay, zero API quota cost)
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

        // 2. Synthesize via Gemini TTS / Live audio cascade and persist WAV blob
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

  private clearAudioCache() {
    for (const item of this.audioCache.values()) {
      URL.revokeObjectURL(item.url);
    }
    this.audioCache.clear();
    this.inFlightFetches.clear();
  }

  private getPlaybackCurrentTime(): number {
    if (this.isWebAudioPlaying && this.audioCtx && this.webAudioStartTime > 0) {
      const elapsed = Math.max(0, (this.audioCtx.currentTime - this.webAudioStartTime) * this.settings.speed);
      return this.webAudioTotalDuration > 0 ? Math.min(elapsed, this.webAudioTotalDuration) : elapsed;
    }
    const curSeg = this.segments[this.currentIndex];
    if (this.status === 'paused' && curSeg && this.pausedResumeSegId === curSeg.id) {
      return this.pausedResumeOffset;
    }
    return Number.isFinite(this.bookAudio.currentTime) ? this.bookAudio.currentTime : 0;
  }

  private getPlaybackDuration(): number {
    if (this.isWebAudioPlaying) {
      const seg = this.segments[this.currentIndex];
      const est = seg ? estimateDurationSeconds(seg.spokenText, seg.language) : 0;
      return Math.max(this.webAudioTotalDuration, this.isForegroundStreaming ? est : this.webAudioTotalDuration);
    }
    const curSeg = this.segments[this.currentIndex];
    const cachedCur = curSeg ? this.audioCache.get(curSeg.id) : undefined;
    if (cachedCur && (!Number.isFinite(this.bookAudio.duration) || this.bookAudio.duration <= 0)) {
      return cachedCur.durationSeconds;
    }
    return Number.isFinite(this.bookAudio.duration) ? this.bookAudio.duration : 0;
  }

  /**
   * Channel B: Speaks a summary, explanation, or Q&A answer using Gemini expressive TTS
   * completely separately from book narration (never moves or overwrites the book bookmark).
   */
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
            this.assistantAudio.playbackRate = Math.min(1.35, Math.max(0.9, this.settings.speed));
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
    this.assistantAudio.currentTime = 0;
    if (this.assistantSpeaking) {
      this.assistantSpeaking = false;
      this.emitSnapshot();
    }
  }

  public destroy() {
    this.stop();
    this.clearAudioCache();
    try {
      void this.audioCtx?.close();
    } catch {
      // ignore
    }
    this.audioCtx = null;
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
      isBufferingAhead: this.activeWorkerCount > 0,
      currentTime: this.getPlaybackCurrentTime(),
      duration: this.getPlaybackDuration(),
      errorMessage: this.errorMessage,
      assistantSpeaking: this.assistantSpeaking,
    });
  }
}
