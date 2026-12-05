// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { JobCard } from '../domain/desk.ts';
import { JobCards } from './JobCards.tsx';

// AIV-P1-266: "Your jobs" on My desk. Synthetic jobs and clients.

afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const show = (jobs: JobCard[]) =>
  render(
    <IntlProvider {...intl}>
      <JobCards jobs={jobs} />
    </IntlProvider>,
  );

const QA: JobCard = {
  jobId: 'qa',
  title: 'QA Automation Engineer',
  client: 'Falcon Pay',
  cvs: 21,
  best: 82,
  counts: { interview: 3, verifyFirst: 2, maybe: 6, moreEvidence: 10 },
  next: { kind: 'sendShortlist', packId: 'p1' },
};

const href = (name: string) => screen.getByRole('link', { name }).getAttribute('href');

describe('Scenario: Her jobs, each with its best match and one next action', () => {
  it('"82% best", "Falcon Pay · 21 CVs", "3 to interview · 2 to verify" and "Send shortlist"', () => {
    show([QA]);
    const card = screen.getByRole('heading', { level: 3 }).closest('li') as HTMLElement;
    expect(within(card).getByRole('heading', { level: 3 }).textContent).toBe('QA Automation Engineer');
    expect(within(card).getByRole('img', { name: '82% best' })).toBeTruthy();
    expect(card.textContent).toContain('Falcon Pay · 21 CVs');
    expect(card.textContent).toContain('3 to interview · 2 to verify');
    expect(
      within(card).getByRole('link', { name: 'Send shortlist: QA Automation Engineer' }).getAttribute('href'),
    ).toBe('/app/jobs/qa/packs/p1');
  });

  it('each bucket count says its bucket in words, beside a legend of words: never colour alone', () => {
    show([QA]);
    expect(
      screen.getByRole('img', {
        name: 'Suggestions across 21 candidates: Interview 3, Verify first 2, Maybe 6, Needs more evidence 10',
      }),
    ).toBeTruthy();
    expect(
      within(screen.getByRole('list', { name: 'Suggestions' }))
        .getAllByRole('listitem')
        .map((l) => l.textContent),
    ).toEqual(['Interview', 'Verify first', 'Maybe', 'Needs more evidence']);
  });

  it('each next action names its job and opens the right page', () => {
    show([
      { ...QA, jobId: 'ai', title: 'Senior AI Engineer', next: { kind: 'decideRound2', packId: 'p2' } },
      { ...QA, jobId: 'pm', title: 'Senior Product Manager', client: null, next: { kind: 'reviewTop', count: 3 } },
      { ...QA, jobId: 'sb', title: 'Staff Backend Engineer', next: { kind: 'askProof', count: 3 } },
      { ...QA, jobId: 'pd', title: 'Senior Product Designer', best: null, cvs: 0, next: { kind: 'addCvs' } },
    ]);
    expect(href('Decide Round 2: Senior AI Engineer')).toBe('/app/jobs/ai/packs/p2');
    expect(href('Review top 3: Senior Product Manager')).toBe('/app/jobs/pm/candidates');
    expect(href('Ask 3 for proof: Staff Backend Engineer')).toBe('/app/jobs/sb/candidates');
    expect(href('Add CVs: Senior Product Designer')).toBe('/app/jobs/pd/import');
    // No client: the CVs alone. Nobody assessed: no figure, never a made-up 0 (AGENTS.md 1.7).
    expect(screen.getByText('21 CVs')).toBeTruthy();
    expect(screen.getByText('No one assessed yet')).toBeTruthy();
  });

  it('no open job: "No open jobs yet." and no legend', () => {
    show([]);
    expect(screen.getByText('No open jobs yet.')).toBeTruthy();
    expect(screen.queryByRole('list')).toBeNull();
  });
});
