// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { rolesView, type HistoryView } from '../domain/history.ts';
import { AcrossJobs } from './AcrossJobs.tsx';
import { ScoreHistory } from './ScoreHistory.tsx';

// AIV-P1-046: the profile's score history, the scorecard's Audit trail and "Across your jobs". Synthetic cast only
// (Sara Haddad, ids opaque). The numbers follow the formula, not the artboard's illustrative 58 to 68 (#404).
afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});
const wrap = (node: React.ReactNode) => render(<IntlProvider {...intl}>{node}</IntlProvider>);

const INTERVIEW: Extract<HistoryView[number], { kind: 'interview' }> = {
  kind: 'interview',
  at: '2026-11-14T09:00:00.000Z',
  actor: { kind: 'member', name: 'Lina Haddad' },
  round: { round: 1, roundName: null },
  from: 55,
  to: 67,
  changes: [
    { name: 'LLM systems in production', from: 'supporting', to: 'medium', note: 'Walked through the refusal path.' },
    { name: 'Cost and reliability', from: 'medium', to: 'medium', note: 'Could not produce figures in the call.' },
  ],
};
const HISTORY: HistoryView = [
  INTERVIEW,
  {
    kind: 'assessed',
    at: '2026-11-10T09:00:00.000Z',
    actor: { kind: 'credalent' },
    from: null,
    to: 55,
    cause: null,
    count: 1,
  },
];
describe('ScoreHistory', () => {
  it('Scenario: Score history with reasons: the round, each change with its note, and the backed score', () => {
    wrap(<ScoreHistory steps={HISTORY} title="Interview history and score changes" headingId="history" />);
    expect(screen.getByRole('heading', { level: 2, name: 'Interview history and score changes' })).toBeDefined();
    const [round, assessed] = screen.getAllByRole('listitem');
    expect(round?.textContent).toContain('Round 1 · 14 Nov 2026');
    expect(round?.textContent).toContain(
      'LLM systems in production: Supporting to Medium. Walked through the refusal path.',
    );
    expect(round?.textContent).toContain('Cost and reliability: no change. Could not produce figures in the call.');
    expect(round?.textContent).toContain('Evidence score 55 to 67, out of 100.');
    expect(assessed?.textContent).toContain('Evidence assessed · 10 Nov 2026');
    expect(assessed?.textContent).toContain('First assessment. Evidence score 55 of 100.');
    // The profile names nobody; the Audit trail does.
    expect(screen.queryByText(/by /)).toBeNull();
  });

  // AIV-P1-172 "A score moves only with an audited cause": the history names it.
  it.each([
    ['evidence', 'Why: new evidence was mapped to the scoring guide.'],
    ['contradiction', 'Why: two sources were compared.'],
    ['rubric', 'Why: a new scoring guide version was approved.'],
  ] as const)('a re-assessment caused by %s says so', (cause, line) => {
    const step = {
      kind: 'assessed',
      at: '2026-11-12T09:00:00.000Z',
      actor: { kind: 'credalent' },
      from: 55,
      to: 49,
      cause,
      count: 1,
    };
    wrap(<ScoreHistory steps={[step as HistoryView[number]]} title="History" headingId="history" />);
    expect(screen.getByRole('listitem').textContent).toBe(
      `Evidence assessed · 12 Nov 2026${line}Evidence score 55 to 49, out of 100.`,
    );
  });

  // AIV-P1-221: a collapsed run of re-assessments that changed nothing.
  it('Scenario: Repeated unchanged re-assessments collapse into one line', () => {
    const step: HistoryView[number] = {
      kind: 'assessed',
      at: '2026-12-04T09:00:00.000Z',
      actor: { kind: 'credalent' },
      from: 63,
      to: 63,
      cause: 'evidence',
      count: 6,
    };
    wrap(<ScoreHistory steps={[step]} title="History" headingId="history" />);
    expect(screen.getByRole('listitem').textContent).toBe(
      'Evidence assessed · 4 Dec 2026Why: new evidence was mapped to the scoring guide.' +
        'Evidence score unchanged at 63 of 100. Assessed 6 times, nothing changed.',
    );
  });

  it('a step with no recorded cause adds no line', () => {
    wrap(<ScoreHistory steps={HISTORY.slice(1)} title="History" headingId="history" />);
    expect(screen.getByRole('listitem').textContent).not.toContain('Why:');
  });

  it('Audit trail: says who made each change', () => {
    wrap(<ScoreHistory steps={HISTORY} title="Audit trail" headingId="audit-trail" withActor />);
    const [round, assessed] = screen.getAllByRole('listitem');
    expect(round?.textContent).toContain('· 14 Nov 2026, 13:00 (Asia/Dubai) · by Lina Haddad');
    expect(assessed?.textContent).toContain('· by Credalent');
  });

  it('an interview the member may not open reads "Interview", and a member no longer known "a former member"', () => {
    wrap(
      <ScoreHistory
        steps={[{ ...INTERVIEW, actor: { kind: 'member', name: '' }, round: null }]}
        title="Audit trail"
        headingId="audit-trail"
        withActor
      />,
    );
    expect(screen.getByRole('listitem').textContent).toMatch(/^Interview · .* · by a former member/);
  });
});

