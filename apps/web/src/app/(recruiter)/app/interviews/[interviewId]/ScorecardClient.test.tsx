// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Scorecard } from '@/features/scorecard/components/Scorecard.tsx';
import { startingDraft, type ScorecardCompetency, type ScorecardData } from '@/features/scorecard/domain/scorecard.ts';
import { ScorecardClient } from './ScorecardClient.tsx';

// AIV-P2-004: the scorecard form with its controller, the server action and the router faked. Daniel Novak's Round 1
// on Senior AI Engineer, as the Interview artboard draws it (synthetic cast, personas.md).
const fake = vi.hoisted(() => ({
  save: vi.fn(),
  push: vi.fn(),
  preview: vi.fn(),
  submit: vi.fn(),
  refresh: vi.fn(),
  fill: vi.fn(),
}));
vi.mock('@/features/scorecard/services/saveDraft.ts', () => ({ saveScorecardDraft: fake.save }));
vi.mock('@/features/scorecard/services/submitScorecard.ts', () => ({ submitScorecard: fake.submit }));
vi.mock('@/features/scorecard/services/previewEffect.ts', () => ({ previewScorecardRatings: fake.preview }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: fake.push, refresh: fake.refresh }) }));
vi.mock('@/features/interview-summary/services/summaryActions.ts', () => ({ fillScorecard: fake.fill }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

beforeEach(() => {
  fake.save.mockResolvedValue(true);
  fake.preview.mockResolvedValue(null);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const RETRIEVAL = '0190d4a2-0000-7000-9000-000000000040';
const COST = '0190d4a2-0000-7000-9000-000000000041';
const NOTE = 'Walked through the 200-question set he built';
const BLOCKED =
  'Rate at least one competency before submitting, or mark its questions Not asked or Not answered. Leave the rest unrated: they stay gaps.';
const question = (text: string) => ({ text, strongAnswer: 'Names the set.', weakAnswer: 'No detail.', citations: [] });

const competencies: ScorecardCompetency[] = [
  {
    competencyId: RETRIEVAL,
    name: 'Retrieval and evaluation',
    weightPercent: 20,
    evidence: {
      competencyId: RETRIEVAL,
      name: 'Retrieval and evaluation',
      weightPercent: 20,
      lead: { strength: 'supporting', provenance: 'claim' },
      items: [{ id: 'e-cv', excerpt: 'raised answer accuracy from 71% to 88%', highlighted: false, own: null }],
      sources: [{ key: 's-cv', kind: 'text', text: 'CV, page 1' }],
      claimOnly: true,
      limits: [],
    },
    description: null,
    liveTask: null,
    questions: [
      question('How was the 71% measured, on which questions, and who built that set?'),
      question('What did you change between 71% and 88%, and what did you try that did not work?'),
    ],
  },
  {
    competencyId: COST,
    name: 'Cost and reliability',
    weightPercent: 15,
    evidence: {
      competencyId: COST,
      name: 'Cost and reliability',
      weightPercent: 15,
      lead: { strength: 'medium', provenance: 'submitted' },
      items: [{ id: 'e-doc', excerpt: 'rolled back the index change', highlighted: true, own: null }],
      sources: [{ key: 's-doc', kind: 'text', text: 'Incident review, March (PDF)' }],
      claimOnly: false,
      limits: ['It shows the fix, but not his part in the on-call response.'],
    },
    description: null,
    liveTask: null,
    questions: [
      question('In the March incident, what did you do in the first thirty minutes?'),
      question('What would you watch to catch it earlier next time?'),
    ],
  },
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
  assessed: { at: '2026-11-12T08:00:00.000Z', backedScore: 55 },
  competencies,
  guide: null,
  canEdit: true,
  draft: startingDraft(competencies, null),
  ...over,
});

const show = (over: Partial<ScorecardData> = {}) =>
  render(
    <IntlProvider {...intl}>
      <ScorecardClient data={data(over)} />
    </IntlProvider>,
  );

const card = (name: string) => screen.getByRole('region', { name: new RegExp(`^${name}`) });
const rating = (name: string) => within(card(name)).getByRole('radiogroup', { name: `Your assessment: ${name}` });

describe('Scenario: Scorecard shows what to test', () => {
  it('draws the header, the rounds and each competency with its evidence, source, questions, rating and note', () => {
    show();
    expect(screen.getByRole('heading', { level: 1, name: 'Round 1 scorecard: Daniel Novak' })).toBeTruthy();
    // AIV-P1-165 §12: plain words; no "structured screen", "evidence defence" or "panel" anywhere on the page.
    expect(screen.getByText('Senior AI Engineer · Today, 14:00 · Interviewer: You')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/structured screen|evidence defence|panel/i);
    expect(
      within(card('Retrieval and evaluation')).getByLabelText('What you saw or heard').getAttribute('placeholder'),
    ).toBe('What the candidate said or did');
    expect(
      within(screen.getByRole('list', { name: 'Interview rounds' }))
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      'Evidence assessed12 Nov · evidence score 55 of 100Observed',
      'Round 1Current round',
      'Round 2If shortlisted',
      'Round 3If shortlisted',
    ]);

    const retrieval = card('Retrieval and evaluation');
    expect(within(retrieval).getByRole('heading', { level: 2 }).textContent).toBe(
      'Retrieval and evaluation · weight 20%',
    );
    // AIV-P1-165 §10/§11: a CV claim shows its stored strength, as on the profile and in Compare, is named a claim in
    // neutral ink, and states its limit once.
    expect(within(retrieval).getByText('Supporting')).toBeTruthy();
    expect(within(retrieval).getByText('Claim, not yet shown in work')).toBeTruthy();
    // SAFETY: a claim's words are shown plain, never highlighted (AGENTS.md 1.6).
    expect(within(retrieval).getByText('raised answer accuracy from 71% to 88%').closest('mark')).toBeNull();
    expect(
      within(retrieval)
        .getAllByText(/^Limit:/)
        .map((el) => el.parentElement?.textContent),
    ).toEqual(['Limit: A claim, not inspected work. It counts zero in the evidence score.']);

    const cost = card('Cost and reliability');
    expect(within(cost).getByRole('heading', { level: 2 }).textContent).toBe('Cost and reliability · weight 15%');
    expect(within(cost).getByText('Medium')).toBeTruthy();
    expect(within(cost).getByText('Sent by the candidate')).toBeTruthy();
    expect(within(cost).getByText('Incident review, March (PDF)')).toBeTruthy();
    expect(within(cost).getByText('rolled back the index change').closest('mark')).not.toBeNull();

    for (const name of ['Retrieval and evaluation', 'Cost and reliability']) {
      expect(
        within(rating(name))
          .getAllByRole('radio')
          .map((r) => r.parentElement?.textContent),
      ).toEqual(['Not shown', 'Partly shown', 'Clearly shown', 'Strongly shown']);
      expect(within(card(name)).getByLabelText('What you saw or heard')).toBeTruthy();
      for (const number of [1, 2]) {
        const marks = within(card(name)).getByRole('group', { name: `Question ${number}` });
        expect(
          within(marks)
            .getAllByRole('button')
            .map((b) => [b.textContent, b.getAttribute('aria-pressed')]),
        ).toEqual([
          ['Not asked', 'false'],
          ['Not answered', 'false'],
        ]);
      }
    }
  });
});

describe('Scenario: No AI or overall judgement of the person', () => {
  it('Scenario: the guide shows its gaps line, what the candidate is told, the live task and its AI-use policy (AIV-P2-003)', () => {
    const [retrieval, cost] = competencies;
    if (!retrieval || !cost) throw new Error('fixture');
    show({
      guide: { status: 'ready', gaps: 2 },
      competencies: [
        {
          ...retrieval,
          description: 'In this part you will walk us through how you measured answer quality.',
          liveTask: {
            scenario: 'Design how you would grade 200 made-up answers.',
            minutes: 15,
            aiPolicy: 'allowed_with_disclosure',
            quotes: ['raised answer accuracy from 71% to 88%'],
          },
        },
        cost,
      ],
    });
    expect(screen.getByText('Round 1 guide generated from 2 evidence gaps.')).toBeTruthy();
    const first = within(card('Retrieval and evaluation'));
    expect(first.getByText('In this part you will walk us through how you measured answer quality.')).toBeTruthy();
    expect(first.getByText('Design how you would grade 200 made-up answers.')).toBeTruthy();
    expect(
      first.getByText(/Suggested time: 15 minutes · AI use: allowed\. Tell us what you used it for\./),
    ).toBeTruthy();
    expect(within(card('Cost and reliability')).getByText('No live task for this competency')).toBeTruthy();
  });

  it.each([
    ['no_gaps', 'No open gaps. Use the structured questions for this round.'],
    ['failed', 'Guide could not be generated. Write your own questions on each competency.'],
  ] as const)('a %s guide says so', (status, text) => {
    show({ guide: { status, gaps: 0 } });
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByText('No live task for this competency')).toBeNull();
  });

  it('shows no overall score, interview summary, communication, English, confidence, attitude or soft-skill score', () => {
    const { container } = show();
    expect(container.textContent).not.toMatch(/overall|summary|communication|english|confidence|attitude|soft.skill/i);
    // The only radio groups are one rating per competency and the recommendation.
    expect(screen.getAllByRole('radiogroup').map((g) => g.getAttribute('aria-label') ?? g.textContent)).toHaveLength(3);
  });
});

describe('Scenario: Rate and note', () => {
  it('the keyboard rates, the note is typed, and "Save and close" saves the draft and opens Interviews', async () => {
    const user = userEvent.setup();
    show();
    const radios = within(rating('Retrieval and evaluation')).getAllByRole('radio');
    radios[0]?.focus();
    await user.keyboard('{ArrowRight}{ArrowRight}');
    expect((radios[2] as HTMLInputElement).checked).toBe(true);
    await user.type(within(card('Retrieval and evaluation')).getByLabelText('What you saw or heard'), NOTE);
    await user.click(screen.getByRole('button', { name: 'Save and close' }));

    const sent = fake.save.mock.calls.at(-1)?.[0];
    expect(sent.interviewId).toBe(data().interviewId);
    expect(sent.draft.competencies[0]).toMatchObject({ rating: 'clearly_shown', note: NOTE });
    expect(sent.draft.competencies[1]).toMatchObject({ rating: null, note: '' });
    expect(fake.push).toHaveBeenCalledWith('/app/interviews');
    // The assessment line is as it was: saving a draft changes no score.
    expect(screen.getByText('12 Nov · evidence score 55 of 100')).toBeTruthy();
  });

  it('a draft that could not be saved says so and stays on the page', async () => {
    fake.save.mockResolvedValue(false);
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole('button', { name: 'Save and close' }));
    expect(screen.getByText('We could not save your draft. Try again.')).toBeTruthy();
    expect(fake.push).not.toHaveBeenCalled();
  });

  it('saves by itself a moment after a change', async () => {
    vi.useFakeTimers();
    show();
    act(() => within(rating('Cost and reliability')).getAllByRole('radio')[1]?.click());
    expect(fake.save).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1500));
    expect(fake.save).toHaveBeenCalledTimes(1);
    expect(fake.save.mock.calls[0]?.[0].draft.competencies[1].rating).toBe('partly_shown');
    expect(screen.getByText(/^Draft saved\./)).toBeTruthy();
  });

  it('leaving the page before that moment still saves what was changed', async () => {
    const user = userEvent.setup();
    const { unmount } = show();
    await user.click(within(rating('Cost and reliability')).getAllByRole('radio')[3] as HTMLElement);
    expect(fake.save).not.toHaveBeenCalled();
    unmount();
    expect(fake.save.mock.calls[0]?.[0].draft.competencies[1].rating).toBe('strongly_shown');
  });
});

