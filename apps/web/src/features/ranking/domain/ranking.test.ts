import type { RankingRow } from '@credalent/assessment';
import type { ApplicationListItem } from '@credalent/intake';
import { describe, expect, it } from 'vitest';
import type { Interview } from '@credalent/interviews';
import {
  currentInterviews,
  HIDDEN_BY_DEFAULT,
  HIDEABLE_COLUMNS,
  NO_FILTERS,
  filterRows,
  labelName,
  rowName,
  missingOptions,
  roundLabelKey,
  stageOptions,
  toCandidateRows,
  topRanked,
  type CandidateRow,
} from './ranking.ts';

// AIV-P1-034. Synthetic cast only (docs/00-product/personas.md).
const at = new Date('2026-11-14T08:00:00.000Z');
const applicant = (n: number, displayName: string | null, stage: ApplicationListItem['stage'] = 'new') => ({
  applicationId: `a${n}`,
  personId: `p${n}`,
  displayName,
  stage,
  receivedAt: at,
  source: 'email' as const,
});
const ranked = (n: number, rank: number, backed: number, upTo: number, missing: string[]): RankingRow => ({
  candidateId: `p${n}`,
  rank,
  backedScore: backed,
  upperBound: upTo,
  verifiedScore: null,
  // One skill bar per missing competency: an id the rubric no longer names ('gone') is left out.
  skills: missing.map((competencyId) => ({ competencyId, weightPercent: 10, levelNeeded: 3, proven: 1, claimed: 2 })),
  meetsNeed: 3,
  competencyCount: 6,
  confidence: 'High',
  missingCritical: missing,
  gaps: missing,
  cited: null,
  band: null,
  assessedAt: at,
});
const names: Record<string, string> = { c4: 'Retrieval and evaluation', c5: 'Product judgement' };

// Intake lists newest first: Huda, Omar (not assessed), Arjun, Sara.
const applicants = [
  applicant(3, 'Huda Al Mansoori', 'in_process'),
  applicant(4, 'Omar Al Suwaidi'),
  applicant(2, 'Arjun Menon'),
  applicant(1, 'Sara Al Qahtani'),
];
const ranking = [
  ranked(1, 1, 68, 84, ['c5']),
  ranked(2, 2, 64, 76, ['c4']),
  ranked(3, 3, 61, 82, ['c4', 'gone']),
  ranked(9, 4, 50, 60, []),
];
const rows = toCandidateRows(applicants, ranking, (id) => names[id]);

describe('toCandidateRows', () => {
  it('ranked rows come in rank order, then everyone not yet scored, so nobody drops out of the list', () => {
    expect(rows.map((r) => [r.name, r.score?.rank ?? null])).toEqual([
      ['Sara Al Qahtani', 1],
      ['Arjun Menon', 2],
      ['Huda Al Mansoori', 3],
      ['Omar Al Suwaidi', null],
    ]);
  });

  // The person id reaches the browser since AIV-P1-043: it is the candidate profile's address, an opaque id.
  it('names the missing competencies from the scoring guide and carries the person id for the profile link', () => {
    expect(rows[0]).toEqual({
      id: 'a1',
      personId: 'p1',
      name: 'Sara Al Qahtani',
      stage: 'new',
      score: {
        rank: 1,
        backedScore: 68,
        upperBound: 84,
        verifiedScore: null,
        meetsNeed: 3,
        competencyCount: 6,
        confidence: 'High',
        missing: ['Product judgement'],
        investigate: ['Product judgement'],
        skills: [{ name: 'Product judgement', weightPercent: 10, levelNeeded: 3, proven: 1, claimed: 2 }],
        band: null,
        assessedAt: at,
        // AIV-P1-256: the one status line, from the same ranking rows.
        glance: { key: 'meetsSome', meets: 3, count: 6, status: 'informational' },
      },
    });
    // An id the scoring guide does not name is left out, never shown raw.
    expect(rows[2]?.score?.missing).toEqual(['Retrieval and evaluation']);
    expect(rows[2]?.score?.investigate).toEqual(['Retrieval and evaluation']);
  });
});

const band = (from: number) => ({ from, to: from + 9, width: 10, measured: at });

