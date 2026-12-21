import {
  GoogleGenAI,
  Modality,
  Type,
  type FunctionDeclaration,
  type LiveServerMessage,
} from '@google/genai';
import type {
  BookChapter,
  LanguageCode,
  ParsedBookCommand,
  ReaderSettings,
} from '../types/audiobook';
import { MissingApiKeyError, requireGeminiApiKey } from './apiKeyStore';

export const ALLOWED_VOICES = new Set([
  'Kore',
  'Zephyr',
  'Aoede',
  'Leda',
  'Puck',
  'Charon',
  'Fenrir',
  'Orus',
]);

const STYLE_PROMPTS: Record<string, string> = {
  natural_storyteller:
    'Natural, warm audiobook narrator with expressive intonation, realistic breathing pauses at punctuation, subtle emphasis on key ideas, and smooth human pacing.',
  warm_conversational:
    'Friendly, intimate conversational reader speaking naturally to a single listener, relaxed rhythm, clear phrasing, and gentle warmth.',
  calm_literary:
    'Unrushed, soothing evening audiobook narration with poise, soft cadence, thoughtful pauses between sentences, and understated emotion.',
  expressive_dramatic:
    'Richly expressive, emotionally nuanced audiobook performance with vivid phrasing, natural dialogue inflection, and compelling rhythm.',
  clear_academic:
    'Articulate, engaging non-fiction narrator with crisp pronunciation, steady clarity, and intelligent emphasis.',
};

export const LIVE_BOOK_TOOLS: FunctionDeclaration[] = [
  {
    name: 'read_pages',
    description:
      'Start or continue audiobook narration for a specific page range, number of pages from current position, or an entire chapter. Supports English ("en") or Hindi ("hi") with translation-before-narration.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        startPage: {
          type: Type.INTEGER,
          description: '1-based starting page number to read.',
        },
        endPage: {
          type: Type.INTEGER,
          description: '1-based ending page number to read (inclusive).',
        },
        language: {
          type: Type.STRING,
          description: 'Narration language: "en" for English or "hi" for Hindi.',
        },
        translateFirst: {
          type: Type.BOOLEAN,
          description: 'True if pages must be translated into the target language before reading.',
        },
        chapterIndex: {
          type: Type.INTEGER,
          description: 'Optional 0-based chapter index if user asked to read a specific/next chapter.',
        },
      },
      required: ['startPage', 'endPage', 'language'],
    },
  },
  {
    name: 'control_playback',
    description:
      'Control audiobook playback: pause, stop, resume from exact saved bookmark, go to previous/next page, jump to a page, or switch reading language.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        control: {
          type: Type.STRING,
          description:
            'One of: "resume", "pause", "stop", "next_page", "prev_page", "goto_page", "switch_language".',
        },
        pageNumber: {
          type: Type.INTEGER,
          description: 'Target 1-based page number when control is "goto_page".',
        },
        language: {
          type: Type.STRING,
          description: 'Target language ("en" or "hi") when switching language or resuming in a language.',
        },
      },
      required: ['control'],
    },
  },
  {
    name: 'summarize_pages',
    description:
      'Retrieve and summarise a range of pages from the book (for example the previous 5 or 10 pages, or current chapter) in Hindi or English.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        startPage: {
          type: Type.INTEGER,
          description: '1-based start page to summarise.',
        },
        endPage: {
          type: Type.INTEGER,
          description: '1-based end page to summarise (inclusive).',
        },
        language: {
          type: Type.STRING,
          description: 'Language for the summary: "en" or "hi".',
        },
        resumeAfter: {
          type: Type.BOOLEAN,
          description: 'Whether to resume audiobook narration after finishing the summary.',
        },
      },
      required: ['startPage', 'endPage', 'language'],
    },
  },
  {
    name: 'explain_current_passage',
    description:
      'Explain the currently narrated paragraph or page passage in simple, easy-to-understand Hindi or English.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        language: {
          type: Type.STRING,
          description: 'Language for the explanation: "en" or "hi".',
        },
        simplicity: {
          type: Type.STRING,
          description: '"simple" for everyday easy language, or "detailed" for deeper explanation.',
        },
        resumeAfter: {
          type: Type.BOOLEAN,
          description: 'Whether to resume audiobook narration after explaining.',
        },
      },
      required: ['language'],
    },
  },
  {
    name: 'answer_book_question',
    description:
      'Answer ANY question from the listener by searching both the loaded PDF book (pages, chapters/sections, pages remaining, book overview) AND live Google Web Search for outside people, authors, terms, historical facts, or concepts mentioned while reading.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        question: {
          type: Type.STRING,
          description:
            'The exact question the listener asked (about the book, chapters/pages left, or any person/topic to research).',
        },
        language: {
          type: Type.STRING,
          description: 'Language to answer in: "en" or "hi".',
        },
        resumeAfter: {
          type: Type.BOOLEAN,
          description: 'True if user asked to resume reading after answering.',
        },
      },
      required: ['question', 'language'],
    },
  },
];

// Cached browser SDK clients keyed by the active localStorage API key
let cachedKey = '';
let cachedClients: {
  ai: GoogleGenAI;
  audioAi: GoogleGenAI;
  liveAi: GoogleGenAI;
} | null = null;

