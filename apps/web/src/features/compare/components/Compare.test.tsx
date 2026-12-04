// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PackView } from '@/features/ranking/domain/pack.ts';
import type { CompareCell, CompareColumn, CompareData, TradeoffsView } from '../domain/compare.ts';
import { Compare, type CompareView } from './Compare.tsx';
import { Tradeoffs } from './Tradeoffs.tsx';

// AIV-P1-047: the comparison's states, most of which the e2e spec does not reach. Synthetic cast only.
afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const JOB = '0190d4a2-0000-7000-9000-000000001031';
const base = { jobId: JOB, jobTitle: 'Senior AI Engineer', selectionHref: `/app/jobs/${JOB}/candidates?selected=a1` };
const huda: CompareColumn = {
  candidateId: 'p3',
  name: 'Huda Al Mansoori',
  score: { backed: 61, upTo: 82 },
  cells: {
    arabic: {
      proven: 5,
      lead: { strength: 'strong', provenance: 'corroborated' },
      claimOnly: false,
      summary: 'Arabic OCR pipeline, public and documented.',
    },
  },
};
const sara: CompareColumn = {
  candidateId: 'p1',
  name: 'Sara Al Qahtani',
  score: { backed: 68, upTo: 84 },
  cells: {
    arabic: {
      proven: 0,
      lead: { strength: 'supporting', provenance: 'claim' },
      claimOnly: true,
      summary: 'Describes a Gulf Arabic evaluation set.',
    },
  },
};
const ready = (
  columns: CompareColumn[],
  packs: Pick<Extract<CompareData, { status: 'ready' }>, 'hasPack' | 'pack'> = { hasPack: true, pack: null },
): CompareData => ({
  ...base,
  status: 'ready',
  preparedAt: new Date('2026-11-27T21:30:00Z'),
  rubricVersion: 2,
  rows: [{ competencyId: 'arabic', name: 'Arabic and bilingual NLP', weightPercent: 10, needed: 2 }],
  columns,
  ...packs,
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
const cellOf = (row: string, column: number) =>
  within(screen.getByRole('row', { name: new RegExp(`^${row}`) })).getAllByRole('cell')[column];

describe('Scenario: Candidates side by side', () => {
  it('heads each column with the name, the evidence score and "up to N if claims hold"', () => {
    show(ready([sara, huda]));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Compare candidates');
    expect(
      screen.getByText(/^Senior AI Engineer · scoring guide version 2\. The same competency, side by side/),
    ).toBeTruthy();
    const [, first, second] = screen.getAllByRole('columnheader');
    expect(first?.textContent).toBe(
      'Sara Al Qahtani68 of 100up to 84 if claims hold1 competency rests on a claim only. It counts 0.',
    );
    expect(second?.textContent).toBe('Huda Al Mansoori61 of 100up to 82 if claims holdConfirmed by a second source');
    expect(
      within(first as HTMLElement)
        .getByRole('link')
        .getAttribute('href'),
    ).toBe(`/app/candidates/p1?job=${JOB}`);
  });

  it("shows the row's weight and need, and a cell's strength, verdict, provenance and cited words", () => {
    show(ready([sara, huda]));
    expect(screen.getByRole('rowheader').textContent).toBe('Arabic and bilingual NLPWeight 10% · job needs 2 of 5');
    expect(cellOf('Arabic', 1)?.textContent).toBe(
      'StrongAbove the needed level · 5 against 2Confirmed by a second sourceArabic OCR pipeline, public and documented.',
    );
  });

  // AIV-P1-165 §10 replaces the earlier rule (a claim-only cell read "Claim only" whatever the claim's stored strength):
  // the cell now shows the strength the profile shows for the same line, and says the claim counts 0.
  // SAFETY: mutation check: the claim-only branch removed from Cell -> this test failed (the cell read "Supporting", a
  // verdict and the excerpt, with nothing saying the claim counts 0).
  it('shows a claim-only cell as the quoted line, then one status line saying the claim counts 0', () => {
    show(ready([sara, huda]));
    expect(cellOf('Arabic', 0)?.textContent).toBe(
      '“Describes a Gulf Arabic evaluation set.”SupportingClaim. Counts 0 against 2.',
    );
  });

  // AIV-P1-172 "The header names the strongest provenance": a column whose points rest on a scorecard reads so, and
  // its claim-only competencies are counted, never named as the whole column's provenance.
  it('names the strongest backed provenance with the shared tag, and counts the claim-only competencies', () => {
    const scored: CompareColumn = {
      ...sara,
      cells: {
        ...sara.cells,
        llm: {
          proven: 3,
          lead: { strength: 'strong', provenance: 'interviewer' },
          claimOnly: false,
          summary: 'Round 1.',
        },
        rag: {
          proven: 1,
          lead: { strength: 'supporting', provenance: 'contradictory' },
          claimOnly: false,
          summary: null,
        },
      },
    };
    show(ready([scored, huda]));
    const header = screen.getAllByRole('columnheader')[1] as HTMLElement;
    expect(header.textContent).toBe(
      "Sara Al Qahtani68 of 100up to 84 if claims holdInterviewer's word1 competency rests on a claim only. It counts 0.",
    );
    expect(within(header).queryByText('Claim, not yet shown in work')).toBeNull();
    expect(within(header).getByText('1 competency rests on a claim only. It counts 0.').className).toBe(
      'text-meta text-text-2',
    );
  });

  it('pluralises the claim note, and never says "Claim only" in the header', () => {
    const two = { ...sara, cells: { ...sara.cells, rag: { ...(sara.cells['arabic'] as CompareCell) } } };
    show(ready([two, huda]));
    expect(screen.getByText('2 competencies rest on a claim only. They count 0.')).toBeTruthy();
    expect(within(screen.getAllByRole('columnheader')[1] as HTMLElement).queryByText('Claim only')).toBeNull();
  });

  it('a claim-only cell awaiting defence counts in the note, and reads "Claim only" in its cell', () => {
    const spoken = {
      ...sara,
      cells: { arabic: { ...sara.cells['arabic'], lead: { strength: 'claim', provenance: 'awaiting-defence' } } },
    } as CompareColumn;
    show(ready([spoken, huda]));
    expect(screen.getAllByRole('columnheader')[1]?.textContent).toBe(
      'Sara Al Qahtani68 of 100up to 84 if claims hold1 competency rests on a claim only. It counts 0.',
    );
    expect(cellOf('Arabic', 0)?.textContent).toBe(
      '“Describes a Gulf Arabic evaluation set.”Claim onlyClaim. Counts 0 against 2.',
    );
  });

  it('keeps a candidate who is not scored yet in view, saying so', () => {
    show(ready([sara, { candidateId: 'p9', name: null, score: null, cells: {} }]));
    expect(screen.getAllByRole('columnheader')[2]?.textContent).toBe(
      'Unnamed applicantNot yet scoredNot yet available',
    );
    expect(cellOf('Arabic', 1)?.textContent).toBe('Not yet available');
  });

  it('offers "Change selection" back to the ranking with the same candidates ticked, and one primary action', () => {
    show(ready([sara, huda]));
    expect(screen.getByRole('link', { name: 'Change selection' }).getAttribute('href')).toBe(base.selectionHref);
    expect(screen.getByRole('link', { name: 'Open decision pack' }).getAttribute('href')).toBe(`/app/jobs/${JOB}/pack`);
  });
});

const secondary = () => screen.getByRole('link', { name: 'Change selection' }).className;

describe('Scenario: The primary action creates the pack when none exists', () => {
  const adding = {
    rows: [{ id: 'a1', personId: 'p1', name: 'Sara Al Qahtani', stage: 'new' as const, score: null }],
    packs: [],
  };

  it('offers "Add these to a decision pack" as the primary action, opening its preview for the compared candidates', async () => {
    const onPreview = vi.fn();
    show(ready([sara, huda], { hasPack: false, pack: adding }), packView(onPreview));
    expect(screen.queryByRole('link', { name: 'Open decision pack' })).toBeNull();
    const add = screen.getByRole('button', { name: 'Add these to a decision pack' });
    expect(add.className).not.toBe(secondary());
    await userEvent.click(add);
    expect(onPreview).toHaveBeenCalledWith(['a1']);
  });

  it('shows "Open decision pack" only when a pack with members exists, then as the one primary action', () => {
    show(ready([sara, huda], { hasPack: true, pack: adding }), packView());
    expect(screen.getByRole('link', { name: 'Open decision pack' }).className).not.toBe(secondary());
    expect(screen.getByRole('button', { name: 'Add these to a decision pack' }).className).toBe(secondary());
  });

  it('offers no "Add these…" to a member the server gave no pack action', () => {
    show(ready([sara, huda], { hasPack: false, pack: null }));
    expect(screen.queryByRole('button', { name: 'Add these to a decision pack' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Open decision pack' })).toBeNull();
  });
});

describe('Scenario: The print view is a clean, safe hand-off', () => {
  it('prints the job, the date prepared in the workspace time zone and "Confidential", and no breadcrumb or action', () => {
    const { container } = show(ready([sara, huda]));
    // 21:30 UTC on 27 Nov is 28 Nov in Dubai.
    const prepared = screen.getByText('Prepared 28 Nov 2026 · Confidential');
    expect(prepared.className).toMatch(/\bhidden\b.*\bprint:block\b/);
    expect(screen.getByText(/^Senior AI Engineer · scoring guide version 2/)).toBeTruthy();
    expect(screen.getByRole('navigation').className).toContain('print:hidden');
    expect(screen.getByRole('link', { name: 'Open decision pack' }).parentElement?.className).toContain('print:hidden');
    expect(container.querySelector('.overflow-x-auto')?.className).toContain('print:overflow-visible');
  });
});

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
    tradeoffs(null, [sara, { candidateId: 'p9', name: null, score: null, cells: {} }]);
    expect(screen.getByText('This compares scored candidates. Fewer than 2 here are scored.')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('Scenario: Trade-offs for whoever is scored', () => {
  const priya: CompareColumn = { candidateId: 'p7', name: 'Priya Nair', score: null, cells: {} };

  it('is offered for the 2 scored of 3, and names the one who is not scored yet', async () => {
    const onWrite = tradeoffs(null, [sara, huda, priya]);
    expect(screen.getByText('Priya Nair is not scored yet.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Show how they differ' }));
    expect(onWrite).toHaveBeenCalledOnce();
  });

  it('writes the statements for the scored, each citing its evidence, and counts only them', () => {
    tradeoffs(writtenWith([fact, work]), [sara, huda, priya]);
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
