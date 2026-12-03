import { describe, expect, it } from 'vitest';
import { keptLines, purgeAfter, transcriptionWindow, transcriptLinesSchema } from './transcript.ts';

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
