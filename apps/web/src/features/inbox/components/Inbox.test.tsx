// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { InboxData, InboxRow } from '../domain/inbox.ts';
import { Inbox, InboxLead, type InboxView } from './Inbox.tsx';

// AIV-P1-021: the states and lines the e2e spec does not reach on its seed (loading, error, a line on CV text alone,
// a summary that could not be written, a job still awaiting its rubric). Synthetic cast only (personas.md).
afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const show = (node: React.ReactNode) => render(<IntlProvider {...intl}>{node}</IntlProvider>);

const row = (personId: string, name: string, firstPass: InboxRow['firstPass']): InboxRow => ({
  personId,
  name,
  sources: ['linkedin', 'referral'],
  jobId: 'j-qa',
  jobTitle: 'QA Automation Engineer',
  jobs: 1,
  firstPass,
  submittedAt: null,
  latest: new Date('2026-11-16T08:00:00.000Z'),
});
const done = (backed: number, restsOn: Extract<InboxRow['firstPass'], { status: 'done' }>['restsOn']) =>
  ({ status: 'done', backed, of: 3, nextStep: backed >= 2 ? 'assess_fully' : 'request_evidence', restsOn }) as const;

const rows = [
  row(
    'p-fatima',
    'Fatima Al Hammadi',
    done(3, {
      source: 'ai',
      text: '148 of 171 test cases in checkout-e2e are hers.',
      claim: false,
      citations: [{ itemId: 'i1', quote: '148 of 171 test cases', start: 0, end: 21 }],
    }),
  ),
  row(
    'p-sneha',
    'Sneha Iyer',
    done(2, {
      source: 'ai',
      text: 'Says she ran RAG in production.',
      claim: true,
      citations: [{ itemId: 'i-cv', quote: 'ran RAG in production', start: 0, end: 21 }],
    }),
  ),
  row('p-mark', 'Mark Reyes', done(1, null)),
  row('p-paolo', 'Paolo Garcia', done(0, { source: 'cv_only' })),
  row('p-youssef', 'Youssef Aziz', { status: 'awaiting_rubric' }),
];
const data: InboxData = {
  rows,
  worth: ['p-fatima', 'p-sneha'],
  lead: {
    arrivals: 7,
    since: new Date('2026-11-13T08:00:00.000Z'),
    sinceThisWeek: true,
    sources: 5,
    several: 1,
  },
};
const ready = (overrides: Partial<Extract<InboxView, { status: 'ready' }>> = {}): InboxView => ({
  status: 'ready',
  data,
  view: 'everyone',
  rows,
  total: rows.length,
  onViewChange: vi.fn(),
  onShowMore: vi.fn(),
  ...overrides,
});
const rowOf = (name: string) => screen.getByRole('row', { name: new RegExp(`^${name}`) });