export function getGeminiClients(): {
  ai: GoogleGenAI;
  audioAi: GoogleGenAI;
  liveAi: GoogleGenAI;
} {
  const apiKey = requireGeminiApiKey();
  if (cachedClients && cachedKey === apiKey) {
    return cachedClients;
  }
  cachedKey = apiKey;
  cachedClients = {
    ai: new GoogleGenAI({ apiKey }),
    audioAi: new GoogleGenAI({ apiKey, apiVersion: 'v1beta' }),
    liveAi: new GoogleGenAI({ apiKey, apiVersion: 'v1beta' }),
  };
  return cachedClients;
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function stripWavHeaderIfPresent(buf: Uint8Array): Uint8Array {
  if (
    buf.byteLength <= 44 ||
    buf[0] !== 0x52 || // 'R'
    buf[1] !== 0x49 || // 'I'
    buf[2] !== 0x46 || // 'F'
    buf[3] !== 0x46 // 'F'
  ) {
    return buf;
  }
  // Search for 'data' chunk marker starting at byte 12
  for (let i = 12; i < buf.byteLength - 8; i++) {
    if (
      buf[i] === 0x64 && // 'd'
      buf[i + 1] === 0x61 && // 'a'
      buf[i + 2] === 0x74 && // 't'
      buf[i + 3] === 0x61 // 'a'
    ) {
      return buf.subarray(i + 8);
    }
  }
  return buf.subarray(44);
}

/**
 * Wraps raw 16-bit LE mono PCM chunks into a standard RIFF WAV Blob for IndexedDB caching and HTML5 playback.
 */
export function wrapPcm16AsWavBlob(chunks: Uint8Array[], sampleRate = 24000): Blob {
  let totalDataBytes = 0;
  for (const c of chunks) totalDataBytes += c.byteLength;

  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + totalDataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byteRate
  view.setUint16(32, 2, true); // blockAlign
  view.setUint16(34, 16, true); // bitsPerSample
  writeStr(36, 'data');
  view.setUint32(40, totalDataBytes, true);

  return new Blob([header, ...chunks.map((c) => c.slice().buffer)], { type: 'audio/wav' });
}

function isDailyQuotaError(err: any): boolean {
  const raw = String(err?.message || '');
  return /per day|daily|Retry in \d+h/i.test(raw);
}

const modelCooldownUntil: Record<string, number> = {};
const DAILY_COOLDOWN_MS = 15 * 60 * 1000;
const TRANSIENT_COOLDOWN_MS = 3 * 60 * 1000;

function isModelCoolingDown(model: string): boolean {
  return (modelCooldownUntil[model] || 0) > Date.now();
}

function markModelDailyCooldown(model: string) {
  modelCooldownUntil[model] = Date.now() + DAILY_COOLDOWN_MS;
}

function markModelTransientCooldown(model: string) {
  const until = Date.now() + TRANSIENT_COOLDOWN_MS;
  if ((modelCooldownUntil[model] || 0) < until) {
    modelCooldownUntil[model] = until;
  }
}

export function formatGeminiBrowserError(
  err: any,
  context: 'tts' | 'text' = 'text'
): Error & { status?: number; isDailyQuota?: boolean; isMissingApiKey?: boolean } {
  if (err instanceof MissingApiKeyError || err?.isMissingApiKey) {
    return err;
  }
  const status = typeof err?.status === 'number' ? err.status : err?.statusCode || 500;
  const raw = String(err?.message || 'Unexpected Gemini API error');

  if (
    status === 400 &&
    (raw.includes('API_KEY_INVALID') || raw.toLowerCase().includes('api key not valid'))
  ) {
    const out = new Error(
      'Your Gemini API key was rejected as invalid. Please check or replace it in Settings.'
    ) as Error & { status?: number };
    out.status = 400;
    return out;
  }

  if (
    status === 401 ||
    status === 403 ||
    raw.includes('PERMISSION_DENIED') ||
    raw.includes('API_KEY_INVALID')
  ) {
    const out = new Error(
      'Gemini API key is missing, invalid, or lacks permission. Please check your key in Settings.'
    ) as Error & { status?: number };
    out.status = 403;
    return out;
  }

  if (
    status === 429 ||
    raw.includes('RESOURCE_EXHAUSTED') ||
    raw.toLowerCase().includes('rate limit')
  ) {
    const daily = isDailyQuotaError(err);
    const label = context === 'tts' ? 'voice' : 'translation/text';
    const out = new Error(
      daily
        ? `Daily free-tier Gemini ${label} quota reached for your API key. Wait for the daily reset or enable billing on your key in Google AI Studio.`
        : `Gemini ${label} rate limit reached. Wait a few seconds and retry.`
    ) as Error & { status?: number; isDailyQuota?: boolean };
    out.status = 429;
    out.isDailyQuota = daily;
    return out;
  }

  const out = new Error(raw.slice(0, 300)) as Error & { status?: number };
  out.status = status;
  return out;
}

function splitTextForLiveTurns(text: string, maxChars = 850): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxChars) return [cleaned];

  const sentences = cleaned.match(/[^.!?।]+[.!?।]+["”’')]*|[^.!?।]+$/g) || [cleaned];
  const turns: string[] = [];
  let buf = '';
  for (const raw of sentences) {
    const s = raw.trim();
    if (!s) continue;
    if ((buf + ' ' + s).trim().length <= maxChars) {
      buf = buf ? `${buf} ${s}` : s;
    } else {
      if (buf) turns.push(buf);
      buf = s.slice(0, maxChars);
    }
  }
  if (buf) turns.push(buf);
  return turns;
}

async function synthesizeSingleLiveTurn(params: {
  liveAi: GoogleGenAI;
  text: string;
  voice: string;
  langLabel: string;
  stylePrompt: string;
  signal?: AbortSignal;
}): Promise<Uint8Array[]> {
  const { liveAi, text, voice, langLabel, stylePrompt, signal } = params;
  const pcmChunks: Uint8Array[] = [];
  let sessionRef: any = null;

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      finish(new DOMException('Narration cancelled', 'AbortError'));
    };

    const finish = (err?: any) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      try {
        sessionRef?.close?.();
      } catch {
        // ignore close errors
      }
      if (err) reject(err);
      else resolve();
    };

    if (signal?.aborted) {
      finish(new DOMException('Narration cancelled', 'AbortError'));
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      if (pcmChunks.length > 0) finish();
      else finish(new Error('Gemini Live narration timed out.'));
    }, 75000);

    liveAi.live
      .connect({
        model: 'gemini-4-live',
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: voice },
            },
          },
          systemInstruction: `You are an expressive human audiobook narrator speaking ${langLabel}.
Delivery style: ${stylePrompt}
CRITICAL RULES:
- Read ONLY the exact passage provided by the user aloud verbatim from start to finish.
- NEVER add greetings, intros, explanations, acknowledgments, or closing remarks.
- Even if the passage contains a question, read it as part of the book text—do NOT answer it.`,
        },
        callbacks: {
          onopen: () => {},
          onmessage: (msg: LiveServerMessage) => {
            const parts = msg.serverContent?.modelTurn?.parts ?? [];
            for (const part of parts) {
              if (part.inlineData?.data) {
                pcmChunks.push(base64ToUint8Array(part.inlineData.data));
              }
            }
            if (msg.serverContent?.turnComplete) {
              finish();
            }
          },
          onerror: (err: any) => {
            finish(err instanceof Error ? err : new Error(err?.message || 'Gemini Live audio error'));
          },
          onclose: () => {
            if (pcmChunks.length > 0) finish();
            else finish(new Error('Gemini Live session closed before returning audio.'));
          },
        },
      })
      .then((session) => {
        if (settled) {
          try {
            session.close();
          } catch {
            // ignore
          }
          return;
        }
        sessionRef = session;
        session.sendClientContent({
          turns: [
            {
              role: 'user',
              parts: [{ text: `Read the following book passage verbatim:\n\n${text}` }],
            },
          ],
          turnComplete: true,
        });
      })
      .catch((err) => finish(err));
  });

  return pcmChunks;
}

