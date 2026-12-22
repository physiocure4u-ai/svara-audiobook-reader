import { useState } from 'react';
import { Database, Loader2, Moon, Sun, Trash2, Volume2 } from 'lucide-react';
import {
  formatSpeedLabel,
  GEMINI_VOICES,
  NARRATION_STYLES,
  PLAYBACK_SPEEDS,
  type LanguageCode,
  type NarrationStyleId,
  type ReaderSettings,
} from '../types/audiobook';
import { synthesizeSpeechBlob } from '../services/aiClient';
import type { AudioCacheStats } from './SettingsView';

interface AudioSettingsViewProps {
  settings: ReaderSettings;
  audioCacheStats: AudioCacheStats;
  onChange: (next: ReaderSettings) => void;
  onClearSavedAudio: () => Promise<void>;
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 MB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function AudioSettingsView({
  settings,
  audioCacheStats,
  onChange,
  onClearSavedAudio,
}: AudioSettingsViewProps) {
  const [previewingVoice, setPreviewingVoice] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [confirmClearAudio, setConfirmClearAudio] = useState<boolean>(false);
  const [clearingAudio, setClearingAudio] = useState<boolean>(false);

  const update = (patch: Partial<ReaderSettings>) => {
    onChange({ ...settings, ...patch });
  };

  const handlePreviewVoice = async (voiceId: string) => {
    setPreviewingVoice(voiceId);
    setPreviewError(null);
    try {
      const sampleText =
        settings.language === 'hi'
          ? 'नमस्ते, मैं कहानीबाज़ हूँ। आइए आपकी किताब को सहज, स्वाभाविक और भावपूर्ण आवाज़ में सुनते हैं।'
          : 'Hello, I am Kahaanibaaz. Let us open your book and listen together with warm, natural pacing.';

      const blob = await synthesizeSpeechBlob(
        sampleText,
        { voice: voiceId, style: settings.style, quality: settings.quality },
        settings.language
      );
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audio.playbackRate = settings.speed;
      audio.onended = () => {
        URL.revokeObjectURL(url);
        setPreviewingVoice((cur) => (cur === voiceId ? null : cur));
      };
      audio.onerror = () => {
        URL.revokeObjectURL(url);
        setPreviewingVoice((cur) => (cur === voiceId ? null : cur));
      };
      await audio.play();
    } catch (err: any) {
      setPreviewError(err?.message || 'Could not preview this voice.');
      setPreviewingVoice(null);
    }
  };

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-9 space-y-8">
      <div className="flex items-center justify-between gap-4 border-b border-[#DFC7B2] dark:border-[#3B302B] pb-5">
        <div>
          <h1 className="font-serif text-2xl sm:text-3xl font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
            Voice &amp; Audio Studio
          </h1>
          <p className="text-sm text-[#4A433E] dark:text-[#D2C4B8] mt-0.5">
            Choose narrator voice, storytelling delivery, playback speed, and saved audio.
          </p>
        </div>
        <button
          type="button"
          onClick={() => update({ theme: settings.theme === 'dark' ? 'light' : 'dark' })}
          className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D4BCA7] dark:border-[#4A3D36] bg-[#FFF7F0] dark:bg-[#241D1A] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] text-[#1A1817] dark:text-[#FFF1E5] text-xs font-medium inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
        >
          {settings.theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          {settings.theme === 'dark' ? 'FT Pink Paper' : 'Night Mode'}
        </button>
      </div>

      {/* Reading Language & Quality */}
      <section className="grid grid-cols-1 sm:grid-cols-2 gap-6">
        <div className="space-y-2.5">
          <label className="block text-sm font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
            Default Narration Language
          </label>
          <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#F2DFCE] dark:bg-[#2B221E] border border-[#E3CCB8] dark:border-[#3B302B]">
            {(['en', 'hi'] as LanguageCode[]).map((lang) => (
              <button
                key={lang}
                type="button"
                onClick={() => update({ language: lang })}
                className={`min-h-[44px] rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                  settings.language === lang
                    ? 'bg-[#FFF7F0] dark:bg-[#1A1513] text-[#1A1817] dark:text-[#FFF1E5] shadow-xs'
                    : 'text-[#4A433E] dark:text-[#D2C4B8] hover:text-[#1A1817] dark:hover:text-[#FFF1E5]'
                }`}
              >
                {lang === 'en' ? 'English' : 'हिन्दी (Hindi)'}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-2.5">
          <label className="block text-sm font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
            Voice Quality Mode
          </label>
          <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#F2DFCE] dark:bg-[#2B221E] border border-[#E3CCB8] dark:border-[#3B302B]">
            <button
              type="button"
              onClick={() => update({ quality: 'fast' })}
              className={`min-h-[44px] rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                settings.quality === 'fast'
                  ? 'bg-[#FFF7F0] dark:bg-[#1A1513] text-[#1A1817] dark:text-[#FFF1E5] shadow-xs'
                  : 'text-[#4A433E] dark:text-[#D2C4B8] hover:text-[#1A1817] dark:hover:text-[#FFF1E5]'
              }`}
            >
              Flash Lite (Fast)
            </button>
            <button
              type="button"
              onClick={() => update({ quality: 'studio' })}
              className={`min-h-[44px] rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                settings.quality === 'studio'
                  ? 'bg-[#FFF7F0] dark:bg-[#1A1513] text-[#1A1817] dark:text-[#FFF1E5] shadow-xs'
                  : 'text-[#4A433E] dark:text-[#D2C4B8] hover:text-[#1A1817] dark:hover:text-[#FFF1E5]'
              }`}
            >
              Flash Studio
            </button>
          </div>
        </div>
      </section>

      {/* Playback Speed (0.5x to 3x) */}
      <section className="space-y-3">
        <div className="flex items-baseline justify-between">
          <label htmlFor="audio-speed-select" className="text-sm font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
            Playback Speed
          </label>
          <span className="font-mono text-sm tabular-nums text-[#990F3D] dark:text-[#F07A9E] font-medium">
            {formatSpeedLabel(settings.speed)}
          </span>
        </div>
        <div className="grid grid-cols-3 sm:grid-cols-9 gap-2">
          {PLAYBACK_SPEEDS.map((spd) => (
            <button
              key={spd}
              type="button"
              onClick={() => update({ speed: spd })}
              className={`min-h-[44px] rounded-xl text-xs font-mono tabular-nums font-medium border transition-colors cursor-pointer ${
                Math.abs(settings.speed - spd) < 0.01
                  ? 'bg-[#990F3D] dark:bg-[#C42B5B] text-[#FFF7F0] border-transparent'
                  : 'bg-[#FFF7F0] dark:bg-[#241D1A] text-[#33302E] dark:text-[#DFD2C7] border-[#E3CCB8] dark:border-[#3B302B] hover:border-[#990F3D]/40 dark:hover:border-[#E05A80]/40'
              }`}
            >
              {formatSpeedLabel(spd)}
            </button>
          ))}
        </div>
      </section>

      {/* Narration Style */}
      <section className="space-y-3">
        <label className="block text-sm font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
          Storytelling Delivery Style
        </label>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {NARRATION_STYLES.map((st) => {
            const active = settings.style === st.id;
            return (
              <button
                key={st.id}
                type="button"
                onClick={() => update({ style: st.id as NarrationStyleId })}
                className={`text-left p-4 rounded-2xl border transition-colors cursor-pointer ${
                  active
                    ? 'border-[#990F3D] dark:border-[#E05A80] bg-[#990F3D]/[0.06] dark:bg-[#E05A80]/12'
                    : 'border-[#E3CCB8] dark:border-[#3B302B] bg-[#FFF7F0] dark:bg-[#241D1A] hover:border-[#C9AD96] dark:hover:border-[#56473F]'
                }`}
              >
                <p className="text-sm font-semibold text-[#1A1817] dark:text-[#FFF1E5]">{st.label}</p>
                <p className="text-xs text-[#4A433E] dark:text-[#D2C4B8] mt-1 line-clamp-2">
                  {st.prompt}
                </p>
              </button>
            );
          })}
        </div>
      </section>

      {/* Narrator Voices — Grouped Clearly by Female & Male */}
      <section className="space-y-5">
        <div className="flex items-baseline justify-between">
          <label className="text-sm font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
            Narrator Voice
          </label>
          <span className="text-xs text-[#4A433E] dark:text-[#D2C4B8]">
            Tap Test to preview
          </span>
        </div>

        {previewError && (
          <p className="text-xs text-[#B91C1C] dark:text-red-300">{previewError}</p>
        )}

        {(['Female', 'Male'] as const).map((genderGroup) => {
          const groupVoices = GEMINI_VOICES.filter((v) => v.gender === genderGroup);
          return (
            <div key={genderGroup} className="space-y-2.5">
              <h3 className="text-xs font-semibold tracking-wide text-[#4A433E] dark:text-[#D2C4B8]">
                {genderGroup} Voices
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {groupVoices.map((voice) => {
                  const selected = settings.voice === voice.id;
                  const testing = previewingVoice === voice.id;
                  return (
                    <div
                      key={voice.id}
                      className={`rounded-2xl border p-4 flex items-center justify-between gap-3 transition-colors ${
                        selected
                          ? 'border-[#990F3D] dark:border-[#E05A80] bg-[#990F3D]/[0.06] dark:bg-[#E05A80]/12'
                          : 'border-[#E3CCB8] dark:border-[#3B302B] bg-[#FFF7F0] dark:bg-[#241D1A]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => update({ voice: voice.id })}
                        className="flex-1 text-left min-w-0 py-0.5 cursor-pointer"
                      >
                        <div className="flex items-baseline gap-2">
                          <span className="text-sm font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
                            {voice.label}
                          </span>
                          <span className="text-xs font-medium text-[#990F3D] dark:text-[#F07A9E]">
                            {voice.gender}
                          </span>
                        </div>
                        <p className="text-xs text-[#4A433E] dark:text-[#D2C4B8] truncate mt-0.5">
                          {voice.tone}
                        </p>
                      </button>

                      <button
                        type="button"
                        disabled={Boolean(previewingVoice)}
                        onClick={() => handlePreviewVoice(voice.id)}
                        className="min-h-[40px] px-3.5 rounded-xl border border-[#D4BCA7] dark:border-[#4A3D36] bg-[#FFF1E5]/70 dark:bg-[#1A1513] hover:bg-[#F2DFCE] dark:hover:bg-[#312824] text-xs font-medium text-[#1A1817] dark:text-[#FFF1E5] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                      >
                        {testing ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Volume2 className="w-3.5 h-3.5" />
                        )}
                        {testing ? 'Playing' : 'Test'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </section>

      {/* Saved Audio Storage */}
      <section className="rounded-2xl bg-[#FFF7F0] dark:bg-[#241D1A] border border-[#E3CCB8] dark:border-[#3B302B] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-xl bg-[#F2DFCE] dark:bg-[#312621] border border-[#DFC7B2] dark:border-[#4A3D36] flex items-center justify-center text-[#990F3D] dark:text-[#F07A9E] shrink-0">
            <Database className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-[#1A1817] dark:text-[#FFF1E5]">
              Saved Audio ({audioCacheStats.count} {audioCacheStats.count === 1 ? 'clip' : 'clips'} ·{' '}
              {formatBytes(audioCacheStats.totalBytes)})
            </h2>
            <p className="text-xs text-[#4A433E] dark:text-[#D2C4B8] mt-0.5">
              Saved locally so replaying pages doesn&apos;t regenerate audio.
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={audioCacheStats.count === 0 || clearingAudio}
          onClick={() => setConfirmClearAudio(true)}
          className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D4BCA7] dark:border-[#4A3D36] hover:bg-[#FCE8E6] dark:hover:bg-red-950/40 text-[#8A1C1C] dark:text-red-300 text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45"
        >
          <Trash2 className="w-3.5 h-3.5" />
          Clear saved audio
        </button>
      </section>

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
              This frees {formatBytes(audioCacheStats.totalBytes)} of cached narration clips. Your
              books and bookmarks will not be deleted.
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
                onClick={async () => {
                  setClearingAudio(true);
                  try {
                    await onClearSavedAudio();
                  } finally {
                    setClearingAudio(false);
                    setConfirmClearAudio(false);
                  }
                }}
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