describe('Scenario Outline: A competency that was not tested stays a gap', () => {
  it.each(['Not asked', 'Not answered'])('every question marked "%s" disables the rating', async (mark) => {
    const user = userEvent.setup();
    show();
    const cost = card('Cost and reliability');
    await user.click(within(rating('Cost and reliability')).getAllByRole('radio')[0] as HTMLElement);
    const [first, second] = within(cost).getAllByRole('button', { name: mark });
    await user.click(first as HTMLElement);
    // One question still open: the rating is still there to give.
    expect((rating('Cost and reliability') as HTMLFieldSetElement).disabled).toBe(false);
    expect(within(cost).queryByText('Not assessed in this round · stays a gap')).toBeNull();
    await user.click(second as HTMLElement);
    expect((rating('Cost and reliability') as HTMLFieldSetElement).disabled).toBe(true);
    expect(within(cost).getByText('Not assessed in this round · stays a gap')).toBeTruthy();
    // The "Not shown" given before is no longer shown as its rating.
    expect(
      within(rating('Cost and reliability'))
        .getAllByRole('radio')
        .some((r) => (r as HTMLInputElement).checked),
    ).toBe(false);
    // The other competency is untouched.
    expect((rating('Retrieval and evaluation') as HTMLFieldSetElement).disabled).toBe(false);
  });

  it('the two marks exclude each other, and the same mark again clears it', async () => {
    const user = userEvent.setup();
    show();
    const marks = within(card('Cost and reliability')).getByRole('group', { name: 'Question 1' });
    const pressed = () =>
      within(marks)
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-pressed'));
    await user.click(within(marks).getByRole('button', { name: 'Not asked' }));
    expect(pressed()).toEqual(['true', 'false']);
    await user.click(within(marks).getByRole('button', { name: 'Not answered' }));
    expect(pressed()).toEqual(['false', 'true']);
    await user.click(within(marks).getByRole('button', { name: 'Not answered' }));
    expect(pressed()).toEqual(['false', 'false']);
  });

  it('a competency with no suggested question can still be marked as not tested', async () => {
    const [retrieval, cost] = competencies;
    const bare = [retrieval, { ...cost, questions: [] }] as ScorecardCompetency[];
    const user = userEvent.setup();
    show({ competencies: bare, draft: startingDraft(bare, null) });
    const card2 = card('Cost and reliability');
    expect(within(card2).getByText(/^No questions are suggested for this competency yet\./)).toBeTruthy();
    expect(
      within(card2).getByRole('link', { name: 'Suggest questions on the candidate profile' }).getAttribute('href'),
    ).toBe('/app/candidates/p-daniel?job=j-ai');
    const own = within(card2).getByRole('group', { name: 'Your own questions on this competency' });
    await user.click(within(own).getByRole('button', { name: 'Not asked' }));
    expect(within(card2).getByText('Not assessed in this round · stays a gap')).toBeTruthy();
  });
});