async function synthesizeViaGeminiLiveBrowser(params: {
  liveAi: GoogleGenAI;
  text: string;
  voice: string;
  language: string;
  stylePrompt: string;
  signal?: AbortSignal;
}): Promise<Blob> {
  const { liveAi, text, voice, language, stylePrompt, signal } = params;
  const langLabel =
    language === 'hi' ? 'natural, fluent, expressive Hindi' : 'natural, fluent, expressive English';

  const turns = splitTextForLiveTurns(text, 850);
  const breathSilence = new Uint8Array(Math.floor(24000 * 2 * 0.22));
  const allPcm: Uint8Array[] = [];

  for (let i = 0; i < turns.length; i++) {
    if (signal?.aborted) throw new DOMException('Narration cancelled', 'AbortError');
    const chunks = await synthesizeSingleLiveTurn({
      liveAi,
      text: turns[i],
      voice,
      langLabel,
      stylePrompt,
      signal,
    });
    if (chunks.length > 0) {
      if (allPcm.length > 0) allPcm.push(breathSilence);
      allPcm.push(...chunks);
    }
  }

  if (allPcm.length === 0) {
    throw new Error('Gemini Live returned empty audio.');
  }
  return wrapPcm16AsWavBlob(allPcm, 24000);
}

async function streamViaGeminiLiveBrowser(params: {
  liveAi: GoogleGenAI;
  text: string;
  voice: string;
  language: string;
  stylePrompt: string;
  signal?: AbortSignal;
  onChunk: (pcm: Uint8Array) => void;
}): Promise<number> {
  const { liveAi, text, voice, language, stylePrompt, signal, onChunk } = params;
  const langLabel =
    language === 'hi' ? 'natural, fluent, expressive Hindi' : 'natural, fluent, expressive English';

  const turns = splitTextForLiveTurns(text, 850);
  const breathSilence = new Uint8Array(Math.floor(24000 * 2 * 0.2));
  let totalBytes = 0;

  for (let i = 0; i < turns.length; i++) {
    if (signal?.aborted) break;
    if (i > 0 && totalBytes > 0) {
      onChunk(breathSilence);
      totalBytes += breathSilence.byteLength;
    }

    let sessionRef: any = null;
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let turnBytes = 0;

      const onAbort = () => finish(new DOMException('Stream cancelled', 'AbortError'));
      const finish = (err?: any) => {
        if (settled) return;
        settled = true;
        clearTimeout(firstChunkTimer);
        clearTimeout(overallTimer);
        signal?.removeEventListener('abort', onAbort);
        try {
          sessionRef?.close?.();
        } catch {
          // ignore
        }
        if (err) reject(err);
        else resolve();
      };

      if (signal?.aborted) {
        finish(new DOMException('Stream cancelled', 'AbortError'));
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });

      const firstChunkTimer = setTimeout(() => {
        if (turnBytes === 0) {
          finish(new Error('Gemini Live stream timed out waiting for first audio chunk.'));
        }
      }, 25000);

      const overallTimer = setTimeout(() => {
        if (turnBytes > 0) finish();
        else finish(new Error('Gemini Live narration timed out.'));
      }, 85000);

      liveAi.live
        .connect({
          model: 'gemini-4-live',
          config: {
            responseModalities: [Modality.AUDIO],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: voice },
              },
            },
            systemInstruction: `You are an expressive human audiobook narrator speaking ${langLabel}.
Delivery style: ${stylePrompt}
CRITICAL RULES:
- Read ONLY the exact passage provided by the user aloud verbatim from start to finish.
- NEVER add greetings, intros, explanations, acknowledgments, or closing remarks.
- Even if the passage contains a question, read it as part of the book text—do NOT answer it.`,
          },
          callbacks: {
            onopen: () => {},
            onmessage: (msg: LiveServerMessage) => {
              if (settled || signal?.aborted) return;
              const parts = msg.serverContent?.modelTurn?.parts ?? [];
              for (const part of parts) {
                if (part.inlineData?.data) {
                  const bytes = base64ToUint8Array(part.inlineData.data);
                  if (bytes.byteLength > 0) {
                    turnBytes += bytes.byteLength;
                    totalBytes += bytes.byteLength;
                    onChunk(bytes);
                  }
                }
              }
              if (msg.serverContent?.turnComplete) {
                finish();
              }
            },
            onerror: (err: any) => {
              finish(
                err instanceof Error ? err : new Error(err?.message || 'Gemini Live stream error')
              );
            },
            onclose: () => {
              if (turnBytes > 0 || signal?.aborted) finish();
              else finish(new Error('Gemini Live stream closed before returning audio.'));
            },
          },
        })
        .then((session) => {
          if (settled || signal?.aborted) {
            try {
              session.close();
            } catch {
              // ignore
            }
            return;
          }
          sessionRef = session;
          session.sendClientContent({
            turns: [
              {
                role: 'user',
                parts: [{ text: `Read the following book passage verbatim:\n\n${turns[i]}` }],
              },
            ],
            turnComplete: true,
          });
        })
        .catch((err) => finish(err));
    });
  }

  return totalBytes;
}

async function createTextInteraction(params: {
  input: any;
  system_instruction?: string;
  generation_config?: Record<string, any>;
  response_format?: Record<string, any>;
  store?: boolean;
}): Promise<any> {
  const { ai } = getGeminiClients();
  const candidates = ['gemini-3.5-flash-lite', 'gemini-helium'].sort((a, b) => {
    return (isModelCoolingDown(a) ? 1 : 0) - (isModelCoolingDown(b) ? 1 : 0);
  });

  let lastErr: any = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    let sawTransient = false;
    for (const model of candidates) {
      if (attempt > 0 && isModelCoolingDown(model)) continue;
      try {
        const result = await ai.interactions.create(
          {
            ...params,
            model,
          } as any,
          { maxRetries: 0, timeout: 55000 }
        );
        delete modelCooldownUntil[model];
        return result;
      } catch (err: any) {
        lastErr = err;
        const status = err?.status || err?.statusCode || 0;
        const raw = String(err?.message || '');
        if (
          status === 429 ||
          raw.includes('RESOURCE_EXHAUSTED') ||
          raw.toLowerCase().includes('rate limit')
        ) {
          if (isDailyQuotaError(err)) {
            markModelDailyCooldown(model);
          }
          continue;
        }
        if (
          status === 503 ||
          status === 500 ||
          status === 504 ||
          /UNAVAILABLE|high demand|overloaded|timed out/i.test(raw)
        ) {
          sawTransient = true;
          markModelTransientCooldown(model);
          continue;
        }
        throw err;
      }
    }
    if (!sawTransient) break;
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw lastErr || new Error('All text models failed.');
}

