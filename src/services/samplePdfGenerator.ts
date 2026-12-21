/**
 * Generates a real, spec-compliant 12-page multi-chapter PDF file in memory
 * so users can immediately test PDF parsing, chapter navigation, translation-before-narration,
 * page ranges, summaries, and continuous Gemini TTS without hunting for a PDF first.
 */

interface SamplePageDef {
  heading?: string;
  paragraphs: string[];
}

const SAMPLE_PAGES: SamplePageDef[] = [
  {
    heading: 'Chapter 1: The Architecture of Listening',
    paragraphs: [
      'For thousands of years before the printing press, literature lived in the human voice. Stories travelled across mountain passes and coastal towns not as ink pressed into cotton rag, but as cadence, breath, and shared silence around evening fires.',
      'When we listen to a book rather than scanning its lines with tired eyes, the rhythm of comprehension changes. Ideas unfold at the pace of conversation. A well-placed pause before an unexpected turn lets the mind picture a room, a horizon, or a subtle shift in a speaker’s resolve.',
      'Modern readers often carry dozens of long documents and books they deeply want to finish, yet find fewer quiet hours to sit at a desk. Returning written works to expressive spoken narration restores reading to morning walks, long drives, and unhurried evenings.',
    ],
  },
  {
    paragraphs: [
      'Yet listening places a special demand on technology. A mechanical voice that flattens every sentence to the same dull contour exhausts the ear within five minutes. True comprehension depends on prosody: the gentle rise of curiosity in a question, the measured weight of a turning point, and the soft landing at the end of a chapter.',
      'Researchers studying auditory memory have found that expressive pacing improves recall by nearly a third compared to monotone speech. Listeners remember not only the factual sequence of events, but also the emotional logic connecting one argument to the next.',
      'In this short volume, we explore how language, translation, memory, and acoustic craft work together when written knowledge becomes an intimate spoken companion.',
    ],
  },
  {
    paragraphs: [
      'Consider what happens when a listener interrupts a narration to ask a question. In traditional radio or recorded audio, curiosity must wait. By the time you finish a chapter and reach for a notebook, the precise thought that sparked your interest has often slipped away.',
      'Interactive reading bridges that gap. Pausing mid-page to clarify a difficult concept, translate a passage into your mother tongue, or review the previous ten pages transforms solitary listening into an active dialogue with the text.',
    ],
  },
  {
    heading: 'Chapter 2: Bridges Between Languages',
    paragraphs: [
      'Translation is never a mere exchange of dictionary equivalents. Every language carries its own geometry of thought, its own metaphors for time, kinship, and wonder. What sounds crisp and understated in English may call for warmer rhythmic phrasing when rendered into Hindi.',
      'When translating an entire chapter for spoken narration, completing the translation before speaking preserves continuity. Pronouns stay anchored, recurring motifs keep consistent Hindi terms, and paragraph boundaries remain aligned with the original page numbers.',
      'Imagine a reader studying history, philosophy, or medicine from an English textbook while commuting. Hearing ten pages translated first into fluent, natural Hindi lets complex reasoning feel immediately personal and effortless to absorb.',
    ],
  },
  {
    paragraphs: [
      'Good literary translation honours two loyalties at once: fidelity to the author’s meaning and hospitality to the listener’s ear. If a sentence becomes tangled or overly formal, the listener loses the thread even if every individual word is technically accurate.',
      'By preserving paragraph structure alongside exact page references, a bilingual reader can move freely between languages. You might listen to an analytical chapter in Hindi to grasp the intuition quickly, then switch back to English to hear the author’s original phrasing verbatim.',
      'This seamless switching turns language from a barrier into a lens, revealing fresh layers of nuance in the very same paragraph.',
    ],
  },
  {
    paragraphs: [
      'Throughout history, great centres of learning—from Nalanda and Baghdad to Florence—flourished precisely because scholars translated works across tongues and discussed them aloud. Knowledge multiplied whenever texts crossed borders and entered living speech.',
      'Today, personal translation paired with natural voice synthesis brings that centuries-old scholarly tradition into a single pocket-sized studio.',
    ],
  },
  {
    heading: 'Chapter 3: The Craft of Deep Focus',
    paragraphs: [
      'Sustained attention has become one of the rarest resources of modern life. Notifications fracture the afternoon into sixty-second splinters, making a three-hundred-page book feel impossibly distant.',
      'Continuous audio narration creates a sheltered corridor of time. Once the mind settles into the narrator’s cadence for ten or fifteen minutes, background chatter recedes and deeper associative thinking awakens.',
      'Many thinkers report that their clearest insights arrive while walking and listening. Movement occupies the restless edge of the nervous system, freeing the imagination to connect ideas across chapters.',
    ],
  },
  {
    paragraphs: [
      'To protect that flow, an audiobook player must stay almost invisible. Audible gaps between paragraphs, lost bookmarks, or jarring resets break the spell immediately. Smooth lookahead buffering prepares upcoming sentences quietly in the background so one thought glides naturally into the next.',
      'Equally important is trust in the bookmark. Knowing that you can close your phone mid-sentence, return three days later, and resume from the exact paragraph where you paused removes the friction of restarting a long book.',
    ],
  },
  {
    paragraphs: [
      'Short periodic summaries also strengthen long-term retention. Asking for a two-minute recap of the previous pages before beginning a new listening session refreshes names, arguments, and context without forcing you to rewind twenty minutes of audio.',
      'In this way, careful engineering serves a quiet human purpose: helping you finish the books that genuinely matter to you.',
    ],
  },
  {
    heading: 'Chapter 4: Voices of Tomorrow',
    paragraphs: [
      'Looking ahead, the boundary between a static document and a living tutor is rapidly dissolving. A technical manual, a biography, or a classic novel no longer sits silent inside a folder waiting for spare desk time.',
      'Instead, every PDF in a personal library can become an attentive companion: ready to read ten pages straight without interruption, pause immediately at the sound of your voice, explain a dense paragraph in everyday Hindi, and then pick up the narrative right where it left off.',
      'Yet the most meaningful measure of any reading tool remains simple: does it invite you to think more deeply, feel more vividly, and carry enduring ideas into your daily life?',
    ],
  },
  {
    paragraphs: [
      'When technology respects the quiet dignity of reading—staying uncluttered, responsive, and faithful to the author’s words—it disappears into the joy of discovery.',
      'As you experiment with voice commands, page ranges, summaries, and Hindi narration in this sample book, notice how effortlessly you can steer the session in plain language.',
    ],
  },
  {
    paragraphs: [
      'Try asking: "Translate pages 4 to 6 into Hindi first, then read them aloud", or "Summarise the previous 5 pages in Hindi", or "Explain this paragraph in simple language."',
      'Whenever you are ready, open any of your own PDF books from your device to begin building your personal spoken library.',
    ],
  },
];

