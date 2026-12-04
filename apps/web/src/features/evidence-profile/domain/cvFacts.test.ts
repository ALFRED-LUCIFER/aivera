import { CV_ROLE_LIMIT, CV_SKILL_LIMIT } from '@credalent/evidence';
import { describe, expect, it } from 'vitest';
import { cvFacts } from './cvFacts.ts';

// AIV-P1-256 (widened 4 Dec 2026): CV facts on the Fit card. Synthetic cast only (docs/00-product/personas.md):
// Kristine Dela Cruz's CV, as CV parsing stores it.
const CV_LIMIT = 'CV statement only; nothing to inspect yet.';
let n = 0;
const item = (
  excerpt: string,
  over: { limit?: string; dateExcerpt?: string | null; linked?: boolean; kind?: string; sourceId?: string } = {},
) => ({
  id: `i${++n}`,
  sourceId: over.sourceId ?? 'cv-1',
  excerpt,
  limit: over.limit ?? CV_LIMIT,
  dateExcerpt: over.dateExcerpt ?? null,
  competencies: over.linked ? [{ jobId: 'job', competencyId: 'c1', level: 4 }] : [],
  source: { kind: (over.kind ?? 'cv') as 'cv' },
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

  // SAFETY: mutation check: `years.every(...)` -> `years.some(...)` -> this test failed (a range was stated from one
  // dated position while another carried no date: a guess)
  it('states no range unless every listed position carries a year: nothing is guessed', () => {
    const facts = cvFacts([role('QA Engineer', null), role('Test Automation Lead', 'Mar 2019 – Present')], true);
    expect(facts?.span).toBeNull();
    expect(facts?.current).toHaveLength(1);
  });

  it('shows nothing when the CV gave no position and every statement is scored', () => {
    expect(cvFacts([item('built the regression suite', { linked: true })], true)).toBeNull();
    expect(cvFacts([], true)).toBeNull();
  });

  it('reads only the CV: a position told in an interview note is not a CV statement', () => {
    expect(
      cvFacts([{ ...role('Head of QA', '2020 - Present'), source: { kind: 'interview_note' as 'cv' } }], true),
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

  it('a line quoted from another CV file is still unscored here', () => {
    const facts = cvFacts(
      [item('Led a team of 12.', { sourceId: 'cv-1' }), item('led a team of 12.', { sourceId: 'cv-2', linked: true })],
      true,
    );
    expect(facts?.unscored.count).toBe(1);
  });

  // SAFETY: mutation check: `seesLines ?` -> `true ?` -> this test failed (a hiring owner got the CV's lines)
  it('a member who sees summaries only gets the count, never the lines (AGENTS.md 1.9)', () => {
    expect(cvFacts(evidence, false)?.unscored).toEqual({ count: 3, lines: null });
  });
});
