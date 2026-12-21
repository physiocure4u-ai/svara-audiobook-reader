import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bookmark,
  ChevronLeft,
  ChevronRight,
  FileUp,
  Headphones,
  Languages,
  Library,
  ListTree,
  Loader2,
  Mic,
  MicOff,
  Moon,
  Pause,
  Play,
  RotateCcw,
  Settings,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Square,
  Sun,
} from 'lucide-react';
import {
  GEMINI_VOICES,
  type AssistantMessage,
  type BookRecord,
  type BookSummaryItem,
  type LanguageCode,
  type ParsedBookCommand,
  type ReaderSettings,
  type ReadingRange,
} from './types/audiobook';
import { parsePdfFile, type PdfParseProgress } from './services/pdfParser';
import {
  deleteBook,
  findExistingBookByFile,
  getBook,
  getCachedTranslations,
  getLastActiveBookId,
  listBooks,
  loadReaderSettings,
  pruneAudioCache,
  requestPersistentStorage,
  saveBook,
  saveReaderSettings,
  setLastActiveBookId,
  touchBookOpened,
  updateBookBookmark,
} from './services/libraryStore';
import {
  answerBookQuestion,
  explainBookPassage,
  parseNaturalCommand,
  summarizeBookPages,
  translateRangeBeforeNarration,
  type TranslationProgress,
} from './services/aiClient';
import {
  AudiobookPlaybackEngine,
  buildNarrationSegments,
  type EngineSnapshot,
} from './services/audiobookEngine';
import {
  GeminiLiveVoiceClient,
  type LiveConnectionState,
  type LiveToolCallEvent,
} from './services/liveVoiceClient';
import { createSampleBookPdfFile } from './services/samplePdfGenerator';
import { hasGeminiApiKey, subscribeApiKeyChange } from './services/apiKeyStore';
import { BookCover } from './components/BookCover';
import { LibraryView } from './components/LibraryView';
import { ChaptersView } from './components/ChaptersView';
import { AudioSettingsView } from './components/AudioSettingsView';
import { SettingsView } from './components/SettingsView';
import { CommandConsole } from './components/CommandConsole';
import { ListeningModePanel } from './components/ListeningModePanel';
import { GoogleDriveBrowserModal } from './components/GoogleDriveBrowserModal';
import { OfflineIndicator } from './components/OfflineIndicator';
import {
  clearCachedDriveToken,
  initGoogleDriveAuth,
  signInWithGoogleDrive,
  signOutGoogleDrive,
  type DriveAccountUser,
} from './services/googleDrive';
import { resolveActiveReadAlongLocation } from './utils/readAlong';

type NavTab = 'player' | 'library' | 'chapters' | 'audio' | 'settings';

