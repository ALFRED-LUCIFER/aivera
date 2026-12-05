import { CV_ROLE_LIMIT, CV_SKILL_LIMIT } from '@credalent/evidence';
import { describe, expect, it } from 'vitest';
import { cvFacts } from './cvFacts.ts';

// AIV-P1-256 (widened 4 Dec 2026): CV facts on the Fit card. Synthetic cast only (docs/00-product/personas.md):
// Kristine Dela Cruz's CV, as CV parsing stores it.
const CV_LIMIT = 'CV statement only; nothing to inspect yet.';
let n = 0;
const item = (
  excerpt: string,
  over: {
    limit?: string;
    dateExcerpt?: string | null;
    linked?: boolean;
    kind?: string;
    sourceId?: string;
    capturedAt?: string;
  } = {},
) => ({
  id: `i${++n}`,
  sourceId: over.sourceId ?? 'cv-1',
  excerpt,
  limit: over.limit ?? CV_LIMIT,
  dateExcerpt: over.dateExcerpt ?? null,
  competencies: over.linked ? [{ jobId: 'job', competencyId: 'c1', level: 4 }] : [],
  source: { kind: (over.kind ?? 'cv') as 'cv', capturedAt: new Date(over.capturedAt ?? '2026-11-10T08:00:00.000Z') },
});
const role = (excerpt: string, dateExcerpt: string | null) => item(excerpt, { limit: CV_ROLE_LIMIT, dateExcerpt });

describe('cvFacts: the career line', () => {
  it('gives the position the CV writes as current, with its dates as written, and the years the positions run', () => {
    const facts = cvFacts(
      [role('QA Engineer, Harbour Retail', 'Jun 2015 - Feb 2019'), role('Test Automation Lead', 'Mar 2019 – Present')],
      true,
    );
    expect(facts?.current).toEqual([{ role: 'Test Automation Lead', dates: 'Mar 2019 – Present' }]);
    expect(facts?.span).toEqual({ from: 2015, to: null });
  });

  it('names no current position when no dates end in the present, and the range ends at the last year named', () => {
    const facts = cvFacts([role('QA Engineer', '2015 - 2019'), role('Test Automation Lead', '2019 - 2023')], true);
    expect(facts?.current).toEqual([]);
    expect(facts?.span).toEqual({ from: 2015, to: 2023 });
  });

  // SAFETY: mutation check: `roles.every(...)` -> `roles.some(...)` -> the "no dates" row failed (a range was stated
  // from one dated position while another carried none)
  // SAFETY: mutation check: `bothEnds` loosened to "at least one year" -> the open dash, "Since 2021" and "2019-21"
  // rows failed (the range ended "to 2021" or "to 2019", an end the CV does not write)
  it.each([
    ['no dates', null],
    ['an open dash', 'Mar 2021 – '],
    ['"Since 2021"', 'Since 2021'],
    ['a two-digit end year', '2019-21'],
  ])('states no range when a position has %s: an end the CV does not write is never filled in', (_, dates) => {
    const facts = cvFacts([role('QA Engineer', dates), role('Test Automation Lead', 'Mar 2019 – Present')], true);
    expect(facts?.span).toBeNull();
    // The position the CV does give as current is still named, without a range.
    expect(facts?.current).toEqual([{ role: 'Test Automation Lead', dates: 'Mar 2019 – Present' }]);
  });

  it('a position with an open end is not read as current, and alone gives no career line', () => {
    const facts = cvFacts([role('Test Automation Lead', 'Mar 2021 – ')], true);
    expect(facts?.current).toEqual([]);
    expect(facts?.span).toBeNull();
  });

  // SAFETY: mutation check: the `i.sourceId === newest` filter removed -> this test failed (the older CV's "Head of QA
  // · 2018 – Present" was shown as a current position, and the range started in 2018)
  it('reads the career from the newest CV only: an older CV\'s "Present" is not the present', () => {
    const older = { sourceId: 'cv-old', capturedAt: '2025-01-05T08:00:00.000Z', limit: CV_ROLE_LIMIT };
    const newer = { sourceId: 'cv-new', capturedAt: '2026-11-10T08:00:00.000Z', limit: CV_ROLE_LIMIT };
    const facts = cvFacts(
      [
        item('Head of QA', { ...older, dateExcerpt: '2018 – Present' }),
        item('Head of QA', { ...newer, dateExcerpt: '2018 - 2025' }),
        item('Test Automation Lead', { ...newer, dateExcerpt: 'Jan 2025 – Present' }),
      ],
      true,
    );
    expect(facts?.current).toEqual([{ role: 'Test Automation Lead', dates: 'Jan 2025 – Present' }]);
    expect(facts?.span).toEqual({ from: 2018, to: null });
  });

  it('shows nothing when the CV gave no position and every statement is scored', () => {
    expect(cvFacts([item('built the regression suite', { linked: true })], true)).toBeNull();
    expect(cvFacts([], true)).toBeNull();
  });

  it('reads only the CV: a position told in an interview note is not a CV statement', () => {
    expect(
      cvFacts(
        [item('Head of QA', { kind: 'interview_note', limit: CV_ROLE_LIMIT, dateExcerpt: '2020 - Present' })],
        true,
      ),
    ).toBeNull();
  });
});

