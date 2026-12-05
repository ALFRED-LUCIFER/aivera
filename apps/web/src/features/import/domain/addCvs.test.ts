import { describe, expect, it } from 'vitest';
import type { CandidateRow } from '@/features/ranking/domain/ranking.ts';
import { addCvsView, batchSummary, took, withoutCv } from './addCvs.ts';

// AIV-P1-267: the figures of board S.2 from the job progress counts and the ranking's rows. Synthetic cast only
// (docs/00-product/personas.md); the names are the board's, mapped to the cast where the epic says so.

const at = (minute: number) => new Date(Date.UTC(2026, 11, 5, 8, minute));

const row = (
  name: string,
  backedScore: number,
  verifiedScore: number | null,
  assessedMinute: number,
): CandidateRow => ({
  id: `a-${name}`,
  personId: `p-${name}`,
  name,
  stage: 'new',
  score: {
    rank: 0,
    backedScore,
    upperBound: 95,
    verifiedScore,
    meetsNeed: 0,
    competencyCount: 11,
    confidence: 'Medium',
    missing: [],
    investigate: [],
    skills: [],
    band: null,
    assessedAt: at(assessedMinute),
  },
});

// The board's 21: Interview 3, Verify first 2, Maybe 6, Needs more evidence 10, in rank order.
const BOARD: CandidateRow[] = [
  row('Priya Nair', 82, 60, 1),
  row('Sara Al Qahtani', 76, 50, 1),
  row('Arjun Menon', 72, 40, 1),
  row('Huda Al Mansoori', 66, 30, 1),
  row('Daniel Novak', 61, 20, 1),
  row('Tarek Mansour', 57, 20, 3),
  row('Sneha Kulkarni', 56, 20, 3),
  row('Hala Saleh', 55, 20, 3),
  row('Omar Al Suwaidi', 50, 20, 2),
  row('Kristine Dela Cruz', 50, 20, 2),
  row('Maria Santos', 51, 20, 1),
  ...Array.from({ length: 10 }, (_, i) => row(`Applicant ${i + 1}`, 40 - i, 10, 1)),
].map((r, i) => ({ ...r, score: r.score && { ...r.score, rank: i + 1 } }));

const received = BOARD.map(() => at(0));
const OPEN = { awaitingRubric: false, skills: 11 };
const WAITING = { awaitingRubric: true, skills: null };

describe('addCvsView', () => {
  it('reading: 13 of 21 assessed is "62% done", the latest five first, by their match', () => {
    const reading = BOARD.slice(0, 13);
    const view = addCvsView(
      reading,
      received,
      { received: 21, assessed: 13, unreadable: 0, failed: 0, stillAssessing: 8, withoutCv: 0 },
      OPEN,
    );
    expect(view.stage).toBe('reading');
    expect(view.percentDone).toBe(62);
    expect(view.done).toBeNull();
    expect(view.justScored.map((s) => `${s.name} ${s.match}%`)).toEqual([
      'Tarek Mansour 57%',
      'Sneha Kulkarni 56%',
      'Hala Saleh 55%',
      'Omar Al Suwaidi 50%',
      'Kristine Dela Cruz 50%',
    ]);
  });

  it('done: the buckets from the suggestion rule, the best match, and the observed time', () => {
    const view = addCvsView(
      BOARD,
      received,
      { received: 21, assessed: 21, unreadable: 0, failed: 0, stillAssessing: 0, withoutCv: 0 },
      OPEN,
    );
    expect(view.stage).toBe('done');
    expect(view.percentDone).toBe(100);
    expect(view.done).toEqual({
      took: { unit: 'minute', value: 3 },
      buckets: { interview: 3, verifyFirst: 2, maybe: 6, moreEvidence: 10 },
      best: { name: 'Priya Nair', match: 82 },
    });
  });

  it('CVs that need a person are counted apart and are in no bucket', () => {
    const view = addCvsView(
      BOARD.slice(0, 19),
      received,
      { received: 21, assessed: 19, unreadable: 1, failed: 1, stillAssessing: 0, withoutCv: 0 },
      OPEN,
    );
    expect(view.needLook).toBe(2);
    // The 19 assessed only: the two that need a person count in none.
    expect(view.done?.buckets).toEqual({ interview: 3, verifyFirst: 2, maybe: 6, moreEvidence: 8 });
  });

  it('never reads 100% while a CV is still being assessed', () => {
    const view = addCvsView(
      BOARD,
      received,
      { received: 201, assessed: 200, unreadable: 0, failed: 0, stillAssessing: 1, withoutCv: 0 },
      OPEN,
    );
    expect(view.percentDone).toBe(99);
  });

  it('a tie at the top names no best match', () => {
    const tied = [row('Sara Al Qahtani', 70, 50, 1), row('Arjun Menon', 70, 50, 1)];
    const view = addCvsView(
      tied,
      [at(0)],
      { received: 2, assessed: 2, unreadable: 0, failed: 0, stillAssessing: 0, withoutCv: 0 },
      OPEN,
    );
    expect(view.done?.best).toBeNull();
  });

  it('empty with no CV, and waiting while the scoring guide is not approved', () => {
    const none = { received: 0, assessed: 0, unreadable: 0, failed: 0, stillAssessing: 0, withoutCv: 0 };
    expect(addCvsView([], [], none, OPEN).stage).toBe('empty');
    expect(addCvsView([], [], none, WAITING).stage).toBe('empty');
    const waiting = addCvsView([], [at(0)], { ...none, received: 1, stillAssessing: 1, withoutCv: 0 }, WAITING);
    expect(waiting.stage).toBe('waiting');
    expect(waiting.done).toBeNull();
  });
});

