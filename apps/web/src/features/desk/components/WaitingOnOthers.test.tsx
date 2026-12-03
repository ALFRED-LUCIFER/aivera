// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { WaitingOnOthers, type DeskState } from './WaitingOnOthers.tsx';

afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const show = (state: DeskState) =>
  render(
    <IntlProvider {...intl}>
      <WaitingOnOthers state={state} />
    </IntlProvider>,
  );

const since = new Date('2026-11-10T06:00:00Z');

describe('Waiting on others: states (AIV-P1-014, AIV-P2-016, AIV-P2-017)', () => {
  it('empty: nothing is waiting on others', () => {
    show({ status: 'ready', items: [] });
    expect(screen.getByText('Nothing is waiting on others.')).toBeTruthy();
  });

  it('loading is announced as busy, with skeleton rows and no figures', () => {
    show({ status: 'loading' });
    expect(screen.getByRole('status').getAttribute('aria-busy')).toBe('true');
    expect(screen.getByRole('status').textContent).toBe('Loading what is waiting…');
    expect(screen.queryByText(/\d/)).toBeNull();
  });

  it('error: "We could not load your desk." with "Try again"', async () => {
    const onRetry = vi.fn();
    show({ status: 'error', onRetry });
    expect(screen.getByRole('alert').textContent).toContain('We could not load your desk.');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});

describe('Scenario: Waiting on others shows what Credalent is chasing', () => {
  it('evidence from one candidate with its reminders and age, several as one row, and rubric approvals', () => {
    show({
      status: 'ready',
      items: [
        {
          kind: 'evidence',
          key: 'e1',
          candidateId: 'omar',
          jobId: 'j1',
          job: 'Senior AI Engineer',
          candidate: 'Omar Al Suwaidi',
          reminders: 2,
          since,
          age: 8,
        },
        {
          kind: 'evidenceGroup',
          key: 'e2',
          jobId: 'j3',
          job: 'QA Automation Engineer',
          count: 5,
          opened: 2,
          since,
          age: 2,
        },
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
      ],
    });
    const rows = screen.getAllByRole('listitem').map((r) => r.textContent);
    expect(rows).toEqual([
      'Evidence from Omar Al SuwaidiSenior AI Engineer. Reminded automatically twice.8 daysStep in',
      'Evidence from 5 candidatesQA Automation Engineer. 2 of 5 opened the request.2 days',
      'Scoring guide approvalStaff Backend Engineer, version 2. With the VP Engineering.1 dayOpen',
      'Scoring guide approvedSenior AI Engineer, version 2.DoneOpen',
    ]);
    // SAFETY: mutation check: dropped `&request=open` from the Step in href -> this test failed
    // "Step in" opens the profile with the request panel; it is a link, so it sends nothing by itself.
    const stepIn = screen.getByRole('link', { name: 'Step in: evidence for Senior AI Engineer' });
    expect(stepIn.getAttribute('href')).toBe('/app/candidates/omar?job=j1&request=open');
    expect(stepIn.tagName).toBe('A');
    expect(screen.getByRole('link', { name: 'Open the Senior AI Engineer scoring guide' }).getAttribute('href')).toBe(
      '/app/jobs/j4/rubric',
    );
  });
});

describe('AIV-P2-015: a shortlist link waits on the client until they respond', () => {
  it('reads "Client to respond" with the job and client, its age, and opens the pack', () => {
    show({
      status: 'ready',
      items: [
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
      ],
    });
    expect(screen.getByRole('listitem').textContent).toBe(
      'Client to respondSenior AI Engineer shortlist. Waiting for Falcon Pay.2 daysOpen',
    );
    expect(screen.getByRole('link', { name: 'Open pack: Senior AI Engineer' }).getAttribute('href')).toBe(
      '/app/jobs/j1/packs/p1',
    );
  });
});
