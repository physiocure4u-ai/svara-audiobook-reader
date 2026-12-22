import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Cloud,
  CloudOff,
  Copy,
  Database,
  ExternalLink,
  Eye,
  EyeOff,
  HardDrive,
  KeyRound,
  Loader2,
  RefreshCw,
  Smartphone,
  Trash2,
} from 'lucide-react';
import {
  clearGeminiApiKey,
  clearGoogleClientId,
  getGeminiApiKey,
  getGoogleClientId,
  hasGeminiApiKey,
  hasGoogleClientId,
  setGeminiApiKey,
  setGoogleClientId,
  subscribeGeminiApiKeyChange,
  subscribeGoogleClientIdChange,
} from '../services/apiKeyStore';
import { isAiStudioOrigin, type DriveAccountUser } from '../services/googleDrive';
import { PWAInstallButton } from './PWAInstallButton';

export interface AudioCacheStats {
  count: number;
  totalBytes: number;
}

interface SettingsViewProps {
  driveUser: DriveAccountUser | null;
  isDriveConnected: boolean;
  driveSyncEnabled: boolean;
  driveSyncStatus: 'idle' | 'syncing' | 'synced' | 'error';
  driveSyncError: string | null;
  lastSyncedAt: number | null;
  audioCacheStats: AudioCacheStats;
  onRequestEnableDriveSync: () => void;
  onDisableDriveSync: () => void;
  onSyncNow: () => void;
  onClearSavedAudio: () => Promise<void>;
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 MB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatSyncTime(ts: number | null): string {
  if (!ts) return 'Not synced yet';
  try {
    return new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  } catch {
    return 'Synced';
  }
}

export function SettingsView({
  driveUser,
  isDriveConnected,
  driveSyncEnabled,
  driveSyncStatus,
  driveSyncError,
  lastSyncedAt,
  audioCacheStats,
  onRequestEnableDriveSync,
  onDisableDriveSync,
  onSyncNow,
  onClearSavedAudio,
}: SettingsViewProps) {
  const [geminiKeyInput, setGeminiKeyInput] = useState<string>(() => getGeminiApiKey());
  const [savedGeminiKey, setSavedGeminiKey] = useState<boolean>(() => hasGeminiApiKey());
  const [showGeminiKey, setShowGeminiKey] = useState<boolean>(false);
  const [geminiKeyMessage, setGeminiKeyMessage] = useState<string | null>(null);
  const [clientIdInput, setClientIdInput] = useState<string>(() => getGoogleClientId());
  const [savedClientId, setSavedClientId] = useState<boolean>(() => hasGoogleClientId());
  const [clientIdMessage, setClientIdMessage] = useState<string | null>(null);
  const [copiedOrigin, setCopiedOrigin] = useState<boolean>(false);
  const [confirmClearAudio, setConfirmClearAudio] = useState<boolean>(false);
  const [clearingAudio, setClearingAudio] = useState<boolean>(false);
  const [clearedNotice, setClearedNotice] = useState<string | null>(null);

  const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  const needsExternalGeminiKey = !isAiStudioOrigin() && !savedGeminiKey;

  useEffect(() => {
    const sync = () => {
      setGeminiKeyInput(getGeminiApiKey());
      setSavedGeminiKey(hasGeminiApiKey());
      setClientIdInput(getGoogleClientId());
      setSavedClientId(hasGoogleClientId());
    };
    const unsubGemini = subscribeGeminiApiKeyChange(sync);
    const unsubDrive = subscribeGoogleClientIdChange(sync);
    window.addEventListener('storage', sync);
    return () => {
      unsubGemini();
      unsubDrive();
      window.removeEventListener('storage', sync);
    };
  }, []);

  const handleSaveGeminiKey = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = geminiKeyInput.trim();
    setGeminiApiKey(trimmed);
    setGeminiKeyInput(trimmed);
    setSavedGeminiKey(Boolean(trimmed));
    setGeminiKeyMessage(
      trimmed
        ? 'Gemini API key saved in this browser only. Narration, translation, and voice commands are ready.'
        : 'Gemini API key cleared from this browser.'
    );
  };

