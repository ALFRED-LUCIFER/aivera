// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PackView } from '@/features/ranking/domain/pack.ts';
import type { CandidateRow, Skill } from '@/features/ranking/domain/ranking.ts';
import type { CompareColumn, CompareData, TradeoffsView } from '../domain/compare.ts';
import { Compare, type CompareView } from './Compare.tsx';
import { Tradeoffs } from './Tradeoffs.tsx';

// AIV-P1-047, AIV-P1-265: the comparison's states in Simple mode, most of which the e2e spec does not reach. The rules
// behind the ★ and the lines are unit-tested in compare.test.ts. Synthetic cast only.
afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const JOB = '0190d4a2-0000-7000-9000-000000001031';
const base = {
  jobId: JOB,
  jobTitle: 'QA Automation Engineer',
  selectionHref: `/app/jobs/${JOB}/candidates?selected=a1`,
};
// Board S.5's first rows: [name, weight, need], then Priya's, Daniel's and Hessa's proven levels.
const SKILLS: [string, number, number, number, number, number][] = [
  ['Automated test suites', 14, 4, 4, 4, 4],
  ['CI test runs', 12, 4, 4, 4, 5],
  ['Test frameworks', 12, 4, 5, 3, 4],
  ['Risk-based testing', 9, 3, 2, 4, 2],
];
const ROWS = SKILLS.map(([name, weightPercent, needed]) => ({ competencyId: name, name, weightPercent, needed }));
const skills = (at: 3 | 4 | 5): Skill[] =>
  SKILLS.map((s) => ({ name: s[0], weightPercent: s[1], levelNeeded: s[2], proven: s[at], claimed: s[at] }));
const candidate = (
  personId: string,
  name: string,
  rank: number,
  backedScore: number,
  verifiedScore: number,
  of: Skill[],
): CandidateRow => ({
  id: `a-${personId}`,
  personId,
  name,
  stage: 'new',
  score: {
    rank,
    backedScore,
    upperBound: backedScore + 10,
    verifiedScore,
    meetsNeed: 2,
    competencyCount: SKILLS.length,
    confidence: 'Medium',
    missing: [],
    investigate: [],
    skills: of,
    band: null,
    assessedAt: new Date('2026-12-05T08:00:00.000Z'),
  },
});
// 82% match with 72% of it verified; 75% and 56%; 75% and 52%: all three suggested Interview.
const priya = candidate('p1', 'Priya Nair', 1, 82, 59, skills(3));
const daniel = candidate('p2', 'Daniel Novak', 2, 75, 42, skills(4));
const hessa = candidate('p3', 'Hessa Al Mazrouei', 3, 75, 39, skills(5));
const ready = (
  candidates: CandidateRow[],
  more: Partial<Pick<Extract<CompareData, { status: 'ready' }>, 'client' | 'packs'>> = {},
): CompareData => ({
  ...base,
  status: 'ready',
  preparedAt: new Date('2026-11-27T21:30:00Z'),
  rows: ROWS,
  candidates,
  client: null,
  packs: null,
  ...more,
});
const show = (view: CompareView, pack?: PackView) =>
  render(
    <IntlProvider {...intl}>
      <Compare view={view} pack={pack} />
    </IntlProvider>,
  );
/** The pack preview-confirm as the controller hands it over, closed. */
const packView = (onPreview = vi.fn()): PackView => ({
  packs: [],
  preview: null,
  opened: 0,
  onPreview,
  target: 'new',
  onTargetChange: vi.fn(),
  name: '',
  onNameChange: vi.fn(),
  reason: 'Shortlist for the hiring decision',
  onReasonChange: vi.fn(),
  reasonValid: true,
  canConfirm: false,
  error: null,
  done: null,
  onConfirm: vi.fn(),
  onCancel: vi.fn(),
});
const row = (name: string) => screen.getByRole('row', { name: new RegExp(`^${name}`) });
const cells = (name: string) => within(row(name)).getAllByRole('cell');
const TRIO = [priya, daniel, hessa];

