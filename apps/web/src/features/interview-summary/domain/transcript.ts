import type { TranscriptLine } from '@credalent/interviews';
import { z } from 'zod';

// A transcript file's timed lines, read in the browser (AIV-P2-099). Pure. Speaker labels stay here: the interviewer
// picks the candidate's, and only roles leave the browser.

/** One timed line of the file, with the speaker label it gives, or null with none. */
export type Cue = { speaker: string | null; startMs: number; endMs: number; text: string };

/** `hh:mm:ss.mmm`, `mm:ss.mmm`, `h:mm:ss` or `m:ss` as milliseconds; NaN when it is not a time. */
export function toMs(time: string): number {
  const match = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/.exec(time.trim());
  if (!match) return Number.NaN;
  const [, h = '0', m = '0', s = '0', ms = '0'] = match;
  return ((Number(h) * 60 + Number(m)) * 60 + Number(s)) * 1000 + Number(ms.padEnd(3, '0'));
}

const unescape = (text: string) =>
  text
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .trim();

/**
 * A WebVTT file's cues with their times and speakers: a voice tag (`<v Speaker 2>`, Teams and Meet) or a leading
 * "Name: " (Zoom). Header, NOTE, STYLE and REGION blocks are dropped.
 */
export function vttToCues(vtt: string): Cue[] {
  return vtt
    .replace(/^﻿/, '')
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .flatMap((block): Cue[] => {
      const lines = block.split('\n').filter((line) => line.trim() !== '');
      const timing = lines.findIndex((line) => line.includes('-->'));
      if (timing === -1) return [];
      const [start = '', end = ''] = (lines[timing] ?? '').split('-->').map((t) => t.trim().split(/\s/)[0] ?? '');
      const [startMs, endMs] = [toMs(start), toMs(end)];
      const raw = lines.slice(timing + 1).join(' ');
      if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs) return [];
      const voice = /<v(?:\.[^\s>]*)?\s+([^>]*)>/.exec(raw)?.[1]?.trim();
      let text = unescape(raw);
      let speaker = voice || null;
      if (!speaker) {
        const named = /^([^:]{1,40}):\s+(.+)$/.exec(text);
        if (named?.[1] && named[2]) [speaker, text] = [named[1].trim(), named[2]];
      }
      return text ? [{ speaker, startMs, endMs, text }] : [];
    });
}

/**
 * A Teams `.docx` transcript export's paragraphs as cues: "Speaker  0:01:05" opens a turn and the paragraphs after it
 * are its words; each turn ends where the next starts. Paragraphs before the first turn (title, date) are dropped.
 */
export function docxParagraphsToCues(paragraphs: readonly string[]): Cue[] {
  const turns: Cue[] = [];
  for (const paragraph of paragraphs) {
    const head = /^(.+?)\s+((?:\d{1,2}:)?\d{1,2}:\d{2})$/.exec(paragraph.trim());
    if (head?.[1] && head[2]) {
      const startMs = toMs(head[2]);
      turns.push({ speaker: head[1].trim(), startMs, endMs: startMs, text: '' });
    } else if (turns.length && paragraph.trim()) {
      const turn = turns[turns.length - 1];
      if (turn) turn.text = turn.text ? `${turn.text} ${paragraph.trim()}` : paragraph.trim();
    }
  }
  return turns
    .map((turn, i) => ({ ...turn, endMs: Math.max(turn.startMs, turns[i + 1]?.startMs ?? turn.startMs) }))
    .filter((turn) => turn.text);
}

/** The text of each `<w:p>` paragraph of a `word/document.xml`. */
export const documentXmlParagraphs = (xml: string): string[] =>
  [...xml.matchAll(/<w:p[\s>][\s\S]*?<\/w:p>/g)].map((p) =>
    unescape([...p[0].matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>/g)].map((t) => t[1] ?? ' ').join('')),
  );

/** The file's speaker labels, in order of first appearance. */
export const speakersOf = (cues: readonly Cue[]) => [
  ...new Set(cues.flatMap((cue) => (cue.speaker ? [cue.speaker] : []))),
];

/**
 * The lines to store: the chosen label's lines are the candidate's, every other label's the interviewer's, and a line
 * with no speaker is unclear. No label leaves the browser.
 */
export const toTranscriptLines = (cues: readonly Cue[], candidate: string): TranscriptLine[] =>
  cues.map(({ speaker, startMs, endMs, text }) => ({
    role: speaker === null ? 'unclear' : speaker === candidate ? 'candidate' : 'interviewer',
    startMs,
    endMs,
    text,
  }));

/** The cues as the "Speaker: words" text the summary box takes (AIV-P2-097). */
export const cuesToText = (cues: readonly Cue[]) =>
  cues.map((cue) => (cue.speaker ? `${cue.speaker}: ${cue.text}` : cue.text)).join('\n');

// What the browser sends, checked again in the interviews module (AGENTS.md 3.7); here only kept from being unbounded.
export const keepInput = z.strictObject({ interviewId: z.uuid(), lines: z.array(z.unknown()).max(2000) });