let searchGroundingCooldownUntil = 0;

async function createGroundedResearchInteraction(params: {
  input: string;
  system_instruction: string;
}): Promise<{ text: string; sources: { title?: string; url: string }[]; usedWebSearch: boolean }> {
  const { ai } = getGeminiClients();

  const extractSources = (interaction: any): { title?: string; url: string }[] => {
    const byUrl = new Map<string, { title?: string; url: string }>();
    for (const step of interaction?.steps ?? []) {
      if (step?.type === 'google_search_result') {
        for (const item of step?.result ?? []) {
          if (item?.url && !byUrl.has(item.url)) {
            byUrl.set(item.url, {
              url: String(item.url),
              title: item.title ? String(item.title) : undefined,
            });
          }
        }
      } else if (step?.type === 'model_output') {
        for (const block of step?.content ?? []) {
          if (block?.type === 'text') {
            for (const ann of block?.annotations ?? []) {
              if (ann?.type === 'url_citation' && ann?.url && !byUrl.has(ann.url)) {
                byUrl.set(ann.url, {
                  url: String(ann.url),
                  title: ann.title ? String(ann.title) : undefined,
                });
              }
            }
          }
        }
      }
    }
    return Array.from(byUrl.values()).slice(0, 5);
  };

  if (Date.now() >= searchGroundingCooldownUntil) {
    const groundedCandidates = ['gemini-helium', 'gemini-3.5-flash-lite'].sort((a, b) => {
      return (isModelCoolingDown(a) ? 1 : 0) - (isModelCoolingDown(b) ? 1 : 0);
    });

    for (const model of groundedCandidates) {
      try {
        const interaction = await ai.interactions.create(
          {
            model,
            input: params.input,
            system_instruction: params.system_instruction,
            tools: [{ type: 'google_search' }],
            generation_config: { thinking_level: 'low' },
            store: false,
          } as any,
          { maxRetries: 0, timeout: 45000 }
        );
        searchGroundingCooldownUntil = 0;
        const sources = extractSources(interaction);
        const text = interaction.output_text?.trim() || '';
        if (text) {
          return { text, sources, usedWebSearch: sources.length > 0 };
        }
      } catch (err: any) {
        const status = err?.status || err?.statusCode || 0;
        const raw = String(err?.message || '');
        if (status === 429 || raw.includes('RESOURCE_EXHAUSTED')) {
          searchGroundingCooldownUntil = Date.now() + 15 * 60 * 1000;
          break;
        }
        if (
          status === 503 ||
          status === 500 ||
          status === 504 ||
          /UNAVAILABLE|overloaded|timed out/i.test(raw)
        ) {
          continue;
        }
      }
    }
  }

  const fallbackInteraction = await createTextInteraction({
    input: params.input,
    system_instruction: params.system_instruction,
    generation_config: { thinking_level: 'low' },
    store: false,
  });
  return {
    text: fallbackInteraction.output_text?.trim() || '',
    sources: [],
    usedWebSearch: false,
  };
}

export async function parseNaturalCommandBrowser(params: {
  command: string;
  currentPage: number;
  totalPages: number;
  currentLanguage: LanguageCode;
  bookLanguage: LanguageCode;
  chapters: BookChapter[];
  currentChapterTitle: string;
  isPlaying: boolean;
}): Promise<ParsedBookCommand> {
  try {
    const {
      command,
      currentPage,
      totalPages,
      currentLanguage,
      bookLanguage,
      chapters,
      currentChapterTitle,
      isPlaying,
    } = params;

    const safeChapters = Array.isArray(chapters) ? chapters.slice(0, 60) : [];
    const chapterSummary = safeChapters
      .map(
        (ch) =>
          `Index ${ch.index}: "${String(ch.title || '').slice(0, 80)}" (pages ${ch.startPage}-${ch.endPage})`
      )
      .join('\n');

    const systemInstruction = `You are the command interpreter for Kahaanibaaz, a personal AI audiobook reader.
Convert the user's natural-language instruction (in English, Hindi, or Hinglish) into ONE exact structured JSON command.

Current Book Context:
- Current Page: ${currentPage} of ${totalPages}
- Current Chapter: ${currentChapterTitle || 'Unknown'}
- Active Narration Language: ${currentLanguage === 'hi' ? 'Hindi (hi)' : 'English (en)'}
- Book Original Language: ${bookLanguage === 'hi' ? 'Hindi (hi)' : 'English (en)'}
- Currently Playing: ${isPlaying ? 'Yes' : 'No'}
- Chapters:
${chapterSummary || 'No chapters detected; treat whole book as 1 section.'}

Rules:
1. "Read the next N pages [in Hindi/English]" -> intent="read_range", startPage=${currentPage}, endPage=min(${totalPages}, ${currentPage} + N - 1). If user explicitly asks for Hindi or translation and book original language is different, set translateFirst=true.
2. "Translate the next N pages into Hindi FIRST, then narrate" -> intent="read_range", startPage=${currentPage}, endPage=min(${totalPages}, ${currentPage} + N - 1), language="hi", translateFirst=true.
3. "Read pages X to Y [in Hindi/English]" -> intent="read_range", startPage=clamp(X, 1, ${totalPages}), endPage=clamp(Y, startPage, ${totalPages}).
4. "Read the entire next chapter [in Hindi/English]" -> look up the chapter right after the current page's chapter in the chapter list; set startPage & endPage to that chapter's exact pages and set chapterIndex. If already on last chapter, use current chapter or clarify.
5. "Summarise the previous/last N pages in Hindi/English [and read aloud]" -> intent="summarize_range", startPage=max(1, ${currentPage} - N), endPage=max(1, ${currentPage} - 1) (or if currentPage===1, startPage=1, endPage=min(${totalPages}, N)), readAloud=true unless user says text only.
6. "Explain the current paragraph / that paragraph in simple Hindi/English" -> intent="explain_passage", pageNumber=${currentPage}, simplicity="simple", readAloud=true.
7. "Continue reading from where I stopped" / "Resume" -> intent="playback_control", control="resume".
8. "Switch back to English" / "Continue in English" / "Switch to Hindi" -> intent="playback_control", control="switch_language", language="en" or "hi".
9. "Stop" / "Pause" / "Go back to previous page" / "Next page" / "Go to page X" -> intent="playback_control" with appropriate control ("stop", "pause", "prev_page", "next_page", "goto_page").
10. ANY question — including questions about the book structure or progress ("how many sections/chapters are in this book?", "how many pages left?", "what is this book about?", "who wrote this book?"), questions about the book's content/characters/ideas, OR general/external research questions ("who is X?", "what does Y mean?", "tell me about Z", "explain [concept]") — MUST use intent="answer_question", question="<the user's full question>", readAloud=true, resumeAfter=true ONLY if user asked to resume afterwards. Set language="hi" if the user asked in Hindi/Hinglish or explicitly asked for Hindi; otherwise "en".
11. If the requested page number exceeds ${totalPages}, politely explain the valid range using intent="clarify".
12. Write "reply" as a concise, natural 1-sentence confirmation in the language the user used or requested (no markdown).`;

    const interaction = await createTextInteraction({
      input: command.trim().slice(0, 1000),
      system_instruction: systemInstruction,
      generation_config: { thinking_level: 'low' },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            intent: {
              type: 'string',
              enum: [
                'read_range',
                'summarize_range',
                'explain_passage',
                'answer_question',
                'playback_control',
                'clarify',
              ],
            },
            startPage: { type: 'integer' },
            endPage: { type: 'integer' },
            pageNumber: { type: 'integer' },
            chapterIndex: { type: 'integer' },
            language: { type: 'string', enum: ['en', 'hi'] },
            translateFirst: { type: 'boolean' },
            simplicity: { type: 'string', enum: ['simple', 'detailed'] },
            question: { type: 'string' },
            control: {
              type: 'string',
              enum: [
                'resume',
                'pause',
                'stop',
                'next_page',
                'prev_page',
                'goto_page',
                'switch_language',
              ],
            },
            readAloud: { type: 'boolean' },
            resumeAfter: { type: 'boolean' },
            reply: { type: 'string' },
          },
          required: ['intent', 'language', 'reply'],
        },
      },
      store: false,
    });

    const raw = interaction.output_text?.trim() || '{}';
    return JSON.parse(raw) as ParsedBookCommand;
  } catch (err: any) {
    throw formatGeminiBrowserError(err, 'text');
  }
}

