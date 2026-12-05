// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { nextStep, type BaselineView, type MetricReading, type MetricValue, type ThinRow } from '../domain/value.ts';
import type { JobRow } from '@/features/jobs-list/domain/jobsList.ts';
import { ActiveJobs } from './ActiveJobs.tsx';
import { DecisionsNeeded } from './DecisionsNeeded.tsx';
import { NorthStarCard } from './NorthStarCard.tsx';
import { SupportingMetrics, type SupportingView } from './SupportingMetrics.tsx';
import { ThinEvidence } from './ThinEvidence.tsx';

// AIV-P2-025 to 027: the value dashboard's cards over fixtures. Synthetic cast and ids only.
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});
const show = (node: ReactNode) => render(<IntlProvider {...intl}>{node}</IntlProvider>);
/** A North Star row (label, bar, figure and marker) by its label. */
const barRow = (label: string) =>
  screen
    .getAllByText(label)
    .map((e) => e.parentElement)
    .find((p) => p?.className.includes('grid'));

const NYA = { basis: 'not_yet_available', value: null } as const;
const obs = (value: number, n: number, of: number, small = false): MetricValue => ({
  basis: 'observed',
  value,
  sample: { n, of },
  ...(small && { note: 'small_sample' as const }),
});
const proj = (value: number): MetricValue => ({ basis: 'projection', value, sample: { n: 1, of: 1 } });
const illustrative = (value: number): MetricValue => ({ basis: 'baseline', value, note: 'illustrative_baseline' });

const northStar = (actual: MetricValue = NYA, baseline: MetricValue = illustrative(18)): MetricReading => ({
  key: 'interviews_per_completed_hire',
  actual,
  baseline,
  projection: proj(9.5),
});
const baselineView = (over: Partial<BaselineView> = {}): BaselineView => ({
  open: false,
  onOpenChange: vi.fn(),
  values: { value: '', source: '' },
  onChange: vi.fn(),
  errors: {},
  pending: false,
  failed: false,
  onSave: vi.fn(async () => undefined),
  ...over,
});

describe('Feature: Interviews per completed hire (AIV-P2-025)', () => {
  it('Scenario: Before the first hire', () => {
    show(
      <NorthStarCard reading={northStar()} passLine={{ basis: 'baseline', value: 12.6 }} baseline={baselineView()} />,
    );
    const card = screen.getByRole('region', { name: /Interviews per completed hire/ });
    expect(
      within(card).getByText(
        'No hire has completed, so there is no actual figure. It appears when the first hire closes.',
      ),
    ).toBeTruthy();
    expect(within(card).getAllByText('Not yet available').length).toBeGreaterThan(0);
    for (const [label, value, basis] of [
      ['Baseline', '~18', 'Baseline'],
      ['Pilot pass line', '12.6', 'Baseline'],
      ['Projection', '9.5', 'Projection'],
      ['Observed', 'n/a', 'Not yet available'],
    ] as const) {
      const row = barRow(label);
      expect(row?.textContent).toContain(value);
      expect(row?.textContent).toContain(basis);
    }
  });

  it('Scenario: The explanation is honest about the baseline', () => {
    show(<NorthStarCard reading={northStar()} passLine={{ basis: 'baseline', value: 12.6 }} baseline={null} />);
    expect(
      screen.getByText(
        'Current rounds point to about half the typical interview load, but that is an estimate. The baseline is an illustrative typical figure, not your own history.',
      ),
    ).toBeTruthy();
    // An interviewer (no baseline view) is not offered "Add your baseline".
    expect(screen.queryByRole('button', { name: 'Add your baseline' })).toBeNull();
  });

  it('Scenario: Adding our own baseline reads "Your baseline" and the recomputed pass line', () => {
    const own: MetricValue = { basis: 'baseline', value: 16, source: 'Last 6 hires, 2025' };
    show(
      <NorthStarCard
        reading={northStar(NYA, own)}
        passLine={{ basis: 'baseline', value: 11.2 }}
        baseline={baselineView()}
      />,
    );
    const row = barRow('Your baseline');
    expect(row?.textContent).toContain('16');
    expect(row?.textContent).toContain('Baseline');
    expect(barRow('Pilot pass line')?.textContent).toContain('11.2');
  });

  it('Scenario: Invalid baseline shows a field error', async () => {
    show(
      <NorthStarCard
        reading={northStar()}
        passLine={{ basis: 'baseline', value: 12.6 }}
        baseline={baselineView({ open: true, errors: { value: true, source: true } })}
      />,
    );
    expect(screen.getByText('Enter a number above 0.')).toBeTruthy();
    expect(screen.getByText('Say where the figure comes from.')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Interviews per completed hire' }).getAttribute('aria-invalid')).toBe(
      'true',
    );
  });

  it('Scenario: After the first hire', () => {
    show(
      <NorthStarCard
        reading={northStar(obs(11, 11, 1, true))}
        passLine={{ basis: 'baseline', value: 12.6 }}
        baseline={null}
      />,
    );
    expect(screen.getByText('1 hire, small sample')).toBeTruthy();
    expect(barRow('Observed')?.textContent).toContain('11');
  });
});

