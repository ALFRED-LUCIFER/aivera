// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useReducer } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { RankingTable, type RankingTableView } from '@/features/ranking/components/RankingTable.tsx';
import type { RowDuplicates } from '@/features/ranking/domain/duplicates.ts';
import type { CandidateRow } from '@/features/ranking/domain/ranking.ts';
import type { BulkActionId } from '@/features/ranking/domain/selection.ts';
import { Ranking } from './Ranking.tsx';

// AIV-P1-034: the ranked table with its controller, as the page renders it. Synthetic cast only (docs/00-product/personas.md).
// The merge and undo server actions (AIV-P1-018) are faked: these tests check what is shown and sent.

/** The workspace's follow-up policy (AIV-P1-107): the default, after 2 days, at most twice. */
const POLICY = { afterDays: 2, maxCount: 2 };
const fake = vi.hoisted(() => ({
  merge: vi.fn(),
  choose: vi.fn(),
  pack: vi.fn(),
  openRequest: vi.fn(),
  sendRequests: vi.fn(),
  undo: vi.fn(),
  refresh: vi.fn(),
  retry: vi.fn(),
  push: vi.fn(),
  urlListeners: new Set<() => void>(),
}));
// As Next does, useSearchParams follows window.history.replaceState, where the selection is mirrored (AIV-P1-036).
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: fake.refresh, push: fake.push }),
  useSearchParams: () => {
    const [, changed] = useReducer((n: number) => n + 1, 0);
    useEffect(() => {
      fake.urlListeners.add(changed);
      return () => void fake.urlListeners.delete(changed);
    }, []);
    return new URLSearchParams(window.location.search);
  },
}));
const replaceState = window.history.replaceState.bind(window.history);
window.history.replaceState = (...args) => {
  replaceState(...args);
  act(() => fake.urlListeners.forEach((listener) => listener()));
};
vi.mock('@/features/ranking/services/mergeDuplicates.ts', () => ({ mergeDuplicate: fake.merge, undoMerge: fake.undo }));
vi.mock('@/features/ranking/services/chooseForInterview.ts', () => ({ chooseForInterview: fake.choose }));
vi.mock('@/features/ranking/services/addToDecisionPack.ts', () => ({ addToDecisionPack: fake.pack }));
vi.mock('@/features/evidence-profile/services/retryCv.ts', () => ({ retryCv: fake.retry }));
vi.mock('@/features/evidence-requests/services/evidenceRequest.ts', () => ({
  openEvidenceRequest: fake.openRequest,
  sendEvidenceRequests: fake.sendRequests,
  saveEvidenceRequestMessage: vi.fn(),
  reissueEvidenceRequestLink: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  replaceState(null, '', '/');
});

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
  // jsdom lays nothing out, so it has no scrollIntoView; the previews call it when they open (AIV-P1-165).
  Element.prototype.scrollIntoView = vi.fn();
});

const JOB = '0190d4a2-0000-7000-9000-000000001031';
// 22:30 UTC is 15 Nov in Dubai: the workspace time zone decides the day.
const assessedAt = new Date('2026-11-14T22:30:00.000Z');
const measured = new Date('2026-12-04T12:00:00.000Z');
const scoredRow = (n: number, name: string, backed: number, upTo: number, missing: string[]): CandidateRow => ({
  id: `a${n}`,
  personId: `p${n}`,
  name,
  stage: 'new',
  score: {
    rank: n,
    backedScore: backed,
    upperBound: upTo,
    verifiedScore: null,
    skills: [],
    meetsNeed: 4,
    competencyCount: 6,
    confidence: n === 1 ? 'High' : 'Low',
    missing,
    investigate: missing,
    // As assessment bands a claims-only row (AIV-P1-244): 10 points wide on a rubric of 6.
    band:
      backed === 0
        ? { from: Math.floor(upTo / 10) * 10, to: Math.floor(upTo / 10) * 10 + 9, width: 10, measured }
        : null,
    assessedAt,
  },
});
const nine = [
  scoredRow(1, 'Sara Al Qahtani', 68, 84, ['Product judgement']),
  scoredRow(2, 'Arjun Menon', 64, 76, ['Retrieval and evaluation']),
  scoredRow(3, 'Huda Al Mansoori', 61, 82, ['Retrieval and evaluation']),
  ...['Daniel Novak', 'Priya Nair', 'Omar Al Suwaidi', 'Maria Santos', 'Youssef Aziz'].map((name, i) =>
    scoredRow(i + 4, name, 50 - i * 5, 60, []),
  ),
  { id: 'a9', personId: 'p9', name: 'Huda Rahman', stage: 'new', score: null } satisfies CandidateRow,
];

// AIV-P1-165 §7: six CVs added, one assessed; each other row says where its CV is.
const SOURCE = '0190d4a2-0000-7000-8000-0000000000c3';
const unscored = (n: number, cv: NonNullable<CandidateRow['cv']>, fileName?: string): CandidateRow => ({
  id: `a${n}`,
  personId: `p${n}`,
  name: 'Unnamed applicant',
  stage: 'new',
  score: null,
  cv,
  ...(fileName && { fileName }),
});
const six = [
  scoredRow(1, 'Sara Al Qahtani', 68, 84, []),
  unscored(2, { state: 'reading', retry: null }, 'cv-a.pdf'),
  unscored(3, { state: 'unreadable', retry: null }, 'cv-b.pdf'),
  unscored(4, { state: 'failed', retry: { kind: 'cv', sourceId: SOURCE } }, 'cv-c.pdf'),
  unscored(5, { state: 'waiting', retry: null }, 'cv-d.pdf'),
  unscored(6, { state: 'assessing', retry: null }, 'cv-f.pdf'),
];

const showRanking = (rows: CandidateRow[], awaitingRubric = false, bulkActions: BulkActionId[] = []) =>
  render(
    <IntlProvider {...intl}>
      <Ranking
        canSendEvidence
        followUpPolicy={POLICY}
        jobId={JOB}
        awaitingRubric={awaitingRubric}
        rows={rows}
        bulkActions={bulkActions}
      />
    </IntlProvider>,
  );
const show = (view: RankingTableView) =>
  render(
    <IntlProvider {...intl}>
      <RankingTable view={view} />
    </IntlProvider>,
  );
const table = () => screen.getByRole('table', { name: 'Ranked candidates' });
const NO_BACKING =
  'No one has evidence backing a skill yet. They are grouped by what their CVs claim, which counts zero.';
// A claims-only band's header row (AIV-P1-244) has no cells: it is not a candidate's row.
const bodyRows = () =>
  within(table())
    .getAllByRole('row')
    .slice(1)
    .filter((row) => within(row).queryAllByRole('cell').length > 0);