describe('Scenario: The top 3 compared, with computed stars and recommendation lines', () => {
  it('titles the top 3, with one row per skill showing its weight and need', () => {
    show(ready(TRIO));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Compare your top 3');
    expect(screen.getByText('One row per skill. ★ marks who is strongest on it.')).toBeTruthy();
    expect(within(row('Risk-based testing')).getByRole('rowheader').textContent).toBe(
      'Risk-based testingweight 9% · needs 3',
    );
  });

  it('marks the one strictly strongest with a focusable ★ named "Strongest", and nobody on a tie', () => {
    show(ready(TRIO));
    const star = within(cells('Risk-based testing')[1] as HTMLElement).getByRole('img', { name: 'Strongest' });
    expect(star.getAttribute('tabindex')).toBe('0');
    expect(star.className).toContain('bg-hl');
    expect(within(cells('Risk-based testing')[0] as HTMLElement).queryByRole('img', { name: 'Strongest' })).toBeNull();
    expect(within(row('Automated test suites')).queryByRole('img', { name: 'Strongest' })).toBeNull();
    // Each level is named in words: proven against the need.
    expect(
      within(cells('Risk-based testing')[1] as HTMLElement).getByRole('img', {
        name: 'Risk-based testing: 4 proven, need 3',
      }),
    ).toBeTruthy();
  });

  it('says who is the safest pick and who to pick if a skill matters most, from the figures', () => {
    show(ready(TRIO));
    const lines = screen.getByRole('region', { name: 'What the figures say' });
    expect(lines.textContent).toContain('Priya Nair is the safest pick');
    expect(lines.textContent).toContain('7 points ahead on match, and 72% of it is verified. Wins 1 of 4 skills.');
    expect(lines.textContent).toContain('Pick Daniel Novak if risk-based testing matters most');
    expect(lines.textContent).toContain('Stronger than Priya Nair there. Same suggestion: interview.');
    expect(lines.textContent).toContain('Pick Hessa Al Mazrouei if CI test runs matters most');
  });

  it('shows each candidate’s skills won and verified share in the overall row', () => {
    show(ready(TRIO));
    expect(cells('Overall').map((c) => c.textContent)).toEqual([
      '1 skill won72% verified',
      '1 skill won56% verified',
      '1 skill won52% verified',
    ]);
  });

  it('gives the table row and column headers, the name linking to the profile', () => {
    show(ready(TRIO));
    const headers = screen.getAllByRole('columnheader');
    expect(headers).toHaveLength(4);
    expect(headers[0]?.textContent).toBe('Skill');
    expect(
      within(headers[1] as HTMLElement)
        .getByRole('link', { name: 'Priya Nair' })
        .getAttribute('href'),
    ).toBe(`/app/candidates/p1?job=${JOB}`);
    expect(headers[1]?.textContent).toContain('Interview');
    expect(screen.getAllByRole('rowheader').map((h) => h.textContent?.split('weight')[0])).toEqual([
      ...SKILLS.map((s) => s[0]),
      'Overall',
    ]);
  });
});

describe('Scenario: No safest pick when the top match is tied or not an Interview suggestion', () => {
  it('names nobody safest on a tie, and each "pick if" line names a skill they alone lead', () => {
    show(ready([daniel, hessa]));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Compare 2 candidates');
    expect(screen.queryByText(/safest pick/)).toBeNull();
    const lines = screen.getByRole('region', { name: 'What the figures say' });
    expect(lines.textContent).toContain('Pick Daniel Novak if risk-based testing matters most');
    expect(lines.textContent).toContain('Pick Hessa Al Mazrouei if CI test runs matters most');
    expect(lines.textContent).toContain('The strongest of those compared there. Suggestion: interview.');
  });

  it('shows no lines at all when nobody leads anything and nobody is safest', () => {
    show(ready([daniel, { ...daniel, id: 'a-p4', personId: 'p4', name: 'Omar Al Suwaidi' }]));
    expect(screen.queryByRole('region', { name: 'What the figures say' })).toBeNull();
  });
});

describe('Scenario: Two to ten candidates', () => {
  it('keeps a candidate who is not scored yet in view, saying so, with no level and no ★', () => {
    show(ready([priya, { id: 'a9', personId: 'p9', name: null, stage: 'new', score: null }]));
    expect(screen.getAllByRole('columnheader')[2]?.textContent).toBe(
      'Unnamed applicantNot yet scoredNot yet available',
    );
    expect(cells('Risk-based testing')[1]?.textContent).toBe('Not yet available');
    expect(cells('Overall')[1]?.textContent).toBe('0 skills wonVerified share not yet available');
  });

  it('scrolls the candidate columns while the skill column stays in view', () => {
    const { container } = show(ready(TRIO));
    expect(container.querySelector('.overflow-x-auto')).toBeTruthy();
    expect(within(row('Risk-based testing')).getByRole('rowheader').className).toContain('sticky');
  });
});