describe('Scenario: Rate only what was tested (AIV-P1-165 §12)', () => {
  it('with nothing rated or marked the submit says to rate at least one competency, and sends nothing', async () => {
    const user = userEvent.setup();
    show();
    expect(screen.queryByText(BLOCKED)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Submit scorecard' }));
    expect(screen.getByRole('alert').textContent).toBe(BLOCKED);
    expect(fake.submit).not.toHaveBeenCalled();
  });

  // SAFETY: mutation check: `nothingAssessed` blocked on any unrated competency, as before -> this test failed (not submitted)
  it('submits with one competency rated and the other left unrated', async () => {
    fake.submit.mockResolvedValue('updated');
    fake.preview.mockResolvedValue(RATED['Clearly shown']);
    const user = userEvent.setup();
    show();
    await user.click(within(rating('Retrieval and evaluation')).getByRole('radio', { name: 'Clearly shown' }));
    await user.type(within(card('Retrieval and evaluation')).getByLabelText('What you saw or heard'), NOTE);
    // "Submit scorecard" waits for the preview of the ratings (AIV-P2-006).
    await within(effectCard()).findByText('Evidence score 55 to 67, out of 100.');
    await user.click(screen.getByRole('button', { name: 'Submit scorecard' }));
    // AIV-P1-172 "A scorecard with unrated competencies asks first": nothing is submitted until "Submit anyway".
    // SAFETY: mutation check: dropped the unrated check from submit -> this test failed (submitted without asking)
    expect(screen.getByRole('alert').textContent).toBe(
      '1 of 2 competencies is not rated. Submit anyway?Rate themSubmit anyway',
    );
    expect(fake.submit).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Rate them' }));
    expect(screen.queryByText(/not rated/)).toBeNull();
    expect(fake.submit).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Submit scorecard' }));
    await user.click(screen.getByRole('button', { name: 'Submit anyway' }));
    expect(await screen.findByText(UPDATED)).toBeTruthy();
    expect(screen.queryByText(BLOCKED)).toBeNull();
    expect(fake.submit).toHaveBeenCalledWith({ interviewId: data().interviewId, previewId: 'p-medium' });
    // Cost and reliability was never rated: it is saved with no rating, so nothing scores it down.
    const saved = fake.save.mock.calls.at(-1)?.[0] as { draft: ScorecardData['draft'] };
    expect(saved.draft.competencies.map((c) => c.rating)).toEqual(['clearly_shown', null]);
  });

  // AIV-P1-274 reverses §12's "Not shown needs no note": it lowers the evidence, so the note says what was missing.
  it('Scenario: Not shown without a note blocks the submit, says what to write and moves focus to the note', async () => {
    fake.submit.mockResolvedValue('updated');
    fake.preview.mockResolvedValue(RATED['Not shown']);
    const user = userEvent.setup();
    show();
    await user.click(within(rating('Retrieval and evaluation')).getByRole('radio', { name: 'Not shown' }));
    await within(effectCard()).findByText('Evidence score stays 55 of 100.');
    // The preview says what would lift the weakened evidence.
    expect(
      within(effectCard()).getByText(
        'Retrieval and evaluation counts as a claim until a later round or new evidence shows it.',
      ),
    ).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Submit scorecard' }));
    const note = screen.getAllByLabelText('What you saw or heard')[0] as HTMLTextAreaElement;
    const error = screen.getByText('Write what you asked and what was missing.');
    expect(error.getAttribute('role')).toBe('alert');
    expect(note.getAttribute('aria-describedby')).toContain(error.id);
    expect(document.activeElement).toBe(note);
    expect(screen.getByText(INCOMPLETE)).toBeTruthy();
    expect(fake.submit).not.toHaveBeenCalled();

    await user.type(note, 'Asked how she measured retrieval quality; she gave no recall figures');
    await user.click(screen.getByRole('button', { name: 'Submit scorecard' }));
    await user.click(screen.getByRole('button', { name: 'Submit anyway' }));
    expect(await screen.findByText(UPDATED)).toBeTruthy();
    expect(screen.queryByText('Write what you asked and what was missing.')).toBeNull();
  });
});

// AIV-P2-006: submitting, with the server action faked; the transaction itself is tests/integration.
const NO_NOTE =
  'Write what you saw or heard before submitting: it is kept with your rating, and logged with any change it makes. For Not shown, write what you asked and what was missing.';
const INCOMPLETE = 'Not submitted. Rate at least one competency and write a note for each rating, then submit again.';
const UPDATED = "Scorecard submitted and logged. Daniel Novak's assessment has been updated.";

describe('Scenario: Recommendation is not a decision', () => {
  it('a recommendation is one field of the draft, beside the line that says who decides', async () => {
    const user = userEvent.setup();
    show();
    const group = screen.getByRole('radiogroup', { name: 'Next-stage recommendation' });
    expect(
      within(group)
        .getAllByRole('radio')
        .map((r) => r.parentElement?.textContent),
    ).toEqual(['Recommend for the Round 2 shortlist', 'Ask for more evidence first', 'Do not recommend for Round 2']);
    await user.click(within(group).getByRole('radio', { name: 'Recommend for the Round 2 shortlist' }));
    expect(
      screen.getByText('A recommendation, not a decision. The recruiter records the decision in the decision pack.'),
    ).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Save and close' }));
    // The draft is all that is sent: no stage, no decision.
    expect(Object.keys(fake.save.mock.calls.at(-1)?.[0])).toEqual(['interviewId', 'draft']);
    expect(fake.save.mock.calls.at(-1)?.[0].draft.recommendation).toBe('shortlist');
  });
});

describe('a member who may not change the scorecard', () => {
  it('reads it with every control disabled and no way to save', () => {
    show({ canEdit: false });
    expect(screen.getByText(/^You can read this scorecard but not change it\./)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save and close' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Submit scorecard' })).toBeNull();
    for (const group of screen.getAllByRole('radiogroup')) expect((group as HTMLFieldSetElement).disabled).toBe(true);
    for (const button of screen.getAllByRole('button')) expect((button as HTMLButtonElement).disabled).toBe(true);
    for (const note of screen.getAllByLabelText('What you saw or heard'))
      expect((note as HTMLTextAreaElement).disabled).toBe(true);
  });
});