const SPEEDS = [0.75, 0.9, 1.0, 1.15, 1.25, 1.5, 1.75, 2.0];
const MAX_TRANSLATE_PAGES_PER_BATCH = 15;

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('library');
  const [settings, setSettings] = useState<ReaderSettings>(() => loadReaderSettings());
  const [library, setLibrary] = useState<BookSummaryItem[]>([]);
  const [book, setBook] = useState<BookRecord | null>(null);

  const [parseProgress, setParseProgress] = useState<PdfParseProgress | null>(null);
  const [appNotice, setAppNotice] = useState<{ type: 'info' | 'error'; text: string } | null>(null);

  // Active reading state
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [currentParagraphIdx, setCurrentParagraphIdx] = useState<number>(0);
  const [activeRange, setActiveRange] = useState<ReadingRange | null>(null);
  const [translatedPagesMap, setTranslatedPagesMap] = useState<Map<number, string[]>>(new Map());
  const [showOriginalAlongside, setShowOriginalAlongside] = useState<boolean>(true);

  // Translation-before-narration progress
  const [translationState, setTranslationState] = useState<{
    active: boolean;
    label: string;
    progress: TranslationProgress;
  } | null>(null);
  const translationAbortRef = useRef<AbortController | null>(null);

  // Playback engine snapshot
  const [engineSnap, setEngineSnap] = useState<EngineSnapshot>({
    status: 'idle',
    segmentIndex: 0,
    totalSegments: 0,
    currentSegment: null,
    bufferedAhead: 0,
    bufferedSecondsAhead: 0,
    isBufferingAhead: false,
    currentTime: 0,
    duration: 0,
    errorMessage: null,
    assistantSpeaking: false,
  });

  // Assistant command & Live voice state
  const [assistantMessages, setAssistantMessages] = useState<AssistantMessage[]>([]);
  const [isProcessingCommand, setIsProcessingCommand] = useState<boolean>(false);
  const [liveState, setLiveState] = useState<LiveConnectionState>('disconnected');
  const [liveError, setLiveError] = useState<string | null>(null);
  const [liveInputPreview, setLiveInputPreview] = useState<string>('');
  const [liveOutputPreview, setLiveOutputPreview] = useState<string>('');
  const [micLevel, setMicLevel] = useState<number>(0);

  // Browser-saved Gemini API key status
  const [hasApiKey, setHasApiKey] = useState<boolean>(() => hasGeminiApiKey());

  // Google Drive Auth & Browser state (access token kept strictly in memory)
  const [driveUser, setDriveUser] = useState<DriveAccountUser | null>(null);
  const [driveAccessToken, setDriveAccessToken] = useState<string | null>(null);
  const [isDriveModalOpen, setIsDriveModalOpen] = useState<boolean>(false);
  const [isDriveSigningIn, setIsDriveSigningIn] = useState<boolean>(false);
  const [driveAuthError, setDriveAuthError] = useState<string | null>(null);

  // Refs for fresh state inside engine / live callbacks
  const bookRef = useRef<BookRecord | null>(null);
  const settingsRef = useRef<ReaderSettings>(settings);
  const currentPageRef = useRef<number>(currentPage);
  const currentParagraphRef = useRef<number>(currentParagraphIdx);
  const activeRangeRef = useRef<ReadingRange | null>(activeRange);
  const engineRef = useRef<AudiobookPlaybackEngine | null>(null);
  const liveClientRef = useRef<GeminiLiveVoiceClient | null>(null);
  const topFileInputRef = useRef<HTMLInputElement>(null);
  const hasAutoRestoredRef = useRef<boolean>(false);

  bookRef.current = book;
  settingsRef.current = settings;
  currentPageRef.current = currentPage;
  currentParagraphRef.current = currentParagraphIdx;
  activeRangeRef.current = activeRange;

  // Apply light/dark theme to <html>
  useEffect(() => {
    const root = document.documentElement;
    if (settings.theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    saveReaderSettings(settings);
    engineRef.current?.updateSettings(settings);
  }, [settings]);

  const appendAssistantMessage = useCallback(
    (msg: Omit<AssistantMessage, 'id' | 'timestamp'>) => {
      setAssistantMessages((prev) => [
        ...prev.slice(-18),
        {
          ...msg,
          id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          timestamp: Date.now(),
        },
      ]);
    },
    []
  );

  // Persist bookmark helper
  const persistBookmark = useCallback(
    async (
      targetBook: BookRecord,
      pageNumber: number,
      paragraphIndex: number,
      segmentIndex: number,
      language: LanguageCode,
      range: ReadingRange | null
    ) => {
      const nextBookmark = {
        pageNumber,
        paragraphIndex,
        segmentIndex,
        language,
        updatedAt: Date.now(),
        range,
      };
      await updateBookBookmark(targetBook.id, nextBookmark);
      setLibrary((prev) =>
        prev.map((item) =>
          item.id === targetBook.id
            ? { ...item, bookmark: nextBookmark, lastOpenedAt: nextBookmark.updatedAt }
            : item
        )
      );
    },
    []
  );

  // Initialize Playback Engine once
  useEffect(() => {
    const engine = new AudiobookPlaybackEngine({
      initialSettings: settingsRef.current,
      onSnapshot: (snap) => {
        setEngineSnap(snap);
      },
      onBookmarkAdvance: (seg, segIdx) => {
        setCurrentPage(seg.pageNumber);
        setCurrentParagraphIdx(seg.paragraphIndex);
        const curBook = bookRef.current;
        if (curBook) {
          void persistBookmark(
            curBook,
            seg.pageNumber,
            seg.paragraphIndex,
            segIdx,
            seg.language,
            activeRangeRef.current
          );
        }
      },
      onRangeFinished: () => {
        const range = activeRangeRef.current;
        if (range) {
          appendAssistantMessage({
            role: 'assistant',
            source: 'text',
            text:
              range.language === 'hi'
                ? `${range.label} का वाचन पूरा हो गया है। आगे पढ़ने के लिए कहें या Play दबाएँ।`
                : `Finished narrating ${range.label}. Instruct me for the next section or tap Play to continue.`,
            language: range.language,
            meta: 'Playback complete',
          });
        }
      },
    });
    engineRef.current = engine;
    return () => {
      engine.destroy();
      engineRef.current = null;
    };
  }, [appendAssistantMessage, persistBookmark]);

  // Keep API key availability synced across Settings updates and storage events
  useEffect(() => {
    const syncKey = () => setHasApiKey(hasGeminiApiKey());
    const unsub = subscribeApiKeyChange(syncKey);
    window.addEventListener('storage', syncKey);
    return () => {
      unsub();
      window.removeEventListener('storage', syncKey);
    };
  }, []);

  // Keep Google Drive auth listener synced with in-memory access token
  useEffect(() => {
    const unsubscribe = initGoogleDriveAuth((signedInUser, accessToken) => {
      setDriveUser(signedInUser);
      setDriveAccessToken(accessToken);
    });
    return unsubscribe;
  }, []);

  const handleDriveSignIn = useCallback(async (switchAccount = false) => {
    setIsDriveSigningIn(true);
    setDriveAuthError(null);
    try {
      const result = await signInWithGoogleDrive({ switchAccount });
      setDriveUser(result.user);
      setDriveAccessToken(result.accessToken);
    } catch (err: any) {
      console.error('[Google Drive Sign-In Error]', err);
      setDriveAuthError(
        err?.code === 'auth/popup-blocked'
          ? 'Pop-up was blocked by your browser. Please allow pop-ups for this site and try again.'
          : err?.code === 'auth/popup-closed-by-user'
            ? 'Sign-in was cancelled. Tap Continue with Google whenever you are ready.'
            : err?.message || 'Could not sign in with Google. Please try again.'
      );
    } finally {
      setIsDriveSigningIn(false);
    }
  }, []);

  const handleDriveSignOut = useCallback(async () => {
    await signOutGoogleDrive();
    setDriveUser(null);
    setDriveAccessToken(null);
  }, []);

  const handleDriveAuthExpired = useCallback(() => {
    clearCachedDriveToken();
    setDriveAccessToken(null);
  }, []);

  /**
   * Core pipeline: Prepare a page range (running Translation-Before-Narration when targetLanguage !== sourceLanguage),
   * load exact segments into the playback engine, persist bookmark, and optionally start playing immediately.
   */
  const prepareAndPlayRange = useCallback(
    async (opts: {
      targetBook: BookRecord;
      startPage: number;
      endPage: number;
      language: LanguageCode;
      label: string;
      autoPlay: boolean;
      resumeParagraphIndex?: number;
      resumePageNumber?: number;
    }) => {
      const { targetBook, language, autoPlay } = opts;
      const startPage = Math.max(1, Math.min(targetBook.totalPages, opts.startPage));
      let endPage = Math.max(startPage, Math.min(targetBook.totalPages, opts.endPage));
      let label = opts.label;

      // Safety guard: never accidentally translate an entire large book in one shot
      if (
        language !== targetBook.sourceLanguage &&
        endPage - startPage + 1 > MAX_TRANSLATE_PAGES_PER_BATCH
      ) {
        endPage = Math.min(targetBook.totalPages, startPage + MAX_TRANSLATE_PAGES_PER_BATCH - 1);
        label = `Pages ${startPage}–${endPage}`;
      }

      // Cancel any ongoing translation
      translationAbortRef.current?.abort();
      const abortCtrl = new AbortController();
      translationAbortRef.current = abortCtrl;

      const engine = engineRef.current;
      if (autoPlay) {
        engine?.unlockAudioForMobile();
        engine?.pause();
      }

      setAppNotice(null);
      setSettings((prev) => (prev.language === language ? prev : { ...prev, language }));
      const nextRange: ReadingRange = { startPage, endPage, label, language };
      setActiveRange(nextRange);

      let translatedMap = new Map<number, string[]>();

      // Explicit Translation-Before-Narration workflow when requested language differs from PDF language
      if (language !== targetBook.sourceLanguage) {
        setTranslationState({
          active: true,
          label: `Translating pages ${startPage}–${endPage} into ${language === 'hi' ? 'Hindi' : 'English'} before narration`,
          progress: {
            completedPages: 0,
            totalPages: endPage - startPage + 1,
            currentPageNumber: startPage,
            fromCacheCount: 0,
          },
        });

        try {
          translatedMap = await translateRangeBeforeNarration(
            targetBook,
            startPage,
            endPage,
            language,
            (progress) => {
              setTranslationState({
                active: true,
                label: `Translating pages ${startPage}–${endPage} into ${language === 'hi' ? 'Hindi' : 'English'} before narration`,
                progress,
              });
            },
            abortCtrl.signal
          );
          // Merge into live translated page map for UI display
          setTranslatedPagesMap((prev) => {
            const merged = new Map(prev);
            translatedMap.forEach((paras, pNum) => merged.set(pNum, paras));
            return merged;
          });
        } catch (err: any) {
          setTranslationState(null);
          if (err?.name === 'AbortError') return false;
          setAppNotice({
            type: 'error',
            text:
              (err?.message || 'Translation failed before narration could start.') +
              ' Showing original pages so you can keep reading.',
          });
          // Fall back to loading original-language segments (paused) so pages remain interactive
          const fallbackSegments = buildNarrationSegments(
            targetBook,
            startPage,
            endPage,
            targetBook.sourceLanguage
          );
          if (fallbackSegments.length > 0) {
            const fbStart = opts.resumePageNumber
              ? Math.max(
                  0,
                  fallbackSegments.findIndex((s) => s.pageNumber >= opts.resumePageNumber!)
                )
              : 0;
            setCurrentPage(fallbackSegments[fbStart].pageNumber);
            setCurrentParagraphIdx(fallbackSegments[fbStart].paragraphIndex);
            engine?.setBookMeta({
              title: targetBook.title,
              author: targetBook.author,
              coverDataUrl: targetBook.coverDataUrl,
            });
            engine?.loadSegments(fallbackSegments, fbStart, false);
          }
          return false;
        } finally {
          setTranslationState(null);
        }
      } else {
        // Load any existing cached translations for reference if switching back
        const pageNums: number[] = [];
        for (let p = startPage; p <= endPage; p++) pageNums.push(p);
        const cached = await getCachedTranslations(targetBook.id, 'hi', pageNums);
        if (cached.size > 0) {
          setTranslatedPagesMap((prev) => {
            const merged = new Map(prev);
            cached.forEach((paras, pNum) => merged.set(pNum, paras));
            return merged;
          });
        }
      }

      const segments = buildNarrationSegments(
        targetBook,
        startPage,
        endPage,
        language,
        language !== targetBook.sourceLanguage ? translatedMap : undefined
      );

      if (segments.length === 0) {
        setAppNotice({
          type: 'error',
          text: `Pages ${startPage}–${endPage} had no extractable text to narrate.`,
        });
        return false;
      }

      let initialIdx = 0;
      if (opts.resumePageNumber) {
        const found = segments.findIndex(
          (s) =>
            s.pageNumber === opts.resumePageNumber &&
            s.paragraphIndex >= (opts.resumeParagraphIndex ?? 0)
        );
        if (found >= 0) initialIdx = found;
      }

      const firstSeg = segments[initialIdx];
      setCurrentPage(firstSeg.pageNumber);
      setCurrentParagraphIdx(firstSeg.paragraphIndex);
      engine?.setBookMeta({
        title: targetBook.title,
        author: targetBook.author,
        coverDataUrl: targetBook.coverDataUrl,
      });
      engine?.loadSegments(segments, initialIdx, autoPlay);

      await persistBookmark(
        targetBook,
        firstSeg.pageNumber,
        firstSeg.paragraphIndex,
        initialIdx,
        language,
        nextRange
      );

      return true;
    },
    [persistBookmark]
  );

  // Open an existing saved book from IndexedDB and restore exact bookmark
  const openBookFromLibrary = useCallback(
    async (bookId: string) => {
      const loaded = await getBook(bookId);
      if (!loaded) return;
      engineRef.current?.stop();
      setLastActiveBookId(bookId);
      const now = Date.now();
      void touchBookOpened(bookId);
      setLibrary((prev) =>
        prev
          .map((item) => (item.id === bookId ? { ...item, lastOpenedAt: now } : item))
          .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)
      );
      setBook(loaded);
      setTranslatedPagesMap(new Map());
      setAssistantMessages([]);
      setAppNotice(null);

      const bm = loaded.bookmark;
      const safePage = Math.max(1, Math.min(loaded.totalPages, bm.pageNumber || 1));
      setCurrentPage(safePage);
      setCurrentParagraphIdx(Math.max(0, bm.paragraphIndex || 0));

      const startPage = bm.range ? bm.range.startPage : safePage;
      const endPage = bm.range
        ? bm.range.endPage
        : Math.min(loaded.totalPages, safePage + 9);
      const label = bm.range
        ? bm.range.label
        : `Pages ${startPage}–${endPage}`;

      setActiveTab('player');
      await prepareAndPlayRange({
        targetBook: loaded,
        startPage,
        endPage,
        language: bm.language || loaded.sourceLanguage,
        label,
        autoPlay: false,
        resumePageNumber: safePage,
        resumeParagraphIndex: bm.paragraphIndex || 0,
      });
    },
    [prepareAndPlayRange]
  );

  // Load saved library on startup and automatically restore the last opened book
  useEffect(() => {
    if (hasAutoRestoredRef.current) return;
    hasAutoRestoredRef.current = true;

    void (async () => {
      void requestPersistentStorage();
      void pruneAudioCache();
      const items = await listBooks();
      setLibrary(items);

      if (items.length > 0 && !bookRef.current) {
        const lastId = getLastActiveBookId();
        const target = (lastId && items.find((b) => b.id === lastId)) || items[0];
        if (target) {
          await openBookFromLibrary(target.id);
        }
      }
    })();
  }, [openBookFromLibrary]);

  // Parse & save a newly uploaded PDF file (or reopen existing saved book with bookmark intact)
  const handleSelectPdfFile = useCallback(
    async (file: File) => {
      setAppNotice(null);
      try {
        const existing = await findExistingBookByFile(file.name, file.size);
        if (existing) {
          await openBookFromLibrary(existing.id);
          return;
        }
        setActiveTab('library');
        const parsed = await parsePdfFile(file, (prog) => setParseProgress(prog));
        await saveBook(parsed);
        const updatedList = await listBooks();
        setLibrary(updatedList);
        setParseProgress(null);
        await openBookFromLibrary(parsed.id);
      } catch (err: any) {
        setParseProgress(null);
        setAppNotice({
          type: 'error',
          text: err?.message || 'Could not read that PDF file. Make sure it contains selectable text.',
        });
      }
    },
    [openBookFromLibrary]
  );

  const handleLoadSampleBook = useCallback(async () => {
    const sampleFile = createSampleBookPdfFile();
    await handleSelectPdfFile(sampleFile);
  }, [handleSelectPdfFile]);

  const handleDeleteBook = useCallback(
    async (bookId: string) => {
      await deleteBook(bookId);
      if (getLastActiveBookId() === bookId) {
        setLastActiveBookId(null);
      }
      setLibrary((prev) => prev.filter((b) => b.id !== bookId));
      if (bookRef.current?.id === bookId) {
        engineRef.current?.stop();
        setBook(null);
        setActiveRange(null);
      }
    },
    []
  );

  /**
   * Execute a canonical ParsedBookCommand (used by both Text Commands and Gemini Live tool calls)
   */
  const executeParsedCommand = useCallback(
    async (
      cmd: ParsedBookCommand,
      source: 'text' | 'voice'
    ): Promise<{ ok: boolean; detail: string }> => {
      const curBook = bookRef.current;
      const engine = engineRef.current;
      if (!curBook || !engine) {
        return { ok: false, detail: 'No book is open yet.' };
      }

      if (cmd.intent === 'clarify') {
        appendAssistantMessage({
          role: 'assistant',
          source,
          text: cmd.reply,
          language: cmd.language,
          meta: 'Assistant',
          canSpeak: true,
        });
        return { ok: true, detail: cmd.reply };
      }

      if (cmd.intent === 'read_range') {
        const s = Math.max(1, Math.min(curBook.totalPages, cmd.startPage));
        const e = Math.max(s, Math.min(curBook.totalPages, cmd.endPage));
        const chapter =
          typeof cmd.chapterIndex === 'number' && curBook.chapters[cmd.chapterIndex]
            ? curBook.chapters[cmd.chapterIndex]
            : null;
        const label = chapter
          ? `${chapter.title} (Pages ${s}–${e})`
          : s === e
            ? `Page ${s}`
            : `Pages ${s}–${e}`;

        appendAssistantMessage({
          role: 'assistant',
          source,
          text: cmd.reply,
          language: cmd.language,
          meta:
            cmd.language !== curBook.sourceLanguage
              ? `Translation-before-narration · ${label}`
              : `Book narration · ${label}`,
        });

        // Disconnect Live voice if active so book narration owns audio cleanly
        if (source === 'voice' && liveClientRef.current?.isActive()) {
          setTimeout(() => liveClientRef.current?.disconnect(), 1400);
        }

        const ok = await prepareAndPlayRange({
          targetBook: curBook,
          startPage: s,
          endPage: e,
          language: cmd.language,
          label,
          autoPlay: true,
        });
        return {
          ok,
          detail: ok
            ? `Now narrating ${label} in ${cmd.language === 'hi' ? 'Hindi' : 'English'}.`
            : 'Could not start narration for that page range.',
        };
      }

      if (cmd.intent === 'summarize_range') {
        const s = Math.max(1, Math.min(curBook.totalPages, cmd.startPage));
        const e = Math.max(s, Math.min(curBook.totalPages, cmd.endPage));
        const rangeLabel = s === e ? `Page ${s}` : `Pages ${s}–${e}`;

        engine.pause();
        const { summary } = await summarizeBookPages({
          book: curBook,
          startPage: s,
          endPage: e,
          targetLanguage: cmd.language,
          rangeLabel,
        });

        appendAssistantMessage({
          role: 'assistant',
          source,
          text: summary,
          language: cmd.language,
          meta: `Summary · ${rangeLabel} (${cmd.language === 'hi' ? 'Hindi' : 'English'})`,
          canSpeak: true,
        });

        if (cmd.readAloud && source === 'text') {
          void engine.speakAssistantText(summary, cmd.language, {
            resumeBookAfter: cmd.resumeAfter,
          });
        }
        return { ok: true, detail: summary };
      }

      if (cmd.intent === 'explain_passage') {
        const pNum = Math.max(1, Math.min(curBook.totalPages, cmd.pageNumber || currentPageRef.current));
        const page = curBook.pages[pNum - 1];
        const paraIdx = Math.min(
          Math.max(0, currentParagraphRef.current),
          Math.max(0, (page?.paragraphs.length || 1) - 1)
        );
        const targetPara = page?.paragraphs[paraIdx] || page?.text.slice(0, 600) || '';

        engine.pause();
        const { explanation } = await explainBookPassage({
          book: curBook,
          pageNumber: pNum,
          paragraph: targetPara,
          targetLanguage: cmd.language,
          simplicity: cmd.simplicity,
        });

        appendAssistantMessage({
          role: 'assistant',
          source,
          text: explanation,
          language: cmd.language,
          meta: `Explanation · Page ${pNum}, Paragraph ${paraIdx + 1}`,
          canSpeak: true,
        });

        if (cmd.readAloud && source === 'text') {
          void engine.speakAssistantText(explanation, cmd.language, {
            resumeBookAfter: cmd.resumeAfter,
          });
        }
        return { ok: true, detail: explanation };
      }

      if (cmd.intent === 'answer_question') {
        engine.pause();
        const { answer, pagesUsed, sources, usedWebSearch } = await answerBookQuestion({
          book: curBook,
          question: cmd.question,
          currentPage: currentPageRef.current,
          currentParagraphIndex: currentParagraphRef.current,
          targetLanguage: cmd.language,
        });

        appendAssistantMessage({
          role: 'assistant',
          source,
          text: answer,
          language: cmd.language,
          meta: usedWebSearch
            ? `Researched · Web & Book (Page ${currentPageRef.current})`
            : `Book Q&A · Pages ${pagesUsed.join(', ')}`,
          canSpeak: true,
          sources,
          usedWebSearch,
        });

        if (cmd.readAloud && source === 'text') {
          void engine.speakAssistantText(answer, cmd.language, {
            resumeBookAfter: cmd.resumeAfter,
          });
        }
        return { ok: true, detail: answer };
      }

      if (cmd.intent === 'playback_control') {
        if (cmd.control === 'pause') {
          engine.pause();
        } else if (cmd.control === 'stop') {
          engine.stop();
        } else if (cmd.control === 'resume') {
          const targetLang = cmd.language || settingsRef.current.language;
          if (targetLang !== settingsRef.current.language) {
            const end = activeRangeRef.current?.endPage ?? Math.min(curBook.totalPages, currentPageRef.current + 9);
            await prepareAndPlayRange({
              targetBook: curBook,
              startPage: currentPageRef.current,
              endPage: Math.max(currentPageRef.current, end),
              language: targetLang,
              label: `Pages ${currentPageRef.current}–${Math.max(currentPageRef.current, end)}`,
              autoPlay: true,
              resumePageNumber: currentPageRef.current,
              resumeParagraphIndex: currentParagraphRef.current,
            });
          } else {
            if (source === 'voice' && liveClientRef.current?.isActive()) {
              setTimeout(() => liveClientRef.current?.disconnect(), 1000);
            }
            await engine.resume();
          }
        } else if (cmd.control === 'switch_language') {
          const targetLang = cmd.language || 'en';
          const end = activeRangeRef.current?.endPage ?? Math.min(curBook.totalPages, currentPageRef.current + 9);
          await prepareAndPlayRange({
            targetBook: curBook,
            startPage: currentPageRef.current,
            endPage: Math.max(currentPageRef.current, end),
            language: targetLang,
            label: `Pages ${currentPageRef.current}–${Math.max(currentPageRef.current, end)}`,
            autoPlay: true,
            resumePageNumber: currentPageRef.current,
            resumeParagraphIndex: currentParagraphRef.current,
          });
        } else if (cmd.control === 'prev_page' || cmd.control === 'next_page' || cmd.control === 'goto_page') {
          const targetPage =
            cmd.control === 'goto_page'
              ? Math.max(1, Math.min(curBook.totalPages, cmd.pageNumber || currentPageRef.current))
              : cmd.control === 'prev_page'
                ? Math.max(1, currentPageRef.current - 1)
                : Math.min(curBook.totalPages, currentPageRef.current + 1);

          const jumped = await engine.jumpToPage(targetPage, true);
          if (!jumped) {
            await prepareAndPlayRange({
              targetBook: curBook,
              startPage: targetPage,
              endPage: Math.min(curBook.totalPages, targetPage + 9),
              language: settingsRef.current.language,
              label: `Pages ${targetPage}–${Math.min(curBook.totalPages, targetPage + 9)}`,
              autoPlay: true,
            });
          }
        }

        appendAssistantMessage({
          role: 'assistant',
          source,
          text: cmd.reply,
          language: cmd.language || settingsRef.current.language,
          meta: 'Playback control',
        });
        return { ok: true, detail: cmd.reply };
      }

      return { ok: true, detail: 'Done.' };
    },
    [appendAssistantMessage, prepareAndPlayRange]
  );

  // Handle text command submission
  const handleSubmitTextCommand = useCallback(
    async (commandText: string) => {
      const curBook = bookRef.current;
      if (!curBook) {
        setAppNotice({ type: 'info', text: 'Open a PDF book first to issue reading commands.' });
        return;
      }

      engineRef.current?.unlockAudioForMobile();
      setIsProcessingCommand(true);
      setAppNotice(null);
      appendAssistantMessage({
        role: 'user',
        source: 'text',
        text: commandText,
      });

      try {
        const parsed = await parseNaturalCommand({
          command: commandText,
          book: curBook,
          currentPage: currentPageRef.current,
          currentLanguage: settingsRef.current.language,
          isPlaying: engineRef.current?.isPlayingOrBuffering() || false,
        });
        await executeParsedCommand(parsed, 'text');
      } catch (err: any) {
        appendAssistantMessage({
          role: 'assistant',
          source: 'text',
          text: err?.message || 'Could not process that command. Please try again.',
          meta: 'Error',
        });
      } finally {
        setIsProcessingCommand(false);
      }
    },
    [appendAssistantMessage, executeParsedCommand]
  );

  // Bridge Gemini Live tool calls directly to executeParsedCommand
  const handleLiveToolCall = useCallback(
    async (call: LiveToolCallEvent): Promise<Record<string, any>> => {
      const curBook = bookRef.current;
      if (!curBook) return { ok: false, error: 'No book loaded.' };

      const args = call.args || {};
      const lang: LanguageCode = args.language === 'hi' ? 'hi' : 'en';

      if (call.name === 'read_pages') {
        const startPage = Number(args.startPage) || currentPageRef.current;
        const endPage = Number(args.endPage) || startPage;
        return executeParsedCommand(
          {
            intent: 'read_range',
            startPage,
            endPage,
            language: lang,
            translateFirst: Boolean(args.translateFirst || lang !== curBook.sourceLanguage),
            chapterIndex: typeof args.chapterIndex === 'number' ? args.chapterIndex : null,
            reply:
              lang === 'hi'
                ? `पृष्ठ ${startPage} से ${endPage} तक हिन्दी में अनुवाद और वाचन शुरू किया जा रहा है।`
                : `Preparing pages ${startPage} to ${endPage} in English.`,
          },
          'voice'
        );
      }

      if (call.name === 'control_playback') {
        const ctrl = args.control || 'pause';
        return executeParsedCommand(
          {
            intent: 'playback_control',
            control: ctrl,
            pageNumber: args.pageNumber ? Number(args.pageNumber) : null,
            language: args.language === 'hi' ? 'hi' : args.language === 'en' ? 'en' : null,
            reply: `Executed ${ctrl.replace('_', ' ')}.`,
          },
          'voice'
        );
      }

      if (call.name === 'summarize_pages') {
        const startPage = Number(args.startPage) || Math.max(1, currentPageRef.current - 5);
        const endPage = Number(args.endPage) || currentPageRef.current;
        const result = await executeParsedCommand(
          {
            intent: 'summarize_range',
            startPage,
            endPage,
            language: lang,
            readAloud: false, // Live model itself will speak the returned summary naturally
            resumeAfter: Boolean(args.resumeAfter),
            reply: '',
          },
          'voice'
        );
        return { summary: result.detail };
      }

      if (call.name === 'explain_current_passage') {
        const result = await executeParsedCommand(
          {
            intent: 'explain_passage',
            pageNumber: currentPageRef.current,
            language: lang,
            simplicity: args.simplicity === 'detailed' ? 'detailed' : 'simple',
            readAloud: false, // Live model speaks the returned explanation
            resumeAfter: Boolean(args.resumeAfter),
            reply: '',
          },
          'voice'
        );
        return { explanation: result.detail };
      }

      if (call.name === 'answer_book_question') {
        const spokenQ = String(args.question || '').trim();
        if (spokenQ) {
          appendAssistantMessage({
            role: 'user',
            source: 'voice',
            text: spokenQ,
            meta: 'Voice question',
          });
        }
        const result = await executeParsedCommand(
          {
            intent: 'answer_question',
            question: spokenQ,
            language: lang,
            readAloud: false, // Live model speaks the answer
            resumeAfter: Boolean(args.resumeAfter),
            reply: '',
          },
          'voice'
        );
        return { answer: result.detail };
      }

      return { ok: false, error: `Unknown tool ${call.name}` };
    },
    [executeParsedCommand]
  );

  // Initialize Gemini Live Voice Client
  useEffect(() => {
    const client = new GeminiLiveVoiceClient({
      onStateChange: (state, err) => {
        setLiveState(state);
        if (err) setLiveError(err);
        else if (state === 'listening' || state === 'connecting') setLiveError(null);
      },
      onInputTranscript: (text) => {
        setLiveInputPreview((prev) => (prev + ' ' + text).trim().slice(-240));
      },
      onOutputTranscript: (text) => {
        setLiveOutputPreview((prev) => (prev + ' ' + text).trim().slice(-320));
      },
      onMicLevel: (lvl) => setMicLevel(lvl),
      onToolCall: handleLiveToolCall,
    });
    liveClientRef.current = client;
    return () => {
      client.disconnect();
      liveClientRef.current = null;
    };
  }, [handleLiveToolCall]);

  const handleToggleLiveMic = useCallback(async () => {
    const client = liveClientRef.current;
    const curBook = bookRef.current;
    if (!client) return;

    if (client.isActive()) {
      client.disconnect();
      return;
    }

    if (!curBook) {
      setAppNotice({ type: 'info', text: 'Open a PDF book first to use voice commands.' });
      return;
    }

    // Pause ongoing book narration immediately when user interrupts with mic
    engineRef.current?.pause();
    engineRef.current?.stopAssistantSpeech();
    setLiveInputPreview('');
    setLiveOutputPreview('');
    setLiveError(null);

    const pageObj = curBook.pages[currentPageRef.current - 1];
    const snippet =
      pageObj?.paragraphs[currentParagraphRef.current] || pageObj?.text.slice(0, 400) || '';

    await client.connect(
      {
        bookTitle: curBook.title,
        author: curBook.author,
        currentPage: currentPageRef.current,
        totalPages: curBook.totalPages,
        currentLanguage: settingsRef.current.language,
        bookLanguage: curBook.sourceLanguage,
        chapters: curBook.chapters,
        currentParagraphSnippet: snippet,
        isPlaying: false,
      },
      settingsRef.current.voice
    );
  }, []);

  // Transport button handlers
  const handlePlayPause = async () => {
    const engine = engineRef.current;
    const curBook = bookRef.current;
    if (!engine || !curBook) return;
    engine.unlockAudioForMobile();

    if (engine.isPlayingOrBuffering()) {
      engine.pause();
    } else if (engine.getSegments().length > 0) {
      await engine.resume();
    } else {
      const safeSpan = settings.language !== curBook.sourceLanguage ? 4 : 9;
      const end = Math.min(curBook.totalPages, currentPage + safeSpan);
      await prepareAndPlayRange({
        targetBook: curBook,
        startPage: currentPage,
        endPage: end,
        language: settings.language,
        label: currentPage === end ? `Page ${currentPage}` : `Pages ${currentPage}–${end}`,
        autoPlay: true,
      });
    }
  };

  const handleStartOriginalRange = async (startPage: number, endPage: number) => {
    if (!book) return;
    await prepareAndPlayRange({
      targetBook: book,
      startPage,
      endPage,
      language: book.sourceLanguage,
      label: startPage === endPage ? `Page ${startPage}` : `Pages ${startPage}–${endPage}`,
      autoPlay: true,
    });
  };

  const handleStartTranslatedRange = async (
    startPage: number,
    endPage: number,
    targetLanguage: LanguageCode
  ) => {
    if (!book) return;
    await prepareAndPlayRange({
      targetBook: book,
      startPage,
      endPage,
      language: targetLanguage,
      label: startPage === endPage ? `Page ${startPage}` : `Pages ${startPage}–${endPage}`,
      autoPlay: true,
    });
  };

  const handleReadChapter = async (chapterIndex: number, language: LanguageCode) => {
    if (!book) return;
    const ch = book.chapters[chapterIndex];
    if (!ch) return;
    setActiveTab('player');
    await prepareAndPlayRange({
      targetBook: book,
      startPage: ch.startPage,
      endPage: ch.endPage,
      language,
      label: `${ch.title} (Pages ${ch.startPage}–${ch.endPage})`,
      autoPlay: true,
    });
  };

  const handleJumpPageDisplay = async (targetPage: number) => {
    if (!book) return;
    const clamped = Math.max(1, Math.min(book.totalPages, targetPage));
    setCurrentPage(clamped);
    setCurrentParagraphIdx(0);
    const engine = engineRef.current;
    const wasPlaying = engine?.isPlayingOrBuffering() || false;
    const jumped = await engine?.jumpToPage(clamped, wasPlaying);
    if (!jumped) {
      await prepareAndPlayRange({
        targetBook: book,
        startPage: clamped,
        endPage: Math.min(book.totalPages, clamped + 9),
        language: settings.language,
        label: `Pages ${clamped}–${Math.min(book.totalPages, clamped + 9)}`,
        autoPlay: wasPlaying,
      });
    }
  };

  const handleClickParagraph = async (paragraphIndex: number) => {
    if (!book || !engineRef.current) return;
    engineRef.current.unlockAudioForMobile();
    const segments = engineRef.current.getSegments();
    const targetIdx = segments.findIndex(
      (s) =>
        s.pageNumber === currentPage &&
        paragraphIndex >= s.paragraphIndex &&
        paragraphIndex <= (s.endParagraphIndex ?? s.paragraphIndex)
    );
    if (targetIdx >= 0) {
      await engineRef.current.playIndex(targetIdx);
    } else {
      await prepareAndPlayRange({
        targetBook: book,
        startPage: currentPage,
        endPage: Math.min(book.totalPages, currentPage + 4),
        language: settings.language,
        label: `Pages ${currentPage}–${Math.min(book.totalPages, currentPage + 4)}`,
        autoPlay: true,
        resumePageNumber: currentPage,
        resumeParagraphIndex: paragraphIndex,
      });
    }
  };

  const cycleSpeed = () => {
    const idx = SPEEDS.findIndex((s) => Math.abs(s - settings.speed) < 0.01);
    const next = SPEEDS[(idx + 1) % SPEEDS.length];
    setSettings((prev) => ({ ...prev, speed: next }));
  };

  const activePageObj = useMemo(() => {
    if (!book) return null;
    return book.pages[currentPage - 1] || book.pages[0] || null;
  }, [book, currentPage]);

  const currentTranslatedParagraphs = translatedPagesMap.get(currentPage);

  const displayedPageParagraphs = useMemo(() => {
    const raw = activePageObj?.paragraphs ?? [];
    return raw.map((origPara, idx) => {
      const translatedPara = currentTranslatedParagraphs?.[idx];
      return settings.language === 'hi' && translatedPara ? translatedPara : origPara;
    });
  }, [activePageObj, currentTranslatedParagraphs, settings.language]);

  const activeReadAlong = useMemo(
    () =>
      resolveActiveReadAlongLocation({
        pageNumber: currentPage,
        displayedParagraphs: displayedPageParagraphs,
        activeSegment: engineSnap.currentSegment,
        currentTime: engineSnap.currentTime,
        duration: engineSnap.duration,
      }),
    [
      currentPage,
      displayedPageParagraphs,
      engineSnap.currentSegment,
      engineSnap.currentTime,
      engineSnap.duration,
    ]
  );

  const progressPercent =
    engineSnap.totalSegments > 0
      ? Math.round(((engineSnap.segmentIndex + 1) / engineSnap.totalSegments) * 100)
      : book
        ? Math.round((currentPage / Math.max(1, book.totalPages)) * 100)
        : 0;

  const isPlaying = engineSnap.status === 'playing';
  const isBuffering = engineSnap.status === 'buffering';
  const isLiveActive =
    liveState === 'connecting' || liveState === 'listening' || liveState === 'speaking';

  return (
    <div className="min-h-screen flex flex-col bg-[#FFF1E5] dark:bg-[#1A1513] text-[#1A1817] dark:text-[#FFF1E5]">
      {/* Hidden global PDF file picker */}
      <input
        ref={topFileInputRef}
        type="file"
        accept="application/pdf,.pdf"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) {
            void handleSelectPdfFile(f);
            e.target.value = '';
          }
        }}
        className="hidden"
      />

      {/* Top Bar: Strict 3-Zone Contract (56px height) */}
      <header className="sticky top-0 z-30 h-14 border-b border-[#DFC7B2] dark:border-[#3B302B] bg-[#FFF1E5]/92 dark:bg-[#1A1513]/92 backdrop-blur-md">
        <div className="max-w-7xl mx-auto h-full px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-8">
          {/* Zone 1: Single-element Brand Wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab(book ? 'player' : 'library')}
            className="font-serif text-xl font-semibold tracking-tight text-[#1A1817] dark:text-[#FFF1E5] whitespace-nowrap shrink-0 cursor-pointer"
          >
            Kahaanibaaz
          </button>

          {/* Zone 2: Clean Single-Line Nav Links (Desktop) */}
          <nav className="hidden lg:flex items-center gap-7 text-sm font-medium">
            {(
              [
                { id: 'player', label: 'Listen' },
                { id: 'library', label: 'Library' },
                { id: 'chapters', label: 'Chapters' },
                { id: 'audio', label: 'Audio' },
                { id: 'settings', label: 'Settings' },
              ] as { id: NavTab; label: string }[]
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer border-b-2 inline-flex items-center gap-1.5 ${
                  activeTab === item.id
                    ? 'border-[#990F3D] dark:border-[#F07A9E] text-[#1A1817] dark:text-[#FFF1E5]'
                    : 'border-transparent text-[#66605C] dark:text-[#A59487] hover:text-[#1A1817] dark:hover:text-[#FFF1E5]'
                }`}
              >
                <span>{item.label}</span>
                {item.id === 'settings' && !hasApiKey && (
                  <span
                    aria-label="API key required"
                    className="w-2 h-2 rounded-full bg-[#B45309] dark:bg-amber-400"
                  />
                )}
              </button>
            ))}
          </nav>

          {/* Zone 3: 1 Primary Action */}
          <div className="shrink-0">
            <button
              type="button"
              onClick={() => setIsDriveModalOpen(true)}
              className="min-h-[40px] px-4 py-2 rounded-xl bg-[#990F3D] hover:bg-[#7D0C31] dark:bg-[#C42B5B] dark:hover:bg-[#D63B6C] text-[#FFF7F0] text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileUp className="w-3.5 h-3.5" />
              Open Book
            </button>
          </div>
        </div>
      </header>

      {/* Missing Gemini API Key Banner */}
      {!hasApiKey && activeTab !== 'settings' && (
        <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 pt-3">
          <div className="rounded-xl px-4 py-2.5 text-xs flex flex-wrap items-center justify-between gap-3 border bg-[#FEF3E2] dark:bg-amber-950/35 border-[#F0D1A1] dark:border-amber-900/60 text-[#7A470E] dark:text-amber-200">
            <span className="inline-flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-[#B45309] dark:text-amber-400" />
              <span>
                No Gemini API key is saved in this browser. Paste your own key in Settings to use
                AI voices, translation, and Q&amp;A.
              </span>
            </span>
            <button
              type="button"
              onClick={() => setActiveTab('settings')}
              className="px-3 py-1.5 rounded-lg bg-[#990F3D] hover:bg-[#7D0C31] dark:bg-[#C42B5B] text-[#FFF7F0] text-xs font-medium shrink-0 cursor-pointer"
            >
              Open Settings
            </button>
          </div>
        </div>
      )}

      {/* Non-blocking Notice Banner */}
      {appNotice && (
        <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 pt-3">
          <div
            className={`rounded-xl px-4 py-2.5 text-xs flex items-center justify-between gap-3 border ${
              appNotice.type === 'error'
                ? 'bg-[#FCE8E6] dark:bg-red-950/35 border-[#E6B8B3] dark:border-red-900/60 text-[#8A1C1C] dark:text-red-200'
                : 'bg-[#F2DFCE] dark:bg-[#2E241F] border-[#DFC7B2] dark:border-[#4A3D36] text-[#33302E] dark:text-[#F2E3D5]'
            }`}
          >
            <span>{appNotice.text}</span>
            <div className="flex items-center gap-3 shrink-0">
              {!hasApiKey && (
                <button
                  type="button"
                  onClick={() => setActiveTab('settings')}
                  className="font-semibold underline cursor-pointer"
                >
                  Open Settings
                </button>
              )}
              <button
                type="button"
                onClick={() => setAppNotice(null)}
                className="font-medium underline cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Area (padded for mobile bottom nav) */}
      <main className="flex-1 pb-24 lg:pb-12">
        {activeTab === 'library' && (
          <LibraryView
            books={library}
            activeBookId={book?.id ?? null}
            parseProgress={parseProgress}
            isDriveConnected={Boolean(driveAccessToken)}
            onOpenGoogleDrive={() => setIsDriveModalOpen(true)}
            onSelectPdfFile={handleSelectPdfFile}
            onLoadSampleBook={handleLoadSampleBook}
            onOpenBook={openBookFromLibrary}
            onDeleteBook={handleDeleteBook}
          />
        )}

        {activeTab === 'chapters' && (
          <ChaptersView
            book={book}
            currentPage={currentPage}
            onReadChapter={handleReadChapter}
          />
        )}

        {activeTab === 'audio' && (
          <AudioSettingsView settings={settings} onChange={setSettings} />
        )}

        {activeTab === 'settings' && <SettingsView hasApiKey={hasApiKey} />}

        {activeTab === 'player' && (
          <>
            {!book ? (
              <LibraryView
                books={library}
                activeBookId={null}
                parseProgress={parseProgress}
                isDriveConnected={Boolean(driveAccessToken)}
                onOpenGoogleDrive={() => setIsDriveModalOpen(true)}
                onSelectPdfFile={handleSelectPdfFile}
                onLoadSampleBook={handleLoadSampleBook}
                onOpenBook={openBookFromLibrary}
                onDeleteBook={handleDeleteBook}
              />
            ) : (
              <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-5 lg:py-7 space-y-5">
                {/* Crystal-Clear 2-Option Mode & Page Range Picker */}
                <ListeningModePanel
                  book={book}
                  currentPage={currentPage}
                  activeRange={activeRange}
                  activeLanguage={settings.language}
                  isTranslating={Boolean(translationState?.active)}
                  isPlaying={isPlaying}
                  onStartOriginalRange={(s, e) => void handleStartOriginalRange(s, e)}
                  onStartTranslatedRange={(s, e, lang) =>
                    void handleStartTranslatedRange(s, e, lang)
                  }
                />

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                  {/* LEFT COLUMN: Flagship Audiobook Player Stage (Sticky on Desktop) */}
                  <aside className="lg:col-span-5 xl:col-span-4 lg:sticky lg:top-20">
                    <div className="rounded-3xl bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#E3CCB8] dark:border-[#3B302B] p-6 sm:p-7 shadow-[0_4px_20px_rgba(51,48,46,0.06)] space-y-6">
                      {/* Centered Hero Cover Art with Soft Ambient Depth */}
                      <div className="relative flex flex-col items-center text-center pt-1">
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute top-2 w-40 h-48 rounded-full bg-[#990F3D]/12 dark:bg-[#E05A80]/15 blur-2xl"
                        />
                        <div className="relative z-10">
                          <BookCover
                            coverDataUrl={book.coverDataUrl}
                            title={book.title}
                            author={book.author}
                            size="xl"
                          />
                        </div>

                        <div className="mt-5 space-y-1.5 max-w-xs">
                          <h1 className="font-serif text-xl sm:text-2xl font-semibold text-[#1A1817] dark:text-[#FFF1E5] leading-snug line-clamp-2">
                            {book.title}
                          </h1>
                          <p className="text-xs text-[#66605C] dark:text-[#B8A89B] truncate">
                            {activePageObj?.chapterTitle || 'Full Book'}
                          </p>
                          <p className="text-xs font-mono tabular-nums text-[#990F3D] dark:text-[#F07A9E] pt-0.5">
                            Page {currentPage} of {book.totalPages} ·{' '}
                            {settings.language === 'hi' ? 'Hindi' : 'English'}
                          </p>
                        </div>
                      </div>

                      {/* Translation-Before-Narration Live Progress */}
                      {translationState?.active && (
                        <div className="rounded-xl p-3.5 bg-[#F2DFCE] dark:bg-[#312621] border border-[#DFC7B2] dark:border-[#4D3C35] space-y-2">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-medium text-[#1A1817] dark:text-[#FFF1E5] inline-flex items-center gap-1.5">
                              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0 text-[#990F3D] dark:text-[#F07A9E]" />
                              {translationState.label}
                            </span>
                            <button
                              type="button"
                              onClick={() => translationAbortRef.current?.abort()}
                              className="text-[#990F3D] dark:text-[#F07A9E] underline shrink-0 cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                          <div className="h-1.5 rounded-full bg-[#E3CCB8] dark:bg-[#4A3B34] overflow-hidden">
                            <div
                              className="h-full bg-[#990F3D] dark:bg-[#E05A80] transition-[width] duration-200"
                              style={{
                                width: `${Math.max(
                                  8,
                                  Math.round(
                                    (translationState.progress.completedPages /
                                      Math.max(1, translationState.progress.totalPages)) *
                                      100
                                  )
                                )}%`,
                              }}
                            />
                          </div>
                          <p className="text-[11px] font-mono tabular-nums text-[#66605C] dark:text-[#C9B7A8]">
                            {translationState.progress.completedPages} /{' '}
                            {translationState.progress.totalPages} pages translated
                          </p>
                        </div>
                      )}

                      {/* Playback Error Surface */}
                      {engineSnap.errorMessage && (
                        <div className="rounded-xl p-3 bg-[#FCE8E6] dark:bg-red-950/35 border border-[#E6B8B3] dark:border-red-900/50 text-xs text-[#8A1C1C] dark:text-red-300 flex items-center justify-between gap-2">
                          <span>{engineSnap.errorMessage}</span>
                          {!hasApiKey ? (
                            <button
                              type="button"
                              onClick={() => setActiveTab('settings')}
                              className="font-medium underline shrink-0 cursor-pointer"
                            >
                              Settings
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => void engineRef.current?.playIndex(engineSnap.segmentIndex)}
                              className="font-medium underline inline-flex items-center gap-1 shrink-0 cursor-pointer"
                            >
                              <RotateCcw className="w-3 h-3" />
                              Retry
                            </button>
                          )}
                        </div>
                      )}

                      {/* Scrubber & Buffer Readiness */}
                      <div className="space-y-2">
                        <input
                          type="range"
                          min={0}
                          max={Math.max(0, engineSnap.totalSegments - 1)}
                          value={engineSnap.segmentIndex}
                          disabled={engineSnap.totalSegments <= 1}
                          onChange={(e) => {
                            const idx = Number(e.target.value);
                            void engineRef.current?.playIndex(idx);
                          }}
                          aria-label="Playback segment progress"
                          className="w-full accent-[#990F3D] dark:accent-[#E05A80] h-1.5 cursor-pointer"
                        />
                        <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-[#66605C] dark:text-[#A59487]">
                          <span>
                            Part {Math.min(engineSnap.totalSegments, engineSnap.segmentIndex + 1)} /{' '}
                            {engineSnap.totalSegments}
                          </span>
                          <span>
                            {isBuffering
                              ? 'Starting stream...'
                              : engineSnap.bufferedSecondsAhead >= 60
                                ? `${(engineSnap.bufferedSecondsAhead / 60).toFixed(1)} min ready${engineSnap.isBufferingAhead ? ' · buffering...' : ''}`
                                : engineSnap.isBufferingAhead
                                  ? engineSnap.bufferedSecondsAhead >= 15
                                    ? `${engineSnap.bufferedSecondsAhead}s ready · buffering...`
                                    : 'Buffering in background...'
                                  : engineSnap.bufferedSecondsAhead >= 15
                                    ? `${engineSnap.bufferedSecondsAhead}s ready ahead`
                                    : `${progressPercent}%`}
                          </span>
                        </div>
                      </div>

                      {/* Primary Transport Controls */}
                      <div className="flex items-center justify-between gap-2 px-1">
                        <button
                          type="button"
                          onClick={() => engineRef.current?.stop()}
                          aria-label="Stop narration"
                          className="min-h-[44px] min-w-[44px] rounded-full hover:bg-[#F2DFCE] dark:hover:bg-[#312824] text-[#66605C] dark:text-[#A59487] inline-flex items-center justify-center transition-colors cursor-pointer"
                        >
                          <Square className="w-4 h-4 fill-current" />
                        </button>

                        <button
                          type="button"
                          onClick={() => void engineRef.current?.skipPrevious()}
                          aria-label="Skip back"
                          className="min-h-[48px] min-w-[48px] rounded-full hover:bg-[#F2DFCE] dark:hover:bg-[#312824] text-[#1A1817] dark:text-[#FFF1E5] inline-flex items-center justify-center transition-colors cursor-pointer"
                        >
                          <SkipBack className="w-5 h-5" />
                        </button>

                        <button
                          type="button"
                          onClick={handlePlayPause}
                          disabled={Boolean(translationState?.active)}
                          aria-label={isPlaying ? 'Pause narration' : 'Play narration'}
                          className="h-16 w-16 rounded-full bg-[#990F3D] hover:bg-[#7D0C31] dark:bg-[#C42B5B] dark:hover:bg-[#D63B6C] text-[#FFF7F0] shadow-lg shadow-[#990F3D]/25 dark:shadow-black/50 inline-flex items-center justify-center transition-transform active:scale-95 cursor-pointer disabled:opacity-50"
                        >
                          {isBuffering ? (
                            <Loader2 className="w-7 h-7 animate-spin" />
                          ) : isPlaying ? (
                            <Pause className="w-7 h-7 fill-current" />
                          ) : (
                            <Play className="w-7 h-7 fill-current ml-0.5" />
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() => void engineRef.current?.skipNext()}
                          aria-label="Skip forward"
                          className="min-h-[48px] min-w-[48px] rounded-full hover:bg-[#F2DFCE] dark:hover:bg-[#312824] text-[#1A1817] dark:text-[#FFF1E5] inline-flex items-center justify-center transition-colors cursor-pointer"
                        >
                          <SkipForward className="w-5 h-5" />
                        </button>

                        <button
                          type="button"
                          onClick={handleToggleLiveMic}
                          aria-label={isLiveActive ? 'Stop voice command' : 'Speak voice command'}
                          title="Voice Commands (English / Hindi)"
                          className={`min-h-[44px] min-w-[44px] rounded-full inline-flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
                            isLiveActive
                              ? 'bg-[#B91C1C] hover:bg-[#991B1B] text-white'
                              : 'hover:bg-[#F2DFCE] dark:hover:bg-[#312824] text-[#33302E] dark:text-[#E6D6C8]'
                          }`}
                        >
                          {liveState === 'connecting' ? (
                            <Loader2 className="w-5 h-5 animate-spin" />
                          ) : isLiveActive ? (
                            <MicOff className="w-5 h-5" />
                          ) : (
                            <Mic className="w-5 h-5" />
                          )}
                        </button>
                      </div>

                      {/* Player Utility Dock: Male/Female Voice Selector, Speed, Night Mode */}
                      {(() => {
                        const activeVoiceObj =
                          GEMINI_VOICES.find((v) => v.id === settings.voice) || GEMINI_VOICES[0];
                        const femaleVoices = GEMINI_VOICES.filter((v) => v.gender === 'Female');
                        const maleVoices = GEMINI_VOICES.filter((v) => v.gender === 'Male');

                        const handleSelectGender = (gender: 'Female' | 'Male') => {
                          if (activeVoiceObj.gender === gender) return;
                          const pool = gender === 'Female' ? femaleVoices : maleVoices;
                          if (pool[0]) {
                            setSettings((prev) => ({ ...prev, voice: pool[0].id }));
                          }
                        };

                        return (
                          <div className="pt-4 border-t border-[#EAD7C6] dark:border-[#3B302B] space-y-2.5">
                            {/* Row 1: One-tap Female / Male switcher + Gender-labeled Voice picker */}
                            <div className="flex items-center gap-2">
                              <div
                                role="group"
                                aria-label="Narrator voice gender"
                                className="inline-flex p-0.5 rounded-xl bg-[#FFF1E5] dark:bg-[#1A1513] border border-[#D8C1AD] dark:border-[#4A3D36] shrink-0"
                              >
                                {(['Female', 'Male'] as const).map((g) => {
                                  const isSelected = activeVoiceObj.gender === g;
                                  return (
                                    <button
                                      key={g}
                                      type="button"
                                      onClick={() => handleSelectGender(g)}
                                      className={`min-h-[36px] px-2.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                                        isSelected
                                          ? 'bg-[#990F3D] dark:bg-[#C42B5B] text-[#FFF7F0] shadow-xs'
                                          : 'text-[#66605C] dark:text-[#A59487] hover:text-[#1A1817] dark:hover:text-[#FFF1E5]'
                                      }`}
                                    >
                                      {g}
                                    </button>
                                  );
                                })}
                              </div>

                              <select
                                aria-label="Narrator voice"
                                value={settings.voice}
                                onChange={(e) =>
                                  setSettings((prev) => ({ ...prev, voice: e.target.value }))
                                }
                                className="flex-1 min-w-0 min-h-[42px] px-3 rounded-xl bg-[#FFF1E5] dark:bg-[#1A1513] border border-[#D8C1AD] dark:border-[#4A3D36] text-xs font-medium text-[#1A1817] dark:text-[#FFF1E5] focus:outline-none focus:border-[#990F3D] dark:focus:border-[#E05A80] cursor-pointer"
                              >
                                <optgroup label="Female Voices">
                                  {femaleVoices.map((v) => (
                                    <option key={v.id} value={v.id}>
                                      {v.label} · Female
                                    </option>
                                  ))}
                                </optgroup>
                                <optgroup label="Male Voices">
                                  {maleVoices.map((v) => (
                                    <option key={v.id} value={v.id}>
                                      {v.label} · Male
                                    </option>
                                  ))}
                                </optgroup>
                              </select>
                            </div>

                            {/* Row 2: Speed & Theme controls */}
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={cycleSpeed}
                                className="flex-1 min-h-[40px] px-3.5 rounded-xl bg-[#FFF1E5] dark:bg-[#1A1513] border border-[#D8C1AD] dark:border-[#4A3D36] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] text-xs font-medium text-[#1A1817] dark:text-[#FFF1E5] transition-colors cursor-pointer flex items-center justify-center gap-1.5"
                              >
                                <span className="text-[#66605C] dark:text-[#A59487]">Speed</span>
                                <span className="font-mono tabular-nums font-semibold">
                                  {settings.speed.toFixed(2).replace(/\.00$/, '.0')}x
                                </span>
                              </button>

                              <button
                                type="button"
                                onClick={() =>
                                  setSettings((prev) => ({
                                    ...prev,
                                    theme: prev.theme === 'dark' ? 'light' : 'dark',
                                  }))
                                }
                                aria-label={
                                  settings.theme === 'dark'
                                    ? 'Switch to FT Pink mode'
                                    : 'Switch to dark mode'
                                }
                                className="flex-1 min-h-[40px] px-3.5 rounded-xl bg-[#FFF1E5] dark:bg-[#1A1513] border border-[#D8C1AD] dark:border-[#4A3D36] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] text-xs font-medium text-[#1A1817] dark:text-[#FFF1E5] inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                              >
                                {settings.theme === 'dark' ? (
                                  <>
                                    <Sun className="w-3.5 h-3.5" />
                                    FT Pink
                                  </>
                                ) : (
                                  <>
                                    <Moon className="w-3.5 h-3.5" />
                                    Dark
                                  </>
                                )}
                              </button>
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  </aside>

                  {/* RIGHT COLUMN: Ask Kahaanibaaz + Serene Book Page Reader */}
                  <div className="lg:col-span-7 xl:col-span-8 space-y-5 min-w-0">
                    <CommandConsole
                      messages={assistantMessages}
                      isProcessingCommand={isProcessingCommand}
                      assistantSpeaking={engineSnap.assistantSpeaking}
                      liveState={liveState}
                      liveError={liveError}
                      liveInputPreview={liveInputPreview}
                      liveOutputPreview={liveOutputPreview}
                      micLevel={micLevel}
                      currentPage={currentPage}
                      totalPages={book.totalPages}
                      onSubmitCommand={handleSubmitTextCommand}
                      onToggleLiveMic={handleToggleLiveMic}
                      onSpeakMessage={(text, lang) => {
                        engineRef.current?.unlockAudioForMobile();
                        void engineRef.current?.speakAssistantText(text, lang);
                      }}
                      onStopAssistantSpeech={() => engineRef.current?.stopAssistantSpeech()}
                      onResumeBook={() => void engineRef.current?.resume()}
                      onClearMessages={() => setAssistantMessages([])}
                    />

                    {/* Immersive Synced Book Reader */}
                    <section className="rounded-3xl bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#E3CCB8] dark:border-[#3B302B] shadow-[0_2px_12px_rgba(51,48,46,0.05)] overflow-hidden">
                      {/* Page Header Bar */}
                      <div className="px-5 sm:px-7 py-4 border-b border-[#EAD7C6] dark:border-[#3B302B] flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0 flex items-center gap-2 text-xs text-[#66605C] dark:text-[#B8A89B] tabular-nums">
                          <span className="font-mono font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
                            Page {currentPage} of {book.totalPages}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="truncate">{activePageObj?.chapterTitle}</span>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {currentTranslatedParagraphs && (
                            <button
                              type="button"
                              onClick={() => setShowOriginalAlongside((v) => !v)}
                              className="min-h-[38px] px-3 rounded-lg border border-[#D8C1AD] dark:border-[#4A3D36] text-xs font-medium text-[#33302E] dark:text-[#E6D6C8] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] whitespace-nowrap cursor-pointer"
                            >
                              {showOriginalAlongside ? 'Hindi Only' : 'Show Bilingual'}
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={currentPage <= 1}
                            onClick={() => void handleJumpPageDisplay(currentPage - 1)}
                            aria-label="Previous page"
                            className="min-h-[38px] min-w-[38px] rounded-lg border border-[#D8C1AD] dark:border-[#4A3D36] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] inline-flex items-center justify-center disabled:opacity-35 cursor-pointer"
                          >
                            <ChevronLeft className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            disabled={currentPage >= book.totalPages}
                            onClick={() => void handleJumpPageDisplay(currentPage + 1)}
                            aria-label="Next page"
                            className="min-h-[38px] min-w-[38px] rounded-lg border border-[#D8C1AD] dark:border-[#4A3D36] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] inline-flex items-center justify-center disabled:opacity-35 cursor-pointer"
                          >
                            <ChevronRight className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      {/* Book Narration Text (Tap any paragraph to listen from there) */}
                      <div className="px-5 sm:px-8 py-6 sm:py-8 space-y-2.5 max-w-[72ch]">
                        {(activePageObj?.paragraphs ?? []).map((origPara, pIdx) => {
                          const translatedPara = currentTranslatedParagraphs?.[pIdx];
                          const showingHindi = settings.language === 'hi' && Boolean(translatedPara);
                          const displayText = showingHindi ? translatedPara! : origPara;

                          const isCurrentSpokenPara = activeReadAlong
                            ? activeReadAlong.paragraphIndex === pIdx
                            : currentParagraphIdx === pIdx;
                          const paraPhrases =
                            isCurrentSpokenPara && activeReadAlong
                              ? activeReadAlong.phrasesByParagraph.get(pIdx)
                              : undefined;

                          return (
                            <button
                              key={`${currentPage}_${pIdx}`}
                              type="button"
                              onClick={() => void handleClickParagraph(pIdx)}
                              className={`w-full text-left pl-4 pr-3 py-3 rounded-xl border-l-2 transition-colors cursor-pointer block ${
                                isCurrentSpokenPara
                                  ? 'border-[#990F3D] dark:border-[#F07A9E]'
                                  : 'border-transparent hover:bg-[#F2DFCE]/55 dark:hover:bg-white/[0.04]'
                              }`}
                            >
                              <p className="text-[16px] sm:text-[16.5px] leading-[1.9] text-[#33302E] dark:text-[#DECFC2]">
                                {paraPhrases && paraPhrases.length > 0 ? (
                                  paraPhrases.map((phrase, phIdx) => {
                                    const isActivePhrase = phIdx === activeReadAlong!.phraseIndex;
                                    const isAlreadyRead = phIdx < activeReadAlong!.phraseIndex;
                                    return (
                                      <span
                                        key={`${pIdx}_ph_${phIdx}`}
                                        className={
                                          isActivePhrase
                                            ? 'underline decoration-[#990F3D] dark:decoration-[#F07A9E] decoration-[2.5px] underline-offset-[6px] text-[#1A1817] dark:text-[#FFF1E5] font-medium transition-colors duration-200'
                                            : isAlreadyRead
                                              ? 'text-[#665E58] dark:text-[#B3A497] transition-colors duration-200'
                                              : 'text-[#33302E] dark:text-[#DECFC2] transition-colors duration-200'
                                        }
                                      >
                                        {phrase.text}
                                      </span>
                                    );
                                  })
                                ) : (
                                  displayText
                                )}
                              </p>
                              {showingHindi && showOriginalAlongside && (
                                <p className="mt-2.5 pt-2.5 border-t border-[#E3CCB8] dark:border-[#3B302B] text-xs leading-relaxed text-[#66605C] dark:text-[#A59487]">
                                  {origPara}
                                </p>
                              )}
                            </button>
                          );
                        })}
                      </div>

                      {/* Page Action Footer */}
                      <div className="px-5 sm:px-7 py-3.5 border-t border-[#EAD7C6] dark:border-[#3B302B] bg-[#F7E8DB]/65 dark:bg-[#1D1715] flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              void handleSubmitTextCommand(
                                'Explain the current paragraph in simple Hindi.'
                              )
                            }
                            disabled={isProcessingCommand}
                            className="min-h-[38px] px-3 py-1.5 rounded-xl border border-[#D8C1AD] dark:border-[#4A3D36] bg-[#FFF7F0] dark:bg-[#241D1A] hover:border-[#990F3D]/50 text-xs font-medium text-[#1A1817] dark:text-[#FFF1E5] inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                          >
                            <Sparkles className="w-3.5 h-3.5 text-[#990F3D] dark:text-[#F07A9E]" />
                            Explain paragraph
                          </button>
                          {settings.language === 'en' && (
                            <button
                              type="button"
                              onClick={() =>
                                void prepareAndPlayRange({
                                  targetBook: book,
                                  startPage: currentPage,
                                  endPage: currentPage,
                                  language: 'hi',
                                  label: `Page ${currentPage}`,
                                  autoPlay: true,
                                })
                              }
                              className="min-h-[38px] px-3 py-1.5 rounded-xl border border-[#D8C1AD] dark:border-[#4A3D36] bg-[#FFF7F0] dark:bg-[#241D1A] hover:border-[#990F3D]/50 text-xs font-medium text-[#1A1817] dark:text-[#FFF1E5] inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                            >
                              <Languages className="w-3.5 h-3.5" />
                              Read Page {currentPage} in Hindi
                            </button>
                          )}
                        </div>

                        <span className="text-[11px] text-[#7A7069] dark:text-[#A59487] inline-flex items-center gap-1 tabular-nums">
                          <Bookmark className="w-3 h-3" />
                          Saved · Page {currentPage}
                        </span>
                      </div>
                    </section>
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </main>

      {/* Mobile Fixed Bottom Navigation Bar (44px+ hitboxes, aggregate sticky <= 15%) */}
      <nav
        aria-label="Primary navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#FFF1E5]/95 dark:bg-[#1E1816]/95 backdrop-blur-md border-t border-[#DFC7B2] dark:border-[#3B302B]"
      >
        <div className="grid grid-cols-5 h-16 pb-safe">
          {(
            [
              { id: 'player', label: 'Listen', Icon: Headphones },
              { id: 'library', label: 'Library', Icon: Library },
              { id: 'chapters', label: 'Chapters', Icon: ListTree },
              { id: 'audio', label: 'Audio', Icon: SlidersHorizontal },
              { id: 'settings', label: 'Settings', Icon: Settings },
            ] as const
          ).map(({ id, label, Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`relative min-h-[44px] flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer ${
                  active
                    ? 'text-[#990F3D] dark:text-[#F07A9E]'
                    : 'text-[#66605C] dark:text-[#A59487]'
                }`}
              >
                <span className="relative">
                  <Icon className="w-5 h-5" />
                  {id === 'settings' && !hasApiKey && (
                    <span
                      aria-label="API key required"
                      className="absolute -top-0.5 -right-1 w-2 h-2 rounded-full bg-[#B45309] dark:bg-amber-400"
                    />
                  )}
                </span>
                <span className="text-[10px] font-medium tracking-tight">{label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Google Drive & Local PDF Picker Modal */}
      <GoogleDriveBrowserModal
        open={isDriveModalOpen}
        user={driveUser}
        accessToken={driveAccessToken}
        isSigningIn={isDriveSigningIn}
        authError={driveAuthError}
        onClose={() => setIsDriveModalOpen(false)}
        onSignIn={handleDriveSignIn}
        onSignOut={handleDriveSignOut}
        onAuthExpired={handleDriveAuthExpired}
        onOpenLocalPicker={() => topFileInputRef.current?.click()}
        onFileDownloaded={(file) => void handleSelectPdfFile(file)}
      />

      <OfflineIndicator />
    </div>
  );
}
