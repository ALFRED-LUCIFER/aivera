// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startingDraft, type ScorecardCompetency, type ScorecardData } from '@/features/scorecard/domain/scorecard.ts';
import { LiveClient } from './LiveClient.tsx';

// AIV-P1-196: the live interview page over the scorecard's own draft, the server action and the router faked. Daniel
// Novak's Round 1 on Senior AI Engineer (synthetic cast, personas.md).
const fake = vi.hoisted(() => ({ save: vi.fn(), push: vi.fn(), refresh: vi.fn() }));
vi.mock('@/features/scorecard/services/saveDraft.ts', () => ({ saveScorecardDraft: fake.save }));
vi.mock('@/features/scorecard/services/submitScorecard.ts', () => ({ submitScorecard: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: fake.push, refresh: fake.refresh }) }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
beforeEach(() => fake.save.mockResolvedValue(true));

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const competency = (competencyId: string, name: string): ScorecardCompetency => ({
  competencyId,
  name,
  weightPercent: 20,
  evidence: null,
  description: null,
  liveTask: null,
  questions: [
    { text: `How did you measure ${name}?`, strongAnswer: 'A method', weakAnswer: 'A number', citations: [] },
  ],
});
const competencies = [
  competency('0190d4a2-0000-7000-9000-000000000040', 'Retrieval and evaluation'),
  competency('0190d4a2-0000-7000-9000-000000000041', 'Cost and reliability'),
];
const data = (over: Partial<ScorecardData> = {}): ScorecardData => ({
  interviewId: '0190d4a2-0000-7000-9000-000000000060',
  candidate: 'Daniel Novak',
  job: 'Senior AI Engineer',
  round: 1,
  roundName: null,
  plan: [null, null, null],
  scheduledAt: '2026-11-18T10:00:00.000Z',
  today: true,
  interviewer: null,
  profileHref: '/app/candidates/p-daniel?job=j-ai',
  rankingHref: '/app/jobs/j-ai/candidates',
  video: true,
  meetingUrl: null,
  meetingTool: null,
  submitted: false,
  assessed: null,
  competencies,
  guide: null,
  canEdit: true,
  draft: startingDraft(competencies, null),
  ...over,
});
const show = (over: Partial<ScorecardData> = {}) =>
  render(
    <IntlProvider {...intl}>
      <LiveClient data={data(over)} />
    </IntlProvider>,
  );