const PROPOSALS = [
  {
    competencyId: RETRIEVAL,
    name: 'Retrieval and evaluation',
    finding: 'clearly_shown' as const,
    excerpt: NOTE,
    atMs: null,
    note: null,
  },
  {
    competencyId: COST,
    name: 'Cost and reliability',
    finding: 'partly_shown' as const,
    excerpt: 'rolled it back',
    atMs: null,
    note: null,
  },
];
const summary = (status: 'proposed' | 'filled') => ({
  interviewId: '0190d4a2-0000-7000-9000-000000000060',
  canRateAi: false,
  summary: { summaryId: 's-1', status, unusual: false, proposals: status === 'proposed' ? PROPOSALS : [], rated: [] },
});
const primary = (name: string) => screen.getByRole('button', { name }).className.includes('bg-action');
const withSummary = (status: 'proposed' | 'filled', over: Partial<ScorecardData> = {}) =>
  render(
    <IntlProvider {...intl}>
      <ScorecardClient data={data(over)} summary={summary(status)} />
    </IntlProvider>,
  );

describe('beside the meeting summary (AIV-P1-115, AIV-P2-097)', () => {
  // Mutation check: "Submit scorecard" stayed primary whatever `quietSubmit` said -> this test failed.
  it('"Submit scorecard" is not a primary button while the preview card is open, so the view has one', () => {
    withSummary('proposed');
    expect(primary('Submit scorecard')).toBe(false);
    expect(primary('Fill the scorecard')).toBe(true);
    cleanup();
    withSummary('filled');
    expect(primary('Submit scorecard')).toBe(true);
  });

  // SAFETY: mutation check: dropped `|| leaveBlocked` from "Start video interview" -> this test failed
  it('waits for a running fill before it leaves for the live page or the list (AIV-P1-196)', async () => {
    const user = userEvent.setup();
    const filling = Promise.withResolvers<{ panel: ReturnType<typeof summary>; draft: null }>();
    fake.fill.mockReturnValue(filling.promise);
    withSummary('proposed');
    await user.click(screen.getByRole('button', { name: 'Fill the scorecard' }));
    const start = screen.getByRole('button', { name: 'Start video interview' }) as HTMLButtonElement;
    const close = screen.getByRole('button', { name: 'Save and close' }) as HTMLButtonElement;
    await waitFor(() => expect(start.disabled).toBe(true));
    expect(close.disabled).toBe(true);
    filling.resolve({ panel: summary('filled'), draft: null });
    await waitFor(() => expect(start.disabled).toBe(false));
    expect(close.disabled).toBe(false);
  });

  // AIV-P2-106: the server decides who may act on the summary (loadSummary is null for anyone else); a recruiter may,
  // for the interviewer, with a scorecard they cannot change.
  it('is shown whenever the server gives the summary, also with a read-only scorecard, and not without one', () => {
    withSummary('proposed', { canEdit: false });
    expect(screen.getByRole('heading', { name: 'Meeting summary' })).toBeTruthy();
    cleanup();
    render(
      <IntlProvider {...intl}>
        <ScorecardClient data={data({ canEdit: false })} summary={null} />
      </IntlProvider>,
    );
    expect(screen.queryByRole('heading', { name: 'Meeting summary' })).toBeNull();
  });

  // AIV-P2-106: a recruiter never gets the draft, so what the interviewer rated comes from the server, ids only.
  it("a recruiter's panel unticks and flags what the interviewer rated, from the server's ids", () => {
    const panel = summary('proposed');
    render(
      <IntlProvider {...intl}>
        <ScorecardClient
          data={data({ canEdit: false })}
          summary={{ ...panel, summary: panel.summary && { ...panel.summary, rated: [RETRIEVAL] } }}
        />
      </IntlProvider>,
    );
    expect((screen.getByRole('checkbox', { name: /Retrieval and evaluation/ }) as HTMLInputElement).checked).toBe(
      false,
    );
    expect(screen.getByText(/Already rated on the scorecard/)).toBeTruthy();
  });

  // SAFETY: mutation check: `onFilled` took every competency from the filled draft, not only the ticked ones -> this
  // test failed (Cost and reliability lost its unsaved rating and note)
  it('filling writes the ticked ratings and notes into the form, keeps the rest, and it saves itself', async () => {
    const user = userEvent.setup();
    const draft = startingDraft(competencies, null);
    const [first, second] = draft.competencies;
    if (!first || !second) throw new Error('two competencies expected');
    const own = { ...second, rating: 'strongly_shown' as const, note: 'My own note.' };
    const filledNote = `“${NOTE}”`;
    fake.fill.mockResolvedValue({
      panel: summary('filled'),
      // The stored draft the server filled is behind the form: Lina's rating of cost is not saved yet.
      draft: { ...draft, competencies: [{ ...first, rating: 'clearly_shown', note: filledNote }, second] },
    });
    withSummary('proposed', { draft: { ...draft, competencies: [first, own] } });
    // Cost and reliability is already rated: unticked by default, so the fill leaves it alone.
    expect(
      (screen.getByRole('checkbox', { name: 'Fill this competency: Cost and reliability' }) as HTMLInputElement)
        .checked,
    ).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Fill the scorecard' }));
    expect(fake.fill).toHaveBeenCalledWith({
      interviewId: '0190d4a2-0000-7000-9000-000000000060',
      summaryId: 's-1',
      competencyIds: [RETRIEVAL],
    });
    await waitFor(() =>
      expect(
        (within(rating('Retrieval and evaluation')).getByRole('radio', { name: 'Clearly shown' }) as HTMLInputElement)
          .checked,
      ).toBe(true),
    );
    const notes = screen.getAllByLabelText('What you saw or heard') as HTMLTextAreaElement[];
    expect(notes.map((n) => n.value)).toEqual([filledNote, 'My own note.']);
    expect(
      (within(rating('Cost and reliability')).getByRole('radio', { name: 'Strongly shown' }) as HTMLInputElement)
        .checked,
    ).toBe(true);
    expect(
      screen.getByText(
        'The scorecard is filled from the summary. Check each rating and note before the scorecard is submitted.',
      ),
    ).toBeTruthy();
    // Nothing was submitted: the interviewer still submits the scorecard (AGENTS.md 1.5).
    expect(fake.submit).not.toHaveBeenCalled();
    await waitFor(() => expect(fake.save).toHaveBeenCalled(), { timeout: 3000 });
  });
});