  const handleClearGeminiKey = () => {
    clearGeminiApiKey();
    setGeminiKeyInput('');
    setSavedGeminiKey(false);
    setShowGeminiKey(false);
    setGeminiKeyMessage('Gemini API key removed from this browser.');
  };

  const handleSaveClientId = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = clientIdInput.trim();
    setGoogleClientId(trimmed);
    setClientIdInput(trimmed);
    setSavedClientId(Boolean(trimmed));
    setClientIdMessage(
      trimmed
        ? 'Google Drive Client ID saved in this browser. You can now open PDFs and sync progress with Google Drive.'
        : 'Google Drive Client ID cleared from this browser.'
    );
  };

  const handleClearClientId = () => {
    clearGoogleClientId();
    setClientIdInput('');
    setSavedClientId(false);
    setClientIdMessage('Google Drive Client ID removed from this browser.');
  };

  const handleConfirmClearAudio = async () => {
    setClearingAudio(true);
    try {
      await onClearSavedAudio();
      setClearedNotice('Saved audio cleared. Pages will generate fresh audio when played again.');
    } finally {
      setClearingAudio(false);
      setConfirmClearAudio(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-9 space-y-7">
      <div className="border-b border-[#DFC7B2] dark:border-[#3B302B] pb-5">
        <h1 className="font-serif text-2xl sm:text-3xl font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
          Settings
        </h1>
        <p className="text-sm text-[#4A433E] dark:text-[#D2C4B8] mt-0.5">
          Manage your Gemini API key, sync your reading spot across devices, manage saved audio, and
          install on your phone.
        </p>
      </div>

      {/* Personal Gemini API Key (Browser-Only for GitHub Pages / Self-Hosting) */}
      <section className="rounded-3xl bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#E3CCB8] dark:border-[#3B302B] p-5 sm:p-7 space-y-4 shadow-[0_2px_10px_rgba(51,48,46,0.04)]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#F2DFCE] dark:bg-[#312621] border border-[#DFC7B2] dark:border-[#4A3D36] flex items-center justify-center text-[#990F3D] dark:text-[#F07A9E] shrink-0">
              <KeyRound className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-serif text-lg sm:text-xl font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
                Your Gemini API Key
              </h2>
              <p className="text-xs sm:text-sm text-[#4A433E] dark:text-[#D2C4B8] mt-0.5">
                Used for narration voices, Hindi translation, scanned PDF reading, and Q&amp;A when
                hosted on GitHub Pages. Saved only in this browser — never in the code.
              </p>
            </div>
          </div>

          {savedGeminiKey ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[#E6F4EA] dark:bg-emerald-950/50 border border-[#B7DFC2] dark:border-emerald-800/60 text-xs font-medium text-[#186A3B] dark:text-emerald-300 shrink-0">
              <CheckCircle2 className="w-3.5 h-3.5" />
              Key saved
            </span>
          ) : needsExternalGeminiKey ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[#FEF3C7] dark:bg-amber-950/50 border border-[#F59E0B]/40 text-xs font-medium text-[#92400E] dark:text-amber-300 shrink-0">
              <AlertCircle className="w-3.5 h-3.5" />
              No key saved
            </span>
          ) : null}
        </div>

        <form onSubmit={handleSaveGeminiKey} className="space-y-3">
          <label
            htmlFor="gemini-api-key-input"
            className="block text-xs font-semibold text-[#1A1817] dark:text-[#FFF1E5]"
          >
            Gemini API Key
          </label>
          <div className="flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1">
              <input
                id="gemini-api-key-input"
                type={showGeminiKey ? 'text' : 'password'}
                value={geminiKeyInput}
                onChange={(e) => {
                  setGeminiKeyInput(e.target.value);
                  if (geminiKeyMessage) setGeminiKeyMessage(null);
                }}
                placeholder="Paste your Gemini API key (starts with AIza...)"
                autoComplete="off"
                spellCheck={false}
                className="w-full min-h-[44px] pl-3.5 pr-11 rounded-xl bg-[#FFF1E5] dark:bg-[#1A1513] border border-[#D8C1AD] dark:border-[#4A3D36] text-xs sm:text-sm font-mono text-[#1A1817] dark:text-[#FFF1E5] placeholder:font-sans placeholder:text-[#665E57] dark:placeholder:text-[#B8A89B] focus:outline-none focus:border-[#990F3D] dark:focus:border-[#E05A80]"
              />
              <button
                type="button"
                onClick={() => setShowGeminiKey((v) => !v)}
                aria-label={showGeminiKey ? 'Hide API key' : 'Show API key'}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 w-9 h-9 rounded-lg flex items-center justify-center text-[#5A534E] dark:text-[#C9B7A8] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] cursor-pointer"
              >
                {showGeminiKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            <button
              type="submit"
              className="min-h-[44px] px-5 py-2 rounded-xl bg-[#990F3D] hover:bg-[#7D0C31] dark:bg-[#C42B5B] dark:hover:bg-[#D63B6C] text-[#FFF7F0] text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Save Key
            </button>
            {savedGeminiKey && (
              <button
                type="button"
                onClick={handleClearGeminiKey}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D4BCA7] dark:border-[#4A3D36] hover:bg-[#FCE8E6] dark:hover:bg-red-950/40 text-[#8A1C1C] dark:text-red-300 text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
                Remove
              </button>
            )}
          </div>
          {geminiKeyMessage && (
            <p className="text-xs font-medium text-[#186A3B] dark:text-emerald-300">
              {geminiKeyMessage}
            </p>
          )}
        </form>

        <div className="rounded-xl bg-[#FFF1E5] dark:bg-[#1A1513] border border-[#E3CCB8] dark:border-[#3B302B] p-3.5 text-xs text-[#4A433E] dark:text-[#D2C4B8] leading-relaxed">
          Need a free key? Create one in{' '}
          <a
            href="https://aistudio.google.com/apikey"
            target="_blank"
            rel="noopener noreferrer"
            className="text-[#990F3D] dark:text-[#F07A9E] font-medium underline underline-offset-2 inline-flex items-center gap-0.5"
          >
            Google AI Studio
            <ExternalLink className="w-3 h-3" />
          </a>
          , paste it above, and tap <strong>Save Key</strong>. Your key stays strictly in this
          browser&apos;s local storage and is never uploaded to GitHub.
        </div>
      </section>

      {/* Resume Anywhere: Google Drive Sync */}
      <section className="rounded-3xl bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#E3CCB8] dark:border-[#3B302B] p-5 sm:p-7 space-y-4 shadow-[0_2px_10px_rgba(51,48,46,0.04)]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#F2DFCE] dark:bg-[#312621] border border-[#DFC7B2] dark:border-[#4A3D36] flex items-center justify-center text-[#990F3D] dark:text-[#F07A9E] shrink-0">
              {driveSyncEnabled ? <Cloud className="w-5 h-5" /> : <CloudOff className="w-5 h-5" />}
            </div>
            <div>
              <h2 className="font-serif text-lg sm:text-xl font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
                Resume Anywhere (Google Drive Sync)
              </h2>
              <p className="text-xs sm:text-sm text-[#4A433E] dark:text-[#D2C4B8] mt-0.5">
                Save your current page, language, voice, and speed to your private Google Drive app
                folder so you can continue on your phone or computer.
              </p>
            </div>
          </div>

          {driveSyncEnabled && isDriveConnected && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[#E6F4EA] dark:bg-emerald-950/50 border border-[#B7DFC2] dark:border-emerald-800/60 text-xs font-medium text-[#186A3B] dark:text-emerald-300 shrink-0">
              <CheckCircle2 className="w-3.5 h-3.5" />
              Sync on
            </span>
          )}
        </div>

        <div className="rounded-xl bg-[#FFF1E5] dark:bg-[#1A1513] border border-[#E3CCB8] dark:border-[#3B302B] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-0.5 text-xs text-[#4A433E] dark:text-[#D2C4B8]">
            {driveSyncEnabled ? (
              <>
                <p className="font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
                  {isDriveConnected
                    ? `Connected as ${driveUser?.email || driveUser?.displayName || 'Google Account'}`
                    : 'Sync enabled — reconnect Google Drive to sync this session'}
                </p>
                <p>
                  {driveSyncStatus === 'syncing'
                    ? 'Syncing your reading place...'
                    : lastSyncedAt
                      ? `Last synced at ${formatSyncTime(lastSyncedAt)}`
                      : 'Ready to sync your bookmark, language, voice, and speed.'}
                </p>
              </>
            ) : (
              <>
                <p className="font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
                  Cloud sync is currently off
                </p>
                <p>
                  Your progress is saved locally in this browser. Turn on Google Drive sync to carry
                  on from the same spot on any device.
                </p>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {!driveSyncEnabled ? (
              <button
                type="button"
                onClick={onRequestEnableDriveSync}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[#990F3D] hover:bg-[#7D0C31] dark:bg-[#C42B5B] dark:hover:bg-[#D63B6C] text-[#FFF7F0] text-sm font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
              >
                <Cloud className="w-4 h-4" />
                Enable Drive Sync
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={driveSyncStatus === 'syncing'}
                  onClick={onSyncNow}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-[#990F3D] hover:bg-[#7D0C31] dark:bg-[#C42B5B] dark:hover:bg-[#D63B6C] text-[#FFF7F0] text-sm font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60"
                >
                  {driveSyncStatus === 'syncing' ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <RefreshCw className="w-4 h-4" />
                  )}
                  <span>{isDriveConnected ? 'Sync Now' : 'Reconnect & Sync'}</span>
                </button>
                <button
                  type="button"
                  onClick={onDisableDriveSync}
                  className="min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D4BCA7] dark:border-[#4A3D36] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] text-[#3A3430] dark:text-[#E6D6C8] text-xs font-medium whitespace-nowrap cursor-pointer"
                >
                  Turn Off
                </button>
              </>
            )}
          </div>
        </div>

        {driveSyncError && (
          <p className="text-xs font-medium text-[#B91C1C] dark:text-red-300">{driveSyncError}</p>
        )}
      </section>

      {/* Saved Audio Cache Management */}
      <section className="rounded-3xl bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#E3CCB8] dark:border-[#3B302B] p-5 sm:p-7 space-y-4 shadow-[0_2px_10px_rgba(51,48,46,0.04)]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#F2DFCE] dark:bg-[#312621] border border-[#DFC7B2] dark:border-[#4A3D36] flex items-center justify-center text-[#990F3D] dark:text-[#F07A9E] shrink-0">
              <Database className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-serif text-lg sm:text-xl font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
                Saved Audio
              </h2>
              <p className="text-xs sm:text-sm text-[#4A433E] dark:text-[#D2C4B8] mt-0.5">
                Generated narration is saved on this device so replaying a page is instant and
                doesn&apos;t regenerate audio.
              </p>
            </div>
          </div>
        </div>

        <div className="rounded-xl bg-[#FFF1E5] dark:bg-[#1A1513] border border-[#E3CCB8] dark:border-[#3B302B] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-0.5">
            <p className="text-sm font-semibold text-[#1A1817] dark:text-[#FFF1E5] tabular-nums">
              {audioCacheStats.count === 0
                ? 'No saved audio clips yet'
                : `${audioCacheStats.count} saved audio ${audioCacheStats.count === 1 ? 'clip' : 'clips'} · ${formatBytes(audioCacheStats.totalBytes)}`}
            </p>
            <p className="text-xs text-[#4A433E] dark:text-[#D2C4B8]">
              Clearing saved audio frees browser storage without deleting your books or bookmarks.
            </p>
          </div>

          <button
            type="button"
            disabled={audioCacheStats.count === 0 || clearingAudio}
            onClick={() => setConfirmClearAudio(true)}
            className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D4BCA7] dark:border-[#4A3D36] hover:bg-[#FCE8E6] dark:hover:bg-red-950/40 text-[#8A1C1C] dark:text-red-300 text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45"
          >
            <Trash2 className="w-4 h-4" />
            Clear saved audio
          </button>
        </div>

        {clearedNotice && (
          <p className="text-xs font-medium text-[#186A3B] dark:text-emerald-300">
            {clearedNotice}
          </p>
        )}
      </section>

      {/* Google Drive Connection (Optional OAuth Client ID) */}
      <section className="rounded-3xl bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#E3CCB8] dark:border-[#3B302B] p-5 sm:p-7 space-y-5 shadow-[0_2px_10px_rgba(51,48,46,0.04)]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#F2DFCE] dark:bg-[#312621] border border-[#DFC7B2] dark:border-[#4A3D36] flex items-center justify-center text-[#990F3D] dark:text-[#F07A9E] shrink-0">
              <HardDrive className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-serif text-lg sm:text-xl font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
                Google Drive PDF Library
              </h2>
              <p className="text-xs sm:text-sm text-[#4A433E] dark:text-[#D2C4B8] mt-0.5">
                Browse your Google Drive folders and open PDF books directly.
              </p>
            </div>
          </div>

          {savedClientId && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[#E6F4EA] dark:bg-emerald-950/50 border border-[#B7DFC2] dark:border-emerald-800/60 text-xs font-medium text-[#186A3B] dark:text-emerald-300 shrink-0">
              <CheckCircle2 className="w-3.5 h-3.5" />
              Client ID saved
            </span>
          )}
        </div>

        <form onSubmit={handleSaveClientId} className="space-y-3">
          <label
            htmlFor="google-oauth-client-id"
            className="block text-xs font-semibold text-[#1A1817] dark:text-[#FFF1E5]"
          >
            Google OAuth Client ID (optional, for external domains)
          </label>
          <div className="flex flex-col sm:flex-row gap-2.5">
            <input
              id="google-oauth-client-id"
              type="text"
              value={clientIdInput}
              onChange={(e) => {
                setClientIdInput(e.target.value);
                if (clientIdMessage) setClientIdMessage(null);
              }}
              placeholder="Paste your Client ID (ends with .apps.googleusercontent.com)"
              autoComplete="off"
              spellCheck={false}
              className="flex-1 min-h-[44px] px-3.5 rounded-xl bg-[#FFF1E5] dark:bg-[#1A1513] border border-[#D8C1AD] dark:border-[#4A3D36] text-xs sm:text-sm font-mono text-[#1A1817] dark:text-[#FFF1E5] placeholder:font-sans placeholder:text-[#665E57] dark:placeholder:text-[#B8A89B] focus:outline-none focus:border-[#990F3D] dark:focus:border-[#E05A80]"
            />
            <button
              type="submit"
              className="min-h-[44px] px-5 py-2 rounded-xl bg-[#990F3D] hover:bg-[#7D0C31] dark:bg-[#C42B5B] dark:hover:bg-[#D63B6C] text-[#FFF7F0] text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Save Client ID
            </button>
            {savedClientId && (
              <button
                type="button"
                onClick={handleClearClientId}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D4BCA7] dark:border-[#4A3D36] hover:bg-[#FCE8E6] dark:hover:bg-red-950/40 text-[#8A1C1C] dark:text-red-300 text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
                Remove
              </button>
            )}
          </div>
          {clientIdMessage && (
            <p className="text-xs font-medium text-[#186A3B] dark:text-emerald-300">
              {clientIdMessage}
            </p>
          )}
        </form>

        <div className="rounded-xl bg-[#FFF1E5] dark:bg-[#1A1513] border border-[#E3CCB8] dark:border-[#3B302B] p-4 space-y-2.5 text-xs text-[#4A433E] dark:text-[#D2C4B8]">
          <p className="font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
            One-time setup to enable Google Drive on a custom domain:
          </p>
          <ol className="list-decimal list-inside space-y-1.5 leading-relaxed">
            <li>
              Open{' '}
              <a
                href="https://console.cloud.google.com/apis/library/drive.googleapis.com"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[#990F3D] dark:text-[#F07A9E] font-medium underline underline-offset-2 inline-flex items-center gap-0.5"
              >
                Google Drive API
                <ExternalLink className="w-3 h-3" />
              </a>{' '}
              in Google Cloud Console (create a project if asked) and click <strong>Enable</strong>.
            </li>
            <li>
              Go to{' '}
              <a
                href="https://console.cloud.google.com/apis/credentials"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[#990F3D] dark:text-[#F07A9E] font-medium underline underline-offset-2 inline-flex items-center gap-0.5"
              >
                Credentials
                <ExternalLink className="w-3 h-3" />
              </a>{' '}
              → <strong>Create Credentials → OAuth client ID → Web application</strong>.
            </li>
            <li>
              Under <strong>Authorized JavaScript origins</strong>, click <strong>Add URI</strong>{' '}
              and paste your site&apos;s origin:
              <div className="mt-1.5 flex items-center gap-2">
                <code className="flex-1 px-2.5 py-1.5 rounded-lg bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#D8C1AD] dark:border-[#4A3D36] font-mono text-[11px] text-[#1A1817] dark:text-[#FFF1E5] truncate">
                  {currentOrigin}
                </code>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(currentOrigin);
                    setCopiedOrigin(true);
                    setTimeout(() => setCopiedOrigin(false), 1800);
                  }}
                  className="min-h-[32px] px-2.5 rounded-lg border border-[#D4BCA7] dark:border-[#4A3D36] bg-[#FFF7F0] dark:bg-[#241D1A] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] text-[#1A1817] dark:text-[#FFF1E5] text-[11px] font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  {copiedOrigin ? (
                    <>
                      <Check className="w-3 h-3 text-[#186A3B]" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      Copy
                    </>
                  )}
                </button>
              </div>
            </li>
            <li>
              In <strong>OAuth consent screen → Audience</strong>, add your Gmail address under{' '}
              <strong>Test users</strong>, then paste the Client ID above and tap{' '}
              <strong>Save Client ID</strong>.
            </li>
          </ol>
        </div>
      </section>

      {/* Install on Phone (PWA) Section */}
      <section className="rounded-3xl bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#E3CCB8] dark:border-[#3B302B] p-5 sm:p-7 space-y-4 shadow-[0_2px_10px_rgba(51,48,46,0.04)]">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#F2DFCE] dark:bg-[#312621] border border-[#DFC7B2] dark:border-[#4A3D36] flex items-center justify-center text-[#990F3D] dark:text-[#F07A9E] shrink-0">
            <Smartphone className="w-5 h-5" />
          </div>
          <div>
            <h2 className="font-serif text-lg sm:text-xl font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
              Install Svara on Your Phone
            </h2>
            <p className="text-xs sm:text-sm text-[#4A433E] dark:text-[#D2C4B8] mt-0.5">
              Add Svara to your home screen for full-screen audiobook playback without browser bars.
            </p>
          </div>
        </div>

        <div className="pt-1">
          <PWAInstallButton variant="settings" />
        </div>
      </section>

      {/* Clear Saved Audio Confirmation Modal */}
      {confirmClearAudio && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#1A1513]/60 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-sm rounded-2xl bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#E3CCB8] dark:border-[#3B302B] p-6 space-y-4 shadow-2xl">
            <h3 className="font-serif text-lg font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
              Clear saved audio?
            </h3>
            <p className="text-sm text-[#3A3430] dark:text-[#DFD2C7]">
              This removes {audioCacheStats.count} cached audio{' '}
              {audioCacheStats.count === 1 ? 'clip' : 'clips'} (
              {formatBytes(audioCacheStats.totalBytes)}) from this browser. Your books, bookmarks,
              and translations stay intact.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={clearingAudio}
                onClick={() => setConfirmClearAudio(false)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D4BCA7] dark:border-[#4A3D36] text-sm font-medium text-[#1A1817] dark:text-[#FFF1E5] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={clearingAudio}
                onClick={() => void handleConfirmClearAudio()}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[#B91C1C] hover:bg-[#991B1B] text-white text-sm font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                {clearingAudio && <Loader2 className="w-4 h-4 animate-spin" />}
                Clear audio
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
