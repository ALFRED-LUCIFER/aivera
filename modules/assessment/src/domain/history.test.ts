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
      { kind: 'assessed', at: day(10), actorId: null, from: null, to: 55, cause: null },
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
      { kind: 'assessed', at: day(10), actorId: null, from: null, to: 55, cause: null },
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
});