export async function translatePagesBatchBrowser(params: {
  pages: { pageNumber: number; paragraphs: string[] }[];
  sourceLanguage: LanguageCode;
  targetLanguage: LanguageCode;
  bookTitle: string;
  signal?: AbortSignal;
}): Promise<{ pages: { pageNumber: number; paragraphs: string[] }[] }> {
  try {
    if (params.signal?.aborted) {
      throw new DOMException('Translation cancelled', 'AbortError');
    }

    const { pages, sourceLanguage, targetLanguage, bookTitle } = params;
    const targetName =
      targetLanguage === 'hi'
        ? 'Hindi strictly in Devanagari script (हिन्दी देवनागरी लिपि, e.g. "यह पुस्तक है")'
        : 'English';
    const sourceName = sourceLanguage === 'hi' ? 'Hindi' : 'English';
    const scriptRule =
      targetLanguage === 'hi'
        ? '\n- STRICT SCRIPT RULE: Output ONLY standard Hindi written in Devanagari script (हिन्दी देवनागरी, Unicode U+0900–U+097F). NEVER write Urdu/Arabic script (like یہ/کتاب) and NEVER write Romanized Hinglish.'
        : '';

    const sanitizedPages = pages.map((p) => ({
      pageNumber: Number(p.pageNumber) || 1,
      paragraphs: Array.isArray(p.paragraphs)
        ? p.paragraphs.slice(0, 80).map((s) => String(s || '').slice(0, 4000))
        : [],
    }));

    const translateSchema = {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          pages: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                pageNumber: { type: 'integer' },
                paragraphs: {
                  type: 'array',
                  items: { type: 'string' },
                },
              },
              required: ['pageNumber', 'paragraphs'],
            },
          },
        },
        required: ['pages'],
      },
    };

    const baseSystemPrompt = `You are a master literary audiobook translator and storyteller translating a book from ${sourceName} into rich, natural, expressive ${targetName}.
CRITICAL FIDELITY & STORYTELLING RULES:
- FULL LINE-BY-LINE TRANSLATION (NEVER SUMMARIZE): Translate EVERY single sentence, line, dialogue, example, and detail on every page in exact 1-to-1 paragraph alignment (the output paragraphs array for each page MUST have the EXACT same length as the input paragraphs array).
- STRICT LENGTH PRESERVATION (80% TO 100%): NEVER summarize, abridge, condense, or skip sentences. At least 80% to 100% of the full length, detail, and depth of every paragraph MUST be preserved (at most minor tightening of <= 20% only where needed to remove awkwardness—never drop meaning or events).
- CAPTURE THE TRUE ESSENCE (NOT ROBOTIC WORD-FOR-WORD): Convey the author's real meaning, idioms, subtext, humor, and emotion naturally in ${targetName}. Avoid stiff literal word-for-word translations that kill the essence of the passage.
- STORYTELLER FLOW: Whenever the passage tells a story, scene, memory, or dialogue, translate it with the engaging cadence, vivid phrasing, and warmth of a gifted storyteller speaking aloud to a listener.
- CLEAN SPOKEN PROSE: Do NOT add your own commentary, notes, or markdown symbols (*, #, **, etc.). Keep proper nouns and familiar terms natural and easy to pronounce in ${targetName}.${scriptRule}`;

    const runTranslateCall = async (
      batchPages: { pageNumber: number; paragraphs: string[] }[],
      extraInstruction = ''
    ) => {
      if (params.signal?.aborted) {
        throw new DOMException('Translation cancelled', 'AbortError');
      }
      const interaction = await createTextInteraction({
        input: JSON.stringify({ bookTitle: String(bookTitle).slice(0, 120), pages: batchPages }),
        system_instruction: extraInstruction
          ? `${baseSystemPrompt}\n\n${extraInstruction}`
          : baseSystemPrompt,
        generation_config: { thinking_level: 'low' },
        response_format: translateSchema,
        store: false,
      });
      const raw = interaction.output_text?.trim() || '{"pages":[]}';
      return JSON.parse(raw) as { pages?: { pageNumber: number; paragraphs: string[] }[] };
    };

    const parsed = await runTranslateCall(sanitizedPages);
    const resultPages = Array.isArray(parsed.pages) ? [...parsed.pages] : [];

    for (let i = 0; i < sanitizedPages.length; i++) {
      if (params.signal?.aborted) {
        throw new DOMException('Translation cancelled', 'AbortError');
      }
      const srcPage = sanitizedPages[i];
      const srcChars = srcPage.paragraphs.join(' ').trim().length;
      if (srcChars < 220) continue;

      const outIdx = resultPages.findIndex((rp) => rp.pageNumber === srcPage.pageNumber);
      const outParas =
        outIdx >= 0 && Array.isArray(resultPages[outIdx].paragraphs)
          ? resultPages[outIdx].paragraphs
          : [];
      const outChars = outParas.join(' ').trim().length;

      const paraCountMismatch = outParas.length !== srcPage.paragraphs.length;
      const tooShort = outChars < srcChars * 0.72;

      if (paraCountMismatch || tooShort) {
        try {
          const retry = await runTranslateCall(
            [srcPage],
            `CORRECTION REQUIRED: Your previous translation was too short or skipped sentences. Re-translate EVERY SINGLE SENTENCE of all ${srcPage.paragraphs.length} paragraphs completely so 90%-100% of every detail, emotion, and line is faithfully rendered in vivid, natural storyteller ${targetName} with ZERO summarizing.`
          );
          const fixed = retry.pages?.find((rp) => rp.pageNumber === srcPage.pageNumber);
          if (fixed && Array.isArray(fixed.paragraphs) && fixed.paragraphs.length > 0) {
            const fixedChars = fixed.paragraphs.join(' ').trim().length;
            if (fixedChars > outChars) {
              if (outIdx >= 0) resultPages[outIdx] = fixed;
              else resultPages.push(fixed);
            }
          }
        } catch {
          // Keep initial translation if retry fails
        }
      }
    }

    return { pages: resultPages };
  } catch (err: any) {
    if (err?.name === 'AbortError') throw err;
    throw formatGeminiBrowserError(err, 'text');
  }
}

