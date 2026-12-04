import { describe, expect, it } from 'vitest';
import { scoreHistory, type ScoreEntry } from './history.ts';

const day = (d: number) => new Date(`2026-11-${String(d).padStart(2, '0')}T09:00:00Z`);
const assessed = (d: number, resultId: string, to: number, before?: { resultId: string; backedScore: number }) =>
  ({
    occurredAt: day(d),
    actorId: null,
    note: 'Assessed from the evidence against the approved rubric version.',
    before: before ?? null,
    after: { resultId, backedScore: to },
  }) satisfies ScoreEntry;
const rating = (competencyId: string, from: string, to: string, note: string, after = 'r2'): ScoreEntry => ({
  occurredAt: day(14),
  actorId: 'u-lina',
  note,
  before: { resultId: 'r1', competencyId, strength: from, backedScore: 55 },
  after: { resultId: after, competencyId, strength: to, backedScore: 67, rating: 'clearly_shown', interviewId: 'i-1' },
});

const withCause = (cause: string): ScoreEntry => ({
  ...assessed(16, 'r3', 61, { resultId: 'r1', backedScore: 55 }),
  after: { resultId: 'r3', backedScore: 61, cause, causeId: 'm-1' },
});
const causeOf = (cause: string) => scoreHistory(new Set(['r3']), [withCause(cause)])[0];

describe('scoreHistory', () => {
  it('a candidate assessed once has only "Evidence assessed" with the first backed score', () => {
    expect(scoreHistory(new Set(['r1']), [assessed(10, 'r1', 55)])).toEqual([
      { kind: 'assessed', at: day(10), actorId: null, from: null, to: 55, cause: null, count: 1 },
    ]);
  });

  it('one interview apply is one step, newest first, with each rating and its note', () => {
    const steps = scoreHistory(new Set(['r1', 'r2']), [
      assessed(10, 'r1', 55),
      rating('c-llm', 'supporting', 'medium', 'Walked through the refusal path.'),
      rating('c-cost', 'medium', 'medium', 'Could not produce figures.'),
    ]);
    expect(steps).toEqual([
      {
        kind: 'interview',
        at: day(14),
        actorId: 'u-lina',
        interviewId: 'i-1',
        from: 55,
        to: 67,
        changes: [
          { competencyId: 'c-llm', from: 'supporting', to: 'medium', note: 'Walked through the refusal path.' },
          { competencyId: 'c-cost', from: 'medium', to: 'medium', note: 'Could not produce figures.' },
        ],
      },
      { kind: 'assessed', at: day(10), actorId: null, from: null, to: 55, cause: null, count: 1 },
    ]);
  });

  it("leaves out another job's entries about the same person", () => {
    // SAFETY: mutation check: dropped the `resultIds.has` filter -> this test failed (another job's step listed).
    expect(
      scoreHistory(new Set(['r1']), [
        assessed(10, 'r1', 55),
        assessed(11, 'other-job', 40),
        rating('c', 'claim', 'medium', 'n', 'x'),
      ]),
    ).toHaveLength(1);
  });

  it('names the cause the worker audited, and none for an entry from before causes were recorded (AIV-P1-172)', () => {
    expect(causeOf('evidence')).toMatchObject({ kind: 'assessed', cause: 'evidence' });
    expect(causeOf('rubric')).toMatchObject({ cause: 'rubric' });
    expect(causeOf('contradiction')).toMatchObject({ cause: 'contradiction' });
    expect(causeOf('anything else')).toMatchObject({ cause: null });
  });

  it('a later assessment states the score before and after', () => {
    expect(
      scoreHistory(new Set(['r1', 'r3']), [
        assessed(10, 'r1', 55),
        assessed(16, 'r3', 61, { resultId: 'r1', backedScore: 55 }),
      ])[0],
    ).toMatchObject({ kind: 'assessed', from: 55, to: 61 });
  });

  describe('re-assessments that changed nothing a person sees (AIV-P1-221)', () => {
    // Sara Al Qahtani's summaries as `summarise()` writes them: first 63 up to 83, then new citations at the same levels.
    const summary = { rubricVersionId: 'v1', backedScore: 63, upperBound: 83, meetsNeed: 3, confidence: 'medium' };
    const levels = { 'proven:c-llm': 4, 'proven:c-eval': 3 };
    const first: ScoreEntry = {
      occurredAt: day(1),
      actorId: null,
      note: null,
      before: null,
      after: { resultId: 'r0', ...summary, ...levels, cause: 'evidence', causeId: 'm-0' },
    };
    const again = (n: number, change: Record<string, string | number> = {}, cause = 'evidence'): ScoreEntry => ({
      occurredAt: day(n + 1),
      actorId: null,
      note: null,
      before: { resultId: `r${n - 1}`, ...summary, ...levels },
      after: { resultId: `r${n}`, ...summary, ...levels, ...change, cause, causeId: `m-${n}` },
    });
    const ids = new Set(Array.from({ length: 20 }, (_, i) => `r${i}`).concat('r2i'));
    const lines = (entries: ScoreEntry[]) =>
      scoreHistory(ids, entries).map((s) =>
        s.kind === 'assessed' ? `${s.cause}:${s.from}>${s.to}x${s.count}` : 'interview',
      );

    it('Scenario: Repeated unchanged re-assessments collapse into one line, the newest, after the first', () => {
      const steps = scoreHistory(ids, [first, ...[1, 2, 3, 4, 5, 6].map((n) => again(n))]);
      expect(steps).toEqual([
        { kind: 'assessed', at: day(7), actorId: null, from: 63, to: 63, cause: 'evidence', count: 6 },
        { kind: 'assessed', at: day(1), actorId: null, from: null, to: 63, cause: 'evidence', count: 1 },
      ]);
    });

    // SAFETY: mutation check: compared only backedScore instead of the full summary -> this test failed (collapsed x2).
    it('Scenario: A change in the "up to" or a level is never collapsed', () => {
      expect(lines([first, again(1), again(2, { upperBound: 80 })])).toEqual([
        'evidence:63>63x1',
        'evidence:63>63x1',
        'evidence:null>63x1',
      ]);
      expect(lines([first, again(1), again(2, { 'proven:c-eval': 2 })])).toHaveLength(3);
    });

    it('Scenario: An interview step splits a run', () => {
      const interview: ScoreEntry = {
        occurredAt: day(4),
        actorId: 'u-ayesha',
        note: 'Walked through the eval set.',
        before: { resultId: 'r2', competencyId: 'c-eval', strength: 'medium', backedScore: 63 },
        after: { resultId: 'r2i', competencyId: 'c-eval', strength: 'medium', backedScore: 63, interviewId: 'i-1' },
      };
      expect(lines([first, again(1), again(2), interview, again(3), again(4)])).toEqual([
        'evidence:63>63x2',
        'interview',
        'evidence:63>63x2',
        'evidence:null>63x1',
      ]);
    });

    it.each(['contradiction', 'rubric'])('Scenario Outline: causes "evidence" and "%s" are not merged', (other) => {
      expect(lines([first, again(1), again(2, {}, other)])).toEqual([
        `${other}:63>63x1`,
        'evidence:63>63x1',
        'evidence:null>63x1',
      ]);
    });

    it("a member's own unchanged re-assessment does not fold into the worker's", () => {
      expect(lines([first, again(1), { ...again(2), actorId: 'u-ayesha' }])).toHaveLength(3);
    });
  });
});
