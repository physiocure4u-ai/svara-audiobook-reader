import type { NarrationSegment } from '../types/audiobook';

export interface ReadAlongPhrase {
  text: string;
  startChar: number;
  endChar: number;
  weight: number;
}

const MAX_PHRASE_CHARS = 96;
const MIN_SPLIT_CHARS = 38;

/**
 * Computes approximate spoken duration weight for a phrase,
 * accounting for natural narrator pauses at sentence & clause punctuation.
 */
function computePhraseWeight(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 1;
  const coreChars = trimmed.replace(/\s+/g, '').length;
  let pauseBonus = 0;
  if (/[.!?।]["”’')]*$/.test(trimmed)) {
    pauseBonus = 7;
  } else if (/[,;:—–-]["”’')]*$/.test(trimmed)) {
    pauseBonus = 3;
  }
  return Math.max(8, coreChars + pauseBonus);
}

/**
 * Splits a single long sentence (> MAX_PHRASE_CHARS) into natural half-sentence / clause phrases
 * so the moving underline tracks roughly 1–2 readable lines at a time.
 */
function splitLongSentenceIntoPhrases(sentence: string, baseOffset: number): ReadAlongPhrase[] {
  if (sentence.length <= MAX_PHRASE_CHARS) {
    return [
      {
        text: sentence,
        startChar: baseOffset,
        endChar: baseOffset + sentence.length,
        weight: computePhraseWeight(sentence),
      },
    ];
  }

  // First try natural clause boundaries (commas, semicolons, colons, em/en dashes)
  const clauseRegex = /[^,;:\u2014\u2013]+[,;:\u2014\u2013]*\s*/g;
  const rawClauses: { text: string; offset: number }[] = [];
  let match: RegExpExecArray | null;
  while ((match = clauseRegex.exec(sentence)) !== null) {
    if (match[0].length > 0) {
      rawClauses.push({ text: match[0], offset: baseOffset + match.index });
    }
  }

  // Merge tiny clauses with neighbors so we don't flicker on 2-word fragments
  const mergedClauses: { text: string; offset: number }[] = [];
  for (const clause of rawClauses) {
    const prev = mergedClauses[mergedClauses.length - 1];
    if (
      prev &&
      (prev.text.trim().length < MIN_SPLIT_CHARS ||
        prev.text.length + clause.text.length <= MAX_PHRASE_CHARS)
    ) {
      prev.text += clause.text;
    } else {
      mergedClauses.push({ ...clause });
    }
  }

  // If a remaining clause is still long (no punctuation), split cleanly near word boundaries
  const result: ReadAlongPhrase[] = [];
  for (const clause of mergedClauses) {
    if (clause.text.length <= MAX_PHRASE_CHARS) {
      result.push({
        text: clause.text,
        startChar: clause.offset,
        endChar: clause.offset + clause.text.length,
        weight: computePhraseWeight(clause.text),
      });
      continue;
    }

    // Divide evenly into ~75-char balanced halves/thirds at word spaces
    const partCount = Math.ceil(clause.text.length / 78);
    const targetLen = Math.ceil(clause.text.length / partCount);
    let cursor = 0;

    while (cursor < clause.text.length) {
      const remaining = clause.text.length - cursor;
      if (remaining <= MAX_PHRASE_CHARS) {
        const piece = clause.text.slice(cursor);
        result.push({
          text: piece,
          startChar: clause.offset + cursor,
          endChar: clause.offset + clause.text.length,
          weight: computePhraseWeight(piece),
        });
        break;
      }

      // Find nearest space to targetLen (between 55% and 115% of targetLen)
      const ideal = cursor + targetLen;
      const minCut = cursor + Math.floor(targetLen * 0.55);
      const maxCut = Math.min(clause.text.length - 1, cursor + Math.ceil(targetLen * 1.15));

      let splitAt = -1;
      let bestDist = Infinity;
      for (let i = minCut; i <= maxCut; i++) {
        if (clause.text[i] === ' ') {
          const dist = Math.abs(i - ideal);
          if (dist < bestDist) {
            bestDist = dist;
            splitAt = i + 1;
          }
        }
      }
      if (splitAt <= cursor) {
        // Fallback: next space or hard cap
        const nextSpace = clause.text.indexOf(' ', cursor + MIN_SPLIT_CHARS);
        splitAt = nextSpace > cursor ? nextSpace + 1 : Math.min(clause.text.length, cursor + MAX_PHRASE_CHARS);
      }

      const piece = clause.text.slice(cursor, splitAt);
      result.push({
        text: piece,
        startChar: clause.offset + cursor,
        endChar: clause.offset + splitAt,
        weight: computePhraseWeight(piece),
      });
      cursor = splitAt;
    }
  }

  return result;
}

/**
 * Splits a paragraph into contiguous, lossless read-along phrases (sentences or half-sentences)
 * whose concatenated `.text` reproduces the exact original paragraph string.
 */
export function splitParagraphIntoReadAlongPhrases(paragraph: string): ReadAlongPhrase[] {
  if (!paragraph) return [];

  // Match English & Hindi (Devanagari purna viram '।') sentences while keeping trailing spaces intact
  const sentenceRegex = /[^.!?।]+(?:[.!?।]+["”’')]*\s*|$)/g;
  const phrases: ReadAlongPhrase[] = [];
  let match: RegExpExecArray | null;

  while ((match = sentenceRegex.exec(paragraph)) !== null) {
    const raw = match[0];
    if (!raw) continue;
    const subPhrases = splitLongSentenceIntoPhrases(raw, match.index);
    phrases.push(...subPhrases);
  }

  if (phrases.length === 0) {
    return [
      {
        text: paragraph,
        startChar: 0,
        endChar: paragraph.length,
        weight: computePhraseWeight(paragraph),
      },
    ];
  }

  return phrases;
}

export interface ActiveReadAlongLocation {
  paragraphIndex: number;
  phraseIndex: number;
  phrasesByParagraph: Map<number, ReadAlongPhrase[]>;
}

/**
 * Resolves which exact paragraph & sentence/half-sentence phrase on the current page
 * is being spoken right now based on playback progress (currentTime / duration).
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

  const startP = Math.max(0, Math.min(displayedParagraphs.length - 1, activeSegment.paragraphIndex));
  const endP = Math.max(
    startP,
    Math.min(displayedParagraphs.length - 1, activeSegment.endParagraphIndex ?? startP)
  );

  if (displayedParagraphs.length === 0) return null;

  const rawProgress =
    duration > 0 && Number.isFinite(currentTime)
      ? Math.max(0, Math.min(0.9999, currentTime / duration))
      : 0;

  const phrasesByParagraph = new Map<number, ReadAlongPhrase[]>();
  interface WeightedEntry {
    paragraphIndex: number;
    phraseIndex: number;
    weight: number;
  }
  const timeline: WeightedEntry[] = [];

  if (startP === endP) {
    const paraText = displayedParagraphs[startP] || '';
    const phrases = splitParagraphIntoReadAlongPhrases(paraText);
    phrasesByParagraph.set(startP, phrases);

    // Handle long paragraphs that were split into multiple narration segments:
    // find the exact phrase range belonging to `activeSegment.spokenText` if it's a sub-chunk.
    let subStartPhrase = 0;
    let subEndPhrase = phrases.length - 1;

    const spokenTrim = activeSegment.spokenText.trim();
    if (spokenTrim.length > 0 && spokenTrim.length < paraText.length * 0.88) {
      const probe = spokenTrim.slice(0, Math.min(36, spokenTrim.length)).toLowerCase();
      const lowerPara = paraText.toLowerCase();
      const foundStart = lowerPara.indexOf(probe);
      if (foundStart >= 0) {
        const foundEnd = Math.min(paraText.length, foundStart + spokenTrim.length);
        const startIdx = phrases.findIndex((ph) => ph.endChar > foundStart);
        let endIdx = phrases.length - 1;
        for (let i = phrases.length - 1; i >= 0; i--) {
          if (phrases[i].startChar < foundEnd) {
            endIdx = i;
            break;
          }
        }
        if (startIdx >= 0 && endIdx >= startIdx) {
          subStartPhrase = startIdx;
          subEndPhrase = endIdx;
        }
      }
    }

    for (let i = subStartPhrase; i <= subEndPhrase; i++) {
      timeline.push({
        paragraphIndex: startP,
        phraseIndex: i,
        weight: phrases[i].weight,
      });
    }
  } else {
    // Segment spans multiple paragraphs on this page — build one continuous weighted timeline
    for (let pIdx = startP; pIdx <= endP; pIdx++) {
      const paraText = displayedParagraphs[pIdx] || '';
      const phrases = splitParagraphIntoReadAlongPhrases(paraText);
      phrasesByParagraph.set(pIdx, phrases);
      phrases.forEach((ph, idx) => {
        const isLastInPara = idx === phrases.length - 1 && pIdx < endP;
        timeline.push({
          paragraphIndex: pIdx,
          phraseIndex: idx,
          weight: ph.weight + (isLastInPara ? 9 : 0), // paragraph break breath pause
        });
      });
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
    phraseIndex: chosen.phraseIndex,
    phrasesByParagraph,
  };
}