describe('toCandidateRows with claims-only bands (AIV-P1-244)', () => {
  // Intake lists newest first; assessment ranks Huda (backed), then Sara, Arjun in one band, then Omar.
  const banded = toCandidateRows(
    applicants,
    [
      ranked(3, 1, 20, 40, []),
      { ...ranked(1, 2, 0, 47, []), band: band(40) },
      { ...ranked(2, 3, 0, 41, []), band: band(40) },
      { ...ranked(4, 4, 0, 12, []), band: band(10) },
    ],
    () => undefined,
  );

  // AIV-P1-277: a shared band reads "Tied #2–3"; a row alone in its band keeps its single position.
  it("keeps assessment's order and gives every row of a band the band's first and last positions", () => {
    expect(banded.map((r) => [r.name, r.score?.rank, r.score?.tiedTo ?? null, r.score?.band?.from ?? null])).toEqual([
      ['Huda Al Mansoori', 1, null, null],
      ['Sara Al Qahtani', 2, 3, 40],
      ['Arjun Menon', 2, 3, 40],
      ['Omar Al Suwaidi', 4, null, 10],
    ]);
  });

  // AIV-P1-256: Sara and Arjun share the highest claims-only band, so neither is "strongest on paper".
  it("carries each row's status line: a shared top band names no one strongest", () => {
    expect(banded.map((r) => [r.name, r.score?.glance?.key])).toEqual([
      ['Huda Al Mansoori', 'meetsSome'],
      ['Sara Al Qahtani', 'onPaper'],
      ['Arjun Menon', 'onPaper'],
      ['Omar Al Suwaidi', 'onPaper'],
    ]);
  });
});

describe('filterRows', () => {
  it('Scenario: Filter by missing evidence: "Retrieval and evaluation" lists Arjun and Huda, not Sara', () => {
    expect(filterRows(rows, { ...NO_FILTERS, missing: 'Retrieval and evaluation' }).map((r) => r.name)).toEqual([
      'Arjun Menon',
      'Huda Al Mansoori',
    ]);
  });

  it('searches names without case, and filters by stage', () => {
    expect(filterRows(rows, { ...NO_FILTERS, query: '  menon ' }).map((r) => r.name)).toEqual(['Arjun Menon']);
    expect(filterRows(rows, { ...NO_FILTERS, stage: 'in_process' }).map((r) => r.name)).toEqual(['Huda Al Mansoori']);
    expect(filterRows(rows, NO_FILTERS)).toHaveLength(4);
  });

  it('offers the stages and missing competencies the rows have, in rank order', () => {
    expect(stageOptions(rows)).toEqual(['new', 'in_process']);
    expect(missingOptions(rows)).toEqual(['Product judgement', 'Retrieval and evaluation']);
  });
});

const held = (over: Partial<Interview>): Interview => ({
  id: 'i1',
  workspaceId: 'w1',
  applicationId: 'a-sara',
  jobId: 'j-ai',
  candidateId: 'p-sara',
  round: 1,
  roundName: null,
  roundFormat: null,
  interviewerUserId: 'u1',
  scheduledAt: new Date('2026-11-14T10:00:00.000Z'),
  status: 'completed',
  rubricVersionId: 'v2',
  competencyIds: [],
  meetingUrl: null,
  createdBy: 'u1',
  createdAt: new Date('2026-11-10T08:00:00.000Z'),
  ...over,
});

describe('current interviews and their round line (AIV-P2-007)', () => {
  it('prefers the open round over a held one, the latest held round otherwise, and never a cancelled one', () => {
    const round2 = held({
      id: 'i2',
      round: 2,
      roundName: 'Technical',
      status: 'scheduled',
      scheduledAt: new Date('2026-11-21T07:00:00.000Z'),
      createdAt: new Date('2026-11-15T08:00:00.000Z'),
    });
    const daniel = held({ id: 'i3', applicationId: 'a-daniel', status: 'cancelled' });
    const arjun1 = held({ id: 'i4', applicationId: 'a-arjun' });
    const arjun2 = held({
      id: 'i5',
      applicationId: 'a-arjun',
      round: 2,
      createdAt: new Date('2026-11-16T08:00:00.000Z'),
    });
    const current = currentInterviews([round2, held({}), daniel, arjun2, arjun1], () => false);
    expect(current.get('a-sara')).toEqual({
      id: 'i2',
      round: 2,
      roundName: 'Technical',
      status: 'scheduled',
      scheduledAt: '2026-11-21T07:00:00.000Z',
      today: false,
    });
    expect(current.has('a-daniel')).toBe(false);
    expect(current.get('a-arjun')?.id).toBe('i5');
  });

  it('reads "today" only for a scheduled round on the viewer\'s day', () => {
    const when = { scheduledAt: '2026-11-20T10:00:00.000Z' };
    expect(roundLabelKey({ ...when, status: 'scheduled', today: true })).toBe('today');
    expect(roundLabelKey({ ...when, status: 'scheduled', today: false })).toBe('scheduled');
    expect(roundLabelKey({ ...when, status: 'completed', today: true })).toBe('completed');
    expect(roundLabelKey({ scheduledAt: null, status: 'to_schedule', today: false })).toBe('to_schedule');
  });
});

// AIV-P1-165 §9: each assessed row's one-line reason, the default columns and "Compare top 3".
const cited = (claim: boolean, competencyId = 'c4') => ({ competencyId, itemId: 'item-1', level: 4, claim });
const reasonOf = (row: RankingRow) => toCandidateRows(applicants, [row], (id) => names[id])[0]?.score?.reason;