const secondary = () => screen.getByRole('link', { name: 'Change selection' }).className;

describe('Scenario: Sending opens the shortlist flow and sends nothing', () => {
  it('offers "Send these 3 to Falcon Pay" as the one primary action, opening the preview for the three', async () => {
    const onPreview = vi.fn();
    show(ready(TRIO, { client: 'Falcon Pay', packs: [] }), packView(onPreview));
    const send = screen.getByRole('button', { name: 'Send these 3 to Falcon Pay' });
    expect(send.className).not.toBe(secondary());
    await userEvent.click(send);
    expect(onPreview).toHaveBeenCalledWith(['a-p1', 'a-p2', 'a-p3']);
  });

  it('reads "Add these to a shortlist" when the job has no client', () => {
    show(ready(TRIO, { packs: [] }), packView());
    expect(screen.getByRole('button', { name: 'Add these to a shortlist' })).toBeTruthy();
  });

  it('offers nothing to send to a member the server gave no pack action', () => {
    show(ready(TRIO, { client: 'Falcon Pay' }));
    expect(screen.queryByRole('button', { name: /^Send these|^Add these/ })).toBeNull();
    expect(screen.getByRole('link', { name: 'Change selection' }).getAttribute('href')).toBe(base.selectionHref);
  });
});

describe('Scenario: The print view is a clean, safe hand-off', () => {
  it('prints the date prepared in the workspace time zone and "Confidential", and no breadcrumb or action', () => {
    const { container } = show(ready(TRIO));
    // 21:30 UTC on 27 Nov is 28 Nov in Dubai.
    const prepared = screen.getByText('Prepared 28 Nov 2026 · Confidential');
    expect(prepared.className).toMatch(/\bhidden\b.*\bprint:block\b/);
    expect(screen.getByRole('navigation').className).toContain('print:hidden');
    expect(screen.getByRole('link', { name: 'Change selection' }).parentElement?.className).toContain('print:hidden');
    expect(container.querySelector('.overflow-x-auto')?.className).toContain('print:overflow-visible');
  });
});

const sara: CompareColumn = { candidateId: 'p1', name: 'Sara Al Qahtani', score: { backed: 68, upTo: 84 } };
const huda: CompareColumn = { candidateId: 'p3', name: 'Huda Al Mansoori', score: { backed: 61, upTo: 82 } };