// AIV-P2-005: "Effect on the assessment", with the assessment's preview faked as it answers for Daniel (55, Supporting).
const EMPTY =
  'Rate Retrieval and evaluation to preview how the evidence score would change. Nothing is applied until you submit.';
const UNAVAILABLE = 'Preview unavailable. Your rating is kept and will be applied when you submit.';
const effectCard = () =>
  screen.getByRole('heading', { level: 2, name: 'Effect on the assessment' }).parentElement as HTMLElement;
const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
const state = (strength: string | null, provenLevel = 0) => ({ strength, provenLevel });
const answer = (from: ReturnType<typeof state>, to: ReturnType<typeof state>, score: [number, number]) => ({
  previewId: `p-${String(to.strength)}`,
  backedScore: { from: score[0], to: score[1] },
  changes: from === to ? [] : [{ competencyId: RETRIEVAL, from, to }],
});
const supporting = state('supporting');
const RATED = {
  // A claim already counts zero: weakening it to Claim only leaves the evidence score where it was.
  'Not shown': answer(supporting, state('claim'), [55, 55]),
  'Partly shown': answer(supporting, supporting, [55, 55]),
  'Clearly shown': answer(supporting, state('medium', 3), [55, 67]),
  'Strongly shown': answer(supporting, state('medium', 3), [55, 67]),
};

