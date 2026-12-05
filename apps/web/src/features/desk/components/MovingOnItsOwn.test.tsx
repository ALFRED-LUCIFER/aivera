// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { OthersItem } from '../domain/desk.ts';
import { MovingOnItsOwn } from './MovingOnItsOwn.tsx';

// AIV-P1-266: what waits on others, collapsed under the action cards (AIV-P1-014 approvals, AIV-P2-015 client links).

afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const show = (items: OthersItem[]) =>
  render(
    <IntlProvider {...intl}>
      <MovingOnItsOwn items={items} />
    </IntlProvider>,
  );

const since = new Date('2026-11-10T06:00:00Z');

describe('Moving on its own', () => {
  it('nothing waiting on others renders nothing', () => {
    const { container } = show([]);
    expect(container.textContent).toBe('');
  });

  it('is collapsed until opened, then lists rubric approvals and client links with their age and an action', async () => {
    show([
      {
        kind: 'approval',
        key: 'a1',
        jobId: 'j2',
        job: 'Staff Backend Engineer',
        version: 2,
        owner: { name: 'VP Engineering', titled: true },
        done: false,
        since,
        age: 1,
      },
      {
        kind: 'approval',
        key: 'a2',
        jobId: 'j4',
        job: 'Senior AI Engineer',
        version: 2,
        owner: null,
        done: true,
        since,
        age: 1,
      },
      {
        kind: 'client',
        key: 'c1',
        shareId: 's1',
        job: 'Senior AI Engineer',
        client: 'Falcon Pay',
        href: '/app/jobs/j1/packs/p1',
        since,
        age: 2,
      },
    ]);
    const summary = screen.getByText('Moving on its own (3)');
    expect(summary.closest('details')?.open).toBe(false);
    await userEvent.click(summary);
    expect(summary.closest('details')?.open).toBe(true);
    expect(screen.getAllByRole('listitem').map((r) => r.textContent)).toEqual([
      'Scoring guide approvalStaff Backend Engineer, version 2. With the VP Engineering.1 dayOpen',
      'Scoring guide approvedSenior AI Engineer, version 2.DoneOpen',
      'Client to respondSenior AI Engineer shortlist. Waiting for Falcon Pay.2 daysOpen',
    ]);
    expect(screen.getByRole('link', { name: 'Open the Senior AI Engineer scoring guide' }).getAttribute('href')).toBe(
      '/app/jobs/j4/rubric',
    );
    expect(screen.getByRole('link', { name: 'Open pack: Senior AI Engineer' }).getAttribute('href')).toBe(
      '/app/jobs/j1/packs/p1',
    );
  });
});
