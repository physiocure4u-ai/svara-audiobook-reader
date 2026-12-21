import { Modality, type LiveServerMessage } from '@google/genai';
import type { BookChapter, LanguageCode } from '../types/audiobook';
import {
  ALLOWED_VOICES,
  formatGeminiBrowserError,
  getGeminiClients,
  LIVE_BOOK_TOOLS,
} from './geminiBrowser';

export type LiveConnectionState = 'disconnected' | 'connecting' | 'listening' | 'speaking' | 'error';

export interface LiveContextPayload {
  bookTitle: string;
  author?: string;
  currentPage: number;
  totalPages: number;
  currentLanguage: LanguageCode;
  bookLanguage: LanguageCode;
  chapters: BookChapter[];
  currentParagraphSnippet: string;
  isPlaying: boolean;
}

export interface LiveToolCallEvent {
  id: string;
  name: string;
  args: Record<string, any>;
}

function downsampleTo16k(float32: Float32Array, inputSampleRate: number): Int16Array {
  if (inputSampleRate === 16000) {
    const out = new Int16Array(float32.length);
    for (let i = 0; i < float32.length; i++) {
      const s = Math.max(-1, Math.min(1, float32[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }

  const ratio = inputSampleRate / 16000;
  const newLength = Math.round(float32.length / ratio);
  const result = new Int16Array(newLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < result.length) {
    const nextOffsetBuffer = Math.round((offsetResult + 1) * ratio);
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer && i < float32.length; i++) {
      accum += float32[i];
      count++;
    }
    const sample = count > 0 ? Math.max(-1, Math.min(1, accum / count)) : 0;
    result[offsetResult] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return result;
}

function int16ToBase64(pcm16: Int16Array): string {
  const bytes = new Uint8Array(pcm16.buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToFloat32Pcm24k(base64: string): Float32Array<ArrayBuffer> {
  const binary = atob(base64);
  const byteLen = binary.length;
  const bytes = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const view = new DataView(bytes.buffer);
  const sampleCount = Math.floor(byteLen / 2);
  const float32 = new Float32Array(new ArrayBuffer(sampleCount * 4));
  for (let i = 0; i < sampleCount; i++) {
    float32[i] = view.getInt16(i * 2, true) / 32768;
  }
  return float32;
}

export class GeminiLiveVoiceClient {
  private liveSession: any = null;
  private isSessionOpen = false;
  private inputCtx: AudioContext | null = null;
  private outputCtx: AudioContext | null = null;
  private micStream: MediaStream | null = null;
  private processorNode: ScriptProcessorNode | null = null;
  private nextPlayTime = 0;
  private activeSources = new Set<AudioBufferSourceNode>();
  private state: LiveConnectionState = 'disconnected';
  private connectSeq = 0;

  private onStateChange: (state: LiveConnectionState, error?: string) => void;
  private onInputTranscript: (text: string) => void;
  private onOutputTranscript: (text: string) => void;
  private onMicLevel: (level: number) => void;
  private onToolCall: (call: LiveToolCallEvent) => Promise<Record<string, any>>;

  constructor(callbacks: {
    onStateChange: (state: LiveConnectionState, error?: string) => void;
    onInputTranscript: (text: string) => void;
    onOutputTranscript: (text: string) => void;
    onMicLevel: (level: number) => void;
    onToolCall: (call: LiveToolCallEvent) => Promise<Record<string, any>>;
  }) {
    this.onStateChange = callbacks.onStateChange;
    this.onInputTranscript = callbacks.onInputTranscript;
    this.onOutputTranscript = callbacks.onOutputTranscript;
    this.onMicLevel = callbacks.onMicLevel;
    this.onToolCall = callbacks.onToolCall;
  }

  public isActive(): boolean {
    return this.state === 'connecting' || this.state === 'listening' || this.state === 'speaking';
  }

  public async connect(context: LiveContextPayload, voice: string) {
    this.disconnect();
    const mySeq = ++this.connectSeq;
    this.setState('connecting');

    try {
      const { liveAi } = getGeminiClients();

      const micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      if (mySeq !== this.connectSeq) {
        micStream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.micStream = micStream;

      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      this.inputCtx = new AudioCtx({ sampleRate: 16000 });
      this.outputCtx = new AudioCtx({ sampleRate: 24000 });
      await this.inputCtx.resume();
      await this.outputCtx.resume();

      const safeVoice = ALLOWED_VOICES.has(voice) ? voice : 'Zephyr';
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

      const systemInstruction = `You are Kahaanibaaz, a calm, smart bilingual (English and Hindi) voice assistant & research companion inside a personal AI audiobook reader.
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

      const session = await liveAi.live.connect({
        model: 'gemini-4-live',
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: safeVoice },
            },
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          tools: [{ functionDeclarations: LIVE_BOOK_TOOLS }],
          systemInstruction,
        },
        callbacks: {
          onopen: () => {
            if (mySeq !== this.connectSeq) return;
            this.isSessionOpen = true;
            this.startMicStreaming();
            this.setState('listening');
          },
          onmessage: (message: LiveServerMessage) => {
            if (mySeq !== this.connectSeq) return;
            const sc = message.serverContent;
            if (sc?.inputTranscription?.text) {
              this.onInputTranscript(sc.inputTranscription.text);
            }
            if (sc?.outputTranscription?.text) {
              this.onOutputTranscript(sc.outputTranscription.text);
            }
            for (const part of sc?.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                this.setState('speaking');
                this.enqueueOutputAudio(part.inlineData.data);
              }
            }
            if (sc?.interrupted) {
              this.flushOutputAudio();
              this.setState('listening');
            }
            if (sc?.turnComplete) {
              if (this.activeSources.size === 0) {
                this.setState('listening');
              }
            }
            if (message.toolCall?.functionCalls?.length) {
              for (const call of message.toolCall.functionCalls) {
                if (!call.id || !call.name) continue;
                void this.handleIncomingToolCall({
                  id: call.id,
                  name: call.name,
                  args: (call.args as Record<string, any>) || {},
                });
              }
            }
          },
          onerror: (err: any) => {
            if (mySeq !== this.connectSeq) return;
            const formatted = formatGeminiBrowserError(err, 'tts');
            this.setState('error', formatted.message || 'Gemini Live connection error');
            this.disconnect(false);
          },
          onclose: () => {
            if (mySeq !== this.connectSeq) return;
            this.isSessionOpen = false;
            if (this.state !== 'error') {
              this.setState('disconnected');
            }
            this.cleanupAudio();
          },
        },
      });

      if (mySeq !== this.connectSeq) {
        try {
          session.close();
        } catch {
          // ignore
        }
        return;
      }

      this.liveSession = session;
      if (!this.isSessionOpen) {
        this.isSessionOpen = true;
        this.startMicStreaming();
        this.setState('listening');
      }
    } catch (err: any) {
      if (mySeq !== this.connectSeq) return;
      const msg =
        err?.name === 'NotAllowedError'
          ? 'Microphone permission was denied. Please allow microphone access to use voice commands.'
          : formatGeminiBrowserError(err, 'tts').message || 'Could not start voice session.';
      this.setState('error', msg);
      this.disconnect(false);
    }
  }

  private async handleIncomingToolCall(call: LiveToolCallEvent) {
    try {
      const response = await this.onToolCall(call);
      if (this.liveSession && this.isSessionOpen) {
        this.liveSession.sendToolResponse({
          functionResponses: [
            {
              id: call.id,
              name: call.name,
              response: response || { ok: true },
            },
          ],
        });
      }
    } catch (err: any) {
      if (this.liveSession && this.isSessionOpen) {
        this.liveSession.sendToolResponse({
          functionResponses: [
            {
              id: call.id,
              name: call.name,
              response: { ok: false, error: err?.message || 'Tool execution failed' },
            },
          ],
        });
      }
    }
  }

  private startMicStreaming() {
    if (!this.inputCtx || !this.micStream || this.processorNode) return;
    const source = this.inputCtx.createMediaStreamSource(this.micStream);
    const processor = this.inputCtx.createScriptProcessor(4096, 1, 1);
    this.processorNode = processor;

    processor.onaudioprocess = (e) => {
      if (!this.liveSession || !this.isSessionOpen) return;
      const channelData = e.inputBuffer.getChannelData(0);

      let sum = 0;
      for (let i = 0; i < channelData.length; i += 4) {
        sum += channelData[i] * channelData[i];
      }
      const rms = Math.sqrt(sum / (channelData.length / 4));
      this.onMicLevel(Math.min(1, rms * 5));

      const pcm16 = downsampleTo16k(channelData, this.inputCtx!.sampleRate);
      const base64 = int16ToBase64(pcm16);
      try {
        this.liveSession.sendRealtimeInput({
          audio: {
            data: base64,
            mimeType: 'audio/pcm;rate=16000',
          },
        });
      } catch {
        // ignore send errors during teardown
      }
    };

    source.connect(processor);
    const silentGain = this.inputCtx.createGain();
    silentGain.gain.value = 0;
    processor.connect(silentGain);
    silentGain.connect(this.inputCtx.destination);
  }

  private enqueueOutputAudio(base64Pcm: string) {
    if (!this.outputCtx) return;
    const samples = base64ToFloat32Pcm24k(base64Pcm);
    if (samples.length === 0) return;

    const buffer = this.outputCtx.createBuffer(1, samples.length, 24000);
    buffer.copyToChannel(samples, 0);

    const source = this.outputCtx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.outputCtx.destination);

    const now = this.outputCtx.currentTime;
    const startAt = Math.max(now + 0.015, this.nextPlayTime);
    this.nextPlayTime = startAt + buffer.duration;

    this.activeSources.add(source);
    source.onended = () => {
      this.activeSources.delete(source);
      if (this.activeSources.size === 0 && this.state === 'speaking') {
        this.setState('listening');
      }
    };
    source.start(startAt);
  }

  private flushOutputAudio() {
    for (const src of this.activeSources) {
      try {
        src.stop();
      } catch {
        // ignore
      }
    }
    this.activeSources.clear();
    this.nextPlayTime = 0;
  }

  private cleanupAudio() {
    this.flushOutputAudio();
    this.onMicLevel(0);
    try {
      this.processorNode?.disconnect();
    } catch {
      // ignore
    }
    this.processorNode = null;

    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }

    if (this.inputCtx) {
      void this.inputCtx.close().catch(() => {});
      this.inputCtx = null;
    }

    if (this.outputCtx) {
      void this.outputCtx.close().catch(() => {});
      this.outputCtx = null;
    }
  }

  public disconnect(resetState = true) {
    this.connectSeq++;
    this.isSessionOpen = false;
    if (this.liveSession) {
      try {
        this.liveSession.close();
      } catch {
        // ignore
      }
      this.liveSession = null;
    }
    this.cleanupAudio();
    if (resetState) {
      this.setState('disconnected');
    }
  }

  private setState(state: LiveConnectionState, error?: string) {
    this.state = state;
    this.onStateChange(state, error);
  }
}