describe('Scenario: The ranking for Senior AI Engineer', () => {
  // AIV-P1-263: Simple mode's table opens on match, verified and suggestion; the claim range stays in words.
  it('row 1 shows rank, name, stage, "68%" with "up to 84 if claims hold", verified and suggestion; the Columns menu adds the rest', async () => {
    showRanking(nine);
    expect(
      within(table())
        .getAllByRole('columnheader')
        .map((h) => h.textContent),
    ).toEqual(['#', 'Candidate', 'Match', 'Verified', 'Suggestion', 'Next action']);
    expect(bodyRows()[0]?.textContent).toBe(
      '1Sara Al QahtaniNew68%up to 84 if claims holdNot yet availableNeeds more evidenceNot yet available',
    );
    // AIV-P1-165 §9: the other columns are one click away, in the Columns menu.
    await userEvent.click(screen.getByText('Columns'));
    for (const name of ['At the needed level', 'Weight on Strong evidence', 'Missing critical evidence', 'Last scored'])
      await userEvent.click(screen.getByRole('checkbox', { name }));
    expect(
      within(table())
        .getAllByRole('columnheader')
        .map((h) => h.textContent),
    ).toEqual([
      '#',
      'Candidate',
      'Match',
      'Verified',
      'Suggestion',
      'At the needed level',
      'Weight on Strong evidence',
      'Missing critical evidence',
      'Last scored (Asia/Dubai)',
      'Next action',
    ]);
    expect(bodyRows()[0]?.textContent).toBe(
      '1Sara Al QahtaniNew68%up to 84 if claims holdNot yet availableNeeds more evidence4 of 660% or more1 competencyProduct judgement15 NovNot yet available',
    );
    // AIV-P1-043: the name opens the candidate's profile for this job.
    expect(within(table()).getByRole('link', { name: 'Sara Al Qahtani' }).getAttribute('href')).toBe(
      `/app/candidates/p1?job=${JOB}`,
    );
    // The match's accessible name is the full caption: backed, and up to if claims hold (AGENTS.md 1.6).
    expect(
      within(table()).getByRole('button', {
        name: '68% match, Sara Al Qahtani: 68 of 100 backed by evidence · up to 84 if claims hold. Show their skills',
      }),
    ).toBeTruthy();
  });

  // AIV-P1-165 §7: the footer counts every row, never "8 of 8 assessed" with a ninth row unscored.
  it('the first 7 rows show, the footer counts every row, and "Show all 9" lists everyone, the unscored last', async () => {
    showRanking(nine);
    expect(bodyRows()).toHaveLength(7);
    expect(
      screen.getByText('8 of 9 assessed. Ranking orders your attention. Nobody is rejected automatically.'),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Show all 9' }));
    expect(bodyRows()).toHaveLength(9);
    // One cell says it, not one "Not yet available" in every column (AIV-P1-165 §9).
    expect(bodyRows()[8]?.textContent).toBe('Huda RahmanNewNot yet scoredNot yet available');
    expect(screen.queryByRole('button', { name: /^Show all/ })).toBeNull();
  });

  it('a score with no open claims reads only its backed value', async () => {
    showRanking([scoredRow(1, 'Sara Al Qahtani', 72, 72, [])]);
    expect(
      within(table()).getByRole('button', {
        name: '72% match, Sara Al Qahtani: 72 of 100 backed by evidence. Show their skills',
      }),
    ).toBeTruthy();
    expect(bodyRows()[0]?.textContent).not.toContain('up to');
    await userEvent.click(screen.getByText('Columns'));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Missing critical evidence' }));
    expect(bodyRows()[0]?.textContent).toContain('None');
  });
});

const withReason = (row: CandidateRow, claim: boolean): CandidateRow =>
  row.score
    ? {
        ...row,
        score: { ...row.score, reason: { competency: 'Evaluation design', itemId: 'item-7', level: 4, claim } },
      }
    : row;

// AIV-P1-256: one status line under the stage line, the shared StatusBadge (icon, words, colour).
const withGlance = (
  row: CandidateRow,
  glance: NonNullable<NonNullable<CandidateRow['score']>['glance']>,
): CandidateRow => (row.score ? { ...row, score: { ...row.score, glance } } : row);
const onPaper = { key: 'onPaper', meets: 0, count: 8, status: 'informational' } as const;

describe('AIV-P1-165 §9: reasons, one cell before scoring, shortcuts and counts that open', () => {
  it('Scenario: Each row gives a one-line cited reason, linking to the evidence item on the profile', () => {
    showRanking([withReason(scoredRow(1, 'Sara Al Qahtani', 68, 84, []), false)]);
    expect(bodyRows()[0]?.textContent).toContain(
      'Largest part of the evidence score: Evaluation design, proven at 4 of 5.',
    );
    expect(screen.getByRole('link', { name: 'Evaluation design' }).getAttribute('href')).toBe(
      `/app/candidates/p1?job=${JOB}#evidence-item-7`,
    );
    expect(screen.queryByText('Claim, not yet shown in work')).toBeNull();
  });

  // SAFETY: mutation check: the claim tag and the claim wording removed from ReasonLine -> this test failed.
  it('labels a claim in that line a claim, and says it counts 0', () => {
    showRanking([withReason(scoredRow(1, 'Maria Santos', 0, 60, []), true)]);
    const cell = within(bodyRows()[0] as HTMLElement).getAllByRole('cell')[1];
    expect(cell?.textContent).toBe(
      'Maria SantosNewClaim, not yet shown in workNo work inspected yet. Largest claim: Evaluation design, claimed at 4 of 5. A claim counts 0.',
    );
  });

  // SAFETY: mutation check: `claimShort` used without the claim's own wording ("A claim counts 0." dropped from
  // `claimLevel`) -> this test failed: under the status the line still calls it a claim (AGENTS.md 1.6).
  // AIV-P1-263: the suggestion column carries the status; an "on paper" row's reason line still drops the lead.
  it('Scenario: an "on paper" row needs more evidence, and its reason line drops the repeated lead', () => {
    showRanking([withGlance(withReason(scoredRow(1, 'Kristine Dela Cruz', 0, 47, []), true), onPaper)]);
    const cell = within(bodyRows()[0] as HTMLElement).getAllByRole('cell')[1] as HTMLElement;
    expect(cell.textContent).toBe(
      'Kristine Dela CruzNewLargest claim: Evaluation design, claimed at 4 of 5. A claim counts 0.',
    );
    expect(cell.querySelector('mark')).toBeNull();
    expect(within(cell).getByRole('link', { name: 'Evaluation design' }).getAttribute('href')).toBe(
      `/app/candidates/p1?job=${JOB}#evidence-item-7`,
    );
    expect(bodyRows()[0]?.textContent).toContain('Needs more evidence');
  });

  // The Gherkin's thresholds, on the table: an icon and words, "Interview" supported and never a warning colour.
  it.each([
    [82, 59, 'Interview', 'ok'],
    [75, 30, 'Verify first', 'info'],
    [55, 30, 'Maybe', 'info'],
    [28, 5, 'Needs more evidence', 'info'],
  ] as const)('Scenario Outline: match %i, verified %i reads "%s"', (backed, verified, words, tone) => {
    const row = scoredRow(1, 'Hessa Al Mazrouei', backed, 95, []);
    showRanking([{ ...row, score: { ...(row.score as NonNullable<CandidateRow['score']>), verifiedScore: verified } }]);
    const status = within(table()).getByText(words);
    expect(status.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(status.className).toContain(`text-${tone}-text`);
    expect(screen.queryByText('Unlikely fit')).toBeNull();
  });

  it('Scenario: No suggestion before there is a result', () => {
    showRanking(six);
    for (const row of bodyRows().slice(1))
      expect(within(row).queryByText(/^(Interview|Verify first|Maybe|Needs more evidence)$/)).toBeNull();
  });

  it('Scenario: Before scoring, one cell: an unscored row says where its CV is and nothing else', () => {
    showRanking(six);
    expect(bodyRows()[5]?.textContent).toBe('Name not read yetcv-f.pdfNewAssessing the evidence…');
    for (const row of bodyRows().slice(1)) expect(row.textContent).not.toContain('Not yet available');
  });

  it('Scenario: "Compare top 3" opens Compare with the top three, for a member who may compare', () => {
    showRanking(nine, false, ['compare']);
    expect(screen.getByRole('link', { name: 'Compare top 3' }).getAttribute('href')).toBe(
      `/app/jobs/${JOB}/compare?ids=p1,p2,p3`,
    );
    cleanup();
    showRanking(nine);
    expect(screen.queryByRole('link', { name: 'Compare top 3' })).toBeNull();
    cleanup();
    showRanking(nine.slice(0, 2), false, ['compare']);
    expect(screen.queryByRole('link', { name: 'Compare top 3' })).toBeNull();
  });

  it('Scenario: "Missing critical evidence" shows a count that expands to the missing competencies', async () => {
    showRanking([scoredRow(1, 'Sara Al Qahtani', 68, 84, ['Product judgement', 'Retrieval and evaluation'])]);
    await userEvent.click(screen.getByText('Columns'));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Missing critical evidence' }));
    const count = within(table()).getByText('2 competencies');
    const details = count.closest('details');
    expect(details?.open).toBe(false);
    await userEvent.click(count);
    expect(details?.open).toBe(true);
    expect(
      within(details as HTMLElement)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['Product judgement', 'Retrieval and evaluation']);
  });

  it('Scenario: The Columns menu closes with Escape, and focus returns to "Columns"', async () => {
    showRanking(nine);
    const button = screen.getByText('Columns');
    await userEvent.click(button);
    const menu = button.closest('details');
    expect(menu?.open).toBe(true);
    screen.getByRole('checkbox', { name: 'Next action' }).focus();
    await userEvent.keyboard('{Escape}');
    expect(menu?.open).toBe(false);
    expect(document.activeElement).toBe(button);
  });
});

describe('Scenario: Filter by missing evidence', () => {
  it('"Retrieval and evaluation" lists Arjun and Huda, and Sara is not listed', async () => {
    showRanking(nine);
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Missing evidence' }),
      'Missing evidence: Retrieval and evaluation',
    );
    expect(bodyRows().map((r) => within(r).getAllByRole('cell')[1]?.textContent)).toEqual([
      'Arjun MenonNew',
      'Huda Al MansooriNew',
    ]);
  });

  // AIV-P1-278 "Every competency is in the Missing-evidence filter".
  it('lists every competency of the approved scoring guide, and a non-mandatory one below its need still matches', async () => {
    const names = ['Product judgement', 'Retrieval and evaluation', 'LLM systems in production', 'Arabic NLP'];
    const huda = scoredRow(1, 'Huda Al Mansoori', 40, 60, []);
    const rows = [
      {
        ...huda,
        score: huda.score && {
          ...huda.score,
          skills: [{ name: 'Arabic NLP', proven: 1, claimed: 1, levelNeeded: 3, weightPercent: 10 }],
        },
      },
    ];
    render(
      <IntlProvider {...intl}>
        <Ranking
          canSendEvidence
          followUpPolicy={POLICY}
          jobId={JOB}
          awaitingRubric={false}
          rows={rows}
          bulkActions={[]}
          competencies={names}
        />
      </IntlProvider>,
    );
    const filter = screen.getByRole('combobox', { name: 'Missing evidence' });
    expect(
      within(filter)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Missing evidence: any', ...names.map((name) => `Missing evidence: ${name}`)]);
    await userEvent.selectOptions(filter, 'Missing evidence: Arabic NLP');
    expect(bodyRows()).toHaveLength(1);
  });

  it('search narrows by name, and no match says so', async () => {
    showRanking(nine);
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search candidates' }), 'zzz');
    expect(within(table()).getByText('No candidates match these filters.')).toBeTruthy();
  });

  // mutation check: `filtered` forced to false in the controller -> this test failed ("No one is assessed yet.")
  it('under a search the footer counts the matching rows and says so, never "No one is assessed"', async () => {
    showRanking(nine);
    const search = screen.getByRole('searchbox', { name: 'Search candidates' });
    await userEvent.type(search, 'Rahman');
    expect(screen.getByText(/^None of these is assessed yet\. Ranking orders your attention/)).toBeTruthy();
    await userEvent.clear(search);
    await userEvent.type(search, 'Sara');
    expect(screen.getByText(/^1 of 1 that match are assessed\./)).toBeTruthy();
  });

  it('the Columns menu hides a column and shows it again', async () => {
    showRanking(nine);
    await userEvent.click(screen.getByText('Columns'));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Next action' }));
    expect(within(table()).queryByRole('columnheader', { name: 'Next action' })).toBeNull();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Next action' }));
    expect(within(table()).getByRole('columnheader', { name: 'Next action' })).toBeTruthy();
  });
});

describe('Scenario: Job without an approved scoring guide', () => {
  it('says "Starts after scoring guide approval" with a link "Send scoring guide for approval" to the scoring guide, and keeps applicants listed', () => {
    showRanking([{ id: 'a9', personId: 'p9', name: 'Huda Rahman', stage: 'new', score: null }], true);
    expect(screen.getByText('Starts after scoring guide approval')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Send scoring guide for approval' }).getAttribute('href')).toBe(
      `/app/jobs/${JOB}/rubric`,
    );
    expect(bodyRows()[0]?.textContent).toMatch(/^Huda Rahman/);
    expect(screen.getByText(/^No one is assessed yet\. Ranking orders your attention/)).toBeTruthy();
  });
});

describe('Scenario: When every evidence score is 0, one plain banner says so (AIV-P1-165 §9)', () => {
  it('shows the banner and the claims order, and lists every candidate, none hidden', () => {
    showRanking([
      scoredRow(1, 'Daniel Novak', 0, 78, []),
      scoredRow(2, 'Priya Nair', 0, 77, []),
      { id: 'a9', personId: 'p9', name: 'Maria Santos', stage: 'new', score: null },
    ]);
    expect(
      screen.getAllByText(
        'No one has evidence backing a skill yet. They are grouped by what their CVs claim, which counts zero.',
      ),
    ).toHaveLength(1);
    expect(screen.getByText('Not verified')).toBeTruthy();
    expect(screen.getByText(/^Grouped by the "up to" score, which rests on claims/)).toBeTruthy();
    expect(screen.queryByText(/^Ranked by evidence score/)).toBeNull();
    const names = ['Daniel Novak', 'Priya Nair', 'Maria Santos'];
    expect(bodyRows().map((row) => names.find((name) => row.textContent?.includes(name)))).toEqual(names);
  });

  it('states the bands in the intro', () => {
    showRanking([scoredRow(1, 'Daniel Novak', 0, 78, [])]);
    expect(
      screen.getByText(
        'Grouped by the "up to" score, which rests on claims, in bands of 10 points, then by who applied first. Every candidate stays in the list.',
      ),
    ).toBeTruthy();
  });

  it('shows no banner once anyone has an evidence score', () => {
    showRanking([scoredRow(1, 'Daniel Novak', 55, 78, []), scoredRow(2, 'Priya Nair', 0, 77, [])]);
    expect(screen.queryByText(/^No one has evidence backing a skill yet/)).toBeNull();
    expect(screen.getByText(/^Ranked by evidence score:/)).toBeTruthy();
  });
});

const disclosure = () => screen.getByText('How this is ordered').closest('details') as HTMLDetailsElement;
/** The one line: everything beside the disclosure, which is closed. */
const line = () =>
  [...(disclosure().parentElement?.children ?? [])].filter((el) => el !== disclosure()).map((el) => el.textContent);

describe('One line of explanation, the detail behind "How this is ordered" (AIV-P1-255)', () => {
  const SHORT = 'Ranked by evidence score: only inspected work counts. A claim counts 0.';
  const BASIS = 'Evidence scores and needed levels met are counted from inspected work.';

  // SAFETY: mutation check: removed the ValueBasis from the one-line explanation -> both tests below failed
  // (the line had no "Observed").
  it('nobody inspected yet: "Not verified", its sentence and "Observed" stay visible with the disclosure closed', async () => {
    showRanking([scoredRow(1, 'Daniel Novak', 0, 78, []), scoredRow(2, 'Priya Nair', 0, 77, [])]);
    expect(disclosure().open).toBe(false);
    expect(line()).toEqual([
      'Not verified',
      'No one has evidence backing a skill yet. They are grouped by what their CVs claim, which counts zero.',
      'Observed',
    ]);
    // Moved, not cut (AGENTS.md 1.5, 1.7): the order, the band rule with its own marker, and the scores' basis.
    expect([...disclosure().querySelectorAll('p')].map((p) => p.textContent)).toEqual([
      'Grouped by the "up to" score, which rests on claims, in bands of 10 points, then by who applied first. Every candidate stays in the list.',
      'Observed Candidates with only claims are grouped in bands of 10 points of the "up to" score: that is how far the score moved when the same CV was read again (measured 4 Dec 2026). Within a band, candidates are listed in the order they applied.',
      BASIS,
    ]);
    await userEvent.click(screen.getByText('How this is ordered'));
    expect(disclosure().open).toBe(true);
  });

  it('with backed evidence: the short intro and "Observed", the full intro and the basis in the disclosure', () => {
    showRanking([scoredRow(1, 'Hessa Al Mazrouei', 35, 85, [])]);
    expect(disclosure().open).toBe(false);
    expect(line()).toEqual([SHORT, 'Observed']);
    expect([...disclosure().querySelectorAll('p')].map((p) => p.textContent)).toEqual([
      'Ranked by evidence score, out of 100: only work that can be inspected counts. The striped part of each bar is what still rests on claims, things a CV says that no work shows yet. A claim counts 0.',
      BASIS,
    ]);
    // The line under the filters is gone: the basis sentence is on the page once.
    expect(screen.getAllByText(BASIS)).toHaveLength(1);
  });
});

const at = (rank: number, row: CandidateRow): CandidateRow => ({
  ...row,
  score: row.score && { ...row.score, rank },
});
const tied = (row: CandidateRow): CandidateRow => ({ ...row, score: row.score && { ...row.score, tiedTo: 4 } });

describe('Claims-only candidates in tied bands of the "up to" score (AIV-P1-244)', () => {
  // As toCandidateRows hands them over: assessment's order, every row of a shared band on its first and last positions.
  const banded = [
    scoredRow(1, 'Hessa Al Mazrouei', 72, 85, []),
    tied(at(2, scoredRow(2, 'Kristine Dela Cruz', 0, 47, []))),
    tied(at(2, scoredRow(3, 'Noura Al Ketbi', 0, 41, []))),
    tied(at(2, scoredRow(4, 'Imran Qureshi', 0, 49, []))),
    scoredRow(5, 'Lukas Schmidt', 0, 12, []),
  ];

  it("heads each band with one row-group header, gives its rows the band's #, and keeps each score", () => {
    showRanking(banded);
    const bodies = within(table()).getAllByRole('rowgroup').slice(1);
    expect(bodies.map((body) => within(body).queryByRole('rowheader')?.textContent ?? null)).toEqual([
      null,
      'Claims only · up to 40–49',
      'Claims only · up to 10–19',
    ]);
    expect(
      within(bodies[1] as HTMLElement)
        .getByRole('rowheader')
        .getAttribute('scope'),
    ).toBe('rowgroup');
    const names = ['Hessa Al Mazrouei', 'Kristine Dela Cruz', 'Noura Al Ketbi', 'Imran Qureshi', 'Lukas Schmidt'];
    const people = bodyRows();
    expect(people.map((row) => names.find((name) => row.textContent?.includes(name)))).toEqual(names);
    // AIV-P1-277: a shared band reads "Tied #2–4" and its range, never one rank or an exact "up to" its order contradicts.
    expect(people.map((row) => within(row).getAllByRole('cell')[0]?.textContent)).toEqual([
      '1',
      'Tied #2–4',
      'Tied #2–4',
      'Tied #2–4',
      'Claims only',
    ]);
    expect(people[1]?.textContent).toContain('up to 40–49 if claims hold');
    expect(people[1]?.textContent).not.toContain('up to 47');
    expect(people[0]?.textContent).toContain('up to 85 if claims hold');
  });

  it('states the band width and its basis, "Observed", under "How this is ordered"', () => {
    showRanking(banded);
    const rule = screen.getByText(/^Candidates with only claims are grouped in bands of 10 points/);
    expect(rule.textContent).toBe(
      'Observed Candidates with only claims are grouped in bands of 10 points of the "up to" score: that is how far the score moved when the same CV was read again (measured 4 Dec 2026). Within a band, candidates are listed in the order they applied.',
    );
  });

  it('states no band when every backed score is above 0', () => {
    showRanking([scoredRow(1, 'Hessa Al Mazrouei', 72, 85, [])]);
    expect(screen.queryByText(/^Candidates with only claims/)).toBeNull();
    expect(within(table()).queryAllByRole('rowheader')).toHaveLength(0);
  });
});

describe('Scenario: Empty, loading and error', () => {
  it('a job with no applicants says how ranking starts, with no filters or footer', () => {
    showRanking([]);
    expect(screen.getByText(/^No ranking yet\./)).toBeTruthy();
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.queryByText(/nobody is rejected automatically/)).toBeNull();
  });

  it('a slow read shows skeleton rows', () => {
    show({ status: 'loading' });
    expect(table().getAttribute('aria-busy')).toBe('true');
    expect(screen.getByRole('status').textContent).toBe('Loading the ranking…');
  });

  it('a failed read says "We could not load the ranking. Try again." and retries', async () => {
    const onRetry = vi.fn();
    show({ status: 'error', onRetry });
    expect(screen.getByRole('alert').textContent).toBe('We could not load the ranking. Try again.');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});

const OMAR_1 = '0190d4a2-0000-7000-8000-0000000000a1';
const OMAR_2 = '0190d4a2-0000-7000-8000-0000000000a2';
const MERGE = '0190d4a2-0000-7000-8000-0000000000b1';
const possibleOmar: RowDuplicates = {
  personId: OMAR_2,
  mergedCount: 0,
  undo: null,
  possible: {
    personId: OMAR_1,
    name: 'Omar Al Suwaidi',
    reason: 'same_name',
    survivor: {
      name: 'Omar Al Suwaidi',
      applications: [{ job: 'Staff Backend Engineer', stage: 'in_process', sources: ['linkedin'], keepsStage: null }],
      evidenceSources: 2,
    },
    merged: {
      name: 'Omar Alsuwaidi',
      applications: [
        { job: 'Senior AI Engineer', stage: 'new', sources: ['email'], keepsStage: null },
        { job: 'Staff Backend Engineer', stage: 'new', sources: ['whatsapp'], keepsStage: 'in_process' },
      ],
      evidenceSources: 1,
    },
  },
};
const omarRow: CandidateRow = {
  id: 'a20',
  personId: OMAR_2,
  name: 'Omar Alsuwaidi',
  stage: 'new',
  score: null,
  duplicates: possibleOmar,
};

describe('Scenario: A likely duplicate needs a person (AIV-P1-018)', () => {
  it('the row shows "Possible duplicate of Omar Al Suwaidi." with "Merge?", and nothing is sent', () => {
    showRanking([omarRow]);
    expect(bodyRows()[0]?.textContent).toContain('Possible duplicate of Omar Al Suwaidi.Merge?');
    expect(fake.merge).not.toHaveBeenCalled();
  });

  it('rows without duplicates, and viewers who get none, show no prompt', () => {
    showRanking(nine);
    expect(screen.queryByText(/Possible duplicate/)).toBeNull();
    expect(screen.queryByText(/duplicates? merged/)).toBeNull();
  });
});

describe('Scenario: Merge preview', () => {
  // SAFETY: mutation check: dropped confirmDisabled from the merge card -> this test failed (Merge pressed with no reason)
  it('"Merge?" previews the applications, their stages, sources and evidence that combine and "Nothing is deleted"; Confirm sends the reason', async () => {
    fake.merge.mockResolvedValue({ ok: true });
    showRanking([omarRow]);
    await userEvent.click(screen.getByRole('button', { name: 'Merge?' }));
    const dialog = screen.getByRole('dialog', { name: 'Preview: merge Omar Alsuwaidi into Omar Al Suwaidi' });
    expect(dialog.textContent).toContain('Same name on both records.');
    expect(dialog.textContent).toContain(
      'Omar Al Suwaidi (stays)Staff Backend EngineerStage: In processLinkedIn2 evidence sources',
    );
    // A job both applied to keeps one application, at the stage of the one that stays.
    expect(dialog.textContent).toContain(
      'Omar Alsuwaidi (merged in)Senior AI EngineerStage: NewEmailStaff Backend EngineerStage: New. Both applied to ' +
        'this job: the applications combine at the stage of the one that stays, In process.WhatsApp1 evidence source',
    );
    expect(dialog.textContent).toContain('Nothing is deleted.');
    expect(dialog.textContent).toContain('Nothing changes until you confirm.');
    const confirm = within(dialog).getByRole('button', { name: 'Merge' });
    await userEvent.click(confirm);
    expect(fake.merge).not.toHaveBeenCalled();
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Reason, recorded in the audit log' }), 'Same CV');
    await userEvent.click(confirm);
    expect(fake.merge).toHaveBeenCalledExactlyOnceWith({ survivorId: OMAR_1, mergedId: OMAR_2, reason: 'Same CV' });
    expect(fake.refresh).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('Merged. Both records are now one candidate.')).toBeTruthy();
  });

  it('a refused merge says nothing was changed and keeps the preview open', async () => {
    fake.merge.mockResolvedValue({ ok: false, error: 'refused' });
    showRanking([omarRow]);
    await userEvent.click(screen.getByRole('button', { name: 'Merge?' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Reason, recorded in the audit log' }), 'Same CV');
    await userEvent.click(screen.getByRole('button', { name: 'Merge' }));
    expect(screen.getByRole('alert').textContent).toBe('That did not go through. Nothing was changed. Try again.');
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});

const sneha = (undo: RowDuplicates['undo']): CandidateRow => ({
  id: 'a30',
  personId: OMAR_1,
  name: 'Sneha Iyer',
  stage: 'new',
  score: null,
  duplicates: { personId: OMAR_1, mergedCount: 2, undo, possible: null },
});

describe('Scenario: Exact duplicates merged, and undo for admins', () => {
  it('the row shows "2 duplicates merged"; with no undo to offer there is no "Undo merge"', () => {
    showRanking([sneha(null)]);
    expect(bodyRows()[0]?.textContent).toContain('2 duplicates merged');
    expect(screen.queryByRole('button', { name: 'Undo merge' })).toBeNull();
  });

  it('an admin undoes the newest merge with a reason, after the preview', async () => {
    fake.undo.mockResolvedValue({ ok: true });
    showRanking([sneha({ mergeId: MERGE, name: 'Sneha Iyer' })]);
    await userEvent.click(screen.getByRole('button', { name: 'Undo merge' }));
    const dialog = screen.getByRole('dialog', { name: 'Preview: undo the merge of Sneha Iyer' });
    expect(dialog.textContent).toContain('Sneha Iyer becomes a separate candidate again');
    await userEvent.type(within(dialog).getByRole('textbox'), 'Two different people');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Undo merge' }));
    expect(fake.undo).toHaveBeenCalledExactlyOnceWith({ mergeId: MERGE, reason: 'Two different people' });
    expect(screen.getByText('Merge undone. Both people are separate again.')).toBeTruthy();
  });
});

// AIV-P1-036: a recruiter the server allows Compare.
const selectable = () => showRanking(nine, false, ['compare']);
const pick = (name: string) => userEvent.click(screen.getByRole('checkbox', { name: `Select ${name}` }));
const bar = () => screen.getByRole('region', { name: 'Bulk actions' });

describe('Scenario: Compare three (AIV-P1-036)', () => {
  it('three ticked rows show "3 selected", and "Compare" opens the comparison with those three person ids', async () => {
    selectable();
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).toBeNull();
    for (const name of ['Huda Al Mansoori', 'Sara Al Qahtani', 'Arjun Menon']) await pick(name);
    expect(within(bar()).getByRole('status').textContent).toBe('3 selected');
    expect(bar().textContent).toContain('Bulk actions always show a preview first.');
    // The selection is in the URL as opaque application ids; the comparison gets the person ids in rank order.
    expect(new URLSearchParams(window.location.search).get('selected')?.split(',').toSorted()).toEqual([
      'a1',
      'a2',
      'a3',
    ]);
    await userEvent.click(within(bar()).getByRole('button', { name: 'Compare' }));
    expect(fake.push).toHaveBeenCalledExactlyOnceWith(`/app/jobs/${JOB}/compare?ids=p1,p2,p3`);
  });

  it('the selection survives a filter and "Show all", and the bar says how many selected rows are not shown', async () => {
    selectable();
    await pick('Sara Al Qahtani');
    await pick('Arjun Menon');
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search candidates' }), 'Sara');
    expect(within(bar()).getByRole('status').textContent).toBe('2 selected · 1 not shown in the table');
    await userEvent.clear(screen.getByRole('searchbox', { name: 'Search candidates' }));
    await userEvent.click(screen.getByRole('button', { name: 'Show all 9' }));
    expect(within(bar()).getByRole('status').textContent).toBe('2 selected');
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Select Arjun Menon' }).checked).toBe(true);
  });

  it('a selection in the URL is restored, and ids that are not rows of this job are ignored', () => {
    replaceState(null, '', '/?selected=a2,not-a-row,a1');
    selectable();
    expect(within(bar()).getByRole('status').textContent).toBe('2 selected');
  });

  // AIV-P1-149. SAFETY: mutation check: read the selection from useSearchParams() on every render -> this test failed
  it('the URL is only a mirror: what useSearchParams says after the first render does not undo a tick', async () => {
    selectable();
    await pick('Sara Al Qahtani');
    expect(window.location.search).toBe('?selected=a1');
    window.history.replaceState(null, '', '/');
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Select Sara Al Qahtani' }).checked).toBe(true);
    expect(within(bar()).getByRole('status').textContent).toBe('1 selected');
  });
});

// AIV-P1-047: any number the recruiter ticks, from two (owner decision 26 Nov 2026); the upper limit of ten is
// selection.test.ts's.
describe('Scenario: Compare takes two or more (AIV-P1-036, AIV-P1-047)', () => {
  it('with one selected "Compare" is disabled and reads "Choose 2 or more to compare"; with four it opens all four', async () => {
    selectable();
    await pick('Sara Al Qahtani');
    const one = within(bar()).getByRole<HTMLButtonElement>('button', { name: 'Choose 2 or more to compare' });
    expect(one.disabled).toBe(true);
    await userEvent.click(one);
    expect(fake.push).not.toHaveBeenCalled();
    for (const name of ['Arjun Menon', 'Huda Al Mansoori', 'Daniel Novak']) await pick(name);
    expect(within(bar()).getByRole('status').textContent).toBe('4 selected');
    await userEvent.click(within(bar()).getByRole('button', { name: 'Compare' }));
    expect(fake.push).toHaveBeenCalledExactlyOnceWith(`/app/jobs/${JOB}/compare?ids=p1,p2,p3,p4`);
  });
});

describe('Scenario: Interviewers cannot act in bulk (AIV-P1-036)', () => {
  it('a member the server gives no bulk action sees no checkboxes and no bar, even with a selection in the URL', () => {
    replaceState(null, '', '/?selected=a1,a2');
    showRanking(nine);
    expect(within(table()).queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).toBeNull();
  });
});

// AIV-P1-036 with AIV-P1-038/039: the shared evidence request preview for the selection. The server actions are faked;
// the send's authorisation, outbox and audit are in features/evidence-requests/services/evidenceRequest.test.ts.
const requestable = (canSendEvidence = true, rows = nine) =>
  render(
    <IntlProvider {...intl}>
      <Ranking
        canSendEvidence={canSendEvidence}
        followUpPolicy={POLICY}
        jobId={JOB}
        jobTitle="Senior AI Engineer"
        awaitingRubric={false}
        rows={rows}
        bulkActions={['requestEvidence', 'addToPack']}
      />
    </IntlProvider>,
  );
const drafted = ({ candidateId }: { candidateId: string }) =>
  Promise.resolve({
    status: 'ready',
    draft: {
      requestId: `r-${candidateId}`,
      saved: null,
      claims: ['Cut the cost per request by 40%.'],
      drafted: { phrases: ['the cost-per-request reduction'], examples: ['a dashboard export'] },
      listedProfile: false,
    },
  });

describe('Scenario: Request evidence previews first (AIV-P1-036)', () => {
  // SAFETY: mutation check: called onSend from the bar's onPreview -> this test failed (sent before the confirm)
  it('three selected open "Preview: evidence requests to 3 people", "Not sent yet"; only "Send 3 requests" sends', async () => {
    fake.openRequest.mockImplementation(drafted);
    fake.sendRequests.mockResolvedValue({ status: 'sent', count: 3 });
    requestable();
    for (const name of ['Sara Al Qahtani', 'Arjun Menon', 'Huda Al Mansoori']) await pick(name);
    await userEvent.click(within(bar()).getByRole('button', { name: 'Request evidence' }));
    const card = await screen.findByRole('region', { name: 'Preview: evidence requests to 3 people' });
    expect(within(card).getByText('Not sent yet')).toBeTruthy();
    // One draft per selected person, by person id: the drafts are theirs, not the application's.
    expect(fake.openRequest.mock.calls.map(([input]) => input.candidateId).toSorted()).toEqual(['p1', 'p2', 'p3']);
    expect(fake.sendRequests).not.toHaveBeenCalled();
    await userEvent.click(within(card).getByRole('button', { name: 'Send 3 requests' }));
    expect(fake.sendRequests).toHaveBeenCalledExactlyOnceWith({
      requests: ['r-p1', 'r-p2', 'r-p3'].map((requestId) => expect.objectContaining({ requestId })),
      followUp: true,
    });
    expect(
      await screen.findByText('3 evidence requests sent. My desk will tell you if anyone goes quiet.'),
    ).toBeTruthy();
    // As after the other bulk actions, the rows just sent to are no longer selected.
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).toBeNull();
  });

  it('someone the preview leaves out is named with why; a failed draft is not "nothing to ask"', async () => {
    fake.openRequest.mockImplementation(({ candidateId }: { candidateId: string }) =>
      candidateId === 'p2'
        ? Promise.resolve({ status: 'alreadySent' })
        : candidateId === 'p3'
          ? Promise.reject(new Error('offline'))
          : drafted({ candidateId }),
    );
    requestable();
    for (const name of ['Sara Al Qahtani', 'Arjun Menon', 'Huda Al Mansoori']) await pick(name);
    await userEvent.click(within(bar()).getByRole('button', { name: 'Request evidence' }));
    const card = await screen.findByRole('region', { name: 'Preview: evidence request to Sara Al Qahtani' });
    expect(card.textContent).toContain(
      'Not included: Arjun Menon (asked already) and Huda Al Mansoori (the request could not be drafted).',
    );
  });

  it('past ten selected, "Request evidence" is disabled with its reason', async () => {
    // Eighteen rows: the cast twice, each copy its own application and person.
    requestable(true, [...nine, ...nine.map((row) => ({ ...row, id: `${row.id}b`, personId: `${row.personId}b` }))]);
    await userEvent.click(screen.getByRole('button', { name: 'Show all 18' }));
    await userEvent.click(within(table()).getByRole('checkbox', { name: 'Select all 18 shown' }));
    const button = within(bar()).getByRole<HTMLButtonElement>('button', {
      name: 'Request evidence from up to 10 at a time',
    });
    expect(button.disabled).toBe(true);
    await userEvent.click(button);
    expect(fake.openRequest).not.toHaveBeenCalled();
  });

  it('Cancel sends nothing, and opening another preview closes this one', async () => {
    fake.openRequest.mockImplementation(drafted);
    requestable();
    for (const name of ['Sara Al Qahtani', 'Arjun Menon']) await pick(name);
    await userEvent.click(within(bar()).getByRole('button', { name: 'Request evidence' }));
    await screen.findByRole('region', { name: 'Preview: evidence requests to 2 people' });
    await userEvent.click(within(bar()).getByRole('button', { name: 'Add to decision pack' }));
    expect(screen.queryByRole('region', { name: 'Preview: evidence requests to 2 people' })).toBeNull();
    await userEvent.click(within(bar()).getByRole('button', { name: 'Request evidence' }));
    await userEvent.click(
      within(await screen.findByRole('region', { name: /^Preview: evidence request/ })).getByRole('button', {
        name: 'Cancel',
      }),
    );
    expect(screen.queryByRole('region', { name: /^Preview: evidence request/ })).toBeNull();
    expect(fake.sendRequests).not.toHaveBeenCalled();
  });

  it('with sending off (the pilot) the bulk send stays disabled and says nothing leaves Credalent', async () => {
    fake.openRequest.mockImplementation(drafted);
    requestable(false);
    for (const name of ['Sara Al Qahtani', 'Arjun Menon']) await pick(name);
    await userEvent.click(within(bar()).getByRole('button', { name: 'Request evidence' }));
    const card = await screen.findByRole('region', { name: 'Preview: evidence requests to 2 people' });
    expect(within(card).getByRole<HTMLButtonElement>('button', { name: 'Send 2 requests' }).disabled).toBe(true);
    expect(card.textContent).toContain('nothing leaves Credalent');
  });
});

// AIV-P1-114: a recruiter chooses who to interview, after a preview. The server action is faked: these tests check what
// is shown and sent; the stage, interview and audit writes are in tests/integration/src/choose-for-interview.test.ts.
const choosable = (rows = nine) => showRanking(rows, false, ['chooseForInterview']);
const preview = () => screen.getByRole('region', { name: /^Preview: / });

describe('Scenario: Preview, then confirm (AIV-P1-114)', () => {
  // SAFETY: mutation check: dropped `|| !view.reasonValid` from confirmDisabled -> this test failed (sent with no reason)
  it('shows each person with their scores and gaps, round, interviewer and reason; only Confirm sends, with the reason', async () => {
    fake.choose.mockResolvedValue({ ok: true, chosen: 2 });
    choosable();
    await pick('Sara Al Qahtani');
    await pick('Arjun Menon');
    // Compare is not offered: its flag is off.
    expect(within(bar()).queryByRole('button', { name: /compare/i })).toBeNull();
    await userEvent.click(within(bar()).getByRole('button', { name: 'Choose for interview' }));
    expect(within(preview()).getByRole('heading').textContent).toBe('Preview: 2 people chosen for interview');
    const text = preview().textContent;
    expect(
      within(preview()).getByRole('img', { name: '68 of 100 backed by evidence · up to 84 if claims hold' }),
    ).toBeTruthy();
    expect(text).toContain('To investigate: Product judgement');
    expect(text).toContain('To investigate: Retrieval and evaluation');
    expect(text).toContain('Round 1');
    expect(text).not.toContain('structured screen');
    expect(text).toContain('Interviewer: You');
    expect(text).toContain('Nobody is contacted');
    expect(text).toContain('Nothing changes until you confirm.');
    const reason = within(preview()).getByRole<HTMLTextAreaElement>('textbox', { name: 'Reason' });
    expect(reason.value).toBe('First shortlist');
    // Focus moves into the preview, so the keyboard path continues there.
    expect(document.activeElement).toBe(reason);
    expect(fake.choose).not.toHaveBeenCalled();

    await userEvent.clear(reason);
    expect(preview().textContent).toContain('Give a reason for this choice');
    const confirm = within(preview()).getByRole<HTMLButtonElement>('button', { name: 'Choose 2 for interview' });
    expect(confirm.disabled).toBe(true);
    await userEvent.click(confirm);
    expect(fake.choose).not.toHaveBeenCalled();

    await userEvent.type(reason, 'First shortlist');
    await userEvent.click(confirm);
    expect(fake.choose).toHaveBeenCalledExactlyOnceWith({
      jobId: JOB,
      applicationIds: ['a1', 'a2'],
      reason: 'First shortlist',
    });
    // The action's revalidatePath returns the new rows; no refresh beside it (AIV-P1-171).
    expect(fake.refresh).not.toHaveBeenCalled();
    expect(screen.queryByRole('region', { name: /^Preview: / })).toBeNull();
    expect(screen.getByText(/2 people chosen for interview\. They are on the Interviews page/)).toBeTruthy();
    // The selection is cleared for good: no bar, no ticked row, nothing in the URL (AIV-P1-149).
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).toBeNull();
    expect(within(table()).queryAllByRole('checkbox', { checked: true })).toEqual([]);
    expect(new URLSearchParams(window.location.search).get('selected')).toBeNull();
  });
});

describe('Scenario: "Invite all 3" from My desk is a preview first (AIV-P1-266)', () => {
  it('opens the choose preview for the linked applications, in rank order; nothing is sent before Confirm', async () => {
    fake.choose.mockResolvedValue({ ok: true, chosen: 3 });
    // An id not on this job's ranking is dropped, never chosen.
    replaceState(null, '', '/?invite=a3,a1,a2,a404');
    choosable();
    expect(within(preview()).getByRole('heading').textContent).toBe('Preview: 3 people chosen for interview');
    expect(preview().textContent).toContain('Nothing changes until you confirm.');
    expect(fake.choose).not.toHaveBeenCalled();
    // SAFETY: mutation check: removed dropInviteFromUrl's call in Ranking -> this assertion failed
    // Read once: a reload after confirming does not reopen the preview.
    expect(window.location.search).toBe('');
    await userEvent.click(within(preview()).getByRole('button', { name: 'Choose 3 for interview' }));
    expect(fake.choose).toHaveBeenCalledExactlyOnceWith({
      jobId: JOB,
      applicationIds: ['a1', 'a2', 'a3'],
      reason: 'First shortlist',
    });
  });
});

/** AIV-P2-012: Sara on the Round 2 shortlist and Arjun not advanced, by the hiring owner's recorded decision. */
const decidedStage = (name: string | null) =>
  name === 'Sara Al Qahtani' ? 'round2_shortlist' : name === 'Arjun Menon' ? 'not_advanced' : null;

describe('Scenario: Someone already chosen is not chosen twice (AIV-P1-114)', () => {
  it('marks them "Already chosen for interview", counts only the others, and their row shows the next action', async () => {
    const rows = nine.map((row) => (row.name === 'Sara Al Qahtani' ? { ...row, stage: 'interview' as const } : row));
    choosable(rows);
    const sara = bodyRows().find((row) => row.textContent.includes('Sara Al Qahtani'));
    expect(sara?.textContent).toContain('Chosen for interview');
    await pick('Sara Al Qahtani');
    await pick('Arjun Menon');
    await userEvent.click(within(bar()).getByRole('button', { name: 'Choose for interview' }));
    expect(within(preview()).getByRole('heading').textContent).toBe('Preview: 1 person chosen for interview');
    expect(preview().textContent).toContain('Sara Al QahtaniAlready chosen for interview');
    expect(within(preview()).getByRole('button', { name: 'Choose 1 for interview' })).toBeTruthy();
  });

  // AIV-P2-012: a recorded decision is never reversed by choosing the person for Round 1 again.
  // SAFETY: mutation check: chosenOrDecided returned `stage === 'interview'` only -> this test failed (Sara and Arjun counted to choose)
  it('someone on the Round 2 shortlist or not advanced is not counted, the preview says why, and their row shows the stage', async () => {
    choosable(nine.map((row) => ({ ...row, stage: decidedStage(row.name) ?? row.stage })));
    const rows = bodyRows();
    expect(rows.find((row) => row.textContent.includes('Sara Al Qahtani'))?.textContent).toContain('Round 2 shortlist');
    expect(rows.find((row) => row.textContent.includes('Arjun Menon'))?.textContent).toContain('Not advanced');
    await pick('Sara Al Qahtani');
    await pick('Arjun Menon');
    await pick('Daniel Novak');
    await userEvent.click(within(bar()).getByRole('button', { name: 'Choose for interview' }));
    expect(within(preview()).getByRole('heading').textContent).toBe('Preview: 1 person chosen for interview');
    expect(preview().textContent).toContain(
      'Sara Al QahtaniOn the Round 2 shortlist by the hiring owner’s decision, so not chosen again',
    );
    expect(preview().textContent).toContain(
      'Arjun MenonNot advanced by the hiring owner’s decision, so not chosen again',
    );
    expect(within(preview()).getByRole('button', { name: 'Choose 1 for interview' })).toBeTruthy();
  });
});

describe('Scenario: Cancel changes nothing (AIV-P1-114)', () => {
  it('closes the preview and sends nothing', async () => {
    choosable();
    await pick('Daniel Novak');
    await userEvent.click(within(bar()).getByRole('button', { name: 'Choose for interview' }));
    expect(preview().textContent).toContain('No evidence gap to investigate');
    await userEvent.click(within(preview()).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('region', { name: /^Preview: / })).toBeNull();
    expect(fake.choose).not.toHaveBeenCalled();
  });
});

describe('Someone not assessed yet (AIV-P1-114)', () => {
  // SAFETY: mutation check: showed noGaps when row.score is null -> this test failed ("No evidence gap" for Huda)
  it('says the score is not yet available and claims no gap: no evidence is the gap', async () => {
    const huda = nine.find((row) => !row.score);
    if (!huda) throw new Error('The fixture has someone not assessed.');
    choosable([huda]);
    await pick('Huda Rahman');
    await userEvent.click(within(bar()).getByRole('button', { name: 'Choose for interview' }));
    expect(preview().textContent).toContain('Huda RahmanNot yet scored');
    expect(preview().textContent).not.toContain('No evidence gap');
    expect(preview().textContent).not.toContain('To investigate');
  });
});

describe('Scenario: An application from another job is refused (AIV-P1-114)', () => {
  it('says so, changes nothing and keeps the preview open', async () => {
    fake.choose.mockResolvedValue({ ok: false, error: 'notOnJob' });
    choosable();
    await pick('Sara Al Qahtani');
    await userEvent.click(within(bar()).getByRole('button', { name: 'Choose for interview' }));
    await userEvent.click(within(preview()).getByRole('button', { name: 'Choose 1 for interview' }));
    expect(within(preview()).getByRole('alert').textContent).toContain(
      'This candidate has not applied to this job. Nothing was changed.',
    );
    expect(fake.refresh).not.toHaveBeenCalled();
  });
});

// AIV-P2-010: a recruiter adds candidates to a decision pack, after a preview. The server action is faked: these tests
// check what is shown and sent; the pack writes are in tests/integration/src/decisions.test.ts.
const PACK = '0190d4a2-0000-7000-9000-000000000300';
// The action's input is checked whole, so these rows carry application ids shaped as the server's are.
const uid = (id: string) => `0190d4a2-0000-7000-9000-${id.padStart(12, '0')}`;
const packable = (
  rows = nine,
  packs: { id: string; name: string; candidateIds: string[] }[] = [],
  bulkActions: BulkActionId[] = ['addToPack'],
) =>
  render(
    <IntlProvider {...intl}>
      <Ranking
        canSendEvidence
        followUpPolicy={POLICY}
        jobId={JOB}
        awaitingRubric={false}
        rows={rows.map((row) => ({ ...row, id: uid(row.id) }))}
        bulkActions={bulkActions}
        packs={packs}
      />
    </IntlProvider>,
  );
const openPack = async (...names: string[]) => {
  for (const name of names) await pick(name);
  await userEvent.click(within(bar()).getByRole('button', { name: 'Add to decision pack' }));
};

describe('Scenario: Preview, then add (AIV-P2-010)', () => {
  // SAFETY: mutation check: made canConfirm ignore the pack name -> this test failed (sent with no name)
  // SAFETY: mutation check: dropped .min(1) from addToPackSchema.reason -> this test failed (Confirm enabled with no reason)
  it('lists the three with their evidence scores, needs a name for a new pack, and only Confirm sends', async () => {
    fake.pack.mockResolvedValue({ ok: true, packId: PACK, added: 3 });
    packable();
    await openPack('Sara Al Qahtani', 'Arjun Menon', 'Huda Al Mansoori');
    expect(within(preview()).getByRole('heading').textContent).toBe('Preview: add 3 candidates to a decision pack');
    for (const [backed, upTo] of [
      [68, 84],
      [64, 76],
      [61, 82],
    ])
      expect(
        within(preview()).getByRole('img', {
          name: `${backed} of 100 backed by evidence · up to ${upTo} if claims hold`,
        }),
      ).toBeTruthy();
    expect(preview().textContent).toContain('Nothing changes until you confirm.');
    expect(within(preview()).getByRole<HTMLInputElement>('radio', { name: 'New pack' }).checked).toBe(true);
    const confirm = within(preview()).getByRole<HTMLButtonElement>('button', { name: 'Add 3 to the pack' });
    expect(confirm.disabled).toBe(true);
    await userEvent.click(confirm);
    expect(fake.pack).not.toHaveBeenCalled();

    await userEvent.type(within(preview()).getByRole('textbox', { name: 'Pack name' }), 'Round 2 shortlist');
    // AIV-P1-165: the reason is audited with each addition, so a blank one blocks Confirm.
    const reason = within(preview()).getByRole('textbox', { name: 'Reason, recorded in the audit log' });
    expect((reason as HTMLTextAreaElement).value).toBe('Shortlist for the hiring decision');
    await userEvent.clear(reason);
    expect(confirm.disabled).toBe(true);
    expect(within(preview()).getByText('Give a reason for adding them')).toBeTruthy();
    await userEvent.type(reason, 'Shortlist for the hiring decision');
    await userEvent.click(confirm);
    expect(fake.pack).toHaveBeenCalledExactlyOnceWith({
      jobId: JOB,
      applicationIds: ['a1', 'a2', 'a3'].map(uid),
      pack: { name: 'Round 2 shortlist' },
      reason: 'Shortlist for the hiring decision',
    });
    // The action's revalidatePath returns the new rows; no refresh beside it (AIV-P1-171).
    expect(fake.refresh).not.toHaveBeenCalled();
    expect(screen.getByText(/3 candidates added to Round 2 shortlist\./)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open the pack' }).getAttribute('href')).toBe(
      `/app/jobs/${JOB}/packs/${PACK}`,
    );
    // The selection is cleared for good: no bar, no ticked row, nothing in the URL (AIV-P1-149).
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).toBeNull();
    expect(within(table()).queryAllByRole('checkbox', { checked: true })).toEqual([]);
    expect(new URLSearchParams(window.location.search).get('selected')).toBeNull();
  });
});

describe('Scenario: Add to an existing pack (AIV-P2-010)', () => {
  it('offers the undecided pack first, marks who is in it already, and sends only the others', async () => {
    fake.pack.mockResolvedValue({ ok: true, packId: PACK, added: 1 });
    const rows = nine.map((row) => (row.name === 'Sara Al Qahtani' ? { ...row, inPack: true as const } : row));
    packable(rows, [{ id: PACK, name: 'Round 2 shortlist', candidateIds: ['p1'] }]);
    const sara = bodyRows().find((row) => row.textContent.includes('Sara Al Qahtani'));
    expect(sara?.textContent).toContain('In shortlist pack');
    await userEvent.click(screen.getByRole('button', { name: 'Show all 9' }));
    await openPack('Sara Al Qahtani', 'Daniel Novak', 'Huda Rahman');
    expect(
      within(preview()).getByRole<HTMLInputElement>('radio', { name: 'Round 2 shortlist (1 candidate)' }).checked,
    ).toBe(true);
    expect(preview().textContent).toContain('Sara Al QahtaniIn shortlist pack');
    expect(preview().textContent).toContain("Huda RahmanNot yet scored, so not added: a pack holds each candidate's");
    await userEvent.click(within(preview()).getByRole('button', { name: 'Add 1 to the pack' }));
    expect(fake.pack).toHaveBeenCalledExactlyOnceWith({
      jobId: JOB,
      applicationIds: [uid('a4')],
      pack: { packId: PACK },
      reason: 'Shortlist for the hiring decision',
    });
  });
});

describe('Scenario: Cannot add from another job (AIV-P2-010)', () => {
  it('says so, changes nothing and keeps the preview open', async () => {
    fake.pack.mockResolvedValue({ ok: false, error: 'notOnJob' });
    packable();
    await openPack('Sara Al Qahtani');
    await userEvent.type(within(preview()).getByRole('textbox', { name: 'Pack name' }), 'Shortlist');
    await userEvent.click(within(preview()).getByRole('button', { name: 'Add 1 to the pack' }));
    expect(within(preview()).getByRole('alert').textContent).toContain(
      'This candidate has not applied to this job. Nothing was changed.',
    );
    expect(fake.refresh).not.toHaveBeenCalled();
  });
});

describe('One preview at a time (AIV-P2-010)', () => {
  // SAFETY: mutation check: dropped the onCancel of the other preview in RankingTable's onPreview -> this test failed (2 previews)
  it('opening one bulk preview closes the other, so only one Confirm shows', async () => {
    packable(nine, [], ['chooseForInterview', 'addToPack']);
    await pick('Sara Al Qahtani');
    await userEvent.click(within(bar()).getByRole('button', { name: 'Choose for interview' }));
    await userEvent.click(within(bar()).getByRole('button', { name: 'Add to decision pack' }));
    expect(screen.getAllByRole('region', { name: /^Preview: / })).toHaveLength(1);
    expect(preview().textContent).toContain('decision pack');
    await userEvent.click(within(bar()).getByRole('button', { name: 'Choose for interview' }));
    expect(screen.getAllByRole('region', { name: /^Preview: / })).toHaveLength(1);
    expect(preview().textContent).toContain('chosen for interview');
  });
});

describe('Scenario: The preview card is visible and focused on a scrolled ranking (AIV-P1-165)', () => {
  // SAFETY: mutation check: dropped `key={view.opened}` from both PreviewBanners -> this test failed for both (scrolled once, focus left on the button)
  for (const action of ['Choose for interview', 'Add to decision pack'])
    it(`"${action}" pressed again while its preview is open brings the card back into view and focus into it`, async () => {
      packable(nine, [], ['chooseForInterview', 'addToPack']);
      await pick('Sara Al Qahtani');
      const button = within(bar()).getByRole('button', { name: action });
      await userEvent.click(button);
      expect(preview().contains(document.activeElement)).toBe(true);
      await pick('Arjun Menon');
      await userEvent.click(button);
      expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(2);
      expect(preview().contains(document.activeElement)).toBe(true);
      expect(preview().textContent).toContain('Arjun Menon');
    });
});

describe('Scenario Outline: Cancelling a bulk preview returns focus to its opener (AIV-P1-168)', () => {
  for (const [action, key] of [
    ['Choose for interview', '{Escape}'],
    ['Add to decision pack', 'Cancel'],
  ] as const)
    it(`"${action}" cancelled with ${key}`, async () => {
      packable(nine, [], ['chooseForInterview', 'addToPack']);
      await pick('Sara Al Qahtani');
      const opener = within(bar()).getByRole('button', { name: action });
      opener.focus();
      await userEvent.keyboard('{Enter}');
      expect(preview().contains(document.activeElement)).toBe(true);
      if (key === 'Cancel') within(preview()).getByRole('button', { name: 'Cancel' }).focus();
      await userEvent.keyboard(key === 'Cancel' ? '{Enter}' : key);
      expect(screen.queryByRole('region', { name: /^Preview: / })).toBeNull();
      expect(document.activeElement).toBe(opener);
    });
});

describe('Scenario: No selection (AIV-P2-010)', () => {
  it('offers "Add to decision pack" only once someone is selected', async () => {
    packable();
    expect(screen.queryByRole('button', { name: 'Add to decision pack' })).toBeNull();
    await pick('Sara Al Qahtani');
    expect(within(bar()).getByRole('button', { name: 'Add to decision pack' })).toBeTruthy();
  });
});

describe('Feature: CV reading status (AIV-P1-165 §7)', () => {
  it('each row says its own status with an icon and a word, and "Name not read yet" over the file name', () => {
    showRanking(six);
    const words = bodyRows().map((r) => within(r).getAllByRole('cell')[2]?.textContent);
    expect(words).toEqual([
      expect.stringMatching(/up to 84/),
      'Reading the CV…',
      'Could not be read automatically',
      'We could not read this CV. Try again.Try again',
      "Waiting for tomorrow's AI allowance",
      'Assessing the evidence…',
    ]);
    // An icon beside every word: colour never says it alone.
    for (const row of bodyRows().slice(1))
      expect(within(row).getAllByRole('cell')[2]?.querySelector('svg[aria-hidden="true"]')).toBeTruthy();
    // AIV-P1-172 "An unread CV does not show its file name as the person's name": the file name is the secondary line.
    const [first] = screen.getAllByRole('link', { name: 'Name not read yet' });
    expect(first?.nextElementSibling?.textContent).toBe('cv-a.pdf');
    expect(screen.queryByRole('link', { name: 'cv-a.pdf' })).toBeNull();
    // The file name is on the page only, never in an address.
    for (const link of screen.getAllByRole('link')) expect(link.getAttribute('href')).not.toMatch(/cv-[a-f]\.pdf/);
    expect(screen.queryByText('Unnamed applicant')).toBeNull();
    expect(screen.queryByText('Not yet scored')).toBeNull();
  });

  it('a CV the content filter refused says a person should read it, with an icon and no "Try again" (AIV-P1-136)', () => {
    showRanking([unscored(7, { state: 'refused', retry: null }, 'cv-g.pdf')]);
    const [cell] = bodyRows().map((r) => within(r).getAllByRole('cell')[2]);
    expect(cell?.textContent).toBe(
      'Not read automatically: the AI declined to read this CV. Open the CV and review it yourself.',
    );
    expect(cell?.querySelector('svg[aria-hidden="true"]')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Try again/ })).toBeNull();
  });

  it('an assessment the content filter refused says so plainly, with an icon and no "Try again" (AIV-P1-167)', () => {
    showRanking([unscored(8, { state: 'notAssessedRefused', retry: null }, 'cv-h.pdf')]);
    const [cell] = bodyRows().map((r) => within(r).getAllByRole('cell')[2]);
    expect(cell?.textContent).toBe(
      "Not assessed automatically: the AI declined to read this candidate's evidence. Open the evidence and review it yourself.",
    );
    expect(cell?.querySelector('svg[aria-hidden="true"]')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Try again/ })).toBeNull();
  });

  it('the footer counts every row, and "Assessing N CVs" counts those read or assessed', () => {
    showRanking(six);
    expect(screen.getByText(/^1 of 6 assessed\./)).toBeTruthy();
    expect(screen.getByText('Assessing 2 CVs')).toBeTruthy();
    cleanup();
    showRanking(six.slice(0, 1));
    expect(screen.queryByText(/^Assessing/)).toBeNull();
  });

  it('"Try again" re-runs that CV only, then refreshes the page', async () => {
    fake.retry.mockResolvedValueOnce({ ok: true });
    showRanking(six);
    await userEvent.click(screen.getByRole('button', { name: 'Try again for Name not read yet, cv-c.pdf' }));
    expect(fake.retry).toHaveBeenCalledWith({ kind: 'cv', sourceId: SOURCE });
    expect(fake.refresh).toHaveBeenCalled();
  });

  // mutation check: set `queued` on every result, not only an ok one -> this test failed (a refusal said "Assessing")
  it('"Re-assess" on a scored row re-runs that candidate for the job, says so and keeps refreshing (owner, 30 Nov)', async () => {
    const reassess = { kind: 'reassess' as const, candidateId: 'p1', jobId: JOB };
    const rows = [{ ...nine[0], reassess } as CandidateRow, nine[1] as CandidateRow];
    fake.retry.mockResolvedValueOnce({ ok: false, error: 'refused' });
    showRanking(rows);
    // Only the row the server gave the action offers it.
    expect(screen.queryByRole('button', { name: "Re-assess Arjun Menon's evidence" })).toBeNull();
    const button = screen.getByRole('button', { name: "Re-assess Sara Al Qahtani's evidence" });
    await userEvent.click(button);
    expect(fake.retry).toHaveBeenCalledWith(reassess);
    expect(await screen.findByText('This could not be re-assessed. Reload the page.')).toBeTruthy();
    expect(screen.queryByText(/^Assessing the evidence again/)).toBeNull();

    fake.retry.mockResolvedValueOnce({ ok: true });
    button.focus();
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByText(/^Assessing the evidence again/)).toBeTruthy();
    // The score stays where it was until the new assessment lands.
    expect(within(table()).getByRole('button', { name: /^68% match, Sara Al Qahtani: 68 of 100/ })).toBeTruthy();
  });

  // mutation check: useLiveRefresh(false) in useCvRetryController -> this test failed (no refresh after re-assess);
  // compared nothing with `scoredAt` -> this test failed (the line stayed after the new score)
  it('after "Re-assess" the page refreshes itself until the new score lands, then the line goes and it stops', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const before = { ...nine[0], reassess: { kind: 'reassess', candidateId: 'p1', jobId: JOB } } as CandidateRow;
      fake.retry.mockResolvedValueOnce({ ok: true });
      const view = showRanking([before]);
      await user.click(screen.getByRole('button', { name: "Re-assess Sara Al Qahtani's evidence" }));
      expect(await screen.findByText(/^Assessing the evidence again/)).toBeTruthy();
      fake.refresh.mockClear();
      act(() => vi.advanceTimersByTime(5000));
      // At least once: the clock also moves with real time, so a loaded runner may tick twice.
      expect(fake.refresh).toHaveBeenCalled();

      const after = {
        ...before,
        score: before.score && { ...before.score, assessedAt: new Date('2026-11-30T08:00Z') },
      };
      view.rerender(
        <IntlProvider {...intl}>
          <Ranking
            canSendEvidence
            followUpPolicy={POLICY}
            jobId={JOB}
            awaitingRubric={false}
            rows={[after]}
            bulkActions={[]}
          />
        </IntlProvider>,
      );
      expect(screen.queryByText(/^Assessing the evidence again/)).toBeNull();
      fake.refresh.mockClear();
      act(() => vi.advanceTimersByTime(20_000));
      expect(fake.refresh).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  // mutation check: useLiveRefresh(true) -> this test failed (refreshed with nothing in progress); useLiveRefresh(false) ->
  // this test failed (no refresh)
  it('refreshes itself every few seconds while any CV is read or assessed, and stops when none is', () => {
    vi.useFakeTimers();
    try {
      showRanking(six);
      vi.advanceTimersByTime(5000);
      expect(fake.refresh).toHaveBeenCalledTimes(1);
      cleanup();
      fake.refresh.mockClear();
      showRanking(six.filter((row) => row.cv?.state !== 'reading' && row.cv?.state !== 'assessing'));
      vi.advanceTimersByTime(20_000);
      expect(fake.refresh).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  // mutation check: dropped the clearInterval at the limit -> this test failed (refreshed 300 times, not 180)
  it('stops refreshing itself after 15 minutes, so a stuck CV does not reload the ranking forever', () => {
    vi.useFakeTimers();
    try {
      showRanking(six);
      vi.advanceTimersByTime(25 * 60_000);
      expect(fake.refresh).toHaveBeenCalledTimes((15 * 60_000) / 5000);
    } finally {
      vi.useRealTimers();
    }
  });
});

// AIV-P1-277: CV-only candidates told apart honestly: everyone backed 0, in two shared bands as toCandidateRows hands
// them over (rank is the band's first position, tiedTo its last).
const cvOnly = (n: number, name: string, upTo: number, from: number, to: number): CandidateRow => {
  const row = scoredRow(n, name, 0, upTo, []);
  return { ...row, score: row.score && { ...row.score, rank: from, tiedTo: to } };
};
const tiedBands = (first = 1) => [
  cvOnly(1, 'Sneha Iyer', 27, first, first + 1),
  cvOnly(2, 'Hessa Al Mazrouei', 23, first, first + 1),
  cvOnly(3, 'Lukas Schmidt', 12, first + 2, first + 3),
  cvOnly(4, 'Paolo Garcia', 15, first + 2, first + 3),
];

describe('Feature: Tell CV-only candidates apart honestly (AIV-P1-277)', () => {
  it('Scenario: The page says everyone is tied and why; no one shows "#1" alone', () => {
    showRanking(tiedBands());
    expect(screen.getByText(NO_BACKING)).toBeTruthy();
    const cells = bodyRows().map((row) => within(row).getAllByRole('cell')[0]?.textContent);
    expect(cells).toEqual(['Tied #1–2', 'Tied #1–2', 'Tied #3–4', 'Tied #3–4']);
    // Sneha (up to 27) and Hessa (23) share a band: no exact "up to" contradicts the order.
    expect(bodyRows()[0]?.textContent).toContain('up to 20–29 if claims hold');
    expect(bodyRows()[0]?.textContent).not.toContain('up to 27');
    expect(screen.getByRole('region', { name: 'Selected' }).textContent).toContain('Tied #1–2 of 4');
  });

  it('Scenario: No top 3 while nobody is backed; "Request evidence" opens a preview that sends nothing', async () => {
    fake.openRequest.mockImplementation(drafted);
    requestable(true, tiedBands());
    const top = screen.getByRole('region', { name: 'Your top 3' });
    expect(within(top).getByText('No top 3 yet: request evidence to separate them')).toBeTruthy();
    expect(within(top).queryByRole('listitem')).toBeNull();
    await userEvent.click(within(top).getByRole('button', { name: 'Request evidence' }));
    const card = await screen.findByRole('region', { name: 'Preview: evidence requests to 4 people' });
    expect(within(card).getByText('Not sent yet')).toBeTruthy();
    expect(fake.openRequest.mock.calls.map(([input]) => input.candidateId)).toEqual(['p1', 'p2', 'p3', 'p4']);
    expect(fake.sendRequests).not.toHaveBeenCalled();
  });

  // SAFETY: mutation check: RankCell showed score.rank for a band of one -> this test failed ('1').
  it('a claims-only candidate alone in the top band reads "Claims only", never "#1" alone; no "Compare top 3"', () => {
    const alone = scoredRow(5, 'Youssef Aziz', 0, 38, []);
    render(
      <IntlProvider {...intl}>
        <Ranking
          canSendEvidence
          followUpPolicy={POLICY}
          jobId={JOB}
          awaitingRubric={false}
          rows={[{ ...alone, score: alone.score && { ...alone.score, rank: 1 } }, ...tiedBands(2)]}
          bulkActions={['compare']}
        />
      </IntlProvider>,
    );
    expect(bodyRows().map((row) => within(row).getAllByRole('cell')[1]?.textContent)).toEqual([
      'Claims only',
      'Tied #2–3',
      'Tied #2–3',
      'Tied #4–5',
      'Tied #4–5',
    ]);
    expect(screen.getByRole('region', { name: 'Selected' }).textContent).toContain('Claims only');
    expect(screen.getByRole('region', { name: 'Selected' }).textContent).not.toContain('#1');
    expect(screen.queryByRole('link', { name: 'Compare top 3' })).toBeNull();
  });

  it('with more than ten, "Request evidence from the first 10" previews the first ten in rank order', async () => {
    fake.openRequest.mockImplementation(drafted);
    const twelve = Array.from({ length: 12 }, (_, i) => cvOnly(i + 1, `Candidate ${i + 1}`, 25, 1, 12));
    requestable(true, twelve);
    await userEvent.click(
      within(screen.getByRole('region', { name: 'Your top 3' })).getByRole('button', {
        name: 'Request evidence from the first 10',
      }),
    );
    await screen.findByRole('region', { name: 'Preview: evidence requests to 10 people' });
    expect(fake.openRequest.mock.calls.map(([input]) => input.candidateId)).toEqual(
      twelve.slice(0, 10).map((row) => row.personId),
    );
  });

  // SAFETY: mutation check: ScoreCell's preview branch used score.upToCompact -> this test failed ('up to 27').
  it('the choose preview states a claims-only row\'s band range, not its exact "up to"', async () => {
    choosable(tiedBands());
    await pick('Sneha Iyer');
    await userEvent.click(within(bar()).getByRole('button', { name: 'Choose for interview' }));
    expect(preview().textContent).toContain('up to 20–29 if claims hold');
    expect(preview().textContent).not.toContain('up to 27');
  });

  it('the skills count reads the scored rows first, the rubric only while nobody is scored', () => {
    render(
      <IntlProvider {...intl}>
        <Ranking
          canSendEvidence
          followUpPolicy={POLICY}
          jobId={JOB}
          awaitingRubric={false}
          rows={tiedBands()}
          bulkActions={[]}
          competencies={['A', 'B', 'C', 'D', 'E', 'F', 'G']}
        />
      </IntlProvider>,
    );
    expect(screen.getByRole('region', { name: 'At a glance' }).textContent).toContain('All read against the 6 skills');
  });

  it('a member who may not request evidence reads the line with no button', () => {
    showRanking(tiedBands());
    const top = screen.getByRole('region', { name: 'Your top 3' });
    expect(within(top).getByText('No top 3 yet: request evidence to separate them')).toBeTruthy();
    expect(within(top).queryByRole('button')).toBeNull();
  });

  it("Scenario: The chart's empty state", () => {
    showRanking(tiedBands());
    const chart = screen.getByRole('region', { name: 'Match against proof' });
    expect(chart.textContent).toContain('Nothing to plot yet: no one has evidence backing a skill');
    expect(chart.textContent).not.toContain('not plotted');
    expect(within(chart).queryByRole('group')).toBeNull();
  });

  it('Scenario: Skills count while assessing reads the approved rubric, never 0', () => {
    render(
      <IntlProvider {...intl}>
        <Ranking
          canSendEvidence
          followUpPolicy={POLICY}
          jobId={JOB}
          awaitingRubric={false}
          rows={six.slice(1)}
          bulkActions={[]}
          competencies={[
            'Test frameworks',
            'CI test runs',
            'API and SQL',
            'Test data',
            'Automated test suites',
            'Performance testing',
            'Accessibility testing',
          ]}
        />
      </IntlProvider>,
    );
    expect(screen.getByRole('region', { name: 'At a glance' }).textContent).toContain('All read against the 7 skills');
  });

  it('Scenario: One backed candidate leads; the top 3 holds him alone and the others stay in their bands', () => {
    const youssef = scoredRow(9, 'Youssef Aziz', 31, 40, []);
    showRanking([{ ...youssef, score: youssef.score && { ...youssef.score, rank: 1 } }, ...tiedBands(2)]);
    const cards = within(screen.getByRole('region', { name: 'Your top 3' }))
      .getAllByRole('listitem')
      .filter((li) => li.querySelector('h3'));
    expect(cards.map((card) => card.querySelector('h3')?.textContent)).toEqual(['Youssef Aziz']);
    expect(bodyRows().map((row) => within(row).getAllByRole('cell')[0]?.textContent)).toEqual([
      '1',
      'Tied #2–3',
      'Tied #2–3',
      'Tied #4–5',
      'Tied #4–5',
    ]);
    expect(screen.queryByText(NO_BACKING)).toBeNull();
  });
});

// AIV-P1-263: Results in Simple mode, the Gherkin's page scenarios on the rendered page. The browser scenarios (axe,
// both themes) are in tests/e2e. Synthetic cast only.
const skill = (name: string, proven: number, claimed: number, levelNeeded: number, weightPercent: number) => ({
  name,
  proven,
  claimed,
  levelNeeded,
  weightPercent,
});
const topThree = () => screen.getByRole('region', { name: 'Your top 3' });
const panel = () => screen.getByRole('region', { name: 'Selected' });
const simpleRow = (n: number, name: string, backed: number, verified: number, api: number): CandidateRow => {
  const row = scoredRow(n, name, backed, backed + 10, ['Test data']);
  return {
    ...row,
    score: {
      ...(row.score as NonNullable<CandidateRow['score']>),
      verifiedScore: verified,
      skills: [skill('Automated test suites', 4, 4, 4, 14), skill('API and SQL', api, api, 3, 9)],
    },
  };
};

describe('Feature: Results in Simple mode (AIV-P1-263)', () => {
  // Verified shares 72%, 56%, 52%, 49%, 41%, 14%: 3 Interview, 2 Verify first, 1 Needs more evidence.
  const qa = [
    simpleRow(1, 'Priya Nair', 82, 59, 3),
    simpleRow(2, 'Daniel Novak', 75, 42, 2),
    simpleRow(3, 'Hessa Al Mazrouei', 75, 39, 4),
    simpleRow(4, 'Fatima Al Hammadi', 75, 37, 3),
    simpleRow(5, 'Anjali Iyer', 64, 26, 3),
    simpleRow(6, 'Karim Nasser', 28, 4, 1),
  ];

  it('Scenario: The page shows the counts, the top 3 and everyone in rank order', () => {
    showRanking(qa);
    const counts = screen.getByRole('region', { name: 'At a glance' });
    expect(counts.textContent).toContain('CVs analysed6');
    expect(counts.textContent).toContain('Ready to interview3');
    expect(counts.textContent).toContain('Verify first2');
    expect(counts.textContent).toContain('Best match82%');
    expect(counts.textContent).toContain('Priya Nair');
    const cards = within(topThree())
      .getAllByRole('listitem')
      .filter((li) => li.querySelector('h3'));
    expect(cards.map((card) => card.querySelector('h3')?.textContent)).toEqual([
      'Priya Nair',
      'Daniel Novak',
      'Hessa Al Mazrouei',
    ]);
    expect(cards[0]?.textContent).toContain('#1 · Top pick');
    expect(cards[0]?.textContent).toContain('Meets the need on 4 of 6 skills');
    expect(cards[0]?.textContent).toContain('72% of this match is verified');
    expect(cards[0]?.textContent).toContain('Automated test suites · proven');
    // The gap is a skill proven below the need: Priya meets both, so her card names none; Daniel's API and SQL is 2 of 3.
    expect(cards[0]?.textContent).not.toContain('below need');
    expect(cards[1]?.textContent).toContain('API and SQL below need');
    expect(cards[1]?.textContent).not.toContain('Top pick');
    expect(screen.queryByText(/Unlikely fit/)).toBeNull();
  });

  it('names no top pick on a tie', () => {
    showRanking([simpleRow(1, 'Daniel Novak', 75, 42, 2), simpleRow(2, 'Hessa Al Mazrouei', 75, 39, 4)]);
    expect(within(topThree()).queryByText('#1 · Top pick')).toBeNull();
    expect(screen.getByRole('region', { name: 'At a glance' }).textContent).toContain('No single best match yet');
  });

  it('Scenario: Filtering by a bucket orders attention and hides no one', async () => {
    showRanking(qa);
    await userEvent.click(screen.getByRole('radio', { name: /^Verify first/ }));
    expect(bodyRows().map((row) => within(row).getAllByRole('cell')[0]?.textContent)).toEqual(['4', '5']);
    expect(bodyRows()[0]?.textContent).toContain('Fatima Al Hammadi');
    await userEvent.click(screen.getByRole('radio', { name: /^All/ }));
    expect(bodyRows()).toHaveLength(6);
  });

  it('Scenario: The side panel and chart work by keyboard', async () => {
    showRanking(qa);
    // The first ranked shows until another is chosen.
    expect(panel().textContent).toContain('Priya Nair');
    within(table())
      .getByRole('button', { name: /^75% match, Daniel Novak: 75 of 100/ })
      .focus();
    await userEvent.keyboard('{Enter}');
    expect(panel().textContent).toContain('Daniel Novak');
    expect(panel().textContent).toContain('#2 of 6');
    expect(panel().textContent).toContain('4 / 6');
    expect(panel().textContent).toContain('56%');
    expect(within(panel()).getByRole('img', { name: 'API and SQL: 2 proven, need 3' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Priya Nair: 82% match, 72% verified' })).toBeTruthy();
    // No candidate name in any link the page builds (AGENTS.md 1.2).
    for (const link of screen.getAllByRole('link')) expect(link.getAttribute('href')).not.toMatch(/Priya|Daniel/);
  });

  it('Scenario: "Invite to interview" changes nothing until a person confirms', async () => {
    showRanking(qa, false, ['chooseForInterview']);
    await userEvent.click(within(topThree()).getByRole('button', { name: 'Invite to interview, Priya Nair' }));
    expect(await screen.findByText('Nothing changes until you confirm.')).toBeTruthy();
    expect(fake.choose).not.toHaveBeenCalled();
  });

  it('Scenario: no one assessed yet shows the counts at 0, with no chart, top 3 or panel', () => {
    showRanking(six.slice(1));
    expect(screen.getByRole('region', { name: 'At a glance' }).textContent).toContain('CVs analysed0');
    expect(screen.queryByRole('region', { name: 'Your top 3' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Match against proof' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Selected' })).toBeNull();
  });
});