describe('Scenario: The live page lays out the scorecard for the call', () => {
  it('names the round, says it is live, leads back to the scorecard and holds the call panel', () => {
    show();
    expect(screen.getByRole('heading', { level: 1, name: 'Round 1 with Daniel Novak' })).toBeTruthy();
    expect(screen.getByText('Live view')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'End interview and review' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Video call' }).textContent).toContain('No meeting link yet.');
    expect(screen.queryByRole('link', { name: /^Join the call/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Submit scorecard' })).toBeNull();
  });

  it('opens the meeting link in its tool, in a new window, beside the page (AIV-P1-197)', () => {
    show({ meetingUrl: 'https://meet.google.com/abc-defg-hij', meetingTool: 'meet' });
    const join = screen.getByRole('link', { name: /^Join the call in Google Meet/ });
    expect(join.getAttribute('href')).toBe('https://meet.google.com/abc-defg-hij');
    expect(join.getAttribute('target')).toBe('_blank');
    expect(join.getAttribute('rel')).toBe('noopener noreferrer');
    expect(screen.getByText('The call opens in its own window. Keep this page beside it.')).toBeTruthy();
    // Still one primary button: the join is secondary.
    expect(screen.getByRole('button', { name: 'End interview and review' }).className).toContain('bg-action');
    expect(join.className).not.toContain('bg-action');
  });

  it('tells a viewer who may not see the link only that one is saved', () => {
    show({ meetingUrl: null, meetingTool: 'teams', canEdit: false });
    expect(screen.getByText('Teams meeting link saved')).toBeTruthy();
    expect(screen.queryByRole('link', { name: /^Join the call/ })).toBeNull();
  });

  it('counts a competency covered once it is rated, and saves the rating to the draft', async () => {
    show();
    expect(screen.getByText('0 of 2 competencies rated')).toBeTruthy();
    expect(screen.getByText('0 of 2 questions marked')).toBeTruthy();
    const card = screen.getByRole('region', { name: /^Retrieval and evaluation/ });
    await userEvent.click(within(card).getByRole('radio', { name: 'Clearly shown' }));
    expect(screen.getByText('1 of 2 competencies rated')).toBeTruthy();
    await waitFor(() => expect(fake.save).toHaveBeenCalled(), { timeout: 3000 });
    const saved = fake.save.mock.calls.at(-1)?.[0] as { draft: ScorecardData['draft'] };
    expect(saved.draft.competencies[0]?.rating).toBe('clearly_shown');
  });

  it('counts a question marked "Not asked" as marked, and its untested competency as not rated', async () => {
    show();
    const card = screen.getByRole('region', { name: /^Cost and reliability/ });
    await userEvent.click(within(card).getByRole('button', { name: 'Not asked' }));
    expect(screen.getByText('1 of 2 questions marked')).toBeTruthy();
    expect(screen.getByText('0 of 2 competencies rated')).toBeTruthy();
    expect(within(card).getByText('Not assessed in this round · stays a gap')).toBeTruthy();
  });

  it('ends the interview on the scorecard only once the last change is saved', async () => {
    show();
    const card = screen.getByRole('region', { name: /^Retrieval and evaluation/ });
    await userEvent.click(within(card).getByRole('radio', { name: 'Clearly shown' }));
    const saving = Promise.withResolvers<boolean>();
    fake.save.mockReturnValue(saving.promise);
    await userEvent.click(screen.getByRole('button', { name: 'End interview and review' }));
    // SAFETY: mutation check: pushed before awaiting the save in saveAndGo -> this test failed
    expect(fake.push).not.toHaveBeenCalled();
    const sent = fake.save.mock.calls.at(-1)?.[0] as { draft: ScorecardData['draft'] };
    expect(sent.draft.competencies[0]?.rating).toBe('clearly_shown');
    saving.resolve(true);
    await waitFor(() => expect(fake.push).toHaveBeenCalledWith(`/app/interviews/${data().interviewId}`));
  });

  it('saves a change made while the ending save ran before it leaves', async () => {
    show();
    const card = screen.getByRole('region', { name: /^Retrieval and evaluation/ });
    const first = Promise.withResolvers<boolean>();
    fake.save.mockReturnValueOnce(first.promise);
    await userEvent.click(screen.getByRole('button', { name: 'End interview and review' }));
    await userEvent.click(within(card).getByRole('radio', { name: 'Strongly shown' }));
    first.resolve(true);
    // SAFETY: mutation check: pushed after the first save whatever changed during it -> this test failed
    await waitFor(() => expect(fake.push).toHaveBeenCalled());
    const last = fake.save.mock.calls.at(-1)?.[0] as { draft: ScorecardData['draft'] };
    expect(last.draft.competencies[0]?.rating).toBe('strongly_shown');
    expect(fake.save.mock.invocationCallOrder.at(-1)).toBeLessThan(fake.push.mock.invocationCallOrder[0] ?? 0);
  });

  it('reads only, with a line saying why, for someone who may not fill it in', () => {
    show({ canEdit: false });
    expect(screen.getByText(/You can read this scorecard but not change it/)).toBeTruthy();
    expect(
      within(screen.getByRole('region', { name: /^Retrieval and evaluation/ }))
        .getByRole('radio', { name: 'Clearly shown' })
        // Disabled through its fieldset, so the attribute sits on the group, not the radio.
        .matches(':disabled'),
    ).toBe(true);
  });
});