describe('AcrossJobs', () => {
  const roles = rolesView('c-sara', 5, [
    {
      jobId: 'j-ai',
      title: 'Senior AI Engineer',
      fit: { status: 'scored', rank: 1, ranked: 64, backedScore: 67, upperBound: 84, meetsNeed: 4, competencyCount: 6 },
    },
    {
      jobId: 'j-backend',
      title: 'Staff Backend Engineer',
      fit: {
        status: 'scored',
        rank: 11,
        ranked: 31,
        backedScore: 46,
        upperBound: 63,
        meetsNeed: 3,
        competencyCount: 6,
      },
    },
    { jobId: 'j-design', title: 'Senior Product Designer', fit: { status: 'awaiting_rubric' } },
  ]);

  it('Scenario: Across roles: every job with its rank and score, the best fit marked', () => {
    wrap(<AcrossJobs roles={roles} />);
    expect(
      screen.getByText('One profile, however many jobs they apply to. They applied to 3 of your 5.'),
    ).toBeDefined();
    const [ai, backend, design] = screen.getAllByRole('listitem');
    expect(ai?.textContent).toContain('Senior AI Engineer · best fit, rank 1 of 64');
    expect(backend?.textContent).toContain('Staff Backend Engineer · rank 11 of 31');
    expect(backend?.textContent).toContain('46');
    expect(backend?.textContent).toContain('up to 63 if claims hold');
    expect(screen.getByRole('link', { name: 'Staff Backend Engineer' }).getAttribute('href')).toBe(
      '/app/candidates/c-sara?job=j-backend',
    );
    // Scenario: A role without an approved rubric.
    expect(design?.textContent).toContain('Not assessed: scoring guide not approved');
  });

  it('marks no best fit with one scored job', () => {
    expect(rolesView('c', 1, roles.jobs.slice(0, 1)).jobs[0]?.best).toBe(false);
  });

  // AIV-P1-278 "No best fit at zero".
  // SAFETY: mutation check: dropped `backed(best) > 0` from rolesView -> this test failed (the QA job was marked best).
  it('Scenario: No "best fit" at zero: the rank alone, in the band wording', () => {
    const zero = { backedScore: 0, upperBound: 30, meetsNeed: 0, competencyCount: 7 };
    const lukas = rolesView('c-lukas', 2, [
      {
        jobId: 'j-qa',
        title: 'Senior QA Automation Engineer',
        fit: { status: 'scored', rank: 19, ranked: 21, ...zero },
      },
      {
        jobId: 'j-ai',
        title: 'Senior AI Engineer',
        fit: { status: 'scored', rank: 3, tiedTo: 5, ranked: 9, ...zero },
      },
    ]);
    expect(lukas.jobs.map((j) => j.best)).toEqual([false, false]);
    wrap(<AcrossJobs roles={lukas} />);
    const [qa, ai] = screen.getAllByRole('listitem');
    expect(qa?.textContent).toContain('Senior QA Automation Engineer · claims only');
    expect(ai?.textContent).toContain('Senior AI Engineer · tied rank 3–5 of 9');
    expect(screen.queryByText(/best fit/)).toBeNull();
  });
});
