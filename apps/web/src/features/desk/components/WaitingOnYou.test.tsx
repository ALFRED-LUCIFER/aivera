// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { YouItem } from '../domain/desk.ts';
import { WaitingOnYou } from './WaitingOnYou.tsx';

// AIV-P2-017 (and AIV-P1-084's rubrics to approve): My desk's "Waiting on you". Synthetic job titles and names.

afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});
const show = (items: YouItem[]) =>
  render(
    <IntlProvider {...intl}>
      <WaitingOnYou items={items} />
    </IntlProvider>,
  );

const since = new Date('2026-11-15T06:00:00Z');
const ITEMS: YouItem[] = [
  { kind: 'rubric', key: 'r', jobId: 'j5', job: 'Senior Product Designer', version: 1, returned: false, since, age: 3 },
  { kind: 'pack', key: 'p', jobId: 'j1', packId: 'p1', job: 'Senior AI Engineer', members: 3, since, age: 1 },
  {
    kind: 'scorecard',
    key: 's',
    interviewId: 'i1',
    job: 'Senior AI Engineer',
    candidate: 'Daniel Novak',
    round: 1,
    scheduledAt: '2026-11-18T10:00:00.000Z',
    today: true,
    since,
    age: 0,
  },
  { kind: 'triage', key: 't', job: '', count: 212, since, age: 0 },
];

describe('Scenario: Waiting on you is ordered oldest first', () => {
  it('shows each item with its context, age and action, in the order given', () => {
    show(ITEMS);
    expect(screen.getByRole('heading', { level: 2, name: 'Waiting on you' })).toBeTruthy();
    const rows = screen.getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual([
      'Approve the scoring guideSenior Product Designer, version 1. Assessment cannot start.3 daysOpen',
      'Decide the shortlistSenior AI Engineer. Pack ready, 3 candidates.1 dayOpen pack',
      'Round 1 scorecard: Daniel NovakSenior AI Engineer. Interview today at 14:00.TodayOpen',
      'Triage new applications212 new applications across your jobs.TodayOpen inbox',
    ]);
    expect(
      within(rows[0] as HTMLElement)
        .getByRole('link', { name: 'Open the Senior Product Designer scoring guide' })
        .getAttribute('href'),
    ).toBe('/app/jobs/j5/rubric');
    expect(screen.getByRole('link', { name: 'Open pack: Senior AI Engineer' }).getAttribute('href')).toBe(
      '/app/jobs/j1/packs/p1',
    );
    expect(
      screen.getByRole('link', { name: 'Open the round 1 scorecard for Senior AI Engineer' }).getAttribute('href'),
    ).toBe('/app/interviews/i1');
    expect(screen.getByRole('link', { name: 'Open inbox' }).getAttribute('href')).toBe('/app/inbox');
  });

  it('a returned version says so in words, not colour alone; an unnamed applicant is "an applicant"', () => {
    show([
      { ...ITEMS[0], returned: true } as YouItem,
      { ...(ITEMS[2] as YouItem & { kind: 'scorecard' }), candidate: null, today: false, scheduledAt: null },
    ]);
    expect(screen.getByText('Returned with a note')).toBeTruthy();
    expect(screen.getByText('Round 1 scorecard: an applicant')).toBeTruthy();
    expect(screen.getByText('Senior AI Engineer. Not scheduled yet.')).toBeTruthy();
  });
});

describe('Scenario: Empty queues', () => {
  it('says nothing is waiting on you', () => {
    show([]);
    expect(screen.getByText('Nothing is waiting on you.')).toBeTruthy();
    expect(screen.queryByRole('listitem')).toBeNull();
  });
});