export async function summarizePagesBrowser(params: {
  pages: { pageNumber: number; text: string }[];
  targetLanguage: LanguageCode;
  bookTitle: string;
  rangeLabel: string;
}): Promise<{ summary: string; language: LanguageCode }> {
  try {
    const { pages, targetLanguage, bookTitle, rangeLabel } = params;
    const targetName =
      targetLanguage === 'hi'
        ? 'natural, conversational Hindi (Devanagari script)'
        : 'natural, conversational English';
    const excerpt = pages
      .slice(0, 20)
      .map((p) => `[Page ${Number(p.pageNumber)}]\n${String(p.text || '').slice(0, 3500)}`)
      .join('\n\n')
      .slice(0, 48000);

    const interaction = await createTextInteraction({
      input: `Book: ${String(bookTitle).slice(0, 120)}\nSection: ${String(rangeLabel).slice(0, 80)}\n\nContent:\n${excerpt}`,
      system_instruction: `You are a thoughtful audiobook companion summarizing ${rangeLabel || 'the requested pages'} in ${targetName}.
Write a cohesive, engaging spoken summary (2 to 4 short paragraphs) that captures all key ideas, events, and arguments accurately.
Write ONLY plain spoken prose with natural transitions—NO markdown bullets, NO asterisks, NO headings—so it sounds effortless when read aloud.`,
      generation_config: { thinking_level: 'low' },
      store: false,
    });

    return {
      summary: interaction.output_text?.trim() || '',
      language: targetLanguage,
    };
  } catch (err: any) {
    throw formatGeminiBrowserError(err, 'text');
  }
}

export async function explainPassageBrowser(params: {
  paragraph: string;
  surroundingContext: string;
  pageNumber: number;
  targetLanguage: LanguageCode;
  simplicity: 'simple' | 'detailed';
  bookTitle: string;
}): Promise<{ explanation: string; language: LanguageCode }> {
  try {
    const { paragraph, surroundingContext, pageNumber, targetLanguage, simplicity, bookTitle } =
      params;
    const targetName =
      targetLanguage === 'hi'
        ? 'simple, everyday spoken Hindi (Devanagari script)'
        : 'simple, everyday spoken English';
    const depthNote =
      simplicity === 'detailed'
        ? 'Give a clear, thorough explanation unpacking nuances and implications in 2-3 short paragraphs.'
        : 'Explain it in very simple, relatable everyday language with a concrete example if helpful, in 1-2 short paragraphs.';

    const interaction = await createTextInteraction({
      input: `Book: ${String(bookTitle).slice(0, 120)} (Page ${Number(pageNumber)})\n\nTarget Paragraph:\n${paragraph.slice(0, 3000)}\n\nSurrounding Context:\n${String(surroundingContext).slice(0, 3000)}`,
      system_instruction: `You are a warm, articulate reading tutor explaining a book passage in ${targetName}.
${depthNote}
Write plain natural spoken prose without markdown symbols, bullet lists, or formatting tags so it sounds natural when read aloud.`,
      generation_config: { thinking_level: 'low' },
      store: false,
    });

    return {
      explanation: interaction.output_text?.trim() || '',
      language: targetLanguage,
    };
  } catch (err: any) {
    throw formatGeminiBrowserError(err, 'text');
  }
}