const supporting: MetricReading[] = [
  { key: 'shortlist_acceptance_rate', actual: obs(7 / 9, 7, 9, true), baseline: NYA, projection: NYA },
  { key: 'evidence_coverage', actual: obs(0.64, 4, 4), baseline: NYA, projection: NYA },
  { key: 'time_to_decision', actual: obs(6, 4, 4), baseline: NYA, projection: NYA },
  { key: 'candidates_interviewed_per_completed_hire', actual: NYA, baseline: illustrative(8), projection: proj(3.8) },
  { key: 'hiring_manager_hours_per_hire', actual: NYA, baseline: illustrative(24), projection: proj(7) },
];
const waitingPacks = [{ jobId: 'job-1', packId: 'pack-1' }];
const ready: SupportingView = {
  status: 'ready',
  rows: supporting.map((reading) => ({ reading, next: nextStep(reading, { declined: 2, thin: 3, waitingPacks }) })),
};
const rowOf = (name: string) => screen.getByRole('row', { name: new RegExp(`^${name}`) });
const cells = (name: string) =>
  within(rowOf(name))
    .getAllByRole('cell')
    .map((c) => c.textContent);

describe('Feature: Supporting metrics with basis and next step (AIV-P2-026)', () => {
  it.each([
    ['Shortlist acceptance rate', ['78%', '7 of 9'], ['Observed', 'Small sample'], 'Review the 2 declined'],
    ['Evidence found', ['64%', '4 jobs'], ['Observed'], 'Close 3 thin competencies'],
    ['Time to decision', ['6 days', '4 decisions'], ['Observed', 'No baseline recorded'], '1 decision pack is waiting'],
    [
      'Candidates interviewed per completed hire',
      ['Not yet available'],
      ['Projection', '3.8', 'Baseline: 8 or more'],
      'Available after the first hire',
    ],
    [
      'Hiring owner hours per hire',
      ['Not yet available'],
      ['Projection', '7 h', 'Baseline: about 24 h'],
      'Available after the first hire',
    ],
  ])('Scenario Outline: the row "%s" shows its value, basis and next step', (metric, values, bases, next) => {
    show(<SupportingMetrics view={ready} />);
    const [, value, basis, step] = cells(metric);
    for (const v of values) expect(value).toContain(v);
    for (const b of bases) expect(basis).toContain(b);
    expect(step).toBe(next);
  });

  it('Scenario: A projection is never in the value column', () => {
    show(<SupportingMetrics view={ready} />);
    const [, value, basis] = cells('Hiring owner hours per hire');
    expect(value).toBe('Not yet available');
    expect(basis).toContain('Projection7 h');
  });

  it('Scenario: Next step opens the right place', () => {
    show(<SupportingMetrics view={ready} />);
    expect(screen.getByRole('link', { name: '1 decision pack is waiting' }).getAttribute('href')).toBe(
      '/app/jobs/job-1/packs/pack-1',
    );
    expect(screen.getByRole('link', { name: 'Close 3 thin competencies' }).getAttribute('href')).toBe('#thin-evidence');
  });

  it('Scenario: Error state', async () => {
    const onRetry = vi.fn();
    show(<SupportingMetrics view={{ status: 'error', onRetry }} />);
    expect(screen.getByRole('alert').textContent).toContain('We could not load these metrics.');
    expect(screen.queryByText(/%/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});

const thin = (name: string, job: string, weight: number, backed: number): ThinRow => ({
  jobId: job,
  jobTitle: job,
  competencyId: name,
  name,
  weightPercent: weight,
  backed,
  of: 10,
  unbacked: ['p1'],
  candidates: [{ candidateId: 'p1', name: 'Daniel Novak' }],
});

const job = (id: string, title: string, over: Partial<JobRow> = {}): JobRow => ({
  id,
  title,
  team: null,
  location: null,
  stage: 'round_1',
  rubric: { approved: true, latest: 'approved' },
  backed: 0,
  step: null,
  round: null,
  needsYou: 0,
  nextAction: null,
  hiringOwner: null,
  assessed: 64,
  client: null,
  clientId: null,
  ...over,
});

describe('Feature: Decisions needed, thin evidence and active jobs (AIV-P2-027)', () => {
  it('Scenario: Decisions waiting on a person', () => {
    show(
      <DecisionsNeeded
        items={[
          { kind: 'pack', jobId: 'j1', packId: 'p1', job: 'Senior AI Engineer', members: 3 },
          {
            kind: 'scorecard',
            interviewId: 'i1',
            candidate: 'Daniel Novak',
            job: 'Senior AI Engineer',
            round: 1,
            at: null,
          },
          { kind: 'rubric', jobId: 'j2', job: 'Senior Product Designer', competencies: 6 },
        ]}
      />,
    );
    expect(screen.getByText('Decide on the Round 2 shortlist')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open decision pack' }).getAttribute('href')).toBe('/app/jobs/j1/packs/p1');
    expect(screen.getByText('Complete a Round 1 scorecard')).toBeTruthy();
    expect(screen.getByText('Daniel Novak, Senior AI Engineer.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open scorecard' }).getAttribute('href')).toBe('/app/interviews/i1');
    expect(
      screen.getByText(
        'Senior Product Designer. 6 competencies drafted. Assessment stays paused until the hiring owner approves.',
      ),
    ).toBeTruthy();
  });

  it('Scenario: Thin evidence is a gap to close', () => {
    const rows = [
      thin('Arabic and bilingual NLP', 'Senior AI Engineer', 10, 2),
      thin('Cost and reliability', 'Senior AI Engineer', 15, 3),
      thin('Stakeholder communication', 'Senior Product Manager, Payments', 10, 3),
    ];
    show(<ThinEvidence rows={rows} drafts={new Map()} />);
    expect(
      screen.getByText(
        'Competencies backed by real work for 3 or fewer of the top 10 candidates. Thin evidence is a gap to close, not a reason to reject.',
      ),
    ).toBeTruthy();
    const items = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(items).toEqual([
      'Arabic and bilingual NLPSenior AI Engineer · weight 10%2 of 10 backed',
      'Cost and reliabilitySenior AI Engineer · weight 15%3 of 10 backed',
      'Stakeholder communicationSenior Product Manager, Payments · weight 10%3 of 10 backed',
    ]);
  });

  it('Scenario: Nothing thin', () => {
    show(<ThinEvidence rows={[]} drafts={new Map()} />);
    expect(screen.getByText('No thin competencies on jobs with an approved scoring guide.')).toBeTruthy();
  });

  it('Scenario: Active jobs: every open job, the one still writing its scoring guide included, with "All jobs"', () => {
    const rows = [
      job('j1', 'Senior AI Engineer'),
      job('j2', 'Senior Product Manager, Payments'),
      job('j3', 'QA Automation Engineer', { stage: 'collecting_evidence' }),
      job('j4', 'Staff Backend Engineer', { stage: 'collecting_evidence' }),
      job('j5', 'Senior Product Designer', {
        stage: 'defining_rubric',
        rubric: { approved: false, latest: 'draft' },
        backed: 0,
        step: 'rubric',
        round: null,
        needsYou: 0,
        assessed: 0,
        nextAction: { kind: 'approve_rubric' },
      }),
    ];
    show(<ActiveJobs rows={rows} canImport={false} />);
    const region = screen.getByRole('region', { name: 'Active jobs' });
    expect(within(region).getAllByRole('row')).toHaveLength(6);
    const designer = within(region).getByRole('row', { name: /^Senior Product Designer/ });
    for (const text of ['Job and scoring guide', '0', 'Starts after scoring guide approval', 'Draft, needs approval'])
      expect(designer.textContent).toContain(text);
    expect(within(region).getByRole('link', { name: 'All jobs' }).getAttribute('href')).toBe('/app/jobs');
    expect(within(region).queryByRole('tablist')).toBeNull();
  });

  it('Scenario: Active jobs shows only the first 5 of 7 rows given, the rest behind "All jobs"', () => {
    const rows = Array.from({ length: 7 }, (_, i) => job(`j${i}`, `Job ${i}`));
    show(<ActiveJobs rows={rows} canImport={false} />);
    const region = screen.getByRole('region', { name: 'Active jobs' });
    expect(within(region).getAllByRole('row')).toHaveLength(6);
    expect(within(region).queryByRole('row', { name: /^Job 5/ })).toBeNull();
  });
});