describe('Scenario: Before any rating', () => {
  it('names the first competency, says nothing is applied until submit, and previews nothing', async () => {
    show();
    expect(within(effectCard()).getByText(EMPTY)).toBeTruthy();
    expect(
      within(effectCard()).getByText('Every change is logged with your name, the time and your note.'),
    ).toBeTruthy();
    await wait(500);
    expect(fake.preview).not.toHaveBeenCalled();
  });
});

describe('Scenario Outline: Rating previews the change', () => {
  it.each([
    [
      'Not shown',
      'Evidence weakened',
      'Retrieval and evaluation: Supporting to Claim only.',
      'Evidence score stays 55 of 100.',
    ],
    ['Partly shown', 'No change', 'Retrieval and evaluation stays at Supporting.', 'Evidence score stays 55 of 100.'],
    [
      'Clearly shown',
      'Evidence strengthened',
      'Retrieval and evaluation: Supporting to Medium.',
      'Evidence score 55 to 67, out of 100.',
    ],
    [
      'Strongly shown',
      'Evidence strengthened',
      'Retrieval and evaluation: Supporting to Medium.',
      'Evidence score 55 to 67, out of 100.',
    ],
  ] as const)('%s: "%s", "%s", "%s"', async (label, heading, strengthLine, scoreLine) => {
    fake.preview.mockResolvedValue(RATED[label]);
    const user = userEvent.setup();
    show();
    await user.click(within(rating('Retrieval and evaluation')).getByRole('radio', { name: label }));
    // Scenario: Announced to assistive technology: the score line is a polite live region.
    const score = await within(effectCard()).findByText(scoreLine);
    expect(score.getAttribute('aria-live')).toBe('polite');
    expect(within(effectCard()).getByText(heading)).toBeTruthy();
    expect(within(effectCard()).getByText(strengthLine)).toBeTruthy();
    expect(within(effectCard()).getByText('Before: Observed')).toBeTruthy();
    expect(within(effectCard()).getByText('After: Projection')).toBeTruthy();
    expect(fake.preview).toHaveBeenCalledWith({
      interviewId: data().interviewId,
      ratings: [{ competencyId: RETRIEVAL, rating: label.toLowerCase().replace(' ', '_') }],
    });
  });

  it('a run of ratings is previewed once, for the last; a note typed previews nothing more', async () => {
    fake.preview.mockResolvedValue(RATED['Clearly shown']);
    const user = userEvent.setup();
    show();
    const group = rating('Retrieval and evaluation');
    await user.click(within(group).getByRole('radio', { name: 'Not shown' }));
    await user.click(within(group).getByRole('radio', { name: 'Clearly shown' }));
    await within(effectCard()).findByText('Evidence score 55 to 67, out of 100.');
    expect(fake.preview).toHaveBeenCalledTimes(1);
    expect(fake.preview.mock.calls[0]?.[0].ratings).toEqual([{ competencyId: RETRIEVAL, rating: 'clearly_shown' }]);
    await user.type(within(card('Retrieval and evaluation')).getByLabelText('What you saw or heard'), 'Built the set');
    await wait(500);
    expect(fake.preview).toHaveBeenCalledTimes(1);
  });

  it('a new rating shows "Previewing…", never the previous rating\'s answer, until its own arrives', async () => {
    const later = Promise.withResolvers();
    fake.preview.mockResolvedValueOnce(RATED['Clearly shown']).mockReturnValueOnce(later.promise);
    const user = userEvent.setup();
    show();
    const group = rating('Retrieval and evaluation');
    await user.click(within(group).getByRole('radio', { name: 'Clearly shown' }));
    await within(effectCard()).findByText('Evidence score 55 to 67, out of 100.');
    await user.click(within(group).getByRole('radio', { name: 'Not shown' }));
    expect(within(effectCard()).getByText('Previewing…')).toBeTruthy();
    expect(within(effectCard()).queryByText('Evidence strengthened')).toBeNull();
    expect(within(effectCard()).queryByText('Evidence score 55 to 67, out of 100.')).toBeNull();
    await waitFor(() => expect(fake.preview).toHaveBeenCalledTimes(2));
    await act(async () => later.resolve(RATED['Not shown']));
    expect(within(effectCard()).getByText('Evidence weakened')).toBeTruthy();
    expect(within(effectCard()).queryByText('Previewing…')).toBeNull();
  });

  it('a competency marked as not tested is not previewed, and with nothing rated the panel is empty again', async () => {
    fake.preview.mockResolvedValue(RATED['Clearly shown']);
    const user = userEvent.setup();
    show();
    await user.click(within(rating('Retrieval and evaluation')).getByRole('radio', { name: 'Clearly shown' }));
    await within(effectCard()).findByText('Evidence score 55 to 67, out of 100.');
    for (const button of within(card('Retrieval and evaluation')).getAllByRole('button', { name: 'Not asked' }))
      await user.click(button);
    expect(within(effectCard()).getByText(EMPTY)).toBeTruthy();
    expect(within(effectCard()).queryByText('Evidence score 55 to 67, out of 100.')).toBeNull();
  });
});

