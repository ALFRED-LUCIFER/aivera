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
  submitted: false,
  assessed: null,
  competencies,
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
    // The one primary action ends the live view on the scorecard, where submitting happens (AGENTS.md 1.5).
    expect(screen.getByRole('link', { name: 'End interview and review' }).getAttribute('href')).toBe(
      `/app/interviews/${data().interviewId}`,
    );
    expect(screen.getByRole('region', { name: 'Video call' }).textContent).toContain('The Teams call will open here');
    expect(screen.queryByRole('button', { name: 'Submit scorecard' })).toBeNull();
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

  it('counts a question marked "Not asked" as marked', async () => {
    show();
    const card = screen.getByRole('region', { name: /^Cost and reliability/ });
    await userEvent.click(within(card).getByRole('button', { name: 'Not asked' }));
    expect(screen.getByText('1 of 2 questions marked')).toBeTruthy();
    // Its only question not asked: the competency stays a gap, so it counts as covered.
    expect(screen.getByText('1 of 2 competencies rated')).toBeTruthy();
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