export async function answerBookQuestionBrowser(params: {
  question: string;
  relevantPages: { pageNumber: number; text: string }[];
  bookOpeningExcerpt: string;
  currentParagraph: string;
  chapters: BookChapter[];
  currentPage: number;
  totalPages: number;
  bookTitle: string;
  author: string;
  targetLanguage: LanguageCode;
}): Promise<{
  answer: string;
  language: LanguageCode;
  sources: { title?: string; url: string }[];
  usedWebSearch: boolean;
}> {
  try {
    const safeTotalPages = Math.max(1, Number(params.totalPages) || 1);
    const safeCurrentPage = Math.max(1, Math.min(safeTotalPages, Number(params.currentPage) || 1));
    const pagesLeft = Math.max(0, safeTotalPages - safeCurrentPage);
    const safeChapters = Array.isArray(params.chapters) ? params.chapters.slice(0, 80) : [];
    const chapterOutline =
      safeChapters.length > 0
        ? safeChapters
            .map(
              (c, idx) =>
                `${idx + 1}. "${String(c.title || 'Section').slice(0, 90)}" (pages ${Number(c.startPage) || 1}-${Number(c.endPage) || safeTotalPages})`
            )
            .join('\n')
        : 'No separate chapters detected (1 continuous section).';

    const targetName =
      params.targetLanguage === 'hi'
        ? 'natural, clear spoken Hindi in Devanagari script'
        : 'natural, clear spoken English';

    const contextText = params.relevantPages
      .slice(0, 8)
      .map((p) => `[Page ${Number(p.pageNumber)}]\n${String(p.text || '').slice(0, 3200)}`)
      .join('\n\n')
      .slice(0, 24000);

    const openingBlock = String(params.bookOpeningExcerpt || '').trim().slice(0, 4500);
    const curParaBlock = String(params.currentParagraph || '').trim().slice(0, 1500);

    const inputPayload = `BOOK OVERVIEW & PROGRESS:
- Title: ${String(params.bookTitle || 'Untitled Book').slice(0, 140)}
- Author: ${String(params.author || 'Unknown').slice(0, 100)}
- Current Page: ${safeCurrentPage} of ${safeTotalPages}
- Pages Remaining After Current Page: ${pagesLeft}
- Total Detected Sections / Chapters: ${safeChapters.length || 1}
- Sections / Chapters List:
${chapterOutline}

CURRENT PARAGRAPH BEING READ (Page ${safeCurrentPage}):
${curParaBlock || '(none)'}

BOOK OPENING / INTRODUCTION EXCERPT:
${openingBlock || '(none)'}

RELEVANT BOOK PAGES MATCHING THE QUESTION:
${contextText || '(none)'}

LISTENER QUESTION:
${params.question.trim().slice(0, 900)}`;

    const systemInstruction = `You are Kahaanibaaz, a brilliant, warm audiobook companion and research assistant answering the listener in ${targetName}.
YOU HAVE TWO KNOWLEDGE SOURCES — USE WHICHEVER FITS BEST (OR BOTH):
1. THE LOADED BOOK: For questions about the book itself — how many sections/chapters it has, chapter titles, how many pages are left, what the book is about, or what happens on specific pages — answer accurately using the BOOK OVERVIEW, CHAPTER LIST, OPENING EXCERPT, and RELEVANT BOOK PAGES above (cite page numbers naturally when helpful).
2. GOOGLE WEB SEARCH: For questions about any person, author, historical figure, scientific term, place, or concept mentioned in the book or asked out of curiosity (for example "who is [person]?" or "what does [concept] mean?"), use Google Search to research up-to-date, accurate facts and connect your answer back to what the listener is reading whenever helpful.

STYLE RULES:
- Give a direct, informative, easy-to-follow answer in 2 to 6 clear sentences (or 2 short paragraphs if deeper explanation is helpful).
- Write clean plain prose with NO markdown asterisks, hashtags, or raw URLs in the text so it reads smoothly on screen and sounds natural when read aloud.`;

    const result = await createGroundedResearchInteraction({
      input: inputPayload,
      system_instruction: systemInstruction,
    });

    return {
      answer: result.text,
      language: params.targetLanguage,
      sources: result.sources,
      usedWebSearch: result.usedWebSearch,
    };
  } catch (err: any) {
    throw formatGeminiBrowserError(err, 'text');
  }
}

export async function synthesizeSpeechBlobBrowser(
  text: string,
  settings: Pick<ReaderSettings, 'voice' | 'style' | 'quality'>,
  language: LanguageCode,
  signal?: AbortSignal
): Promise<Blob> {
  try {
    const { audioAi, liveAi } = getGeminiClients();

    const cleanedText = text.trim().slice(0, 3500);
    if (!cleanedText) {
      throw new Error('Text is required for narration.');
    }

    const safeVoice = ALLOWED_VOICES.has(settings.voice) ? settings.voice : 'Kore';
    const safeLang = language === 'hi' ? 'hi-IN' : 'en-US';
    const stylePrompt = STYLE_PROMPTS[settings.style] || STYLE_PROMPTS.natural_storyteller;
    const languageNote =
      language === 'hi'
        ? ' Speak natural, fluent, expressive Hindi with authentic pronunciation and warm cadence.'
        : '';

    const preferredModel =
      settings.quality === 'studio' ? 'gemini-3.8-flash-tts' : 'gemini-3.8-flash-lite-tts';
    const fallbackModel =
      preferredModel === 'gemini-3.8-flash-lite-tts'
        ? 'gemini-3.8-flash-tts'
        : 'gemini-3.8-flash-lite-tts';

    const ttsCandidates = [preferredModel, fallbackModel].filter((m) => !isModelCoolingDown(m));
    let lastErr: any = null;

    for (const candidateModel of ttsCandidates) {
      if (signal?.aborted) {
        throw new DOMException('Narration cancelled', 'AbortError');
      }
      try {
        const interaction = await audioAi.interactions.create(
          {
            model: candidateModel,
            input: [
              {
                type: 'text',
                text: cleanedText,
                annotations: [
                  {
                    type: 'speech_metadata',
                    style: `${stylePrompt}${languageNote}`,
                  },
                ],
              },
            ],
            response_format: { type: 'audio' },
            generation_config: {
              speech_config: [
                {
                  language: safeLang,
                  voice: safeVoice,
                },
              ],
            },
            store: false,
          } as any,
          { maxRetries: 0, timeout: 75000, signal }
        );
        if (interaction?.output_audio?.data) {
          delete modelCooldownUntil[candidateModel];
          const bytes = base64ToUint8Array(interaction.output_audio.data);
          const mimeType = interaction.output_audio.mime_type || 'audio/wav';
          return new Blob([bytes.slice().buffer], { type: mimeType });
        }
      } catch (err: any) {
        if (signal?.aborted || err?.name === 'AbortError') {
          throw new DOMException('Narration cancelled', 'AbortError');
        }
        lastErr = err;
        const status = err?.status || err?.statusCode || 0;
        if (status === 429 || String(err?.message || '').includes('RESOURCE_EXHAUSTED')) {
          if (isDailyQuotaError(err)) {
            markModelDailyCooldown(candidateModel);
          }
          continue;
        }
        // Try next candidate / Live fallback
        continue;
      }
    }

    if (signal?.aborted) {
      throw new DOMException('Narration cancelled', 'AbortError');
    }

    try {
      return await synthesizeViaGeminiLiveBrowser({
        liveAi,
        text: cleanedText,
        voice: safeVoice,
        language,
        stylePrompt: `${stylePrompt}${languageNote}`,
        signal,
      });
    } catch (liveErr: any) {
      if (signal?.aborted || liveErr?.name === 'AbortError') {
        throw new DOMException('Narration cancelled', 'AbortError');
      }
      if (lastErr) throw lastErr;
      throw liveErr;
    }
  } catch (err: any) {
    if (err?.name === 'AbortError') throw err;
    throw formatGeminiBrowserError(err, 'tts');
  }
}