describe('Scenario: Preview service fails', () => {
  it.each([
    ['answers that it cannot preview now', () => fake.preview.mockResolvedValue(null)],
    ['fails', () => fake.preview.mockRejectedValue(new Error('offline'))],
  ])('when the preview %s, the panel says so and the rating is kept', async (_, fail) => {
    fail();
    const user = userEvent.setup();
    show();
    const strongly = within(rating('Retrieval and evaluation')).getByRole('radio', { name: 'Strongly shown' });
    await user.click(strongly);
    expect((await within(effectCard()).findByText(UNAVAILABLE)).getAttribute('aria-live')).toBe('polite');
    expect((strongly as HTMLInputElement).checked).toBe(true);
  });
});

describe('a member who may not change the scorecard (AIV-P2-005)', () => {
  it('sees no preview panel, and nothing is previewed for them', async () => {
    const draft = startingDraft(competencies, null);
    const rated = {
      ...draft,
      competencies: draft.competencies.map((c) => ({ ...c, rating: 'clearly_shown' as const })),
    };
    show({ canEdit: false, draft: rated });
    expect(screen.queryByRole('heading', { name: 'Effect on the assessment' })).toBeNull();
    await wait(500);
    expect(fake.preview).not.toHaveBeenCalled();
  });
});

/** Retrieval rated Clearly shown (previewed), Cost and reliability not tested. */
async function ready(user: ReturnType<typeof userEvent.setup>, note = NOTE) {
  fake.preview.mockResolvedValue(RATED['Clearly shown']);
  show();
  await user.click(within(rating('Retrieval and evaluation')).getByRole('radio', { name: 'Clearly shown' }));
  if (note) await user.type(within(card('Retrieval and evaluation')).getByLabelText('What you saw or heard'), note);
  for (const button of within(card('Cost and reliability')).getAllByRole('button', { name: 'Not asked' }))
    await user.click(button);
  await within(effectCard()).findByText('Evidence score 55 to 67, out of 100.');
}

describe('Scenario: Submitting applies the change', () => {
  it('saves the draft, submits it with the preview shown, says so with "See the ranking", and re-reads the page', async () => {
    fake.submit.mockResolvedValue('updated');
    const user = userEvent.setup();
    await ready(user);
    await user.click(screen.getByRole('button', { name: 'Submit scorecard' }));
    expect(await screen.findByText(UPDATED)).toBeTruthy();
    expect(fake.save).toHaveBeenCalled();
    // Only the interview and the preview the person saw: the ratings are the saved draft's, and no stage is sent.
    expect(fake.submit).toHaveBeenCalledWith({ interviewId: data().interviewId, previewId: 'p-medium' });
    expect(screen.getByRole('link', { name: 'See the ranking' }).getAttribute('href')).toBe(
      '/app/jobs/j-ai/candidates',
    );
    expect(fake.refresh).toHaveBeenCalled();
  });

  it('a rating with no note blocks the submit and says why, on that note', async () => {
    const user = userEvent.setup();
    await ready(user, '');
    await user.click(screen.getByRole('button', { name: 'Submit scorecard' }));
    const note = within(card('Retrieval and evaluation')).getByLabelText('What you saw or heard');
    expect(within(card('Retrieval and evaluation')).getByRole('alert').textContent).toBe(NO_NOTE);
    expect(note.getAttribute('aria-invalid')).toBe('true');
    expect(fake.submit).not.toHaveBeenCalled();
  });

  it('with every competency not tested there is no preview to send', async () => {
    fake.submit.mockResolvedValue('unchanged');
    const user = userEvent.setup();
    show();
    for (const name of ['Retrieval and evaluation', 'Cost and reliability'])
      for (const button of within(card(name)).getAllByRole('button', { name: 'Not asked' })) await user.click(button);
    await user.click(screen.getByRole('button', { name: 'Submit scorecard' }));
    expect(await screen.findByText("Scorecard submitted. Daniel Novak's assessment is unchanged.")).toBeTruthy();
    expect(fake.submit).toHaveBeenCalledWith({ interviewId: data().interviewId, previewId: null });
  });
});

const FAILED = 'Not submitted. Your ratings are saved. Try again.';