function escapePdfText(str: string): string {
  return str
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2014/g, '--')
    .replace(/\u2013/g, '-')
    .replace(/[^\x20-\x7E]/g, ' ');
}

function wrapLines(text: string, maxChars: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if ((current + ' ' + word).trim().length > maxChars) {
      if (current) lines.push(current);
      current = word;
    } else {
      current = current ? `${current} ${word}` : word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

export function createSampleBookPdfFile(): File {
  const objects: string[] = [];
  const addObj = (body: string) => {
    objects.push(body);
    return objects.length;
  };

  // Object 1: Catalog (placeholder, updated below)
  addObj('');
  // Object 2: Pages (placeholder, updated below)
  addObj('');
  // Object 3: Font Helvetica
  const fontRegularId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  // Object 4: Font Helvetica-Bold
  const fontBoldId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');

  const pageIds: number[] = [];

  SAMPLE_PAGES.forEach((pageDef, idx) => {
    const ops: string[] = [];
    let y = 735;

    // Cover header on page 1
    if (idx === 0) {
      ops.push('BT');
      ops.push(`/F2 22 Tf`);
      ops.push(`60 ${y} Td`);
      ops.push(`(${escapePdfText('The Living Voice of Books')}) Tj`);
      ops.push('ET');
      y -= 24;
      ops.push('BT');
      ops.push(`/F1 11 Tf`);
      ops.push(`60 ${y} Td`);
      ops.push(`(${escapePdfText('A Sample Audiobook Reader Edition by Kahaanibaaz Press')}) Tj`);
      ops.push('ET');
      y -= 42;
    }

    if (pageDef.heading) {
      ops.push('BT');
      ops.push(`/F2 15 Tf`);
      ops.push(`60 ${y} Td`);
      ops.push(`(${escapePdfText(pageDef.heading)}) Tj`);
      ops.push('ET');
      y -= 32;
    }

    for (const para of pageDef.paragraphs) {
      const lines = wrapLines(para, 76);
      for (const line of lines) {
        ops.push('BT');
        ops.push(`/F1 11.5 Tf`);
        ops.push(`60 ${y} Td`);
        ops.push(`(${escapePdfText(line)}) Tj`);
        ops.push('ET');
        y -= 17;
      }
      y -= 16; // clear paragraph spacing for pdf.js paragraph grouping
    }

    // Footer page number
    ops.push('BT');
    ops.push(`/F1 9 Tf`);
    ops.push(`290 42 Td`);
    ops.push(`(${idx + 1}) Tj`);
    ops.push('ET');

    const stream = ops.join('\n');
    const contentId = addObj(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    const pageId = addObj(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontRegularId} 0 R /F2 ${fontBoldId} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    pageIds.push(pageId);
  });

  // Info dict
  const infoId = addObj(
    `<< /Title (${escapePdfText('The Living Voice of Books')}) /Author (${escapePdfText('Kahaanibaaz Editorial')}) >>`
  );

  // Fill Catalog & Pages
  objects[0] = `<< /Type /Catalog /Pages 2 0 R >>`;
  objects[1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  // Assemble PDF binary with accurate xref offsets
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }

  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;

  const bytes = new TextEncoder().encode(pdf);
  return new File([bytes], 'The_Living_Voice_of_Books.pdf', { type: 'application/pdf' });
}
