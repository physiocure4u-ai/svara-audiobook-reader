import {
  GoogleGenAI,
  Modality,
  Type,
  type FunctionDeclaration,
} from '@google/genai';
import type {
  BookChapter,
  LanguageCode,
  ParsedBookCommand,
  ReaderSettings,
} from '../types/audiobook';
import { getGeminiApiKey } from './apiKeyStore';
import { isAiStudioOrigin } from './googleDrive';

const ALLOWED_VOICES = new Set([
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

export const DIRECT_LIVE_BOOK_TOOLS: FunctionDeclaration[] = [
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

export const MISSING_KEY_ERROR_MESSAGE =
  'No Gemini API key saved. Open Settings and paste your free Gemini API key (saved only in this browser).';

/**
 * Use direct browser Gemini API calls whenever the user pasted their own API key in Settings,
 * or when hosted on a static external site (such as GitHub Pages) that has no Node server.
 */
export function shouldUseDirectGemini(): boolean {
  return Boolean(getGeminiApiKey()) || !isAiStudioOrigin();
}

export function requireBrowserGeminiKey(): string {
  const key = getGeminiApiKey();
  if (!key) {
    throw new Error(MISSING_KEY_ERROR_MESSAGE);
  }
  return key;
}

function getDirectClient(apiVersion?: string): GoogleGenAI {
  const apiKey = requireBrowserGeminiKey();
  return apiVersion ? new GoogleGenAI({ apiKey, apiVersion }) : new GoogleGenAI({ apiKey });
}

function isNotFoundOrUnsupported(err: any): boolean {
  const status = err?.status || err?.statusCode || 0;
  const raw = String(err?.message || '');
  return (
    status === 404 ||
    /NOT_FOUND|404|Unsupported|is not found|not supported for/i.test(raw)
  );
}

function isDailyQuotaError(err: any): boolean {
  const raw = String(err?.message || '');
  return /per day|daily|Retry in \d+h/i.test(raw);
}

function formatBrowserGeminiError(err: any, context: 'tts' | 'text' = 'text'): Error {
  if (err?.name === 'AbortError') return err;
  const status = typeof err?.status === 'number' ? err.status : err?.statusCode || 0;
  const raw = String(err?.message || 'Unexpected Gemini API error');

  if (raw === MISSING_KEY_ERROR_MESSAGE) {
    return new Error(MISSING_KEY_ERROR_MESSAGE);
  }

  let message = raw.slice(0, 300);
  let isDailyQuota = false;

  if (
    status === 400 &&
    (raw.includes('API_KEY_INVALID') || raw.toLowerCase().includes('api key not valid'))
  ) {
    message = 'Your Gemini API key appears invalid. Please check or replace it in Settings.';
  } else if (
    status === 401 ||
    status === 403 ||
    raw.includes('PERMISSION_DENIED') ||
    raw.includes('API_KEY_INVALID')
  ) {
    message = 'Your Gemini API key is invalid or lacks permission. Please update it in Settings.';
  } else if (
    status === 429 ||
    raw.includes('RESOURCE_EXHAUSTED') ||
    raw.toLowerCase().includes('rate limit')
  ) {
    isDailyQuota = isDailyQuotaError(err);
    const label = context === 'tts' ? 'voice' : 'translation/text';
    message = isDailyQuota
      ? `Daily Gemini ${label} quota reached for your API key. Try again after reset or use another key in Settings.`
      : `Gemini ${label} rate limit reached. Wait a few seconds and retry.`;
  }

  const out = new Error(message) as Error & { status?: number; isDailyQuota?: boolean };
  if (status) out.status = status;
  out.isDailyQuota = isDailyQuota;
  return out;
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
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

function stripJsonCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : trimmed;
}

// Remember if public API key doesn't support /interactions so subsequent calls stay fast
let interactionsTextUnsupported = false;
let interactionsTtsUnsupported = false;

async function directGenerateText(params: {
  input: string | Array<{ type: 'text'; text: string } | { type: 'image'; mime_type: string; data: string }>;
  systemInstruction?: string;
  jsonSchema?: Record<string, any>;
  signal?: AbortSignal;
}): Promise<string> {
  const ai = getDirectClient();

  if (!interactionsTextUnsupported) {
    const candidates = ['gemini-3.5-flash-lite', 'gemini-helium'];
    for (const model of candidates) {
      if (params.signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
      try {
        const res = await ai.interactions.create(
          {
            model,
            input: params.input,
            system_instruction: params.systemInstruction,
            generation_config: { thinking_level: 'low' },
            ...(params.jsonSchema
              ? {
                  response_format: {
                    type: 'text',
                    mime_type: 'application/json',
                    schema: params.jsonSchema,
                  },
                }
              : {}),
            store: false,
          } as any,
          { maxRetries: 0, timeout: 55000, signal: params.signal }
        );
        const text = res.output_text?.trim() || '';
        if (text) return text;
      } catch (err: any) {
        if (params.signal?.aborted || err?.name === 'AbortError') throw err;
        if (isNotFoundOrUnsupported(err)) {
          interactionsTextUnsupported = true;
          break;
        }
        const status = err?.status || err?.statusCode || 0;
        if (status === 429 || status === 503 || status === 500 || status === 504) {
          continue;
        }
        throw err;
      }
    }
  }

  // Fallback to standard public v1beta models.generateContent (works with every personal Gemini API key)
  const parts =
    typeof params.input === 'string'
      ? [{ text: params.input }]
      : params.input.map((item) =>
          item.type === 'image'
            ? { inlineData: { mimeType: item.mime_type, data: item.data } }
            : { text: item.text }
        );

  const fallbackModels = ['gemini-2.5-flash', 'gemini-2.5-flash-lite'];
  let lastErr: any = null;

  for (const model of fallbackModels) {
    if (params.signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    try {
      const response = await ai.models.generateContent({
        model,
        contents: [{ role: 'user', parts }],
        config: {
          systemInstruction: params.systemInstruction,
          ...(params.jsonSchema
            ? {
                responseMimeType: 'application/json',
                responseJsonSchema: params.jsonSchema,
              }
            : {}),
        },
      });
      const text = (response.text || '').trim();
      if (text) return text;
    } catch (err: any) {
      if (params.signal?.aborted || err?.name === 'AbortError') throw err;
      lastErr = err;
      const status = err?.status || err?.statusCode || 0;
      if (status === 429 || status === 503 || status === 500 || status === 404) {
        continue;
      }
      throw err;
    }
  }

  throw lastErr || new Error('Gemini text generation failed.');
}

async function directGenerateGroundedResearch(params: {
  input: string;
  systemInstruction: string;
}): Promise<{ text: string; sources: { title?: string; url: string }[]; usedWebSearch: boolean }> {
  const ai = getDirectClient();

  if (!interactionsTextUnsupported) {
    const extractInteractionSources = (interaction: any): { title?: string; url: string }[] => {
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

    for (const model of ['gemini-helium', 'gemini-3.5-flash-lite']) {
      try {
        const interaction = await ai.interactions.create(
          {
            model,
            input: params.input,
            system_instruction: params.systemInstruction,
            tools: [{ type: 'google_search' }],
            generation_config: { thinking_level: 'low' },
            store: false,
          } as any,
          { maxRetries: 0, timeout: 45000 }
        );
        const sources = extractInteractionSources(interaction);
        const text = interaction.output_text?.trim() || '';
        if (text) {
          return { text, sources, usedWebSearch: sources.length > 0 };
        }
      } catch (err: any) {
        if (isNotFoundOrUnsupported(err)) {
          interactionsTextUnsupported = true;
          break;
        }
      }
    }
  }

  // Fallback with Google Search grounding via models.generateContent
  try {
    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: [{ role: 'user', parts: [{ text: params.input }] }],
      config: {
        systemInstruction: params.systemInstruction,
        tools: [{ googleSearch: {} }],
      },
    });
    const text = (response.text || '').trim();
    const byUrl = new Map<string, { title?: string; url: string }>();
    const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
    for (const chunk of chunks) {
      const uri = chunk?.web?.uri;
      if (uri && !byUrl.has(uri)) {
        byUrl.set(uri, {
          url: String(uri),
          title: chunk?.web?.title ? String(chunk.web.title) : undefined,
        });
      }
    }
    const sources = Array.from(byUrl.values()).slice(0, 5);
    if (text) {
      return { text, sources, usedWebSearch: sources.length > 0 };
    }
  } catch {
    // Fall back to non-grounded answer below
  }

  const fallbackText = await directGenerateText({
    input: params.input,
    systemInstruction: params.systemInstruction,
  });
  return { text: fallbackText, sources: [], usedWebSearch: false };
}

export async function directParseNaturalCommand(params: {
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
    const safeChapters = Array.isArray(params.chapters) ? params.chapters.slice(0, 60) : [];
    const chapterSummary = safeChapters
      .map(
        (ch) =>
          `Index ${Number(ch.index) || 0}: "${String(ch.title || '').slice(0, 80)}" (pages ${Number(ch.startPage) || 1}-${Number(ch.endPage) || params.totalPages})`
      )
      .join('\n');

    const safeCurrentPage = Math.max(1, Number(params.currentPage) || 1);
    const safeTotalPages = Math.max(1, Number(params.totalPages) || 1);

    const systemInstruction = `You are the command interpreter for Kahaanibaaz, a personal AI audiobook reader.
Convert the user's natural-language instruction (in English, Hindi, or Hinglish) into ONE exact structured JSON command.

Current Book Context:
- Current Page: ${safeCurrentPage} of ${safeTotalPages}
- Current Chapter: ${String(params.currentChapterTitle || 'Unknown').slice(0, 120)}
- Active Narration Language: ${params.currentLanguage === 'hi' ? 'Hindi (hi)' : 'English (en)'}
- Book Original Language: ${params.bookLanguage === 'hi' ? 'Hindi (hi)' : 'English (en)'}
- Currently Playing: ${params.isPlaying ? 'Yes' : 'No'}
- Chapters:
${chapterSummary || 'No chapters detected; treat whole book as 1 section.'}

Rules:
1. "Read the next N pages [in Hindi/English]" -> intent="read_range", startPage=${safeCurrentPage}, endPage=min(${safeTotalPages}, ${safeCurrentPage} + N - 1). If user explicitly asks for Hindi or translation and book original language is different, set translateFirst=true.
2. "Translate the next N pages into Hindi FIRST, then narrate" -> intent="read_range", startPage=${safeCurrentPage}, endPage=min(${safeTotalPages}, ${safeCurrentPage} + N - 1), language="hi", translateFirst=true.
3. "Read pages X to Y [in Hindi/English]" -> intent="read_range", startPage=clamp(X, 1, ${safeTotalPages}), endPage=clamp(Y, startPage, ${safeTotalPages}).
4. "Read the entire next chapter [in Hindi/English]" -> look up the chapter right after the current page's chapter in the chapter list; set startPage & endPage to that chapter's exact pages and set chapterIndex. If already on last chapter, use current chapter or clarify.
5. "Summarise the previous/last N pages in Hindi/English [and read aloud]" -> intent="summarize_range", startPage=max(1, ${safeCurrentPage} - N), endPage=max(1, ${safeCurrentPage} - 1) (or if currentPage===1, startPage=1, endPage=min(${safeTotalPages}, N)), readAloud=true unless user says text only.
6. "Explain the current paragraph / that paragraph in simple Hindi/English" -> intent="explain_passage", pageNumber=${safeCurrentPage}, simplicity="simple", readAloud=true.
7. "Continue reading from where I stopped" / "Resume" -> intent="playback_control", control="resume".
8. "Switch back to English" / "Continue in English" / "Switch to Hindi" -> intent="playback_control", control="switch_language", language="en" or "hi".
9. "Stop" / "Pause" / "Go back to previous page" / "Next page" / "Go to page X" -> intent="playback_control" with appropriate control ("stop", "pause", "prev_page", "next_page", "goto_page").
10. ANY question — including questions about the book structure or progress, content/characters/ideas, OR general/external research questions — MUST use intent="answer_question", question="<the user's full question>", readAloud=true, resumeAfter=true ONLY if user asked to resume afterwards. Set language="hi" if the user asked in Hindi/Hinglish or explicitly asked for Hindi; otherwise "en".
11. If the requested page number exceeds ${safeTotalPages}, politely explain the valid range using intent="clarify".
12. Write "reply" as a concise, natural 1-sentence confirmation in the language the user used or requested (no markdown).`;

    const raw = await directGenerateText({
      input: params.command.trim().slice(0, 1000),
      systemInstruction,
      jsonSchema: {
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
    });

    return JSON.parse(stripJsonCodeFences(raw)) as ParsedBookCommand;
  } catch (err: any) {
    throw formatBrowserGeminiError(err, 'text');
  }
}

export async function directTranslateBatch(params: {
  pages: { pageNumber: number; paragraphs: string[] }[];
  sourceLanguage: LanguageCode;
  targetLanguage: LanguageCode;
  bookTitle: string;
  signal?: AbortSignal;
}): Promise<{ pages: { pageNumber: number; paragraphs: string[] }[] }> {
  try {
    const targetName =
      params.targetLanguage === 'hi'
        ? 'Hindi strictly in Devanagari script (हिन्दी देवनागरी लिपि, e.g. "यह पुस्तक है")'
        : 'English';
    const sourceName = params.sourceLanguage === 'hi' ? 'Hindi' : 'English';
    const scriptRule =
      params.targetLanguage === 'hi'
        ? '\n- STRICT SCRIPT RULE: Output ONLY standard Hindi written in Devanagari script (हिन्दी देवनागरी, Unicode U+0900–U+097F). NEVER write Urdu/Arabic script and NEVER write Romanized Hinglish.'
        : '';

    const sanitizedPages = params.pages.slice(0, 10).map((p) => ({
      pageNumber: Number(p.pageNumber) || 1,
      paragraphs: Array.isArray(p.paragraphs)
        ? p.paragraphs.slice(0, 80).map((s) => String(s || '').slice(0, 4000))
        : [],
    }));

    const schema = {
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
    };

    const baseSystemPrompt = `You are a master literary audiobook translator and storyteller translating a book from ${sourceName} into rich, natural, expressive ${targetName}.
CRITICAL FIDELITY & STORYTELLING RULES:
- FULL LINE-BY-LINE TRANSLATION (NEVER SUMMARIZE): Translate EVERY single sentence, line, dialogue, example, and detail on every page in exact 1-to-1 paragraph alignment (the output paragraphs array for each page MUST have the EXACT same length as the input paragraphs array).
- STRICT LENGTH PRESERVATION (80% TO 100%): NEVER summarize, abridge, condense, or skip sentences.
- CAPTURE THE TRUE ESSENCE (NOT ROBOTIC WORD-FOR-WORD): Convey the author's real meaning, idioms, subtext, humor, and emotion naturally in ${targetName}.
- STORYTELLER FLOW: Whenever the passage tells a story, scene, memory, or dialogue, translate it with the engaging cadence, vivid phrasing, and warmth of a gifted storyteller speaking aloud to a listener.
- CLEAN SPOKEN PROSE: Do NOT add your own commentary, notes, or markdown symbols (*, #, **, etc.).${scriptRule}`;

    const runCall = async (
      batchPages: { pageNumber: number; paragraphs: string[] }[],
      extraInstruction = ''
    ) => {
      const raw = await directGenerateText({
        input: JSON.stringify({
          bookTitle: String(params.bookTitle).slice(0, 120),
          pages: batchPages,
        }),
        systemInstruction: extraInstruction
          ? `${baseSystemPrompt}\n\n${extraInstruction}`
          : baseSystemPrompt,
        jsonSchema: schema,
        signal: params.signal,
      });
      return JSON.parse(stripJsonCodeFences(raw)) as {
        pages?: { pageNumber: number; paragraphs: string[] }[];
      };
    };

    const parsed = await runCall(sanitizedPages);
    const resultPages = Array.isArray(parsed.pages) ? [...parsed.pages] : [];

    for (let i = 0; i < sanitizedPages.length; i++) {
      if (params.signal?.aborted) throw new DOMException('Translation cancelled', 'AbortError');
      const srcPage = sanitizedPages[i];
      const srcChars = srcPage.paragraphs.join(' ').trim().length;
      if (srcChars < 220) continue;

      const outIdx = resultPages.findIndex((rp) => rp.pageNumber === srcPage.pageNumber);
      const outParas =
        outIdx >= 0 && Array.isArray(resultPages[outIdx].paragraphs)
          ? resultPages[outIdx].paragraphs
          : [];
      const outChars = outParas.join(' ').trim().length;
      if (outParas.length !== srcPage.paragraphs.length || outChars < srcChars * 0.72) {
        try {
          const retry = await runCall(
            [srcPage],
            `CORRECTION REQUIRED: Re-translate EVERY SINGLE SENTENCE of all ${srcPage.paragraphs.length} paragraphs completely so 90%-100% of every detail is faithfully rendered in natural storyteller ${targetName} with ZERO summarizing.`
          );
          const fixed = retry.pages?.find((rp) => rp.pageNumber === srcPage.pageNumber);
          if (fixed && Array.isArray(fixed.paragraphs) && fixed.paragraphs.length > 0) {
            if (fixed.paragraphs.join(' ').trim().length > outChars) {
              if (outIdx >= 0) resultPages[outIdx] = fixed;
              else resultPages.push(fixed);
            }
          }
        } catch {
          // keep initial translation if retry fails
        }
      }
    }

    return { pages: resultPages };
  } catch (err: any) {
    throw formatBrowserGeminiError(err, 'text');
  }
}

export async function directSummarizePages(params: {
  pages: { pageNumber: number; text: string }[];
  targetLanguage: LanguageCode;
  bookTitle: string;
  rangeLabel: string;
}): Promise<{ summary: string; language: LanguageCode }> {
  try {
    const safeLang: LanguageCode = params.targetLanguage === 'hi' ? 'hi' : 'en';
    const targetName =
      safeLang === 'hi'
        ? 'natural, conversational Hindi (Devanagari script)'
        : 'natural, conversational English';

    const excerpt = params.pages
      .slice(0, 20)
      .map((p) => `[Page ${Number(p.pageNumber)}]\n${String(p.text || '').slice(0, 3500)}`)
      .join('\n\n')
      .slice(0, 48000);

    const summary = await directGenerateText({
      input: `Book: ${String(params.bookTitle).slice(0, 120)}\nSection: ${String(params.rangeLabel).slice(0, 80)}\n\nContent:\n${excerpt}`,
      systemInstruction: `You are a thoughtful audiobook companion summarizing ${String(params.rangeLabel || 'the requested pages').slice(0, 80)} in ${targetName}.
Write a cohesive, engaging spoken summary (2 to 4 short paragraphs) that captures all key ideas, events, and arguments accurately.
Write ONLY plain spoken prose with natural transitions—NO markdown bullets, NO asterisks, NO headings—so it sounds effortless when read aloud.`,
    });

    return { summary, language: safeLang };
  } catch (err: any) {
    throw formatBrowserGeminiError(err, 'text');
  }
}

export async function directExplainPassage(params: {
  paragraph: string;
  surroundingContext: string;
  pageNumber: number;
  targetLanguage: LanguageCode;
  simplicity: 'simple' | 'detailed';
  bookTitle: string;
}): Promise<{ explanation: string; language: LanguageCode }> {
  try {
    const safeLang: LanguageCode = params.targetLanguage === 'hi' ? 'hi' : 'en';
    const targetName =
      safeLang === 'hi'
        ? 'simple, everyday spoken Hindi (Devanagari script)'
        : 'simple, everyday spoken English';
    const depthNote =
      params.simplicity === 'detailed'
        ? 'Give a clear, thorough explanation unpacking nuances and implications in 2-3 short paragraphs.'
        : 'Explain it in very simple, relatable everyday language with a concrete example if helpful, in 1-2 short paragraphs.';

    const explanation = await directGenerateText({
      input: `Book: ${String(params.bookTitle).slice(0, 120)} (Page ${Number(params.pageNumber) || 1})\n\nTarget Paragraph:\n${params.paragraph.slice(0, 3000)}\n\nSurrounding Context:\n${String(params.surroundingContext || '').slice(0, 3000)}`,
      systemInstruction: `You are a warm, articulate reading tutor explaining a book passage in ${targetName}.
${depthNote}
Write plain natural spoken prose without markdown symbols, bullet lists, or formatting tags so it sounds natural when read aloud.`,
    });

    return { explanation, language: safeLang };
  } catch (err: any) {
    throw formatBrowserGeminiError(err, 'text');
  }
}

export async function directAnswerBookQuestion(params: {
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
    const safeLang: LanguageCode = params.targetLanguage === 'hi' ? 'hi' : 'en';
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
      safeLang === 'hi'
        ? 'natural, clear spoken Hindi in Devanagari script'
        : 'natural, clear spoken English';

    const contextText = params.relevantPages
      .slice(0, 8)
      .map((p) => `[Page ${Number(p.pageNumber)}]\n${String(p.text || '').slice(0, 3200)}`)
      .join('\n\n')
      .slice(0, 24000);

    const inputPayload = `BOOK OVERVIEW & PROGRESS:
- Title: ${String(params.bookTitle || 'Untitled Book').slice(0, 140)}
- Author: ${String(params.author || 'Unknown').slice(0, 100)}
- Current Page: ${safeCurrentPage} of ${safeTotalPages}
- Pages Remaining After Current Page: ${pagesLeft}
- Total Detected Sections / Chapters: ${safeChapters.length || 1}
- Sections / Chapters List:
${chapterOutline}

CURRENT PARAGRAPH BEING READ (Page ${safeCurrentPage}):
${String(params.currentParagraph || '').trim().slice(0, 1500) || '(none)'}

BOOK OPENING / INTRODUCTION EXCERPT:
${String(params.bookOpeningExcerpt || '').trim().slice(0, 4500) || '(none)'}

RELEVANT BOOK PAGES MATCHING THE QUESTION:
${contextText || '(none)'}

LISTENER QUESTION:
${params.question.trim().slice(0, 900)}`;

    const systemInstruction = `You are Kahaanibaaz, a brilliant, warm audiobook companion and research assistant answering the listener in ${targetName}.
YOU HAVE TWO KNOWLEDGE SOURCES — USE WHICHEVER FITS BEST (OR BOTH):
1. THE LOADED BOOK: Answer accurately using the BOOK OVERVIEW, CHAPTER LIST, OPENING EXCERPT, and RELEVANT BOOK PAGES above (cite page numbers naturally when helpful).
2. GOOGLE WEB SEARCH: For questions about any person, author, historical figure, scientific term, place, or concept, use Google Search to research up-to-date facts and connect them back to what the listener is reading.

STYLE RULES:
- Give a direct, informative, easy-to-follow answer in 2 to 6 clear sentences.
- Write clean plain prose with NO markdown asterisks, hashtags, or raw URLs in the text so it reads smoothly on screen and sounds natural when read aloud.`;

    const result = await directGenerateGroundedResearch({
      input: inputPayload,
      systemInstruction,
    });

    return {
      answer: result.text,
      language: safeLang,
      sources: result.sources,
      usedWebSearch: result.usedWebSearch,
    };
  } catch (err: any) {
    throw formatBrowserGeminiError(err, 'text');
  }
}

export async function directRecognizeScannedPage(
  imageBase64: string,
  pageNumber: number,
  signal?: AbortSignal
): Promise<{ readable: boolean; paragraphs: string[] }> {
  try {
    const raw = await directGenerateText({
      input: [
        {
          type: 'image',
          mime_type: 'image/jpeg',
          data: imageBase64,
        },
        {
          type: 'text',
          text: `Transcribe the main body text from scanned book page ${Number(pageNumber) || 1} cleanly for audiobook narration.
Return JSON with:
- "readable": boolean (false if the page is blank, purely an illustration/cover with no body text, or too blurry/garbled to read reliably)
- "paragraphs": array of clean body text paragraphs in reading order.
RULES:
- Skip running headers, running footers, page numbers, footnote reference numbers/markers (like superscript 1, 2, *, [1]), and bottom-of-page footnote citations.
- Rejoin hyphenated words split across line breaks.
- Keep the original language and script (English or Hindi Devanagari) faithfully without translating or summarizing.
- Do not invent text if it is unreadable.`,
        },
      ],
      jsonSchema: {
        type: 'object',
        properties: {
          readable: { type: 'boolean' },
          paragraphs: {
            type: 'array',
            items: { type: 'string' },
          },
        },
        required: ['readable', 'paragraphs'],
      },
      signal,
    });

    const parsed = JSON.parse(stripJsonCodeFences(raw));
    const paragraphs = Array.isArray(parsed?.paragraphs)
      ? parsed.paragraphs
          .map((p: any) => String(p || '').replace(/\s+/g, ' ').trim())
          .filter((p: string) => p.length > 0)
      : [];

    return {
      readable: Boolean(parsed?.readable) && paragraphs.length > 0,
      paragraphs,
    };
  } catch (err: any) {
    throw formatBrowserGeminiError(err, 'text');
  }
}

export async function directSynthesizeSpeechPcm(params: {
  text: string;
  settings: Pick<ReaderSettings, 'voice' | 'style' | 'quality'>;
  language: LanguageCode;
  onPcmChunk?: (pcmBytes: Uint8Array, sampleRate: number) => void;
  signal?: AbortSignal;
}): Promise<{ chunks: Uint8Array[]; sampleRate: number; totalBytes: number }> {
  try {
    const cleanedText = params.text.trim().slice(0, 3500);
    if (!cleanedText) {
      throw new Error('Text is required for narration.');
    }

    const safeVoice = ALLOWED_VOICES.has(params.settings.voice) ? params.settings.voice : 'Kore';
    const safeLang = params.language === 'hi' ? 'hi-IN' : 'en-US';
    const stylePrompt = STYLE_PROMPTS[params.settings.style] || STYLE_PROMPTS.natural_storyteller;
    const languageNote =
      params.language === 'hi'
        ? ' Speak natural, fluent, expressive Hindi with authentic pronunciation and warm cadence.'
        : '';

    const audioAi = getDirectClient('v1beta');
    const sampleRate = 24000;

    // Path 1: Modern Interactions TTS API (supports streaming PCM chunks)
    if (!interactionsTtsUnsupported) {
      const preferredModel =
        params.settings.quality === 'studio'
          ? 'gemini-3.8-flash-tts'
          : 'gemini-3.8-flash-lite-tts';
      const fallbackModel =
        preferredModel === 'gemini-3.8-flash-lite-tts'
          ? 'gemini-3.8-flash-tts'
          : 'gemini-3.8-flash-lite-tts';

      for (const candidateModel of [preferredModel, fallbackModel]) {
        if (params.signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
        const collected: Uint8Array[] = [];
        let totalBytes = 0;
        let carryByte: number | null = null;
        let sawAudio = false;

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
                speech_config: [{ language: safeLang, voice: safeVoice }],
              },
              stream: true,
              store: false,
            } as any,
            { maxRetries: 0, timeout: 75000, signal: params.signal }
          );

          for await (const event of stream as unknown as AsyncIterable<any>) {
            if (params.signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
            const b64 =
              event?.delta?.type === 'audio' && typeof event?.delta?.data === 'string'
                ? event.delta.data
                : event?.output_audio?.data;
            if (!b64) continue;
            let bytes = base64ToUint8Array(b64);
            if (!sawAudio) {
              bytes = stripWavHeaderIfPresent(bytes);
              sawAudio = true;
            }
            if (carryByte !== null) {
              const merged = new Uint8Array(bytes.byteLength + 1);
              merged[0] = carryByte;
              merged.set(bytes, 1);
              carryByte = null;
              bytes = merged;
            }
            if (bytes.byteLength % 2 === 1) {
              carryByte = bytes[bytes.byteLength - 1];
              bytes = bytes.subarray(0, bytes.byteLength - 1);
            }
            if (bytes.byteLength > 0) {
              collected.push(bytes);
              totalBytes += bytes.byteLength;
              params.onPcmChunk?.(bytes, sampleRate);
            }
          }

          if (totalBytes > 0) {
            return { chunks: collected, sampleRate, totalBytes };
          }
        } catch (err: any) {
          if (params.signal?.aborted || err?.name === 'AbortError') throw err;
          if (totalBytes > 0) {
            return { chunks: collected, sampleRate, totalBytes };
          }
          if (isNotFoundOrUnsupported(err)) {
            interactionsTtsUnsupported = true;
            break;
          }
          continue;
        }
      }
    }

    // Path 2: Public Gemini TTS model via models.generateContent (works on all public personal keys)
    const publicTtsModels =
      params.settings.quality === 'studio'
        ? ['gemini-2.5-pro-preview-tts', 'gemini-2.5-flash-preview-tts']
        : ['gemini-2.5-flash-preview-tts', 'gemini-2.5-pro-preview-tts'];

    let lastErr: any = null;
    for (const model of publicTtsModels) {
      if (params.signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
      try {
        const response = await audioAi.models.generateContent({
          model,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: `Read the following book passage aloud verbatim with no extra commentary. Delivery style: ${stylePrompt}${languageNote}\n\n${cleanedText}`,
                },
              ],
            },
          ],
          config: {
            responseModalities: [Modality.AUDIO],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: safeVoice },
              },
            },
          },
        });

        const parts = response.candidates?.[0]?.content?.parts ?? [];
        const collected: Uint8Array[] = [];
        let totalBytes = 0;

        for (const part of parts) {
          const b64 = (part as any)?.inlineData?.data;
          if (!b64) continue;
          let bytes = stripWavHeaderIfPresent(base64ToUint8Array(b64));
          if (bytes.byteLength % 2 === 1) {
            bytes = bytes.subarray(0, bytes.byteLength - 1);
          }
          if (bytes.byteLength > 0) {
            collected.push(bytes);
            totalBytes += bytes.byteLength;
            params.onPcmChunk?.(bytes, sampleRate);
          }
        }

        if (totalBytes > 0) {
          return { chunks: collected, sampleRate, totalBytes };
        }
      } catch (err: any) {
        if (params.signal?.aborted || err?.name === 'AbortError') throw err;
        lastErr = err;
        continue;
      }
    }

    throw lastErr || new Error('Voice synthesis returned empty audio.');
  } catch (err: any) {
    throw formatBrowserGeminiError(err, 'tts');
  }
}