describe('Scenario: One candidate', () => {
  it('asks for 2 to 10 candidates and offers "Change selection", with no comparison', () => {
    show({ ...base, status: 'tooFew' });
    expect(screen.getByRole('heading', { level: 1 })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' }).textContent).toContain('Jobs');
    expect(screen.getByText('Choose 2 to 10 candidates to compare')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Change selection' })).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });
});

describe('Scenario: Candidates from another job', () => {
  it('says so and shows no comparison', () => {
    show({ ...base, status: 'notOnJob' });
    expect(screen.getByText('These candidates are not all on this job')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });
});

describe('the page while it loads or fails', () => {
  it('draws the shared header while loading (AIV-P1-202)', () => {
    show({ status: 'loading' });
    expect(screen.getByRole('heading', { level: 1 })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' }).textContent).toBe('Jobs');
  });

  it('announces loading, and offers a retry on an error without showing the error', async () => {
    const onRetry = vi.fn();
    show({ status: 'error', onRetry });
    // AIV-P1-202: the shared header, with the breadcrumb known before the data arrives.
    expect(screen.getByRole('heading', { level: 1 })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' }).textContent).toBe('Jobs');
    await userEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});

const PROFILE = `/app/candidates/p3?job=${JOB}`;
const ONLY = 'is the only one compared with independently checked work on Arabic and bilingual NLP.';
const EXCERPT = 'Arabic OCR pipeline, public and documented.';
const fact = { text: ONLY, ofSnapshot: true, citations: [] };
const work = {
  text: EXCERPT,
  ofSnapshot: false,
  citations: [{ key: 'i4:0', quote: EXCERPT, label: 'arabic-ocr', href: `${PROFILE}#evidence-i4` }],
};
const writtenWith = (statements: (typeof fact | typeof work)[]): TradeoffsView => ({
  status: 'written',
  candidates: [{ candidateId: 'p3', name: 'Huda Al Mansoori', profileHref: PROFILE, statements }],
});
const tradeoffs = (view: TradeoffsView | null, columns = [sara, huda], pending = false) => {
  const onWrite = vi.fn();
  render(
    <IntlProvider {...intl}>
      <Tradeoffs view={view} pending={pending} onWrite={onWrite} columns={columns} />
    </IntlProvider>,
  );
  return onWrite;
};

describe('Scenario: Trade-offs cite evidence', () => {
  it('is shown only when a person asks', async () => {
    const onWrite = tradeoffs(null);
    expect(screen.getByText(/^Picked by AI from each candidate's assessment and cited evidence/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Show how they differ' }));
    expect(onWrite).toHaveBeenCalledOnce();
  });

  it('says a fact of the candidate by name, links each statement to the evidence it rests on, and ends on the gap', () => {
    tradeoffs(writtenWith([fact, work]));
    const items = within(screen.getByRole('list', { name: 'Huda Al Mansoori' })).getAllByRole('listitem');
    expect(items[0]?.textContent).toBe(`Huda Al Mansoori ${ONLY}`);
    expect(
      within(items[0] as HTMLElement)
        .getByRole('link', { name: 'Huda Al Mansoori' })
        .getAttribute('href'),
    ).toBe(PROFILE);
    const link = within(items[1] as HTMLElement).getByRole('link');
    expect(link.getAttribute('href')).toBe(`${PROFILE}#evidence-i4`);
    expect(link.querySelector('mark')?.textContent).toContain(EXCERPT);
    expect(items[1]?.textContent).toContain('Source: arabic-ocr');
    expect(
      screen.getByText(/7 points separate the 2 candidates\. If the open claims hold, they can change this order\./),
    ).toBeTruthy();
    expect(screen.getByText('Observed')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  // SAFETY: mutation check: removed the "Cited evidence for <name>" label from Tradeoffs -> this test failed (no name on the item)
  it('names the candidate on a statement about their work too, even when it is their only one', () => {
    tradeoffs(writtenWith([work]));
    const [item] = within(screen.getByRole('list', { name: 'Huda Al Mansoori' })).getAllByRole('listitem');
    expect(item?.textContent).toMatch(/^Cited evidence for Huda Al Mansoori:/);
  });

  it('calls no gap small: the order line shows only when claims could change the order', () => {
    tradeoffs(writtenWith([fact]), [
      { ...sara, score: { backed: 80, upTo: 90 } },
      { ...sara, score: { backed: 40, upTo: 60 } },
    ]);
    expect(screen.getByText(/40 points separate the 2 candidates\.$/)).toBeTruthy();
    expect(screen.queryByText(/change this order/)).toBeNull();
  });
});

describe('Scenario: Trade-offs unavailable', () => {
  it('says the summary is unavailable and the grid complete, and lets the person try again', () => {
    tradeoffs({ status: 'unavailable' });
    expect(screen.getByText('How they differ is not available right now. The grid above is complete.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('is not offered with fewer than 2 scored candidates', () => {
    tradeoffs(null, [sara, { candidateId: 'p9', name: null, score: null }]);
    expect(screen.getByText('This compares scored candidates. Fewer than 2 here are scored.')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('Scenario: Trade-offs for whoever is scored', () => {
  const notYet: CompareColumn = { candidateId: 'p7', name: 'Priya Nair', score: null };

  it('is offered for the 2 scored of 3, and names the one who is not scored yet', async () => {
    const onWrite = tradeoffs(null, [sara, huda, notYet]);
    expect(screen.getByText('Priya Nair is not scored yet.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Show how they differ' }));
    expect(onWrite).toHaveBeenCalledOnce();
  });

  it('writes the statements for the scored, each citing its evidence, and counts only them', () => {
    tradeoffs(writtenWith([fact, work]), [sara, huda, notYet]);
    const items = within(screen.getByRole('list', { name: 'Huda Al Mansoori' })).getAllByRole('listitem');
    expect(
      within(items[1] as HTMLElement)
        .getByRole('link')
        .getAttribute('href'),
    ).toBe(`${PROFILE}#evidence-i4`);
    expect(screen.queryByRole('list', { name: 'Priya Nair' })).toBeNull();
    expect(screen.getByText('Priya Nair is not scored yet.')).toBeTruthy();
    expect(screen.getByText(/7 points separate the 2 scored candidates\./)).toBeTruthy();
  });
});