describe('Inbox', () => {
  it('says it is loading', () => {
    show(<Inbox view={{ status: 'loading' }} />);
    expect(screen.getByRole('status').textContent).toContain('Loading your inbox…');
  });

  it('Scenario: Loading and error: a failed read says so, and retries', async () => {
    const onRetry = vi.fn();
    show(<Inbox view={{ status: 'error', onRetry }} />);
    expect(screen.getByRole('alert').textContent).toBe('We could not load your inbox. Try again.');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalled();
  });

  it('Scenario: Empty inbox', () => {
    show(<Inbox view={ready({ data: { ...data, rows: [], worth: [] }, rows: [], total: 0 })} />);
    expect(screen.getByText('Nothing new. Applications appear here as they arrive.')).toBeTruthy();
    expect(screen.queryByRole('radiogroup')).toBeNull();
  });

  it('shows the five views with their counts', () => {
    show(<Inbox view={ready()} />);
    expect(screen.getAllByRole('radio').map((radio) => radio.closest('label')?.textContent)).toEqual([
      'Worth your time today 2',
      'Needs evidence 2',
      'Applied to several jobs 0',
      'Already submitted 0',
      'Everyone 5',
    ]);
  });

  it('marks a cited line with the highlighter, and never a claim', () => {
    show(<Inbox view={ready()} />);
    // Only the quoted phrase is marked, never the rest of the AI's line.
    expect(within(rowOf('Fatima Al Hammadi')).getByText('148 of 171 test cases').closest('mark')).not.toBeNull();
    expect(
      within(rowOf('Fatima Al Hammadi'))
        .getByText(/in checkout-e2e are hers\./)
        .closest('mark'),
    ).toBeNull();
    expect(within(rowOf('Fatima Al Hammadi')).getByRole('link', { name: 'Assess fully' }).getAttribute('href')).toBe(
      '/app/candidates/p-fatima?job=j-qa',
    );
    // SAFETY: mutation check: removed the `if (restsOn.claim)` branch -> this test failed (the claim was marked)
    expect(rowOf('Sneha Iyer').querySelector('mark')).toBeNull();
    expect(within(rowOf('Sneha Iyer')).getByText('Claim, not yet shown in work')).toBeTruthy();
  });

  it('leaves a line plain when no cited quote appears in it', () => {
    const plain = { source: 'ai', text: 'Built the deploy pipeline.', claim: false } as const;
    const quoted = { itemId: 'i9', quote: 'kept builds under ten minutes', start: 0, end: 29 };
    show(
      <Inbox view={ready({ rows: [row('p-tarek', 'Tarek Mansour', done(3, { ...plain, citations: [quoted] }))] })} />,
    );
    expect(rowOf('Tarek Mansour').querySelector('mark')).toBeNull();
    expect(within(rowOf('Tarek Mansour')).getByText('Built the deploy pipeline.')).toBeTruthy();
  });

  it('says what a line rests on when there is no cited line', () => {
    show(<Inbox view={ready()} />);
    expect(within(rowOf('Paolo Garcia')).getByText('CV only. Every must-have rests on a claim.')).toBeTruthy();
    expect(within(rowOf('Paolo Garcia')).getByRole('link', { name: 'Request evidence' })).toBeTruthy();
    expect(within(rowOf('Mark Reyes')).getByText('Summary not available yet')).toBeTruthy();
    expect(within(rowOf('Youssef Aziz')).getByText('Waiting for scoring guide approval')).toBeTruthy();
    expect(within(rowOf('Youssef Aziz')).queryByRole('link')).toBeNull();
  });

  it('Scenario: Strongest first, nobody rejected: the footer, and Show more while rows are left', async () => {
    const onShowMore = vi.fn();
    show(<Inbox view={ready({ rows: rows.slice(0, 2), onShowMore })} />);
    expect(
      screen.getByText(
        'Showing 2 of 5, strongest first pass at the top. The first pass orders your attention. Nobody is rejected automatically.',
      ),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(onShowMore).toHaveBeenCalled();
  });

  it('has no Show more when every row is shown', () => {
    show(<Inbox view={ready()} />);
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('AIV-P1-022: flags several jobs and an earlier submission, each with an icon and a word', () => {
    const tarek = { ...row('p-tarek', 'Tarek Mansour', done(3, null)), jobs: 2 };
    const anna = {
      ...row('p-anna', 'Anna Schmidt', { ...done(2, null), nextStep: 'check_before_acting' as const }),
      submittedAt: new Date('2026-11-03T08:00:00.000Z'),
    };
    show(<Inbox view={ready({ rows: [tarek, anna] })} />);
    expect(within(rowOf('Tarek Mansour')).getByText('2 jobs · best fit shown')).toBeTruthy();
    const several = within(rowOf('Tarek Mansour')).getByText('Applied to 2 jobs');
    expect(several.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    const submitted = within(rowOf('Anna Schmidt')).getByText('Already submitted, 3 Nov');
    expect(submitted.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(within(rowOf('Anna Schmidt')).getByRole('link', { name: 'Check before acting' })).toBeTruthy();
    expect(within(rowOf('Anna Schmidt')).queryByText(/Applied to/)).toBeNull();
  });
});

describe('InboxLead', () => {
  it('names a day this week by its weekday', () => {
    show(<InboxLead lead={data.lead} people={data.rows.length} />);
    expect(document.body.textContent).toBe(
      'New applications that have not been assessed yet. 7 since Friday from 5 sources, merged into 5 people. 1 of them applied to more than one of your jobs.',
    );
  });

  it('names an older day by its date, and says nothing more with no arrivals', () => {
    show(<InboxLead lead={{ ...data.lead, sinceThisWeek: false }} people={5} />);
    expect(document.body.textContent).toContain('7 since 13 Nov from 5 sources');
    cleanup();
    show(<InboxLead lead={{ ...data.lead, several: 0 }} people={5} />);
    expect(document.body.textContent).toMatch(/merged into 5 people\.$/);
    cleanup();
    show(<InboxLead lead={{ ...data.lead, arrivals: 0, since: null }} people={0} />);
    expect(document.body.textContent).toBe('New applications that have not been assessed yet.');
  });
});
