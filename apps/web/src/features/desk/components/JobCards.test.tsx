// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { PaceRow } from '../domain/desk.ts';
import { JobsByPace } from './JobsByPace.tsx';

// AIV-P2-018: the pace table, with the ticket's five synthetic jobs on 18 November.

afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});
const show = (rows: PaceRow[]) =>
  render(
    <IntlProvider {...intl}>
      <JobsByPace rows={rows} />
    </IntlProvider>,
  );

const ROWS: PaceRow[] = [
  {
    jobId: 'a',
    job: 'Senior AI Engineer',
    daysOpen: 21,
    stage: 'round_1',
    daysInStage: 4,
    deadline: { on: '2026-11-18', kind: 'decision' },
    dueIn: 0,
    pace: { pace: 'on_track' },
  },
  {
    jobId: 'b',
    job: 'Senior Product Manager, Payments',
    daysOpen: 26,
    stage: 'round_1',
    daysInStage: 6,
    deadline: { on: '2026-11-21', kind: 'shortlist' },
    dueIn: 3,
    pace: { pace: 'on_track' },
  },
  {
    jobId: 'c',
    job: 'QA Automation Engineer',
    daysOpen: 9,
    stage: 'collecting_evidence',
    daysInStage: 5,
    deadline: { on: '2026-11-25', kind: 'shortlist' },
    dueIn: 7,
    pace: { pace: 'at_risk', reason: 'evidence_slow' },
  },
  {
    jobId: 'd',
    job: 'Staff Backend Engineer',
    daysOpen: 14,
    stage: 'collecting_evidence',
    daysInStage: 8,
    deadline: { on: '2026-11-20', kind: 'shortlist' },
    dueIn: 2,
    pace: { pace: 'at_risk', reason: 'requests_open', count: 6 },
  },
  {
    jobId: 'e',
    job: 'Senior Product Designer',
    daysOpen: 5,
    stage: 'defining_rubric',
    daysInStage: 3,
    deadline: null,
    dueIn: null,
    pace: { pace: 'blocked', reason: 'rubric_not_approved' },
  },
];

describe('Scenario Outline: Each job shows its pace and reason', () => {
  it('shows days open, stage, days in stage, deadline and pace for each row', () => {
    show(ROWS);
    const rows = within(screen.getByRole('table', { name: 'Jobs by pace' }))
      .getAllByRole('row')
      .slice(1);
    expect(
      rows.map((r) =>
        within(r)
          .getAllByRole('cell')
          .map((c) => c.textContent),
      ),
    ).toEqual([
      ['Senior AI Engineer', '21', 'Round 1 interviews', '4', 'Decision due today', 'On track'],
      ['Senior Product Manager, Payments', '26', 'Round 1 interviews', '6', 'Shortlist due 21 Nov', 'On track'],
      ['QA Automation Engineer', '9', 'Collecting evidence', '5', 'Shortlist due 25 Nov', 'At risk: evidence slow'],
      ['Staff Backend Engineer', '14', 'Collecting evidence', '8', 'Shortlist due 20 Nov', 'At risk: 6 requests open'],
      [
        'Senior Product Designer',
        '5',
        'Writing the scoring guide',
        '3',
        'Not started',
        'Blocked: scoring guide not approved',
      ],
    ]);
  });

  it('Scenario: Pace is never shown by colour alone: every chip has an icon and a word', () => {
    show(ROWS);
    for (const label of [
      'On track',
      'At risk: evidence slow',
      'At risk: 6 requests open',
      'Blocked: scoring guide not approved',
    ])
      for (const chip of screen.getAllByText(label)) expect(chip.querySelector('svg')).toBeTruthy();
  });
});

describe('Scenario: A job with no deadline is not judged', () => {
  it('reads "No deadline set" and claims no risk', () => {
    show([{ ...ROWS[3], deadline: null, dueIn: null, pace: { pace: 'no_deadline' } } as PaceRow]);
    expect(screen.getAllByText('No deadline set')).toHaveLength(2);
    expect(screen.queryByText(/At risk|Blocked/)).toBeNull();
  });
});

describe('Scenario: Empty state', () => {
  it('says to add a job', () => {
    show([]);
    expect(screen.getByText('No open jobs. Add a job to start.')).toBeTruthy();
  });
});