export async function streamSpeechPcmBrowser(
  text: string,
  settings: Pick<ReaderSettings, 'voice' | 'style' | 'quality'>,
  language: LanguageCode,
  onPcmChunk: (pcmBytes: Uint8Array, sampleRate: number) => void,
  signal?: AbortSignal
): Promise<{ wavBlob: Blob; sampleRate: number; durationSeconds: number }> {
  try {
    const { audioAi, liveAi } = getGeminiClients();

    const cleanedText = text.trim().slice(0, 1800);
    if (!cleanedText) {
      throw new Error('Text is required for narration.');
    }

    const safeVoice = ALLOWED_VOICES.has(settings.voice) ? settings.voice : 'Kore';
    const safeLang = language === 'hi' ? 'hi-IN' : 'en-US';
    const stylePrompt = STYLE_PROMPTS[settings.style] || STYLE_PROMPTS.natural_storyteller;
    const languageNote =
      language === 'hi'
        ? ' Speak natural, fluent, expressive Hindi with authentic pronunciation and warm cadence.'
        : '';

    const preferredModel =
      settings.quality === 'studio' ? 'gemini-3.8-flash-tts' : 'gemini-3.8-flash-lite-tts';
    const fallbackModel =
      preferredModel === 'gemini-3.8-flash-lite-tts'
        ? 'gemini-3.8-flash-tts'
        : 'gemini-3.8-flash-lite-tts';

    const ttsCandidates = [preferredModel, fallbackModel].filter((m) => !isModelCoolingDown(m));

    const sampleRate = 24000;
    const collected: Uint8Array[] = [];
    let totalBytes = 0;
    let carryByte: number | null = null;
    let lastErr: any = null;

    const emitAlignedPcm = (rawChunk: Uint8Array, isFirstChunkCandidate = false) => {
      if (signal?.aborted) return;
      let chunk = isFirstChunkCandidate ? stripWavHeaderIfPresent(rawChunk) : rawChunk;
      if (chunk.byteLength === 0) return;

      if (carryByte !== null) {
        const merged = new Uint8Array(chunk.byteLength + 1);
        merged[0] = carryByte;
        merged.set(chunk, 1);
        carryByte = null;
        chunk = merged;
      }
      if (chunk.byteLength % 2 === 1) {
        carryByte = chunk[chunk.byteLength - 1];
        chunk = chunk.subarray(0, chunk.byteLength - 1);
      }
      if (chunk.byteLength > 0) {
        collected.push(chunk);
        totalBytes += chunk.byteLength;
        onPcmChunk(chunk, sampleRate);
      }
    };

    for (const candidateModel of ttsCandidates) {
      if (signal?.aborted) {
        throw new DOMException('Stream cancelled', 'AbortError');
      }
      let sawAudioFromModel = false;
      try {
        const stream = await audioAi.interactions.create(
          {
            model: candidateModel,
            input: [
              {
                type: 'text',
                text: cleanedText,
                annotations: [
                  {
                    type: 'speech_metadata',
                    style: `${stylePrompt}${languageNote}`,
                  },
                ],
              },
            ],
            response_format: { type: 'audio' },
            generation_config: {
              speech_config: [
                {
                  language: safeLang,
                  voice: safeVoice,
                },
              ],
            },
            stream: true,
            store: false,
          } as any,
          { maxRetries: 0, timeout: 60000, signal }
        );

        for await (const event of stream as unknown as AsyncIterable<any>) {
          if (signal?.aborted) break;
          const b64 =
            event?.delta?.type === 'audio' && typeof event?.delta?.data === 'string'
              ? event.delta.data
              : event?.output_audio?.data;
          if (b64) {
            const bytes = base64ToUint8Array(b64);
            if (bytes.byteLength > 0) {
              delete modelCooldownUntil[candidateModel];
              emitAlignedPcm(bytes, !sawAudioFromModel);
              sawAudioFromModel = true;
            }
          }
        }

        if (sawAudioFromModel) {
          const wavBlob = wrapPcm16AsWavBlob(collected, sampleRate);
          return {
            wavBlob,
            sampleRate,
            durationSeconds: totalBytes / (sampleRate * 2),
          };
        }
      } catch (err: any) {
        if (signal?.aborted || err?.name === 'AbortError') {
          throw new DOMException('Stream cancelled', 'AbortError');
        }
        lastErr = err;
        if (sawAudioFromModel && totalBytes > 0) {
          const wavBlob = wrapPcm16AsWavBlob(collected, sampleRate);
          return {
            wavBlob,
            sampleRate,
            durationSeconds: totalBytes / (sampleRate * 2),
          };
        }
        const status = err?.status || err?.statusCode || 0;
        if (status === 429 || String(err?.message || '').includes('RESOURCE_EXHAUSTED')) {
          if (isDailyQuotaError(err)) {
            markModelDailyCooldown(candidateModel);
          }
        }
        continue;
      }
    }

    if (signal?.aborted) {
      throw new DOMException('Stream cancelled', 'AbortError');
    }

    try {
      await streamViaGeminiLiveBrowser({
        liveAi,
        text: cleanedText,
        voice: safeVoice,
        language,
        stylePrompt: `${stylePrompt}${languageNote}`,
        signal,
        onChunk: (pcm) => emitAlignedPcm(pcm, false),
      });
    } catch (liveErr: any) {
      if (signal?.aborted || liveErr?.name === 'AbortError') {
        throw new DOMException('Stream cancelled', 'AbortError');
      }
      if (totalBytes === 0) {
        if (lastErr) throw lastErr;
        throw liveErr;
      }
    }

    if (totalBytes === 0) {
      throw new Error('Voice stream returned empty audio.');
    }

    const wavBlob = wrapPcm16AsWavBlob(collected, sampleRate);
    return {
      wavBlob,
      sampleRate,
      durationSeconds: totalBytes / (sampleRate * 2),
    };
  } catch (err: any) {
    if (err?.name === 'AbortError') throw err;
    throw formatGeminiBrowserError(err, 'tts');
  }
}