describe('Scenario: Double submit, and a submit that fails', () => {
  it('"already" says "Already submitted" as submitted, with the ranking, and Submit stays disabled', async () => {
    fake.submit.mockResolvedValue('already');
    const user = userEvent.setup();
    await ready(user);
    await user.click(screen.getByRole('button', { name: 'Submit scorecard' }));
    expect(await screen.findByText('Already submitted')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'See the ranking' })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Submit scorecard' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it.each([
    ['submitted', 'Already submitted'],
    ['closed', 'Not submitted. This interview was cancelled.'],
  ] as const)('a draft save refused as %s says "%s", and nothing is submitted', async (saved, text) => {
    fake.save.mockResolvedValue(saved);
    const user = userEvent.setup();
    await ready(user);
    await user.click(screen.getByRole('button', { name: 'Submit scorecard' }));
    expect(await screen.findByText(text)).toBeTruthy();
    expect(fake.submit).not.toHaveBeenCalled();
    expect(fake.refresh).toHaveBeenCalled();
  });

  it.each([
    ['failed', FAILED],
    ['changed', 'The assessment changed since this preview. Check the new preview, then submit again.'],
    ['notAssessed', 'Not submitted. Daniel Novak has no assessment to change yet.'],
    ['rubricChanged', "Not submitted. The job's scoring guide changed after this interview was planned."],
    ['notHeld', 'Not submitted. This interview has not been held yet.'],
    ['closed', 'Not submitted. This interview was cancelled.'],
  ] as const)('"%s" says "%s"', async (outcome, text) => {
    fake.submit.mockResolvedValue(outcome);
    const user = userEvent.setup();
    await ready(user);
    await user.click(screen.getByRole('button', { name: 'Submit scorecard' }));
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'See the ranking' })).toBeNull();
  });

  it('a submit the network drops says "Not submitted" and keeps the form', async () => {
    fake.submit.mockRejectedValue(new Error('offline'));
    const user = userEvent.setup();
    await ready(user);
    await user.click(screen.getByRole('button', { name: 'Submit scorecard' }));
    expect(await screen.findByText(FAILED)).toBeTruthy();
    expect(fake.refresh).not.toHaveBeenCalled();
    expect(within(rating('Retrieval and evaluation')).getByRole('radio', { name: 'Clearly shown' })).toBeTruthy();
  });
});

describe('a submitted scorecard', () => {
  it('reads as submitted, with no way to change it and a way to the ranking', () => {
    show({ canEdit: false, submitted: true });
    expect(screen.getByText('This scorecard is submitted. It can no longer change.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Submit scorecard' })).toBeNull();
    expect(screen.getByRole('link', { name: 'See the ranking' })).toBeTruthy();
    // Reopened, not just submitted here: no confirmation is announced again.
    expect(screen.queryByText('Already submitted')).toBeNull();
  });
});

describe('waiting for the preview (AIV-P2-006)', () => {
  // SAFETY: mutation check: dropped `previewBlock` from the button's disabled -> this test failed (it was enabled).
  it('with a rating, Submit is disabled and says why until its preview is ready, and while it is unavailable', async () => {
    const later = Promise.withResolvers();
    fake.preview.mockReturnValueOnce(later.promise);
    const user = userEvent.setup();
    show();
    await user.click(within(rating('Retrieval and evaluation')).getByRole('radio', { name: 'Clearly shown' }));
    const submit = screen.getByRole('button', { name: 'Submit scorecard' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(screen.getByText('Submitting waits for the preview of your ratings.').id).toBe(
      submit.getAttribute('aria-describedby'),
    );
    await waitFor(() => expect(fake.preview).toHaveBeenCalled());
    await act(async () => later.resolve(null));
    expect(submit.disabled).toBe(true);
    expect(screen.getByText('Submitting needs the preview of your ratings, which is unavailable now.')).toBeTruthy();
  });
});

describe('the note limit', () => {
  it('a note takes 1,000 characters at most, with its count under it', async () => {
    const user = userEvent.setup();
    show();
    const note = within(card('Retrieval and evaluation')).getByLabelText('What you saw or heard');
    expect(note.getAttribute('maxlength')).toBe('1000');
    await user.type(note, 'Built it');
    expect(within(card('Retrieval and evaluation')).getByText('8 of 1,000 characters')).toBeTruthy();
  });
});

describe('Scenario: A video round offers the live interview page (AIV-P1-196)', () => {
  it('offers "Start video interview" for an open video round only, saving the draft before it opens the page', async () => {
    const saving = Promise.withResolvers<boolean>();
    fake.save.mockReturnValue(saving.promise);
    show();
    await userEvent.click(screen.getByRole('button', { name: 'Start video interview' }));
    // SAFETY: mutation check: pushed before awaiting the save in saveAndGo -> this test failed
    expect(fake.push).not.toHaveBeenCalled();
    saving.resolve(true);
    await waitFor(() => expect(fake.push).toHaveBeenCalledWith(`/app/interviews/${data().interviewId}/live`));
    cleanup();
    // In person or by phone (AIV-P2-095): no call, so no live page.
    show({ video: false });
    expect(screen.queryByRole('button', { name: 'Start video interview' })).toBeNull();
    cleanup();
    show({ submitted: true, canEdit: false });
    expect(screen.queryByRole('button', { name: 'Start video interview' })).toBeNull();
  });
});

describe('the page while it loads (AIV-P1-202)', () => {
  it('draws the shared header with its breadcrumb before the data arrives', () => {
    render(
      <IntlProvider {...intl}>
        <Scorecard view={{ status: 'loading' }} />
      </IntlProvider>,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Interview scorecard' })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' }).textContent).toBe('Interviews');
  });

  it('draws it when the read fails too', () => {
    render(
      <IntlProvider {...intl}>
        <Scorecard view={{ status: 'error', onRetry: vi.fn() }} />
      </IntlProvider>,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Interview scorecard' })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' }).textContent).toBe('Interviews');
  });
});

describe('the meeting link (AIV-P1-197)', () => {
  // SAFETY: mutation check: showed the "saved" line whatever the viewer saw -> this test failed (a recruiter saw it too)
  it('tells a viewer who may not see the link only that one is saved', () => {
    show({ meetingUrl: null, meetingTool: 'teams', canEdit: false });
    expect(screen.getByText('Teams meeting link saved')).toBeTruthy();
    cleanup();
    show({ meetingUrl: 'https://teams.live.com/meet/9300000000000', meetingTool: 'teams' });
    expect(screen.queryByText('Teams meeting link saved')).toBeNull();
    expect(document.body.innerHTML).not.toContain('teams.live.com');
  });
});