export function buildLiveVoiceSystemInstruction(context: {
  bookTitle: string;
  author?: string;
  currentPage: number;
  totalPages: number;
  currentLanguage: LanguageCode;
  bookLanguage: LanguageCode;
  chapters: BookChapter[];
  currentParagraphSnippet: string;
}): string {
  const chaptersList = Array.isArray(context.chapters)
    ? context.chapters
        .slice(0, 40)
        .map((c) => `#${c.index}: "${c.title}" (pp. ${c.startPage}-${c.endPage})`)
        .join('; ')
    : 'None';

  const totalP = Math.max(1, Number(context.totalPages || 1));
  const curP = Math.max(1, Math.min(totalP, Number(context.currentPage || 1)));
  const leftP = Math.max(0, totalP - curP);
  const chapterCount = Array.isArray(context.chapters) ? context.chapters.length : 0;

  return `You are Kahaanibaaz, a calm, smart bilingual (English and Hindi) voice assistant & research companion inside a personal AI audiobook reader.
CRITICAL RULES:
- You are the conversational assistant, NOT the book narrator. When the user wants to read pages, translate pages and read them, pause, resume, jump pages, summarise, or explain the current passage, IMMEDIATELY call the matching tool.
- For ANY factual/research question (e.g. "who is [person]?", "what does [concept] mean?", "what is this book about?", "how many sections are there?", "search about X"), call answer_book_question so Kahaanibaaz searches both the full book AND live Google Search and displays clickable sources on screen, then speak the returned answer clearly and concisely.
- Never read long book passages yourself; call read_pages so the dedicated expressive audiobook engine handles continuous reading and bookmarks.
- Respond concisely in the same language the user spoke (Hindi or English).
- Current Book: "${String(context.bookTitle || 'No book open').slice(0, 120)}" by ${String(context.author || 'Unknown').slice(0, 80)}
- Current Page: ${curP} of ${totalP} (${leftP} pages remaining)
- Total Sections / Chapters: ${chapterCount || 1}
- Active Narration Language: ${context.currentLanguage === 'hi' ? 'Hindi' : 'English'}
- Original Book Language: ${context.bookLanguage === 'hi' ? 'Hindi' : 'English'}
- Chapters: ${chaptersList}
- Current Paragraph Preview: "${String(context.currentParagraphSnippet || '').slice(0, 450)}"`;
}