// Reviewer finding on #998: an applicant with no CV coming must not hold the page on "Reading" for good.
describe('withoutCv', () => {
  const now = at(30);
  const cv = { sourceId: 's', fileId: 'f', status: 'parsed' as const };
  it('counts an unassessed applicant with no CV on record ten minutes after arriving, once per person', () => {
    const applicants = [
      { personId: 'p-youssef', receivedAt: at(0) },
      { personId: 'p-youssef', receivedAt: at(5) },
      // Just arrived: its CV read may not be queued yet.
      { personId: 'p-sneha', receivedAt: at(25) },
      // Has a CV being read.
      { personId: 'p-maria', receivedAt: at(0) },
      // Assessed.
      { personId: 'p-sara', receivedAt: at(0) },
    ];
    const statuses = [{ candidateId: 'p-maria', cv, mappingFailed: null }];
    expect(withoutCv(applicants, statuses, new Set(['p-sara']), now)).toBe(1);
  });

  it('lets the page reach its done summary when only such applicants are left', () => {
    const view = addCvsView(
      BOARD,
      received,
      { received: 22, assessed: 21, unreadable: 0, failed: 0, stillAssessing: 1, withoutCv: 1 },
      OPEN,
    );
    expect(view.stage).toBe('done');
  });
});

describe('took', () => {
  it.each([
    [0, { unit: 'minute', value: 1 }],
    [3 * 60_000 + 20_000, { unit: 'minute', value: 3 }],
    [119 * 60_000, { unit: 'minute', value: 119 }],
    [120 * 60_000, { unit: 'hour', value: 2 }],
    [47 * 3_600_000, { unit: 'hour', value: 47 }],
    [4 * 86_400_000, { unit: 'day', value: 4 }],
  ])('%i ms reads %o', (ms, expected) => {
    expect(took(at(0), new Date(at(0).getTime() + ms))).toEqual(expected);
  });
});

describe('batchSummary (AIV-P1-284)', () => {
  it('20 CVs, 20 people, 3 of them with a possible match: "0 merged in this batch · 3 may be"', () => {
    const personIds = Array.from({ length: 20 }, (_, i) => `p${i}`);
    const reports = personIds.map((personId, i) => ({ personId, possible: i < 3 ? [{ personId: `old-${i}` }] : [] }));
    expect(batchSummary({ cvs: 20, personIds }, reports)).toEqual({ people: 20, merged: 0, matched: 3 });
  });

  it('three CVs filed under two people count one merged; no report, no match', () => {
    expect(batchSummary({ cvs: 3, personIds: ['p-sneha', 'p-anna'] }, [])).toEqual({
      people: 2,
      merged: 1,
      matched: 0,
    });
  });
});
