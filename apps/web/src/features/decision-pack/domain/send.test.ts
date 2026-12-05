import { carriesRawFileOrContact } from '@credalent/decisions';
import { describe, expect, it } from 'vitest';
import type { CandidateRow } from '@/features/ranking/domain/ranking.ts';
import { answerByChoices, atLevel, defaultTicks, shortlistRows, simpleViewOf } from './send.ts';

// AIV-P1-268: "Send the shortlist"'s pure rules: the default ticks, the answer-by days and what the client's page
// carries per person. Synthetic cast only (personas.md, epic #958's mapping).
const id = (n: number) => `0190d4a2-0000-7000-9000-${String(n).padStart(12, '0')}`;
const skill = (name: string, weightPercent: number, proven: number, claimed = proven, levelNeeded = 3) => ({
  name,
  weightPercent,
  levelNeeded,
  proven,
  claimed,
  verifiedLevel: 0,
});

/** A ranked row with the figures Simple mode reads; the rest is what the ranking carries and must not leak. */
const row = (n: number, name: string, backedScore: number, verifiedScore: number | null): CandidateRow =>
  ({
    id: id(100 + n),
    personId: id(n),
    name,
    stage: 'shortlisted',
    fileName: 'priya-nair-cv.pdf',
    score: {
      rank: n,
      backedScore,
      upperBound: backedScore + 10,
      verifiedScore,
      skills: [skill('Automated test suites', 40, 4), skill('CI test runs', 30, 3), skill('Test data', 30, 1, 4)],
    },
  }) as unknown as CandidateRow;

const rows = shortlistRows([
  row(1, 'Priya Nair', 82, 59),
  row(2, 'Daniel Novak', 75, 42),
  row(3, 'Hessa Al Mazrouei', 75, 39),
  row(4, 'Fatima Al Hammadi', 75, 0),
]);

describe('Feature: Send the shortlist to the client in Simple mode, its rules', () => {
  it('ticks everyone suggested "Interview" by default, and no one else', () => {
    expect(rows.map((r) => r.suggestion)).toEqual(['interview', 'interview', 'interview', 'verifyFirst']);
    expect(defaultTicks(rows)).toEqual([id(1), id(2), id(3)]);
  });

  it('with no one in the Interview bucket, nobody is ticked', () => {
    expect(defaultTicks(rows.slice(3))).toEqual([]);
  });

  it('counts skills at the level only when proven there: a claim counts zero', () => {
    expect(atLevel([skill('A', 50, 3), skill('B', 30, 2, 5), skill('C', 20, 4)])).toEqual({ met: 2, of: 3 });
  });

  it('offers 2, 3 and 5 working days ahead in the workspace time zone: Tue 8, Wed 9 and Fri 11 Dec from Sat 5 Dec', () => {
    // Saturday 5 December 2026, 11:20 in Asia/Dubai.
    expect(answerByChoices(new Date('2026-12-05T07:20:00.000Z'), 'Asia/Dubai')).toEqual([
      '2026-12-08',
      '2026-12-09',
      '2026-12-11',
    ]);
    // 22:30 UTC on Thursday is already Friday in Dubai: the days count from Friday.
    expect(answerByChoices(new Date('2026-12-03T22:30:00.000Z'), 'Asia/Dubai')).toEqual([
      '2026-12-08',
      '2026-12-09',
      '2026-12-11',
    ]);
  });

  // SAFETY: mutation check: added `email: 'priya.nair@example.com'` to each member in simpleViewOf -> this test failed
  it("the client's snapshot carries each person's figures and nothing else: no contact, stage or file", () => {
    const view = simpleViewOf(
      { client: 'Falcon Pay', answerBy: '2026-12-08', recruiter: 'Layla Haddad', applicants: 21, location: 'Dubai' },
      rows.slice(0, 1),
    );
    expect(view).toEqual({
      client: 'Falcon Pay',
      answerBy: '2026-12-08',
      recruiter: 'Layla Haddad',
      applicants: 21,
      location: 'Dubai',
      members: [
        {
          candidateId: id(1),
          name: 'Priya Nair',
          match: 82,
          verified: 72,
          atLevel: { met: 2, of: 3 },
          strengths: [
            { name: 'Automated test suites', source: 'proven' },
            { name: 'CI test runs', source: 'proven' },
          ],
          gap: 'Test data',
        },
      ],
    });
    expect(carriesRawFileOrContact({ members: [], simple: view })).toBe(false);
  });
});
