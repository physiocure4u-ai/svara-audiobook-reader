import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Cloud,
  FileUp,
  Headphones,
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
  Timer,
} from 'lucide-react';
import {
  formatSpeedLabel,
  GEMINI_VOICES,
  PLAYBACK_SPEEDS,
  type AssistantMessage,
  type BookRecord,
  type BookSummaryItem,
  type LanguageCode,
  type ParsedBookCommand,
  type ReaderSettings,
  type ReadingRange,
} from './types/audiobook';
import {
  ocrSinglePageFromPdfBlob,
  parsePdfFile,
  type PdfParseProgress,
} from './services/pdfParser';
import {
  clearAudioCache,
  deleteBook,
  findExistingBookByFile,
  getAudioCacheStats,
  getBook,
  getBookPdfBlob,
  getCachedTranslations,
  getLastActiveBookId,
  isDriveSyncEnabled,
  listBooks,
  loadReaderSettings,
  pruneAudioCache,
  requestPersistentStorage,
  saveBook,
  saveBookPdfBlob,
  saveReaderSettings,
  setDriveSyncEnabled,
  setLastActiveBookId,
  touchBookOpened,
  updateBookBookmark,
  updateBookPages,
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
import { BookCover } from './components/BookCover';
import { LibraryView } from './components/LibraryView';
import { ChaptersView } from './components/ChaptersView';
import { AudioSettingsView } from './components/AudioSettingsView';
import { SettingsView, type AudioCacheStats } from './components/SettingsView';
import { CommandConsole } from './components/CommandConsole';
import { ListeningModePanel } from './components/ListeningModePanel';
import { GoogleDriveBrowserModal } from './components/GoogleDriveBrowserModal';
import { OfflineIndicator } from './components/OfflineIndicator';
import {
  formatRemainingTime,
  SleepTimerSheet,
  type SleepTimerMinutes,
} from './components/SleepTimerSheet';
import {
  buildBookSyncKey,
  clearCachedDriveToken,
  downloadDrivePdfById,
  DriveAuthExpiredError,
  initGoogleDriveAuth,
  isAiStudioOrigin,
  loadDriveSyncState,
  saveDriveSyncState,
  signInWithGoogleDrive,
  signOutGoogleDrive,
  type DriveAccountUser,
  type DriveSyncState,
  type SyncedBookProgress,
} from './services/googleDrive';
import { hasGeminiApiKey, subscribeGeminiApiKeyChange } from './services/apiKeyStore';
import {
  resolveActiveReadAlongLocation,
  splitParagraphIntoSentences,
} from './utils/readAlong';

type NavTab = 'player' | 'library' | 'chapters' | 'audio' | 'settings';

const INITIAL_TRANSLATE_WINDOW_PAGES = 3;
const INITIAL_ORIGINAL_WINDOW_PAGES = 16;

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('library');
  const [settings, setSettings] = useState<ReaderSettings>(() => loadReaderSettings());
  const [library, setLibrary] = useState<BookSummaryItem[]>([]);
  const [book, setBook] = useState<BookRecord | null>(null);

  const [parseProgress, setParseProgress] = useState<PdfParseProgress | null>(null);
  const [appNotice, setAppNotice] = useState<{ type: 'info' | 'error'; text: string } | null>(null);
  const [hasBrowserGeminiKey, setHasBrowserGeminiKey] = useState<boolean>(() => hasGeminiApiKey());

  useEffect(() => {
    const syncKey = () => setHasBrowserGeminiKey(hasGeminiApiKey());
    const unsub = subscribeGeminiApiKeyChange(syncKey);
    window.addEventListener('storage', syncKey);
    return () => {
      unsub();
      window.removeEventListener('storage', syncKey);
    };
  }, []);

  const showMissingKeyBanner = !isAiStudioOrigin() && !hasBrowserGeminiKey && activeTab !== 'settings';

  // Active reading state
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [currentParagraphIdx, setCurrentParagraphIdx] = useState<number>(0);
  const [currentSentenceIdx, setCurrentSentenceIdx] = useState<number>(0);
  const [activeRange, setActiveRange] = useState<ReadingRange | null>(null);
  const [isContinuousMode, setIsContinuousMode] = useState<boolean>(true);
  const [translatedPagesMap, setTranslatedPagesMap] = useState<Map<number, string[]>>(new Map());
  const [showOriginalAlongside, setShowOriginalAlongside] = useState<boolean>(true);
  const [isOcrPageLoading, setIsOcrPageLoading] = useState<boolean>(false);

  // Saved audio cache stats
  const [audioCacheStats, setAudioCacheStats] = useState<AudioCacheStats>({
    count: 0,
    totalBytes: 0,
  });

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

  // Google Drive Auth & Browser state (access token kept strictly in memory)
  const [driveUser, setDriveUser] = useState<DriveAccountUser | null>(null);
  const [driveAccessToken, setDriveAccessToken] = useState<string | null>(null);
  const [isDriveModalOpen, setIsDriveModalOpen] = useState<boolean>(false);
  const [isDriveSigningIn, setIsDriveSigningIn] = useState<boolean>(false);
  const [driveAuthError, setDriveAuthError] = useState<string | null>(null);

  // Google Drive Cloud Sync (Resume Anywhere)
  const [driveSyncEnabled, setDriveSyncEnabledState] = useState<boolean>(() =>
    isDriveSyncEnabled()
  );
  const [driveSyncStatus, setDriveSyncStatus] = useState<'idle' | 'syncing' | 'synced' | 'error'>(
    'idle'
  );
  const [driveSyncError, setDriveSyncError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [showEnableDriveSyncConfirm, setShowEnableDriveSyncConfirm] = useState<boolean>(false);
  const [remoteResumeOffer, setRemoteResumeOffer] = useState<SyncedBookProgress | null>(null);
  const [isResumingRemote, setIsResumingRemote] = useState<boolean>(false);

  // Sleep Timer state (wall-clock end timestamp so mobile background throttling stays accurate)
  const [sleepTimerEndAt, setSleepTimerEndAt] = useState<number | null>(null);
  const [sleepTimerDurationMin, setSleepTimerDurationMin] = useState<SleepTimerMinutes | null>(null);
  const [sleepTimerRemainingSec, setSleepTimerRemainingSec] = useState<number | null>(null);
  const [isSleepTimerOpen, setIsSleepTimerOpen] = useState<boolean>(false);

  // Refs for fresh state inside engine / live / sync callbacks
  const bookRef = useRef<BookRecord | null>(null);
  const libraryRef = useRef<BookSummaryItem[]>([]);
  const settingsRef = useRef<ReaderSettings>(settings);
  const settingsUpdatedAtRef = useRef<number>(Date.now());
  const currentPageRef = useRef<number>(currentPage);
  const currentParagraphRef = useRef<number>(currentParagraphIdx);
  const currentSentenceRef = useRef<number>(currentSentenceIdx);
  const activeRangeRef = useRef<ReadingRange | null>(activeRange);
  const isContinuousModeRef = useRef<boolean>(isContinuousMode);
  const targetRangeEndPageRef = useRef<number>(0);
  const loadedEndPageRef = useRef<number>(0);
  const extendingQueueRef = useRef<boolean>(false);
  const engineRef = useRef<AudiobookPlaybackEngine | null>(null);
  const liveClientRef = useRef<GeminiLiveVoiceClient | null>(null);
  const topFileInputRef = useRef<HTMLInputElement>(null);
  const activeSentenceRef = useRef<HTMLSpanElement | null>(null);
  const hasAutoRestoredRef = useRef<boolean>(false);
  const driveAccessTokenRef = useRef<string | null>(driveAccessToken);
  const driveSyncEnabledRef = useRef<boolean>(driveSyncEnabled);
  const driveSyncFileIdRef = useRef<string | null>(null);
  const remoteSyncStateRef = useRef<DriveSyncState | null>(null);
  const driveSyncDebounceRef = useRef<number | null>(null);
  const driveSyncInFlightRef = useRef<boolean>(false);
  const suppressNextSettingsSyncRef = useRef<boolean>(false);

  bookRef.current = book;
  libraryRef.current = library;
  settingsRef.current = settings;
  currentPageRef.current = currentPage;
  currentParagraphRef.current = currentParagraphIdx;
  currentSentenceRef.current = currentSentenceIdx;
  activeRangeRef.current = activeRange;
  isContinuousModeRef.current = isContinuousMode;
  driveAccessTokenRef.current = driveAccessToken;
  driveSyncEnabledRef.current = driveSyncEnabled;

  const refreshAudioCacheStats = useCallback(async () => {
    try {
      const stats = await getAudioCacheStats();
      setAudioCacheStats(stats);
    } catch {
      // ignore storage stats read errors
    }
  }, []);

  const buildMergedSyncPayload = useCallback((): DriveSyncState => {
    const now = Date.now();
    const curSettings = settingsRef.current;
    const baseBooks: Record<string, SyncedBookProgress> = {
      ...(remoteSyncStateRef.current?.books || {}),
    };

    for (const item of libraryRef.current) {
      const key = buildBookSyncKey(item.fileName, item.fileSize, item.driveFileId || undefined);
      const prev = baseBooks[key];
      const itemUpdatedAt = item.bookmark?.updatedAt || item.lastOpenedAt || 0;
      if (!prev || itemUpdatedAt >= prev.updatedAt) {
        baseBooks[key] = {
          bookKey: key,
          title: item.title,
          fileName: item.fileName,
          fileSize: item.fileSize || 0,
          driveFileId: item.driveFileId || prev?.driveFileId || undefined,
          pageNumber: item.bookmark?.pageNumber || 1,
          paragraphIndex: item.bookmark?.paragraphIndex || 0,
          sentenceIndex: item.bookmark?.sentenceIndex || 0,
          language: item.bookmark?.language || curSettings.language,
          voice: curSettings.voice,
          speed: curSettings.speed,
          updatedAt: itemUpdatedAt || now,
        };
      }
    }

    let lastBookKey = remoteSyncStateRef.current?.lastBookKey;
    const curBook = bookRef.current;
    if (curBook) {
      const key = buildBookSyncKey(
        curBook.fileName,
        curBook.fileSize,
        curBook.driveFileId || undefined
      );
      lastBookKey = key;
      baseBooks[key] = {
        bookKey: key,
        title: curBook.title,
        fileName: curBook.fileName,
        fileSize: curBook.fileSize,
        driveFileId: curBook.driveFileId || baseBooks[key]?.driveFileId || undefined,
        pageNumber: currentPageRef.current,
        paragraphIndex: currentParagraphRef.current,
        sentenceIndex: currentSentenceRef.current,
        language: curSettings.language,
        voice: curSettings.voice,
        speed: curSettings.speed,
        updatedAt: now,
      };
    }

    return {
      version: 1,
      updatedAt: now,
      settings: {
        language: curSettings.language,
        voice: curSettings.voice,
        speed: curSettings.speed,
        updatedAt: settingsUpdatedAtRef.current,
      },
      lastBookKey,
      books: baseBooks,
    };
  }, []);

  const pushDriveSyncNow = useCallback(async () => {
    const token = driveAccessTokenRef.current;
    if (!token || !driveSyncEnabledRef.current || driveSyncInFlightRef.current) return;
    driveSyncInFlightRef.current = true;
    setDriveSyncStatus('syncing');
    setDriveSyncError(null);
    try {
      const payload = buildMergedSyncPayload();
      const fileId = await saveDriveSyncState(token, payload, driveSyncFileIdRef.current);
      if (fileId) driveSyncFileIdRef.current = fileId;
      remoteSyncStateRef.current = payload;
      setLastSyncedAt(Date.now());
      setDriveSyncStatus('synced');
    } catch (err: any) {
      if (err instanceof DriveAuthExpiredError || err?.isUnauthorized) {
        clearCachedDriveToken();
        setDriveAccessToken(null);
        setDriveSyncError('Google Drive session expired. Tap Reconnect & Sync in Settings.');
      } else {
        setDriveSyncError(err?.message || 'Could not sync progress to Google Drive.');
      }
      setDriveSyncStatus('error');
    } finally {
      driveSyncInFlightRef.current = false;
    }
  }, [buildMergedSyncPayload]);

  const scheduleDriveSyncPush = useCallback(() => {
    if (!driveSyncEnabledRef.current || !driveAccessTokenRef.current) return;
    if (driveSyncDebounceRef.current) {
      window.clearTimeout(driveSyncDebounceRef.current);
    }
    driveSyncDebounceRef.current = window.setTimeout(() => {
      driveSyncDebounceRef.current = null;
      void pushDriveSyncNow();
    }, 2400);
  }, [pushDriveSyncNow]);

  // Apply light/dark theme to <html>, save settings, and schedule Drive sync on preference change
  useEffect(() => {
    const root = document.documentElement;
    if (settings.theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    saveReaderSettings(settings);
    engineRef.current?.updateSettings(settings);

    if (suppressNextSettingsSyncRef.current) {
      suppressNextSettingsSyncRef.current = false;
    } else {
      settingsUpdatedAtRef.current = Date.now();
      scheduleDriveSyncPush();
    }
  }, [settings, scheduleDriveSyncPush]);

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
      range: ReadingRange | null,
      sentenceIndex = 0
    ) => {
      const nextBookmark = {
        pageNumber,
        paragraphIndex,
        sentenceIndex,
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
      scheduleDriveSyncPush();
    },
    [scheduleDriveSyncPush]
  );

  // Ensure scanned pages in a given range have been OCR'd before narration or display
  const ensureOcrForPageRange = useCallback(
    async (targetBook: BookRecord, startPage: number, endPage: number): Promise<BookRecord> => {
      const pendingPages: number[] = [];
      for (let p = startPage; p <= endPage; p++) {
        const page = targetBook.pages[p - 1];
        if (page?.needsOcr) pendingPages.push(p);
      }
      if (pendingPages.length === 0) return targetBook;

      const pdfBlob = await getBookPdfBlob(targetBook.id);
      if (!pdfBlob) return targetBook;

      const updatedPages = [...targetBook.pages];
      let anyUpdated = false;
      for (const pNum of pendingPages) {
        try {
          const ocrResult = await ocrSinglePageFromPdfBlob(pdfBlob, pNum);
          const existing = updatedPages[pNum - 1];
          if (existing) {
            updatedPages[pNum - 1] = {
              ...existing,
              paragraphs: ocrResult.paragraphs,
              text: ocrResult.paragraphs.join('\n\n'),
              needsOcr: false,
              ocrRecognized: ocrResult.readable,
              ocrFailed: !ocrResult.readable,
            };
            anyUpdated = true;
          }
        } catch {
          // Keep page as-is if transient network issue occurs
        }
      }

      if (!anyUpdated) return targetBook;

      const nextBook: BookRecord = { ...targetBook, pages: updatedPages };
      await updateBookPages(targetBook.id, updatedPages);
      if (bookRef.current?.id === targetBook.id) {
        bookRef.current = nextBook;
        setBook(nextBook);
      }
      return nextBook;
    },
    []
  );

  // Extend the active narration queue seamlessly in the background so continuous playback has zero gaps
  const extendPlaybackQueueInBackground = useCallback(
    async (lastLoadedPage: number) => {
      const engine = engineRef.current;
      const curBook = bookRef.current;
      if (!engine || !curBook || extendingQueueRef.current) return;

      const hardEnd = isContinuousModeRef.current
        ? curBook.totalPages
        : Math.min(curBook.totalPages, targetRangeEndPageRef.current || lastLoadedPage);

      const effectiveLast = Math.max(lastLoadedPage, loadedEndPageRef.current);
      if (effectiveLast >= hardEnd) return;

      extendingQueueRef.current = true;
      try {
        const lang = settingsRef.current.language;
        const needsTranslate = lang !== curBook.sourceLanguage;
        const chunkSize = needsTranslate ? 3 : 12;
        const nextStart = effectiveLast + 1;
        const nextEnd = Math.min(hardEnd, nextStart + chunkSize - 1);

        const readyBook = await ensureOcrForPageRange(curBook, nextStart, nextEnd);
        if (bookRef.current?.id !== curBook.id) return;

        let translatedMap: Map<number, string[]> | undefined;
        if (needsTranslate) {
          translatedMap = await translateRangeBeforeNarration(
            readyBook,
            nextStart,
            nextEnd,
            lang
          );
          if (bookRef.current?.id !== curBook.id) return;
          setTranslatedPagesMap((prev) => {
            const merged = new Map(prev);
            translatedMap!.forEach((paras, pNum) => merged.set(pNum, paras));
            return merged;
          });
        }

        const existingSegs = engine.getSegments();
        const nextSegments = buildNarrationSegments(
          readyBook,
          nextStart,
          nextEnd,
          lang,
          translatedMap,
          { segmentIdOffset: existingSegs.length }
        );

        loadedEndPageRef.current = nextEnd;

        if (nextSegments.length > 0) {
          engine.appendSegments(nextSegments);
          setActiveRange((prev) =>
            prev
              ? {
                  ...prev,
                  endPage: Math.max(prev.endPage, nextEnd),
                }
              : prev
          );
        } else if (nextEnd < hardEnd) {
          // Skip blank/unreadable pages automatically
          extendingQueueRef.current = false;
          void extendPlaybackQueueInBackground(nextEnd);
          return;
        }
      } catch (err) {
        console.warn('[Continuous Playback] Background extension paused:', err);
      } finally {
        extendingQueueRef.current = false;
      }
    },
    [ensureOcrForPageRange]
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
        setCurrentSentenceIdx(seg.startSentenceIndex ?? 0);
        const curBook = bookRef.current;
        if (curBook) {
          void persistBookmark(
            curBook,
            seg.pageNumber,
            seg.paragraphIndex,
            segIdx,
            seg.language,
            activeRangeRef.current,
            seg.startSentenceIndex ?? 0
          );
        }
        void refreshAudioCacheStats();
      },
      onNearEnd: (_remainingSegments, lastLoadedPage) => {
        void extendPlaybackQueueInBackground(lastLoadedPage);
      },
      onRangeFinished: () => {
        const range = activeRangeRef.current;
        const curBook = bookRef.current;
        const atEndOfBook = curBook && loadedEndPageRef.current >= curBook.totalPages;
        if (range && (!isContinuousModeRef.current || atEndOfBook)) {
          appendAssistantMessage({
            role: 'assistant',
            source: 'text',
            text:
              range.language === 'hi'
                ? `${atEndOfBook ? 'पूरी किताब' : range.label} का वाचन पूरा हो गया है।`
                : `Finished narrating ${atEndOfBook ? 'the book' : range.label}.`,
            language: range.language,
            meta: 'Playback complete',
          });
        }
        void pushDriveSyncNow();
      },
    });
    engineRef.current = engine;
    return () => {
      engine.destroy();
      engineRef.current = null;
    };
  }, [
    appendAssistantMessage,
    extendPlaybackQueueInBackground,
    persistBookmark,
    pushDriveSyncNow,
    refreshAudioCacheStats,
  ]);

  // Keep Google Drive auth listener synced with in-memory access token
  useEffect(() => {
    const unsubscribe = initGoogleDriveAuth((signedInUser, accessToken) => {
      setDriveUser(signedInUser);
      setDriveAccessToken(accessToken);
    });
    return unsubscribe;
  }, []);

  // Refresh saved audio stats when user opens Audio or Settings tabs
  useEffect(() => {
    if (activeTab === 'settings' || activeTab === 'audio') {
      void refreshAudioCacheStats();
    }
  }, [activeTab, refreshAudioCacheStats]);

  // Sleep Timer countdown & automatic pause when timer finishes
  const handleStartSleepTimer = useCallback((minutes: SleepTimerMinutes) => {
    const endAt = Date.now() + minutes * 60 * 1000;
    setSleepTimerDurationMin(minutes);
    setSleepTimerEndAt(endAt);
    setSleepTimerRemainingSec(minutes * 60);
    setAppNotice({
      type: 'info',
      text: `Sleep timer set — playback will stop after ${minutes} minutes.`,
    });
  }, []);

  const handleCancelSleepTimer = useCallback(() => {
    setSleepTimerEndAt(null);
    setSleepTimerDurationMin(null);
    setSleepTimerRemainingSec(null);
  }, []);

  useEffect(() => {
    if (!sleepTimerEndAt) {
      setSleepTimerRemainingSec(null);
      return;
    }

    const tick = () => {
      const remainingMs = sleepTimerEndAt - Date.now();
      if (remainingMs <= 0) {
        setSleepTimerEndAt(null);
        setSleepTimerDurationMin(null);
        setSleepTimerRemainingSec(null);
        engineRef.current?.pause();
        engineRef.current?.stopAssistantSpeech();
        if (liveClientRef.current?.isActive()) {
          liveClientRef.current.disconnect();
        }
        setAppNotice({
          type: 'info',
          text: `Sleep timer finished — playback paused on Page ${currentPageRef.current}.`,
        });
      } else {
        setSleepTimerRemainingSec(Math.ceil(remainingMs / 1000));
      }
    };

    tick();
    const intervalId = window.setInterval(tick, 1000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') tick();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [sleepTimerEndAt]);

  const handleDriveSignIn = useCallback(async (switchAccount = false): Promise<string | null> => {
    setIsDriveSigningIn(true);
    setDriveAuthError(null);
    try {
      const result = await signInWithGoogleDrive({ switchAccount });
      setDriveUser(result.user);
      setDriveAccessToken(result.accessToken);
      driveAccessTokenRef.current = result.accessToken;
      return result.accessToken;
    } catch (err: any) {
      console.error('[Google Drive Sign-In Error]', err);
      setDriveAuthError(
        err?.code === 'auth/popup-blocked'
          ? 'Pop-up was blocked by your browser. Please allow pop-ups for this site and try again.'
          : err?.code === 'auth/popup-closed-by-user'
            ? 'Sign-in was cancelled. Tap Continue with Google whenever you are ready.'
            : err?.message || 'Could not sign in with Google. Please try again.'
      );
      return null;
    } finally {
      setIsDriveSigningIn(false);
    }
  }, []);

  const handleDriveSignOut = useCallback(async () => {
    await signOutGoogleDrive();
    setDriveUser(null);
    setDriveAccessToken(null);
    driveAccessTokenRef.current = null;
    driveSyncFileIdRef.current = null;
    setRemoteResumeOffer(null);
  }, []);

  const handleDriveAuthExpired = useCallback(() => {
    clearCachedDriveToken();
    setDriveAccessToken(null);
    driveAccessTokenRef.current = null;
  }, []);

  /**
   * Core pipeline: Prepare a page range (running OCR for scanned pages & Translation-Before-Narration when needed),
   * load segments into the playback engine, persist bookmark, and optionally start playing immediately.
   * When continuous=true, prepares an initial window fast and seamlessly extends pages in the background.
   */
  const prepareAndPlayRange = useCallback(
    async (opts: {
      targetBook: BookRecord;
      startPage: number;
      endPage: number;
      language: LanguageCode;
      label: string;
      autoPlay: boolean;
      continuous?: boolean;
      resumeParagraphIndex?: number;
      resumeSentenceIndex?: number;
      resumePageNumber?: number;
    }) => {
      const { language, autoPlay } = opts;
      const continuous = opts.continuous ?? false;
      const startPage = Math.max(1, Math.min(opts.targetBook.totalPages, opts.startPage));
      const requestedEnd = Math.max(
        startPage,
        Math.min(opts.targetBook.totalPages, opts.endPage)
      );

      // For fast startup (especially when translating to Hindi), load an initial window now
      // and let onNearEnd smoothly extend up to targetRangeEndPageRef / totalPages in background!
      const needsTranslate = language !== opts.targetBook.sourceLanguage;
      const initialWindowSize = needsTranslate
        ? INITIAL_TRANSLATE_WINDOW_PAGES
        : INITIAL_ORIGINAL_WINDOW_PAGES;
      const initialEnd = Math.min(requestedEnd, startPage + initialWindowSize - 1);

      isContinuousModeRef.current = continuous;
      setIsContinuousMode(continuous);
      targetRangeEndPageRef.current = continuous ? opts.targetBook.totalPages : requestedEnd;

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
      const nextRange: ReadingRange = {
        startPage,
        endPage: requestedEnd,
        label: continuous ? `From Page ${startPage}` : opts.label,
        language,
      };
      setActiveRange(nextRange);

      // Run OCR on demand if any page in the initial window is an unread scan
      const targetBook = await ensureOcrForPageRange(opts.targetBook, startPage, initialEnd);
      let translatedMap = new Map<number, string[]>();

      // Explicit Translation-Before-Narration workflow when requested language differs from PDF language
      if (needsTranslate) {
        setTranslationState({
          active: true,
          label: `Preparing ${language === 'hi' ? 'Hindi' : 'English'} pages ${startPage}–${initialEnd}...`,
          progress: {
            completedPages: 0,
            totalPages: initialEnd - startPage + 1,
            currentPageNumber: startPage,
            fromCacheCount: 0,
          },
        });

        try {
          translatedMap = await translateRangeBeforeNarration(
            targetBook,
            startPage,
            initialEnd,
            language,
            (progress) => {
              setTranslationState({
                active: true,
                label: `Preparing ${language === 'hi' ? 'Hindi' : 'English'} pages ${startPage}–${initialEnd}...`,
                progress,
              });
            },
            abortCtrl.signal
          );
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
          const fallbackSegments = buildNarrationSegments(
            targetBook,
            startPage,
            initialEnd,
            targetBook.sourceLanguage
          );
          if (fallbackSegments.length > 0) {
            loadedEndPageRef.current = initialEnd;
            setCurrentPage(fallbackSegments[0].pageNumber);
            setCurrentParagraphIdx(fallbackSegments[0].paragraphIndex);
            setCurrentSentenceIdx(0);
            engine?.setBookMeta({
              title: targetBook.title,
              author: targetBook.author,
              coverDataUrl: targetBook.coverDataUrl,
            });
            engine?.loadSegments(fallbackSegments, 0, false);
          }
          return false;
        } finally {
          setTranslationState(null);
        }
      } else {
        const pageNums: number[] = [];
        for (let p = startPage; p <= initialEnd; p++) pageNums.push(p);
        const cached = await getCachedTranslations(targetBook.id, 'hi', pageNums);
        if (cached.size > 0) {
          setTranslatedPagesMap((prev) => {
            const merged = new Map(prev);
            cached.forEach((paras, pNum) => merged.set(pNum, paras));
            return merged;
          });
        }
      }

      const startFromSentence =
        typeof opts.resumeSentenceIndex === 'number' && opts.resumeSentenceIndex > 0;

      const segments = buildNarrationSegments(
        targetBook,
        startPage,
        initialEnd,
        language,
        needsTranslate ? translatedMap : undefined,
        startFromSentence
          ? {
              startParagraphIndex: opts.resumeParagraphIndex ?? 0,
              startSentenceIndex: opts.resumeSentenceIndex,
            }
          : undefined
      );

      if (segments.length === 0) {
        setAppNotice({
          type: 'error',
          text: targetBook.isScannedPdf
            ? `Page ${startPage} appears to be a scan that could not be read. Try turning to another page.`
            : `Pages ${startPage}–${initialEnd} had no readable text to narrate.`,
        });
        return false;
      }

      loadedEndPageRef.current = initialEnd;

      let initialIdx = 0;
      if (!startFromSentence && opts.resumePageNumber) {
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
      setCurrentSentenceIdx(firstSeg.startSentenceIndex ?? 0);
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
        nextRange,
        firstSeg.startSentenceIndex ?? 0
      );

      // If more pages remain in this continuous book or custom range and we loaded fewer than 5 segments,
      // kick off background extension right away so there is never a gap!
      if (segments.length <= 4 && initialEnd < targetRangeEndPageRef.current) {
        void extendPlaybackQueueInBackground(initialEnd);
      }

      return true;
    },
    [ensureOcrForPageRange, extendPlaybackQueueInBackground, persistBookmark]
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
      bookRef.current = loaded;
      setTranslatedPagesMap(new Map());
      setAssistantMessages([]);
      setAppNotice(null);

      const bm = loaded.bookmark;
      const safePage = Math.max(1, Math.min(loaded.totalPages, bm.pageNumber || 1));
      setCurrentPage(safePage);
      setCurrentParagraphIdx(Math.max(0, bm.paragraphIndex || 0));
      setCurrentSentenceIdx(Math.max(0, bm.sentenceIndex || 0));

      setActiveTab('player');
      await prepareAndPlayRange({
        targetBook: loaded,
        startPage: safePage,
        endPage: loaded.totalPages,
        language: bm.language || settingsRef.current.language || loaded.sourceLanguage,
        label: `From Page ${safePage}`,
        autoPlay: false,
        continuous: true,
        resumePageNumber: safePage,
        resumeParagraphIndex: bm.paragraphIndex || 0,
        resumeSentenceIndex: bm.sentenceIndex || 0,
      });
    },
    [prepareAndPlayRange]
  );

  // Pull & merge reading place, language, voice, and speed from Google Drive appDataFolder
  const syncWithGoogleDrive = useCallback(
    async (accessToken: string, options?: { pushAfterPull?: boolean }) => {
      if (driveSyncInFlightRef.current) return;
      driveSyncInFlightRef.current = true;
      setDriveSyncStatus('syncing');
      setDriveSyncError(null);
      try {
        const { fileId, state: remote } = await loadDriveSyncState(accessToken);
        if (fileId) driveSyncFileIdRef.current = fileId;

        if (remote) {
          remoteSyncStateRef.current = remote;

          // Apply newer voice, speed, and language preferences from Drive
          if (remote.settings && remote.settings.updatedAt > settingsUpdatedAtRef.current) {
            const validVoice = GEMINI_VOICES.some((v) => v.id === remote.settings.voice)
              ? remote.settings.voice
              : settingsRef.current.voice;
            const validSpeed =
              Number.isFinite(remote.settings.speed) &&
              remote.settings.speed >= 0.5 &&
              remote.settings.speed <= 3
                ? remote.settings.speed
                : settingsRef.current.speed;
            const validLang: LanguageCode = remote.settings.language === 'hi' ? 'hi' : 'en';

            suppressNextSettingsSyncRef.current = true;
            settingsUpdatedAtRef.current = remote.settings.updatedAt;
            setSettings((prev) => ({
              ...prev,
              language: validLang,
              voice: validVoice,
              speed: validSpeed,
            }));
          }

          // Reconcile bookmarks for all books present locally
          const localBooks = await listBooks();
          let updatedAnyLocal = false;
          for (const localItem of localBooks) {
            const driveKey = localItem.driveFileId
              ? buildBookSyncKey(localItem.fileName, localItem.fileSize, localItem.driveFileId)
              : null;
            const fileKey = buildBookSyncKey(localItem.fileName, localItem.fileSize);
            const remoteEntry =
              (driveKey && remote.books[driveKey]) ||
              remote.books[fileKey] ||
              Object.values(remote.books).find(
                (b) => b.fileName.toLowerCase() === localItem.fileName.toLowerCase()
              );

            if (
              remoteEntry &&
              remoteEntry.updatedAt > (localItem.bookmark?.updatedAt || 0)
            ) {
              const mergedBookmark = {
                pageNumber: Math.max(1, Math.min(localItem.totalPages, remoteEntry.pageNumber)),
                paragraphIndex: Math.max(0, remoteEntry.paragraphIndex || 0),
                sentenceIndex: Math.max(0, remoteEntry.sentenceIndex || 0),
                segmentIndex: 0,
                language: remoteEntry.language,
                updatedAt: remoteEntry.updatedAt,
                range: null,
              };
              await updateBookBookmark(localItem.id, mergedBookmark);
              updatedAnyLocal = true;

              // If this is the currently open book and user isn't actively listening, jump to synced spot!
              const curBook = bookRef.current;
              if (
                curBook &&
                curBook.id === localItem.id &&
                !engineRef.current?.isPlayingOrBuffering() &&
                mergedBookmark.pageNumber !== currentPageRef.current
              ) {
                void prepareAndPlayRange({
                  targetBook: curBook,
                  startPage: mergedBookmark.pageNumber,
                  endPage: curBook.totalPages,
                  language: mergedBookmark.language,
                  label: `From Page ${mergedBookmark.pageNumber}`,
                  autoPlay: false,
                  continuous: true,
                  resumePageNumber: mergedBookmark.pageNumber,
                  resumeParagraphIndex: mergedBookmark.paragraphIndex,
                  resumeSentenceIndex: mergedBookmark.sentenceIndex,
                });
              }
            }
          }

          if (updatedAnyLocal) {
            const refreshed = await listBooks();
            setLibrary(refreshed);
            libraryRef.current = refreshed;
          }

          // Check if the most recently read book on another device is a Drive book we can offer to open
          if (remote.lastBookKey && remote.books[remote.lastBookKey]) {
            const latestRemote = remote.books[remote.lastBookKey];
            const curBook = bookRef.current;
            const matchesCurrent =
              curBook &&
              ((latestRemote.driveFileId && curBook.driveFileId === latestRemote.driveFileId) ||
                curBook.fileName.toLowerCase() === latestRemote.fileName.toLowerCase());
            if (!matchesCurrent && latestRemote.driveFileId) {
              setRemoteResumeOffer(latestRemote);
            } else {
              setRemoteResumeOffer(null);
            }
          }
        }

        if (options?.pushAfterPull !== false) {
          const mergedPayload = buildMergedSyncPayload();
          const savedId = await saveDriveSyncState(
            accessToken,
            mergedPayload,
            driveSyncFileIdRef.current
          );
          if (savedId) driveSyncFileIdRef.current = savedId;
          remoteSyncStateRef.current = mergedPayload;
        }

        setLastSyncedAt(Date.now());
        setDriveSyncStatus('synced');
      } catch (err: any) {
        if (err instanceof DriveAuthExpiredError || err?.isUnauthorized) {
          clearCachedDriveToken();
          setDriveAccessToken(null);
          driveAccessTokenRef.current = null;
          setDriveSyncError('Google Drive session expired. Please reconnect to sync.');
        } else {
          setDriveSyncError(err?.message || 'Could not sync with Google Drive.');
        }
        setDriveSyncStatus('error');
      } finally {
        driveSyncInFlightRef.current = false;
      }
    },
    [buildMergedSyncPayload, prepareAndPlayRange]
  );

  // Auto-sync once a Drive access token becomes available if user already enabled Drive sync
  useEffect(() => {
    if (driveAccessToken && driveSyncEnabled) {
      void syncWithGoogleDrive(driveAccessToken, { pushAfterPull: true });
    }
  }, [driveAccessToken, driveSyncEnabled, syncWithGoogleDrive]);

  const handleConfirmEnableDriveSync = useCallback(async () => {
    setShowEnableDriveSyncConfirm(false);
    setDriveSyncEnabled(true);
    setDriveSyncEnabledState(true);
    driveSyncEnabledRef.current = true;
    setDriveSyncError(null);

    let token = driveAccessTokenRef.current;
    if (!token) {
      token = await handleDriveSignIn(false);
    }
    if (token) {
      await syncWithGoogleDrive(token, { pushAfterPull: true });
      setAppNotice({
        type: 'info',
        text: 'Google Drive sync is on. Your reading spot, language, voice, and speed are saved across devices.',
      });
    }
  }, [handleDriveSignIn, syncWithGoogleDrive]);

  const handleDisableDriveSync = useCallback(() => {
    setDriveSyncEnabled(false);
    setDriveSyncEnabledState(false);
    driveSyncEnabledRef.current = false;
    setDriveSyncStatus('idle');
    setDriveSyncError(null);
    setRemoteResumeOffer(null);
    if (driveSyncDebounceRef.current) {
      window.clearTimeout(driveSyncDebounceRef.current);
      driveSyncDebounceRef.current = null;
    }
  }, []);

  const handleSyncNow = useCallback(async () => {
    let token = driveAccessTokenRef.current;
    if (!token) {
      token = await handleDriveSignIn(false);
    }
    if (token) {
      await syncWithGoogleDrive(token, { pushAfterPull: true });
    }
  }, [handleDriveSignIn, syncWithGoogleDrive]);

  const handleClearSavedAudio = useCallback(async () => {
    await clearAudioCache();
    engineRef.current?.clearMemoryCache();
    await refreshAudioCacheStats();
    setAppNotice({
      type: 'info',
      text: 'Saved audio cleared from this device.',
    });
  }, [refreshAudioCacheStats]);

  // Load saved library on startup and automatically restore the last opened book
  useEffect(() => {
    if (hasAutoRestoredRef.current) return;
    hasAutoRestoredRef.current = true;

    void (async () => {
      void requestPersistentStorage();
      void pruneAudioCache();
      void refreshAudioCacheStats();
      const items = await listBooks();
      setLibrary(items);
      libraryRef.current = items;

      if (items.length > 0 && !bookRef.current) {
        const lastId = getLastActiveBookId();
        const target = (lastId && items.find((b) => b.id === lastId)) || items[0];
        if (target) {
          await openBookFromLibrary(target.id);
        }
      }
    })();
  }, [openBookFromLibrary, refreshAudioCacheStats]);

  // Parse & save a newly uploaded PDF file (or reopen existing saved book with bookmark intact)
  const handleSelectPdfFile = useCallback(
    async (file: File, driveFileId?: string) => {
      setAppNotice(null);
      try {
        const existing = await findExistingBookByFile(file.name, file.size, driveFileId);
        if (existing) {
          await openBookFromLibrary(existing.id);
          return;
        }
        setActiveTab('library');
        const parsed = await parsePdfFile(file, (prog) => setParseProgress(prog));
        if (driveFileId) {
          parsed.driveFileId = driveFileId;
        }

        // Apply remote synced bookmark if Drive sync already has a spot for this book
        const remote = remoteSyncStateRef.current;
        if (remote) {
          const syncKey = buildBookSyncKey(parsed.fileName, parsed.fileSize, driveFileId);
          const remoteBook =
            remote.books[syncKey] ||
            Object.values(remote.books).find(
              (b) => b.fileName.toLowerCase() === parsed.fileName.toLowerCase()
            );
          if (remoteBook) {
            parsed.bookmark = {
              pageNumber: Math.max(1, Math.min(parsed.totalPages, remoteBook.pageNumber)),
              paragraphIndex: Math.max(0, remoteBook.paragraphIndex || 0),
              sentenceIndex: Math.max(0, remoteBook.sentenceIndex || 0),
              segmentIndex: 0,
              language: remoteBook.language,
              updatedAt: remoteBook.updatedAt,
              range: null,
            };
          }
        }

        await saveBook(parsed);
        if (parsed.isScannedPdf) {
          await saveBookPdfBlob(parsed.id, file);
        }

        const updatedList = await listBooks();
        setLibrary(updatedList);
        libraryRef.current = updatedList;
        setParseProgress(null);
        await openBookFromLibrary(parsed.id);

        // Inform the user clearly if this was a scanned PDF (and whether it could be read)
        if (parsed.isScannedPdf && parsed.ocrSummary) {
          const { scannedPages, recognizedPages, unreadablePages } = parsed.ocrSummary;
          const pendingPages = Math.max(0, scannedPages - recognizedPages - unreadablePages);
          if (recognizedPages === 0 && unreadablePages > 0) {
            setAppNotice({
              type: 'error',
              text: 'This PDF appears to be scanned, and its text could not be read clearly. Try a clearer scan or a text-based PDF.',
            });
          } else if (recognizedPages > 0) {
            setAppNotice({
              type: 'info',
              text:
                pendingPages > 0
                  ? `Scanned PDF detected — text recognised on the first ${recognizedPages} pages. Remaining pages will be recognised automatically as you listen.`
                  : `Scanned PDF detected — text recognised across ${recognizedPages} ${recognizedPages === 1 ? 'page' : 'pages'}.`,
            });
          }
        }
      } catch (err: any) {
        setParseProgress(null);
        setAppNotice({
          type: 'error',
          text:
            err?.message ||
            'Could not read that PDF file. If it is scanned or password-protected, try a clearer or unlocked copy.',
        });
      }
    },
    [openBookFromLibrary]
  );

  const handleResumeRemoteBook = useCallback(
    async (remote: SyncedBookProgress) => {
      // Check if we already have this book locally
      const existing = await findExistingBookByFile(
        remote.fileName,
        remote.fileSize,
        remote.driveFileId
      );
      if (existing) {
        setRemoteResumeOffer(null);
        await openBookFromLibrary(existing.id);
        return;
      }

      if (!remote.driveFileId) {
        setAppNotice({
          type: 'info',
          text: `Open "${remote.fileName}" from your device to resume at Page ${remote.pageNumber}.`,
        });
        return;
      }

      let token = driveAccessTokenRef.current;
      if (!token) {
        token = await handleDriveSignIn(false);
      }
      if (!token) return;

      setIsResumingRemote(true);
      try {
        const pdfFile = await downloadDrivePdfById(token, remote.driveFileId, remote.fileName);
        setRemoteResumeOffer(null);
        await handleSelectPdfFile(pdfFile, remote.driveFileId);
      } catch (err: any) {
        setAppNotice({
          type: 'error',
          text: err?.message || `Could not open "${remote.title}" from Google Drive.`,
        });
      } finally {
        setIsResumingRemote(false);
      }
    },
    [handleDriveSignIn, handleSelectPdfFile, openBookFromLibrary]
  );

  const handleLoadSampleBook = useCallback(async () => {
    const sampleFile = createSampleBookPdfFile();
    await handleSelectPdfFile(sampleFile);
  }, [handleSelectPdfFile]);

  const handleDeleteBook = useCallback(async (bookId: string) => {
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
  }, []);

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

  // Single continuous Play / Pause handler (starts from current page and continues automatically)
  const handlePlayPause = async () => {
    const engine = engineRef.current;
    const curBook = bookRef.current;
    if (!engine || !curBook) return;
    engine.unlockAudioForMobile();

    if (engine.isPlayingOrBuffering()) {
      engine.pause();
      void pushDriveSyncNow();
      return;
    }

    const loadedSegs = engine.getSegments();
    const currentSeg = engine.getCurrentSegment();
    if (
      loadedSegs.length > 0 &&
      currentSeg &&
      currentSeg.language === settings.language &&
      currentSeg.pageNumber === currentPage
    ) {
      await engine.resume();
    } else {
      await prepareAndPlayRange({
        targetBook: curBook,
        startPage: currentPage,
        endPage: curBook.totalPages,
        language: settings.language,
        label: `From Page ${currentPage}`,
        autoPlay: true,
        continuous: true,
        resumePageNumber: currentPage,
        resumeParagraphIndex: currentParagraphIdx,
        resumeSentenceIndex: currentSentenceIdx,
      });
    }
  };

  // Switch between English and Hindi seamlessly from the current page
  const handleSelectLanguage = async (nextLanguage: LanguageCode) => {
    if (!book || nextLanguage === settings.language) return;
    const engine = engineRef.current;
    const wasPlaying = engine?.isPlayingOrBuffering() || false;
    await prepareAndPlayRange({
      targetBook: book,
      startPage: currentPage,
      endPage: book.totalPages,
      language: nextLanguage,
      label: `From Page ${currentPage}`,
      autoPlay: wasPlaying,
      continuous: true,
      resumePageNumber: currentPage,
      resumeParagraphIndex: currentParagraphIdx,
      resumeSentenceIndex: currentSentenceIdx,
    });
  };

  // Optional custom page range playback
  const handleStartCustomRange = async (
    startPage: number,
    endPage: number,
    language: LanguageCode
  ) => {
    if (!book) return;
    await prepareAndPlayRange({
      targetBook: book,
      startPage,
      endPage,
      language,
      label: startPage === endPage ? `Page ${startPage}` : `Pages ${startPage}–${endPage}`,
      autoPlay: true,
      continuous: false,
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
      continuous: false,
    });
  };

  const handleJumpPageDisplay = async (targetPage: number) => {
    if (!book) return;
    const clamped = Math.max(1, Math.min(book.totalPages, targetPage));
    setCurrentPage(clamped);
    setCurrentParagraphIdx(0);
    setCurrentSentenceIdx(0);

    // On-demand OCR if user flips directly to an unrecognised scanned page
    let readyBook = book;
    if (book.pages[clamped - 1]?.needsOcr) {
      setIsOcrPageLoading(true);
      try {
        readyBook = await ensureOcrForPageRange(book, clamped, clamped);
      } finally {
        setIsOcrPageLoading(false);
      }
    }

    const engine = engineRef.current;
    const wasPlaying = engine?.isPlayingOrBuffering() || false;
    const jumped = await engine?.jumpToPage(clamped, wasPlaying);
    if (!jumped) {
      await prepareAndPlayRange({
        targetBook: readyBook,
        startPage: clamped,
        endPage: readyBook.totalPages,
        language: settings.language,
        label: `From Page ${clamped}`,
        autoPlay: wasPlaying,
        continuous: true,
      });
    }
  };

  // Tap any sentence in the reader to start reading right from that sentence
  const handleClickSentence = async (paragraphIndex: number, sentenceIndex: number) => {
    if (!book || !engineRef.current) return;
    engineRef.current.unlockAudioForMobile();

    if (sentenceIndex === 0) {
      const segments = engineRef.current.getSegments();
      const exactIdx = segments.findIndex(
        (s) =>
          s.pageNumber === currentPage &&
          s.paragraphIndex === paragraphIndex &&
          !s.startSentenceIndex &&
          s.language === settings.language
      );
      if (exactIdx >= 0) {
        await engineRef.current.playIndex(exactIdx);
        return;
      }
    }

    await prepareAndPlayRange({
      targetBook: book,
      startPage: currentPage,
      endPage: book.totalPages,
      language: settings.language,
      label: `From Page ${currentPage}`,
      autoPlay: true,
      continuous: true,
      resumePageNumber: currentPage,
      resumeParagraphIndex: paragraphIndex,
      resumeSentenceIndex: sentenceIndex,
    });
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

  const sentencesByParagraph = useMemo(
    () => displayedPageParagraphs.map((para) => splitParagraphIntoSentences(para)),
    [displayedPageParagraphs]
  );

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

  const isPlaying = engineSnap.status === 'playing';
  const isBuffering = engineSnap.status === 'buffering';
  const isLiveActive =
    liveState === 'connecting' || liveState === 'listening' || liveState === 'speaking';

  // Auto-scroll smoothly to the highlighted sentence while playing
  useEffect(() => {
    if (!isPlaying || activeTab !== 'player') return;
    const el = activeSentenceRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const inComfortableView = rect.top >= 88 && rect.bottom <= window.innerHeight - 100;
    if (!inComfortableView) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [
    isPlaying,
    activeTab,
    currentPage,
    activeReadAlong?.paragraphIndex,
    activeReadAlong?.sentenceIndex,
  ]);

  const progressPercent =
    engineSnap.totalSegments > 0
      ? Math.round(((engineSnap.segmentIndex + 1) / engineSnap.totalSegments) * 100)
      : book
        ? Math.round((currentPage / Math.max(1, book.totalPages)) * 100)
        : 0;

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
                    : 'border-transparent text-[#4A433E] dark:text-[#D2C4B8] hover:text-[#1A1817] dark:hover:text-[#FFF1E5]'
                }`}
              >
                <span>{item.label}</span>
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

      {/* Missing Gemini API Key Banner (shown only on external static hosts like GitHub Pages) */}
      {showMissingKeyBanner && (
        <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 pt-3">
          <div className="rounded-xl px-4 py-2.5 text-xs flex flex-wrap items-center justify-between gap-3 border bg-[#FEF3C7] dark:bg-amber-950/40 border-[#F59E0B]/40 text-[#78350F] dark:text-amber-200">
            <span>
              Add your free Gemini API key in Settings to enable narration, Hindi translation, and
              voice commands (saved only in this browser).
            </span>
            <button
              type="button"
              onClick={() => setActiveTab('settings')}
              className="px-3 py-1.5 rounded-lg bg-[#990F3D] hover:bg-[#7D0C31] dark:bg-[#C42B5B] text-[#FFF7F0] font-medium whitespace-nowrap shrink-0 cursor-pointer"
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
                : 'bg-[#F2DFCE] dark:bg-[#2E241F] border-[#DFC7B2] dark:border-[#4A3D36] text-[#262321] dark:text-[#F2E3D5]'
            }`}
          >
            <span>{appNotice.text}</span>
            <button
              type="button"
              onClick={() => setAppNotice(null)}
              className="font-medium underline shrink-0 cursor-pointer"
            >
              Dismiss
            </button>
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
            remoteResumeOffer={remoteResumeOffer}
            isResumingRemote={isResumingRemote}
            onResumeRemoteBook={(r) => void handleResumeRemoteBook(r)}
            onOpenGoogleDrive={() => setIsDriveModalOpen(true)}
            onSelectPdfFile={(file) => void handleSelectPdfFile(file)}
            onLoadSampleBook={() => void handleLoadSampleBook()}
            onOpenBook={(id) => void openBookFromLibrary(id)}
            onDeleteBook={(id) => void handleDeleteBook(id)}
          />
        )}

        {activeTab === 'chapters' && (
          <ChaptersView
            book={book}
            currentPage={currentPage}
            onReadChapter={(idx, lang) => void handleReadChapter(idx, lang)}
          />
        )}

        {activeTab === 'audio' && (
          <AudioSettingsView
            settings={settings}
            audioCacheStats={audioCacheStats}
            onChange={setSettings}
            onClearSavedAudio={handleClearSavedAudio}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsView
            driveUser={driveUser}
            isDriveConnected={Boolean(driveAccessToken)}
            driveSyncEnabled={driveSyncEnabled}
            driveSyncStatus={driveSyncStatus}
            driveSyncError={driveSyncError}
            lastSyncedAt={lastSyncedAt}
            audioCacheStats={audioCacheStats}
            onRequestEnableDriveSync={() => setShowEnableDriveSyncConfirm(true)}
            onDisableDriveSync={handleDisableDriveSync}
            onSyncNow={() => void handleSyncNow()}
            onClearSavedAudio={handleClearSavedAudio}
          />
        )}

        {activeTab === 'player' && (
          <>
            {!book ? (
              <LibraryView
                books={library}
                activeBookId={null}
                parseProgress={parseProgress}
                isDriveConnected={Boolean(driveAccessToken)}
                remoteResumeOffer={remoteResumeOffer}
                isResumingRemote={isResumingRemote}
                onResumeRemoteBook={(r) => void handleResumeRemoteBook(r)}
                onOpenGoogleDrive={() => setIsDriveModalOpen(true)}
                onSelectPdfFile={(file) => void handleSelectPdfFile(file)}
                onLoadSampleBook={() => void handleLoadSampleBook()}
                onOpenBook={(id) => void openBookFromLibrary(id)}
                onDeleteBook={(id) => void handleDeleteBook(id)}
              />
            ) : (
              <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-3.5 sm:py-5 lg:py-7 space-y-4 sm:space-y-5">
                {/* One English/Hindi Switch + Single Play Button + Optional Page Range Menu */}
                <ListeningModePanel
                  book={book}
                  currentPage={currentPage}
                  activeRange={activeRange}
                  isContinuousMode={isContinuousMode}
                  activeLanguage={settings.language}
                  isTranslating={Boolean(translationState?.active)}
                  isPlaying={isPlaying}
                  isLoadingAudio={isBuffering}
                  onSelectLanguage={(lang) => void handleSelectLanguage(lang)}
                  onTogglePlayContinuous={() => void handlePlayPause()}
                  onStartCustomRange={(s, e, lang) => void handleStartCustomRange(s, e, lang)}
                />

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-6 items-start">
                  {/* LEFT COLUMN: Flagship Audiobook Player Stage (Sticky on Desktop) */}
                  <aside className="lg:col-span-5 xl:col-span-4 lg:sticky lg:top-20">
                    <div className="rounded-3xl bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#E3CCB8] dark:border-[#3B302B] p-4 sm:p-6 lg:p-7 shadow-[0_4px_20px_rgba(51,48,46,0.06)] space-y-4 sm:space-y-6">
                      {/* Centered Hero Cover Art with Soft Ambient Depth */}
                      <div className="relative flex flex-col items-center text-center pt-0.5 sm:pt-1">
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute top-2 w-32 h-40 sm:w-40 sm:h-48 rounded-full bg-[#990F3D]/12 dark:bg-[#E05A80]/15 blur-2xl"
                        />
                        <div className="relative z-10">
                          <BookCover
                            coverDataUrl={book.coverDataUrl}
                            title={book.title}
                            author={book.author}
                            size="xl"
                          />
                        </div>

                        <div className="mt-3.5 sm:mt-5 space-y-1 sm:space-y-1.5 max-w-xs px-2">
                          <h1 className="font-serif text-lg sm:text-2xl font-semibold text-[#1A1817] dark:text-[#FFF1E5] leading-snug line-clamp-2">
                            {book.title}
                          </h1>
                          <p className="text-xs text-[#4A433E] dark:text-[#D2C4B8] truncate">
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
                          <p className="text-[11px] font-mono tabular-nums text-[#4A433E] dark:text-[#DFD2C7]">
                            {translationState.progress.completedPages} /{' '}
                            {translationState.progress.totalPages} pages ready
                          </p>
                        </div>
                      )}

                      {/* Playback Error Surface */}
                      {engineSnap.errorMessage && (
                        <div className="rounded-xl p-3 bg-[#FCE8E6] dark:bg-red-950/35 border border-[#E6B8B3] dark:border-red-900/50 text-xs text-[#8A1C1C] dark:text-red-300 flex items-center justify-between gap-2">
                          <span>{engineSnap.errorMessage}</span>
                          <button
                            type="button"
                            onClick={() => void engineRef.current?.playIndex(engineSnap.segmentIndex)}
                            className="font-medium underline inline-flex items-center gap-1 shrink-0 cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                            Retry
                          </button>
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
                        <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-[#4A433E] dark:text-[#D2C4B8]">
                          <span>
                            Part {Math.min(engineSnap.totalSegments, engineSnap.segmentIndex + 1)} /{' '}
                            {engineSnap.totalSegments}
                          </span>
                          <span>
                            {isBuffering
                              ? 'Starting audio...'
                              : engineSnap.bufferedSecondsAhead >= 60
                                ? `${(engineSnap.bufferedSecondsAhead / 60).toFixed(1)} min ready${engineSnap.isBufferingAhead ? ' · preparing...' : ''}`
                                : engineSnap.isBufferingAhead
                                  ? engineSnap.bufferedSecondsAhead >= 15
                                    ? `${engineSnap.bufferedSecondsAhead}s ready · preparing...`
                                    : 'Preparing next part...'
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
                          onClick={() => {
                            engineRef.current?.stop();
                            void pushDriveSyncNow();
                          }}
                          aria-label="Stop narration"
                          className="min-h-[44px] min-w-[44px] rounded-full hover:bg-[#F2DFCE] dark:hover:bg-[#312824] text-[#4A433E] dark:text-[#D2C4B8] inline-flex items-center justify-center transition-colors cursor-pointer"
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
                          onClick={() => void handlePlayPause()}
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
                          onClick={() => void handleToggleLiveMic()}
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

                      {/* Player Utility Dock: Voice Dropdown (Grouped), Sleep Timer, Speed Dropdown, Theme */}
                      {(() => {
                        const femaleVoices = GEMINI_VOICES.filter((v) => v.gender === 'Female');
                        const maleVoices = GEMINI_VOICES.filter((v) => v.gender === 'Male');

                        return (
                          <div className="pt-3.5 sm:pt-4 border-t border-[#EAD7C6] dark:border-[#3B302B] space-y-2.5">
                            {/* Row 1: Single Grouped Voice Dropdown (Female & Male) */}
                            <div className="space-y-1">
                              <label
                                htmlFor="player-voice-select"
                                className="sr-only"
                              >
                                Narrator voice
                              </label>
                              <select
                                id="player-voice-select"
                                aria-label="Narrator voice"
                                value={settings.voice}
                                onChange={(e) =>
                                  setSettings((prev) => ({ ...prev, voice: e.target.value }))
                                }
                                className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#FFF1E5] dark:bg-[#1A1513] border border-[#D8C1AD] dark:border-[#4A3D36] text-base sm:text-xs font-medium text-[#1A1817] dark:text-[#FFF1E5] focus:outline-none focus:border-[#990F3D] dark:focus:border-[#E05A80] cursor-pointer"
                              >
                                <optgroup label="Female Voices">
                                  {femaleVoices.map((v) => (
                                    <option key={v.id} value={v.id}>
                                      {v.label} — {v.tone}
                                    </option>
                                  ))}
                                </optgroup>
                                <optgroup label="Male Voices">
                                  {maleVoices.map((v) => (
                                    <option key={v.id} value={v.id}>
                                      {v.label} — {v.tone}
                                    </option>
                                  ))}
                                </optgroup>
                              </select>
                            </div>

                            {/* Row 2: Sleep Timer Button (30 / 60 / 90 min) */}
                            <button
                              type="button"
                              onClick={() => setIsSleepTimerOpen(true)}
                              className={`w-full min-h-[44px] px-3.5 rounded-xl border text-xs font-medium transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                                sleepTimerRemainingSec !== null
                                  ? 'bg-[#990F3D]/10 dark:bg-[#E05A80]/15 border-[#990F3D]/40 dark:border-[#E05A80]/45 text-[#990F3D] dark:text-[#F698B5]'
                                  : 'bg-[#FFF1E5] dark:bg-[#1A1513] border-[#D8C1AD] dark:border-[#4A3D36] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] text-[#1A1817] dark:text-[#FFF1E5]'
                              }`}
                            >
                              <span className="inline-flex items-center gap-2 min-w-0">
                                <Timer className="w-4 h-4 shrink-0 text-[#990F3D] dark:text-[#F07A9E]" />
                                <span className="truncate">
                                  {sleepTimerRemainingSec !== null
                                    ? `Sleep Timer · Stops in ${formatRemainingTime(sleepTimerRemainingSec)}`
                                    : 'Stop after 30 / 60 / 90 min'}
                                </span>
                              </span>
                              <span className="font-mono tabular-nums text-[11px] text-[#4A433E] dark:text-[#D2C4B8] shrink-0">
                                {sleepTimerDurationMin ? `${sleepTimerDurationMin}m` : 'Sleep'}
                              </span>
                            </button>

                            {/* Row 3: Speed Dropdown (0.5x – 3x) & Theme Toggle */}
                            <div className="flex items-center gap-2">
                              <div className="flex-1 relative">
                                <label htmlFor="player-speed-select" className="sr-only">
                                  Playback speed
                                </label>
                                <select
                                  id="player-speed-select"
                                  aria-label="Playback speed"
                                  value={String(settings.speed)}
                                  onChange={(e) => {
                                    const nextSpeed = Number(e.target.value);
                                    if (Number.isFinite(nextSpeed)) {
                                      setSettings((prev) => ({ ...prev, speed: nextSpeed }));
                                    }
                                  }}
                                  className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#FFF1E5] dark:bg-[#1A1513] border border-[#D8C1AD] dark:border-[#4A3D36] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] text-base sm:text-xs font-mono tabular-nums font-semibold text-[#1A1817] dark:text-[#FFF1E5] focus:outline-none focus:border-[#990F3D] dark:focus:border-[#E05A80] cursor-pointer"
                                >
                                  {PLAYBACK_SPEEDS.map((spd) => (
                                    <option key={spd} value={String(spd)}>
                                      Speed {formatSpeedLabel(spd)}
                                    </option>
                                  ))}
                                </select>
                              </div>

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
                                className="flex-1 min-h-[44px] px-3.5 rounded-xl bg-[#FFF1E5] dark:bg-[#1A1513] border border-[#D8C1AD] dark:border-[#4A3D36] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] text-xs font-medium text-[#1A1817] dark:text-[#FFF1E5] inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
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

                  {/* RIGHT COLUMN: Collapsed Ask & Research Button + Sentence Follow-Along Book Reader */}
                  <div className="lg:col-span-7 xl:col-span-8 space-y-4 sm:space-y-5 min-w-0">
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
                      onSubmitCommand={(cmd) => void handleSubmitTextCommand(cmd)}
                      onToggleLiveMic={() => void handleToggleLiveMic()}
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
                      <div className="px-4 sm:px-7 py-3.5 sm:py-4 border-b border-[#EAD7C6] dark:border-[#3B302B] flex flex-wrap items-center justify-between gap-2.5">
                        <div className="min-w-0 flex items-center gap-2 text-xs text-[#4A433E] dark:text-[#D2C4B8] tabular-nums">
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
                              className="min-h-[44px] px-3 rounded-xl border border-[#D8C1AD] dark:border-[#4A3D36] text-xs font-medium text-[#262321] dark:text-[#F2E3D5] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] whitespace-nowrap cursor-pointer"
                            >
                              {showOriginalAlongside ? 'Hindi Only' : 'Show Bilingual'}
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={currentPage <= 1}
                            onClick={() => void handleJumpPageDisplay(currentPage - 1)}
                            aria-label="Previous page"
                            className="min-h-[44px] min-w-[44px] rounded-xl border border-[#D8C1AD] dark:border-[#4A3D36] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] inline-flex items-center justify-center disabled:opacity-35 cursor-pointer"
                          >
                            <ChevronLeft className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            disabled={currentPage >= book.totalPages}
                            onClick={() => void handleJumpPageDisplay(currentPage + 1)}
                            aria-label="Next page"
                            className="min-h-[44px] min-w-[44px] rounded-xl border border-[#D8C1AD] dark:border-[#4A3D36] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] inline-flex items-center justify-center disabled:opacity-35 cursor-pointer"
                          >
                            <ChevronRight className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      {/* Book Narration Text (Tap any sentence to start reading from there) */}
                      <div className="px-5 sm:px-8 py-6 sm:py-8 space-y-3 max-w-[72ch]">
                        {isOcrPageLoading ? (
                          <div className="py-10 flex items-center justify-center gap-2.5 text-sm text-[#4A433E] dark:text-[#D2C4B8]">
                            <Loader2 className="w-4 h-4 animate-spin text-[#990F3D] dark:text-[#F07A9E]" />
                            <span>Recognising text on scanned page {currentPage}...</span>
                          </div>
                        ) : (activePageObj?.paragraphs ?? []).length === 0 ? (
                          <div className="py-8 text-center space-y-2">
                            <p className="text-sm font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
                              {activePageObj?.ocrFailed
                                ? 'Could not read this scanned page'
                                : 'No readable text on this page'}
                            </p>
                            <p className="text-xs text-[#4A433E] dark:text-[#D2C4B8]">
                              {activePageObj?.ocrFailed
                                ? 'This page appears to be an image or unclear scan. Use the arrows above to move to the next page.'
                                : 'This page may be an illustration or divider page. Tap next to continue.'}
                            </p>
                          </div>
                        ) : (
                          (activePageObj?.paragraphs ?? []).map((origPara, pIdx) => {
                            const translatedPara = currentTranslatedParagraphs?.[pIdx];
                            const showingHindi =
                              settings.language === 'hi' && Boolean(translatedPara);
                            const sentences = sentencesByParagraph[pIdx] || [];

                            const isCurrentSpokenPara = activeReadAlong
                              ? activeReadAlong.paragraphIndex === pIdx
                              : currentParagraphIdx === pIdx;

                            return (
                              <div
                                key={`${currentPage}_${pIdx}`}
                                className={`pl-4 pr-3 py-2.5 rounded-xl border-l-2 transition-colors ${
                                  isCurrentSpokenPara
                                    ? 'border-[#990F3D] dark:border-[#F07A9E] bg-[#990F3D]/[0.03] dark:bg-[#E05A80]/[0.05]'
                                    : 'border-transparent'
                                }`}
                              >
                                <p className="text-[16px] sm:text-[16.5px] leading-[1.95] text-[#262321] dark:text-[#E8DACD]">
                                  {sentences.map((sentence, sIdx) => {
                                    const isActiveSentence =
                                      isCurrentSpokenPara &&
                                      Boolean(activeReadAlong) &&
                                      activeReadAlong!.sentenceIndex === sIdx;
                                    const isAlreadyRead =
                                      isCurrentSpokenPara &&
                                      Boolean(activeReadAlong) &&
                                      sIdx < activeReadAlong!.sentenceIndex;

                                    return (
                                      <span
                                        key={`${currentPage}_${pIdx}_s_${sIdx}`}
                                        ref={isActiveSentence ? activeSentenceRef : undefined}
                                        role="button"
                                        tabIndex={0}
                                        title="Tap to start reading from this sentence"
                                        onClick={() => void handleClickSentence(pIdx, sIdx)}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter' || e.key === ' ') {
                                            e.preventDefault();
                                            void handleClickSentence(pIdx, sIdx);
                                          }
                                        }}
                                        className={`cursor-pointer rounded-md transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#990F3D] ${
                                          isActiveSentence
                                            ? 'bg-[#990F3D]/15 dark:bg-[#E05A80]/25 text-[#1A1817] dark:text-[#FFF1E5] px-1 py-0.5 -mx-0.5 font-medium underline decoration-[#990F3D]/70 dark:decoration-[#F07A9E]/80 decoration-2 underline-offset-[5px]'
                                            : isAlreadyRead
                                              ? 'text-[#4A433E] dark:text-[#BFB0A2] hover:bg-[#F2DFCE]/80 dark:hover:bg-white/[0.06] px-0.5 -mx-0.5'
                                              : 'hover:bg-[#F2DFCE]/80 dark:hover:bg-white/[0.06] px-0.5 -mx-0.5'
                                        }`}
                                      >
                                        {sentence.text}
                                      </span>
                                    );
                                  })}
                                </p>
                                {showingHindi && showOriginalAlongside && (
                                  <p className="mt-2.5 pt-2.5 border-t border-[#E3CCB8] dark:border-[#3B302B] text-xs leading-relaxed text-[#4A433E] dark:text-[#D2C4B8]">
                                    {origPara}
                                  </p>
                                )}
                              </div>
                            );
                          })
                        )}
                      </div>

                      {/* Page Action Footer */}
                      <div className="px-4 sm:px-7 py-3.5 border-t border-[#EAD7C6] dark:border-[#3B302B] bg-[#F7E8DB]/65 dark:bg-[#1D1715] flex flex-wrap items-center justify-between gap-2.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              void handleSubmitTextCommand(
                                'Explain the current paragraph in simple Hindi.'
                              )
                            }
                            disabled={isProcessingCommand}
                            className="min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8C1AD] dark:border-[#4A3D36] bg-[#FFF7F0] dark:bg-[#241D1A] hover:border-[#990F3D]/50 text-xs font-medium text-[#1A1817] dark:text-[#FFF1E5] inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                          >
                            <Sparkles className="w-3.5 h-3.5 text-[#990F3D] dark:text-[#F07A9E]" />
                            Explain paragraph
                          </button>
                          {!driveSyncEnabled ? (
                            <button
                              type="button"
                              onClick={() => setShowEnableDriveSyncConfirm(true)}
                              className="min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8C1AD] dark:border-[#4A3D36] bg-[#FFF7F0] dark:bg-[#241D1A] hover:border-[#990F3D]/50 text-xs font-medium text-[#1A1817] dark:text-[#FFF1E5] inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                            >
                              <Cloud className="w-3.5 h-3.5 text-[#990F3D] dark:text-[#F07A9E]" />
                              Sync to Drive
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => void handleSyncNow()}
                              className="min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8C1AD] dark:border-[#4A3D36] bg-[#FFF7F0] dark:bg-[#241D1A] hover:border-[#990F3D]/50 text-xs font-medium text-[#3A3430] dark:text-[#DFD2C7] inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                            >
                              <Cloud className="w-3.5 h-3.5 text-[#990F3D] dark:text-[#F07A9E]" />
                              {driveSyncStatus === 'syncing'
                                ? 'Syncing...'
                                : driveAccessToken
                                  ? 'Synced to Drive'
                                  : 'Reconnect Sync'}
                            </button>
                          )}
                        </div>

                        <span className="text-[11px] font-medium text-[#4A433E] dark:text-[#D2C4B8] inline-flex items-center gap-1 tabular-nums">
                          <Bookmark className="w-3 h-3" />
                          Tap any sentence · Saved Page {currentPage}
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
                    : 'text-[#4A433E] dark:text-[#D2C4B8]'
                }`}
              >
                <Icon className="w-5 h-5" />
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
        onSignIn={async (switchAcc) => {
          await handleDriveSignIn(switchAcc);
        }}
        onSignOut={handleDriveSignOut}
        onAuthExpired={handleDriveAuthExpired}
        onOpenLocalPicker={() => topFileInputRef.current?.click()}
        onFileDownloaded={(file, driveFileId) => void handleSelectPdfFile(file, driveFileId)}
      />

      {/* Explicit Confirmation Dialog Before Saving Progress to Google Drive */}
      {showEnableDriveSyncConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#1A1513]/60 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="drive-sync-confirm-title"
        >
          <div className="w-full max-w-md rounded-2xl bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#E3CCB8] dark:border-[#3B302B] p-6 space-y-4 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#F2DFCE] dark:bg-[#312621] border border-[#DFC7B2] dark:border-[#4A3D36] flex items-center justify-center text-[#990F3D] dark:text-[#F07A9E] shrink-0">
                <Cloud className="w-5 h-5" />
              </div>
              <div>
                <h3
                  id="drive-sync-confirm-title"
                  className="font-serif text-lg font-semibold text-[#1A1817] dark:text-[#FFF1E5]"
                >
                  Save reading progress to Google Drive?
                </h3>
                <p className="text-xs sm:text-sm text-[#3A3430] dark:text-[#DFD2C7] mt-1 leading-relaxed">
                  Kahaanibaaz will store a small private sync file in your Google Drive app folder
                  with your current page, language, voice, and playback speed so you can continue on
                  your phone or computer. None of your other Drive files are modified.
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowEnableDriveSyncConfirm(false)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D4BCA7] dark:border-[#4A3D36] text-sm font-medium text-[#1A1817] dark:text-[#FFF1E5] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] cursor-pointer"
              >
                Not now
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmEnableDriveSync()}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[#990F3D] hover:bg-[#7D0C31] dark:bg-[#C42B5B] dark:hover:bg-[#D63B6C] text-[#FFF7F0] text-sm font-medium cursor-pointer"
              >
                Enable &amp; Sync
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Sleep Timer Bottom Sheet / Modal */}
      <SleepTimerSheet
        open={isSleepTimerOpen}
        activeDurationMin={sleepTimerDurationMin}
        remainingSeconds={sleepTimerRemainingSec}
        onSelectMinutes={handleStartSleepTimer}
        onCancelTimer={handleCancelSleepTimer}
        onClose={() => setIsSleepTimerOpen(false)}
      />

      <OfflineIndicator />
    </div>
  );
}
