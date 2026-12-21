import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  HardDrive,
  KeyRound,
  ShieldCheck,
  Smartphone,
  Trash2,
} from 'lucide-react';
import {
  clearGeminiApiKey,
  clearGoogleClientId,
  getGeminiApiKey,
  getGoogleClientId,
  hasGoogleClientId,
  setGeminiApiKey,
  setGoogleClientId,
  subscribeGoogleClientIdChange,
} from '../services/apiKeyStore';
import { PWAInstallButton } from './PWAInstallButton';

interface SettingsViewProps {
  hasApiKey: boolean;
}

export function SettingsView({ hasApiKey }: SettingsViewProps) {
  const [keyInput, setKeyInput] = useState<string>(() => getGeminiApiKey());
  const [showKey, setShowKey] = useState<boolean>(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  const [clientIdInput, setClientIdInput] = useState<string>(() => getGoogleClientId());
  const [savedClientId, setSavedClientId] = useState<boolean>(() => hasGoogleClientId());
  const [clientIdMessage, setClientIdMessage] = useState<string | null>(null);
  const [copiedOrigin, setCopiedOrigin] = useState<boolean>(false);

  const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';

  useEffect(() => {
    setKeyInput(getGeminiApiKey());
  }, [hasApiKey]);

  useEffect(() => {
    const sync = () => {
      setClientIdInput(getGoogleClientId());
      setSavedClientId(hasGoogleClientId());
    };
    const unsub = subscribeGoogleClientIdChange(sync);
    window.addEventListener('storage', sync);
    return () => {
      unsub();
      window.removeEventListener('storage', sync);
    };
  }, []);

  const handleSaveKey = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = keyInput.trim();
    setGeminiApiKey(trimmed);
    setKeyInput(trimmed);
    setSaveMessage(
      trimmed
        ? 'Gemini API key saved in this browser.'
        : 'API key cleared from this browser.'
    );
  };

  const handleClearKey = () => {
    clearGeminiApiKey();
    setKeyInput('');
    setShowKey(false);
    setSaveMessage('API key removed from this browser.');
  };

  const handleSaveClientId = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = clientIdInput.trim();
    setGoogleClientId(trimmed);
    setClientIdInput(trimmed);
    setSavedClientId(Boolean(trimmed));
    setClientIdMessage(
      trimmed
        ? 'Google Drive Client ID saved in this browser. You can now open PDFs from Google Drive.'
        : 'Google Drive Client ID cleared from this browser.'
    );
  };

  const handleClearClientId = () => {
    clearGoogleClientId();
    setClientIdInput('');
    setSavedClientId(false);
    setClientIdMessage('Google Drive Client ID removed from this browser.');
  };

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-9 space-y-8">
      <div className="border-b border-[#DFC7B2] dark:border-[#3B302B] pb-5">
        <h1 className="font-serif text-2xl sm:text-3xl font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
          Settings
        </h1>
        <p className="text-sm text-[#66605C] dark:text-[#B8A89B] mt-0.5">
          Connect your Gemini API key, enable Google Drive on GitHub Pages, and install Svara on
          your phone.
        </p>
      </div>

      {/* Gemini API Key Section */}
      <section className="rounded-3xl bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#E3CCB8] dark:border-[#3B302B] p-5 sm:p-7 space-y-5 shadow-[0_2px_10px_rgba(51,48,46,0.04)]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#F2DFCE] dark:bg-[#312621] border border-[#DFC7B2] dark:border-[#4A3D36] flex items-center justify-center text-[#990F3D] dark:text-[#F07A9E] shrink-0">
              <KeyRound className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-serif text-lg sm:text-xl font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
                Gemini API Key
              </h2>
              <p className="text-xs sm:text-sm text-[#66605C] dark:text-[#B8A89B] mt-0.5">
                Required for AI narration voices, English-to-Hindi translation, voice commands, and
                Q&amp;A.
              </p>
            </div>
          </div>

          {hasApiKey ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[#E6F4EA] dark:bg-emerald-950/50 border border-[#B7DFC2] dark:border-emerald-800/60 text-xs font-medium text-[#186A3B] dark:text-emerald-300 shrink-0">
              <CheckCircle2 className="w-3.5 h-3.5" />
              Saved in this browser
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[#FEF3E2] dark:bg-amber-950/50 border border-[#F0D1A1] dark:border-amber-800/60 text-xs font-medium text-[#9A5B13] dark:text-amber-300 shrink-0">
              <AlertTriangle className="w-3.5 h-3.5" />
              No key saved
            </span>
          )}
        </div>

        {!hasApiKey && (
          <div className="rounded-xl p-3.5 bg-[#FEF3E2] dark:bg-amber-950/35 border border-[#F0D1A1] dark:border-amber-900/60 text-xs sm:text-sm text-[#7A470E] dark:text-amber-200 leading-relaxed">
            No Gemini API key is saved yet. Paste your personal Gemini API key below so Svara can
            narrate your PDFs, translate pages into Hindi, and answer questions.
          </div>
        )}

        <form onSubmit={handleSaveKey} className="space-y-4">
          <div className="space-y-2">
            <label
              htmlFor="gemini-api-key-input"
              className="block text-xs font-semibold text-[#1A1817] dark:text-[#FFF1E5]"
            >
              Your Gemini API Key
            </label>
            <div className="flex flex-col sm:flex-row gap-2.5">
              <div className="relative flex-1">
                <input
                  id="gemini-api-key-input"
                  type={showKey ? 'text' : 'password'}
                  value={keyInput}
                  onChange={(e) => {
                    setKeyInput(e.target.value);
                    if (saveMessage) setSaveMessage(null);
                  }}
                  placeholder="Paste your Gemini API key (starts with AIza...)"
                  autoComplete="off"
                  spellCheck={false}
                  className="w-full min-h-[44px] pl-3.5 pr-11 rounded-xl bg-[#FFF1E5] dark:bg-[#1A1513] border border-[#D8C1AD] dark:border-[#4A3D36] text-sm font-mono text-[#1A1817] dark:text-[#FFF1E5] placeholder:font-sans placeholder:text-[#8A7E76] focus:outline-none focus:border-[#990F3D] dark:focus:border-[#E05A80]"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((prev) => !prev)}
                  aria-label={showKey ? 'Hide API key' : 'Show API key'}
                  className="absolute right-2 top-1/2 -translate-y-1/2 min-h-[34px] min-w-[34px] rounded-lg text-[#66605C] dark:text-[#A59487] hover:text-[#1A1817] dark:hover:text-[#FFF1E5] inline-flex items-center justify-center cursor-pointer"
                >
                  {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>

              <button
                type="submit"
                className="min-h-[44px] px-5 py-2 rounded-xl bg-[#990F3D] hover:bg-[#7D0C31] dark:bg-[#C42B5B] dark:hover:bg-[#D63B6C] text-[#FFF7F0] text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Save Key
              </button>

              {hasApiKey && (
                <button
                  type="button"
                  onClick={handleClearKey}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D4BCA7] dark:border-[#4A3D36] hover:bg-[#FCE8E6] dark:hover:bg-red-950/40 text-[#8A1C1C] dark:text-red-300 text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                  Remove
                </button>
              )}
            </div>
          </div>

          {saveMessage && (
            <p className="text-xs font-medium text-[#186A3B] dark:text-emerald-300">
              {saveMessage}
            </p>
          )}
        </form>

        <div className="pt-4 border-t border-[#EAD7C6] dark:border-[#3B302B] space-y-3 text-xs text-[#66605C] dark:text-[#B8A89B]">
          <div className="flex items-start gap-2">
            <ShieldCheck className="w-4 h-4 text-[#990F3D] dark:text-[#F07A9E] shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              <strong>Stored locally only:</strong> Your API key is saved only inside this
              browser&apos;s <code className="font-mono">localStorage</code> and sent directly to
              Google&apos;s Gemini API. It is never stored in the app code or your GitHub repository.
            </p>
          </div>

          <div className="rounded-xl bg-[#FFF1E5] dark:bg-[#1A1513] border border-[#E3CCB8] dark:border-[#3B302B] p-4 space-y-2">
            <p className="font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
              How to get a free Gemini API key:
            </p>
            <ol className="list-decimal list-inside space-y-1 leading-relaxed">
              <li>
                Open{' '}
                <a
                  href="https://aistudio.google.com/apikey"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[#990F3D] dark:text-[#F07A9E] font-medium underline underline-offset-2 inline-flex items-center gap-0.5"
                >
                  Google AI Studio API Keys
                  <ExternalLink className="w-3 h-3" />
                </a>{' '}
                and sign in with your Google account.
              </li>
              <li>
                Click <strong>Create API key</strong> and copy the key it generates.
              </li>
              <li>
                Paste the key in the box above and tap <strong>Save Key</strong>.
              </li>
            </ol>
          </div>
        </div>
      </section>

      {/* Google Drive Connection (GitHub Pages OAuth Client ID) */}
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
              <p className="text-xs sm:text-sm text-[#66605C] dark:text-[#B8A89B] mt-0.5">
                Browse your Google Drive folders and open PDF books directly from GitHub Pages.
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
            Google OAuth Client ID (for GitHub Pages)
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
              className="flex-1 min-h-[44px] px-3.5 rounded-xl bg-[#FFF1E5] dark:bg-[#1A1513] border border-[#D8C1AD] dark:border-[#4A3D36] text-xs sm:text-sm font-mono text-[#1A1817] dark:text-[#FFF1E5] placeholder:font-sans placeholder:text-[#8A7E76] focus:outline-none focus:border-[#990F3D] dark:focus:border-[#E05A80]"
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

        <div className="rounded-xl bg-[#FFF1E5] dark:bg-[#1A1513] border border-[#E3CCB8] dark:border-[#3B302B] p-4 space-y-2.5 text-xs text-[#66605C] dark:text-[#B8A89B]">
          <p className="font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
            One-time setup to enable Google Drive on GitHub Pages (free):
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
            <p className="text-xs sm:text-sm text-[#66605C] dark:text-[#B8A89B] mt-0.5">
              Add Svara to your home screen for full-screen audiobook playback without browser bars.
            </p>
          </div>
        </div>

        <div className="pt-1">
          <PWAInstallButton variant="settings" />
        </div>
      </section>
    </div>
  );
}
