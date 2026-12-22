import type { NarrationSegment } from '../types/audiobook';

export interface ReadAlongSentence {
  text: string;
  startChar: number;
  endChar: number;
  weight: number;
  sentenceIndex: number;
}

const ABBREVIATIONS = new Set([
  'mr',
  'mrs',
  'ms',
  'dr',
  'prof',
  'sr',
  'jr',
  'st',
  'vs',
  'etc',
  'eg',
  'ie',
  'fig',
  'ch',
  'no',
  'vol',
  'pp',
  'rev',
  'gen',
  'col',
  'lt',
  'capt',
  'sgt',
  'jan',
  'feb',
  'mar',
  'apr',
  'jun',
  'jul',
  'aug',
  'sep',
  'sept',
  'oct',
  'nov',
  'dec',
]);

/**
 * Computes approximate spoken duration weight for a sentence,
 * accounting for natural narrator pauses at sentence & clause punctuation.
 */
function computeSentenceWeight(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 1;
  const coreChars = trimmed.replace(/\s+/g, '').length;
  const clausePauses = (trimmed.match(/[,;:—–]/g) || []).length * 3;
  const endPause = /[.!?।]["”’')]*$/.test(trimmed) ? 8 : 2;
  return Math.max(10, coreChars + clausePauses + endPause);
}

/**
 * Splits a paragraph cleanly into lossless sentences (English and Hindi `।`)
 * without falsely splitting on common abbreviations ("Dr.", "Mr.", "e.g.") or decimals ("3.5").
 * Concatenating `.text` reproduces the exact original paragraph string.
 */
export function splitParagraphIntoSentences(paragraph: string): ReadAlongSentence[] {
  if (!paragraph) return [];

  const sentences: ReadAlongSentence[] = [];
  const len = paragraph.length;
  let start = 0;
  let i = 0;

  while (i < len) {
    const ch = paragraph[i];
    const isSentencePunct = ch === '.' || ch === '!' || ch === '?' || ch === '।';

    if (isSentencePunct) {
      // Skip ellipsis or repeated punctuation ("...", "?!")
      let punctEnd = i;
      while (
        punctEnd + 1 < len &&
        (paragraph[punctEnd + 1] === '.' ||
          paragraph[punctEnd + 1] === '!' ||
          paragraph[punctEnd + 1] === '?' ||
          paragraph[punctEnd + 1] === '।')
      ) {
        punctEnd++;
      }

      // Check for decimal number (e.g. "3.5") or abbreviation (e.g. "Dr. Smith", "U.S.")
      if (ch === '.' && punctEnd === i) {
        const prevChar = i > 0 ? paragraph[i - 1] : '';
        const nextChar = i + 1 < len ? paragraph[i + 1] : '';
        if (/\d/.test(prevChar) && /\d/.test(nextChar)) {
          i++;
          continue;
        }
        // Check word immediately before period
        const beforeSlice = paragraph.slice(start, i);
        const wordMatch = beforeSlice.match(/([A-Za-z]+)$/);
        if (wordMatch) {
          const word = wordMatch[1].toLowerCase();
          // Single-letter initial like "J. K. Rowling" or known abbreviation
          if (
            ABBREVIATIONS.has(word) ||
            (word.length === 1 && /[A-Z]/.test(wordMatch[1]) && nextChar === ' ')
          ) {
            i++;
            continue;
          }
        }
      }

      // Consume closing quotes/brackets immediately after sentence punctuation
      let end = punctEnd + 1;
      while (end < len && /["”’')\]»]/.test(paragraph[end])) {
        end++;
      }

      // Must be followed by whitespace or end of paragraph to qualify as a true sentence break
      if (end < len && !/\s/.test(paragraph[end])) {
        i = end;
        continue;
      }

      // Include trailing whitespace so concatenation is 100% lossless
      while (end < len && /\s/.test(paragraph[end])) {
        end++;
      }

      const piece = paragraph.slice(start, end);
      if (piece.trim().length > 0) {
        sentences.push({
          text: piece,
          startChar: start,
          endChar: end,
          weight: computeSentenceWeight(piece),
          sentenceIndex: sentences.length,
        });
        start = end;
      }
      i = end;
      continue;
    }

    i++;
  }

  if (start < len) {
    const tail = paragraph.slice(start);
    if (tail.trim().length > 0) {
      sentences.push({
        text: tail,
        startChar: start,
        endChar: len,
        weight: computeSentenceWeight(tail),
        sentenceIndex: sentences.length,
      });
    } else if (sentences.length > 0) {
      sentences[sentences.length - 1].text += tail;
      sentences[sentences.length - 1].endChar = len;
    }
  }

  if (sentences.length === 0) {
    return [
      {
        text: paragraph,
        startChar: 0,
        endChar: paragraph.length,
        weight: computeSentenceWeight(paragraph),
        sentenceIndex: 0,
      },
    ];
  }

  return sentences;
}

export interface ActiveReadAlongLocation {
  paragraphIndex: number;
  sentenceIndex: number;
  sentencesByParagraph: Map<number, ReadAlongSentence[]>;
}

/**
 * Resolves which exact paragraph & sentence on the current page is being spoken right now
 * based on playback progress (currentTime / duration), including mid-paragraph starts.
 */
export function resolveActiveReadAlongLocation(opts: {
  pageNumber: number;
  displayedParagraphs: string[];
  activeSegment: NarrationSegment | null;
  currentTime: number;
  duration: number;
}): ActiveReadAlongLocation | null {
  const { pageNumber, displayedParagraphs, activeSegment, currentTime, duration } = opts;
  if (!activeSegment || activeSegment.pageNumber !== pageNumber) return null;
  if (displayedParagraphs.length === 0) return null;

  const startP = Math.max(0, Math.min(displayedParagraphs.length - 1, activeSegment.paragraphIndex));
  const endP = Math.max(
    startP,
    Math.min(displayedParagraphs.length - 1, activeSegment.endParagraphIndex ?? startP)
  );

  const rawProgress =
    duration > 0 && Number.isFinite(currentTime)
      ? Math.max(0, Math.min(0.9999, currentTime / duration))
      : 0;

  const sentencesByParagraph = new Map<number, ReadAlongSentence[]>();
  interface WeightedEntry {
    paragraphIndex: number;
    sentenceIndex: number;
    weight: number;
  }
  const timeline: WeightedEntry[] = [];

  if (startP === endP) {
    const paraText = displayedParagraphs[startP] || '';
    const sentences = splitParagraphIntoSentences(paraText);
    sentencesByParagraph.set(startP, sentences);

    let subStart = Math.max(
      0,
      Math.min(sentences.length - 1, activeSegment.startSentenceIndex ?? 0)
    );
    let subEnd = sentences.length - 1;

    // Match sub-chunk if a long paragraph was split across multiple segments
    const spokenTrim = activeSegment.spokenText.trim();
    if (spokenTrim.length > 0 && spokenTrim.length < paraText.length * 0.9) {
      const probe = spokenTrim.slice(0, Math.min(36, spokenTrim.length)).toLowerCase();
      const lowerPara = paraText.toLowerCase();
      const searchFrom = sentences[subStart]?.startChar ?? 0;
      const foundStart = lowerPara.indexOf(probe, searchFrom);
      const effectiveStart = foundStart >= 0 ? foundStart : lowerPara.indexOf(probe);
      if (effectiveStart >= 0) {
        const foundEnd = Math.min(paraText.length, effectiveStart + spokenTrim.length);
        const startIdx = sentences.findIndex((s) => s.endChar > effectiveStart);
        let endIdx = sentences.length - 1;
        for (let i = sentences.length - 1; i >= 0; i--) {
          if (sentences[i].startChar < foundEnd) {
            endIdx = i;
            break;
          }
        }
        if (startIdx >= 0 && endIdx >= startIdx) {
          subStart = startIdx;
          subEnd = endIdx;
        }
      }
    }

    for (let i = subStart; i <= subEnd; i++) {
      timeline.push({
        paragraphIndex: startP,
        sentenceIndex: i,
        weight: sentences[i].weight,
      });
    }
  } else {
    for (let pIdx = startP; pIdx <= endP; pIdx++) {
      const paraText = displayedParagraphs[pIdx] || '';
      const sentences = splitParagraphIntoSentences(paraText);
      sentencesByParagraph.set(pIdx, sentences);

      const firstSentIdx =
        pIdx === startP
          ? Math.max(0, Math.min(sentences.length - 1, activeSegment.startSentenceIndex ?? 0))
          : 0;

      for (let idx = firstSentIdx; idx < sentences.length; idx++) {
        const isLastInPara = idx === sentences.length - 1 && pIdx < endP;
        timeline.push({
          paragraphIndex: pIdx,
          sentenceIndex: idx,
          weight: sentences[idx].weight + (isLastInPara ? 9 : 0),
        });
      }
    }
  }

  if (timeline.length === 0) return null;

  const totalWeight = timeline.reduce((sum, entry) => sum + entry.weight, 0);
  const targetWeight = rawProgress * totalWeight;

  let cumulative = 0;
  let chosen = timeline[0];
  for (const entry of timeline) {
    cumulative += entry.weight;
    if (targetWeight < cumulative) {
      chosen = entry;
      break;
    }
    chosen = entry;
  }

  return {
    paragraphIndex: chosen.paragraphIndex,
    sentenceIndex: chosen.sentenceIndex,
    sentencesByParagraph,
  };
}
