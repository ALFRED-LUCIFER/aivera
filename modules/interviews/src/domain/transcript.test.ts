import { describe, expect, it } from 'vitest';
import {
  keptLines,
  purgeAfter,
  renderTranscript,
  transcriptionWindow,
  transcriptLinesSchema,
  transcriptVerdict,
} from './transcript.ts';

// Feature: Keep an interview transcript by speaker, in region, for a limited time (AIV-P2-099). Synthetic cast only.

const at = (hhmm: string) => new Date(`2026-12-02T${hhmm}:00.000Z`);
const START = at('14:02');

describe('transcriptionWindow', () => {
  // SAFETY: mutation check: treated a missing answer as agreed -> 'no answer counts as no' failed
  it('no answer counts as no', () => {
    expect(transcriptionWindow([], START)).toEqual({ agreed: false });
  });

  it('"No, notes only" before the call keeps nothing', () => {
    expect(transcriptionWindow([{ transcription: false, answeredAt: at('09:00') }], START)).toEqual({ agreed: false });
  });

  it('the answer in force at the start decides, not a later yes', () => {
    const answers = [
      { transcription: false, answeredAt: at('09:00') },
      { transcription: true, answeredAt: at('14:10') },
    ];
    expect(transcriptionWindow(answers, START)).toEqual({ agreed: false });
  });

  it('"Stop transcription" at 14:20 in a call that started at 14:02 cuts at 18 minutes', () => {
    const answers = [
      { transcription: true, answeredAt: at('09:00') },
      { transcription: false, answeredAt: at('14:20') },
      { transcription: true, answeredAt: at('14:30') },
    ];
    expect(transcriptionWindow(answers, START)).toEqual({ agreed: true, cutOffMs: 18 * 60_000 });
  });

  it('an unscheduled interview takes the newest answer and cuts nothing', () => {
    const answers = [
      { transcription: false, answeredAt: at('09:00') },
      { transcription: true, answeredAt: at('10:00') },
    ];
    expect(transcriptionWindow(answers, null)).toEqual({ agreed: true, cutOffMs: null });
  });
});

describe('keptLines', () => {
  const lines = [{ endMs: 17 * 60_000 }, { endMs: 18 * 60_000 }, { endMs: 19 * 60_000 }];
  it('keeps only the lines that end before the cut-off', () => {
    expect(keptLines(lines, 18 * 60_000)).toEqual([{ endMs: 17 * 60_000 }]);
  });
  it('keeps every line with no cut-off', () => {
    expect(keptLines(lines, null)).toHaveLength(3);
  });
});

describe('purgeAfter', () => {
  it('is 30 days after storing', () => {
    expect(purgeAfter(at('14:02')).toISOString()).toBe('2027-01-01T14:02:00.000Z');
  });
});

describe('transcriptLinesSchema', () => {
  const line = { role: 'candidate', startMs: 0, endMs: 1000, text: 'I built the set.' };
  it('takes roles and times, never a speaker name', () => {
    expect(transcriptLinesSchema.safeParse([line]).success).toBe(true);
    expect(transcriptLinesSchema.safeParse([{ ...line, speaker: 'Speaker 2' }]).success).toBe(false);
  });
  it('refuses an empty transcript, one over 60,000 characters, and a line that ends before it starts', () => {
    expect(transcriptLinesSchema.safeParse([]).error?.issues[0]?.message).toBe('transcript_empty');
    const long = Array.from({ length: 16 }, () => ({ ...line, text: 'a'.repeat(4000) }));
    expect(transcriptLinesSchema.safeParse(long).error?.issues[0]?.message).toBe('transcript_too_long');
    expect(transcriptLinesSchema.safeParse([{ ...line, endMs: -1 }]).success).toBe(false);
    expect(transcriptLinesSchema.safeParse([{ ...line, startMs: 2000 }]).success).toBe(false);
  });
});

// AIV-P2-101 part B: what a stored transcript's finding may fill.
describe('renderTranscript and transcriptVerdict', () => {
  const lines = [
    { role: 'interviewer', startMs: 0, endMs: 2000, text: 'Tell me about the evaluation work.' },
    { role: 'candidate', startMs: 3000, endMs: 4000, text: 'Two reviewers.' },
    { role: 'unclear', startMs: 5000, endMs: 9000, text: 'we used retreat evil to the eval set uh' },
    { role: 'interviewer', startMs: 3_725_000, endMs: 3_726_000, text: 'Noted: the set had 200 questions.' },
  ] as const;
  const { text, words } = renderTranscript([...lines]);
  const spanOf = (quote: string) => ({ quote, start: text.indexOf(quote), end: text.indexOf(quote) + quote.length });

  it('numbers each line with its time and role, past the hour too', () => {
    expect(text.split('\n')).toEqual([
      'L1 [00:00] [PERSON]: Tell me about the evaluation work.',
      'L2 [00:03] [CANDIDATE]: Two reviewers.',
      'L3 [00:05] [UNCLEAR]: we used retreat evil to the eval set uh',
      'L4 [1:02:05] [PERSON]: Noted: the set had 200 questions.',
    ]);
  });

  it("an interviewer's note counts, with its time; a short reply to no question and an unattributed line are unclear", () => {
    expect(transcriptVerdict([...lines], words, spanOf('the set had 200 questions'))).toEqual({
      verdict: 'kept',
      atMs: 3_725_000,
    });
    expect(transcriptVerdict([...lines], words, spanOf('Two reviewers.'))).toEqual({ verdict: 'unclear' });
    expect(transcriptVerdict([...lines], words, spanOf('retreat evil to the eval set'))).toEqual({
      verdict: 'unclear',
    });
    expect(transcriptVerdict([...lines], words, spanOf('[CANDIDATE]: Two'))).toEqual({ verdict: 'dropped' });
  });
});