describe('the row reason', () => {
  it('names the competency and the cited item the rank rests on', () => {
    expect(reasonOf({ ...ranked(1, 1, 68, 84, []), cited: cited(false) })).toEqual({
      competency: 'Retrieval and evaluation',
      itemId: 'item-1',
      level: 4,
      claim: false,
    });
  });

  // SAFETY: mutation check: `claim: cited.claim` written as `claim: false` in toCandidateRows -> this test failed.
  it('keeps a claim labelled a claim: it counts zero and never reads as backing (AGENTS.md 1.6)', () => {
    expect(reasonOf({ ...ranked(1, 1, 0, 60, []), cited: cited(true) })?.claim).toBe(true);
  });

  it('gives no line when the result cites nothing or the scoring guide does not name the competency: no raw id is shown', () => {
    expect(reasonOf(ranked(1, 1, 68, 84, []))).toBeUndefined();
    expect(reasonOf({ ...ranked(1, 1, 68, 84, []), cited: cited(false, 'gone') })).toBeUndefined();
  });
});

describe('the default columns and "Compare top 3"', () => {
  // AIV-P1-263, board S.3: Simple mode's table opens on match, verified and suggestion.
  it('opens on name, match, verified, suggestion and next action', () => {
    expect(HIDEABLE_COLUMNS.filter((column) => !HIDDEN_BY_DEFAULT.includes(column))).toEqual([
      'score',
      'verified',
      'suggestion',
      'nextAction',
    ]);
  });

  it('a suggestion filter narrows the list, keeps each rank, and an unscored row never matches it', () => {
    const narrowed = filterRows(rows, { ...NO_FILTERS, suggestion: 'moreEvidence' });
    // Every fixture's verified figure is not yet available, so every scored row needs more evidence.
    expect(narrowed.map((r) => [r.name, r.score?.rank])).toEqual([
      ['Sara Al Qahtani', 1],
      ['Arjun Menon', 2],
      ['Huda Al Mansoori', 3],
    ]);
    expect(filterRows(rows, { ...NO_FILTERS, suggestion: 'interview' })).toEqual([]);
  });

  it('compares the three highest ranked, and is not offered until three are scored', () => {
    expect(topRanked(rows)).toEqual(['p1', 'p2', 'p3']);
    expect(topRanked(rows.filter((row) => row.personId !== 'p2'))).toBeNull();
  });

  // AIV-P1-277: "Compare top 3" is not offered while the order rests on claims.
  it('is not offered while nobody has a backed score; a claims-only third still compares behind a backed lead', () => {
    const zero = rows.map((row) => ({ ...row, score: row.score && { ...row.score, backedScore: 0 } }));
    expect(topRanked(zero)).toBeNull();
    const third = rows.map((row, i) =>
      i === 2 ? { ...row, score: row.score && { ...row.score, backedScore: 0 } } : row,
    );
    expect(topRanked(third)).toEqual(['p1', 'p2', 'p3']);
  });
});

// AIV-P1-172 "An unread CV does not show its file name as the person's name": one rule for every place a row is named.
describe('rowName', () => {
  it.each([
    [{ name: 'Unnamed applicant', fileName: 'sara-cv.docx' }, 'Name not read yet'],
    [{ name: 'Sara Al Qahtani' }, 'Sara Al Qahtani'],
    [{ name: null }, 'Unnamed applicant'],
  ])('%j -> %s', (row, shown) => {
    expect(rowName(row, 'Unnamed applicant', 'Name not read yet')).toBe(shown);
  });

  it('the search still finds an unread row by its file name', () => {
    const unread = { ...(rows[0] as CandidateRow), name: 'Unnamed applicant', fileName: 'sara-cv.docx' };
    expect(filterRows([unread], { ...NO_FILTERS, query: 'sara-cv' })).toHaveLength(1);
  });
});

const label = (row: { name: string | null; fileName?: string }) =>
  labelName(row, 'Unnamed applicant', `Name not read yet, ${row.fileName ?? ''}`);

// Several unread rows: their checkbox and "Try again" labels must differ (WCAG 2.4.6).
describe('labelName', () => {
  it('names an unread row by its file, a read one by its name', () => {
    expect(label({ name: 'Unnamed applicant', fileName: 'sara-cv.docx' })).toBe('Name not read yet, sara-cv.docx');
    expect(label({ name: 'Unnamed applicant', fileName: 'rana-cv.pdf' })).toBe('Name not read yet, rana-cv.pdf');
    expect(label({ name: 'Sara Al Qahtani' })).toBe('Sara Al Qahtani');
    expect(label({ name: null })).toBe('Unnamed applicant');
  });
});