describe('cvFacts: outside this scoring guide', () => {
  const evidence = [
    item('Led a team of 12 test engineers across three countries.'),
    item('Spoke at a regional testing conference.'),
    // Stored by CV parsing, then linked by the mapping as its own item quoting part of the line.
    item('Built the regression suite for the checkout flow, cutting release time.'),
    item('built the regression suite for the checkout flow', { linked: true }),
    item('Playwright', { limit: CV_SKILL_LIMIT }),
    role('Test Automation Lead', 'Mar 2019 – Present'),
  ];

  it('counts and lists the stored lines no competency of this job is linked to, with a position and its dates', () => {
    expect(cvFacts(evidence, true)?.unscored).toEqual({
      count: 3,
      lines: [
        { id: expect.any(String), text: 'Led a team of 12 test engineers across three countries.' },
        { id: expect.any(String), text: 'Spoke at a regional testing conference.' },
        { id: expect.any(String), text: 'Test Automation Lead · Mar 2019 – Present' },
      ],
    });
  });

  // SAFETY: mutation check: `i.limit !== CV_SKILL_LIMIT` removed -> this test failed ("Playwright" was counted)
  it('a skills-list entry is a mention, not a statement: it stays out of the count', () => {
    const lines = cvFacts(evidence, true)?.unscored.lines?.map((l) => l.text);
    expect(lines).not.toContain('Playwright');
  });

  it('a line the mapping quoted for a competency is scored, so it is not listed', () => {
    const lines = cvFacts(evidence, true)?.unscored.lines?.map((l) => l.text) ?? [];
    expect(lines.join(' ')).not.toMatch(/regression suite/);
  });

  // SAFETY: mutation check: quotes matched within one CV file only (`l.sourceId === i.sourceId`) -> this test failed
  // (a re-uploaded CV's line, scored through the other file, was listed as "not scored for this job")
  it("a line the mapping quoted from another of the candidate's CV files is scored, so it is not listed", () => {
    expect(
      cvFacts(
        [
          item('Led a team of 12.', { sourceId: 'cv-1' }),
          item('led a team of 12.', { sourceId: 'cv-2', linked: true }),
        ],
        true,
      ),
    ).toBeNull();
  });

  // SAFETY: mutation check: `seesLines ?` -> `true ?` -> this test failed (a hiring owner got the CV's lines)
  it('a member who sees summaries only gets the count, never the lines (AGENTS.md 1.9)', () => {
    expect(cvFacts(evidence, false)?.unscored).toEqual({ count: 3, lines: null });
  });
});
