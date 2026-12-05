// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { InterviewRow } from '../domain/interviews.ts';
import { InterviewsList, type InterviewsListView } from './InterviewsList.tsx';

afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const show = (view: InterviewsListView, empty?: ReactNode) =>
  render(
    <IntlProvider {...intl}>
      <InterviewsList view={view} empty={empty} />
    </IntlProvider>,
  );

// The Interviews artboard's rows on 18 Nov 2026 (synthetic cast, personas.md). Times are Gulf time.
const row = (over: Partial<InterviewRow>): InterviewRow => ({
  id: 'i1',
  candidate: 'Daniel Novak',
  job: 'Senior AI Engineer',
  round: 1,
  roundName: null,
  interviewer: null,
  interviewerUserId: '0190d4a2-0000-7000-8000-0000000a1e5a',
  scheduledAt: '2026-11-18T10:00:00.000Z',
  today: true,
  status: 'in_progress',
  dueDays: null,
  competencies: ['Retrieval and evaluation', 'Cost and reliability'],
  nextRound: null,
  guide: null,
  meetingUrl: null,
  meetingTool: null,
  applicationId: 'a1',
  jobId: 'j1',
  panel: null,
  ownerJoin: null,
  ...over,
});
const daniel = row({});
const karim = row({
  id: 'i2',
  candidate: 'Karim Nasser',
  job: 'Senior Product Manager, Payments',
  round: 2,
  roundName: null,
  interviewer: 'CPO, Payments',
  scheduledAt: '2026-11-21T07:00:00.000Z',
  today: false,
  status: 'scheduled',
  competencies: ['Prioritisation'],
});
const anjali = row({
  id: 'i3',
  candidate: 'Anjali Iyer',
  job: 'Senior Product Manager, Payments',
  scheduledAt: '2026-11-16T07:00:00.000Z',
  today: false,
  status: 'scorecard_due',
  dueDays: 2,
  competencies: ['Working with engineering and design'],
});

const ready = (over: Partial<Extract<InterviewsListView, { status: 'ready' }>> = {}): InterviewsListView => ({
  status: 'ready',
  view: 'ongoing',
  onViewChange: () => {},
  rows: [daniel, karim, anjali],
  counts: { ongoing: 3, completed: 0 },
  people: 0,
  jobs: 0,
  schedule: null,
  meetingLink: null,
  start: { pending: false, onStart: () => {} },
  planNext: { pending: false, outcome: null, onPlan: () => {} },
  panel: null,
  ...over,
});

const cellsOf = (name: string) =>
  within(screen.getByText(name).closest('tr') as HTMLElement)
    .getAllByRole('cell')
    .map((cell) => cell.textContent);

describe('Scenario: Ongoing interviews', () => {
  it('Daniel Novak\'s row reads as the artboard does, with the signed-in member as "You"', () => {
    show(ready());
    expect(cellsOf('Daniel Novak')).toEqual([
      'Daniel NovakSenior AI Engineer',
      // AIV-P1-165 §12: "Round 1", never "structured screen".
      'Round 1',
      'You',
      'Today, 14:00',
      'In progress',
      'Retrieval and evaluation, Cost and reliability',
      'Open scorecard',
    ]);
  });

  it("Karim Nasser's Round 2 names its interviewer and its time in the workspace time zone", () => {
    show(ready());
    expect(cellsOf('Karim Nasser').slice(1, 5)).toEqual(['Round 2', 'CPO, Payments', '21 Nov, 11:00', 'Scheduled']);
  });

  it('the tabs carry each count', () => {
    show(ready({ counts: { ongoing: 5, completed: 14 } }));
    expect(screen.getByRole('radio', { name: 'Ongoing 5' })).toHaveProperty('checked', true);
    expect(screen.getByRole('radio', { name: 'Completed 14' })).toHaveProperty('checked', false);
  });
});

describe('Row action by status', () => {
  it('in progress: "Open scorecard" links to the interview', () => {
    show(ready());
    expect(screen.getByRole('link', { name: 'Open scorecard' }).getAttribute('href')).toBe('/app/interviews/i1');
    // The in-progress and the overdue rows link; a scheduled row does not.
    expect(screen.getAllByRole('link')).toHaveLength(2);
  });

  it('Scenario: Overdue scorecard: status "Scorecard due", the day alone and "Scorecard due, 2 days"', () => {
    show(ready());
    expect(cellsOf('Anjali Iyer').slice(3)).toEqual([
      '16 Nov',
      'Scorecard due',
      'Working with engineering and design',
      'Scorecard due, 2 days',
    ]);
    // Nothing moves an interview to in progress yet, so the overdue row is how its scorecard is reached.
    const due = screen.getByRole('link', { name: 'Scorecard due, 2 days' });
    expect(due.getAttribute('href')).toMatch(/^\/app\/interviews\/./);
  });

  // SAFETY: mutation check: returned "Guide ready" for a scheduled row -> this test failed
  it('scheduled: never "Guide ready" while no guide exists (AIV-P2-003); it says "No guide yet"', () => {
    show(ready());
    expect(cellsOf('Karim Nasser').at(-1)).toBe('No guide yet');
    expect(screen.queryByText('Guide ready')).toBeNull();
  });

  it('Scenario: the Interviews list shows "Guide ready" once the guide is stored (AIV-P2-003)', () => {
    show(ready({ rows: [daniel, { ...karim, guide: 'ready' }, anjali] }));
    const link = screen.getByRole('link', { name: 'Guide ready: open the interview guide for Karim Nasser' });
    expect(link.textContent).toBe('Guide ready');
    expect(link.getAttribute('href')).toBe('/app/interviews/i2');
  });

  it('a guide that could not be generated says so and opens the scorecard', () => {
    show(ready({ rows: [{ ...karim, guide: 'failed' }] }));
    expect(screen.getByRole('link', { name: /Guide could not be generated for Karim Nasser/ }).textContent).toBe(
      'Guide could not be generated',
    );
  });

  it("no time yet on another member's interview, and completed: no action", () => {
    const unscheduled = row({
      id: 'i4',
      candidate: 'Omar Al Suwaidi',
      interviewer: 'Lina Haddad',
      scheduledAt: null,
      today: false,
      status: 'to_schedule',
    });
    const done = row({ id: 'i5', candidate: 'Sara Al Qahtani', today: false, status: 'completed' });
    show(ready({ rows: [unscheduled, done] }));
    expect(cellsOf('Omar Al Suwaidi').slice(3)).toEqual([
      'No time yet',
      'Not scheduled yet',
      'Retrieval and evaluation, Cost and reliability',
      '',
    ]);
    expect(cellsOf('Sara Al Qahtani').slice(4)).toEqual([
      'Completed',
      'Retrieval and evaluation, Cost and reliability',
      '',
    ]);
  });

  // AIV-P1-165 §12: a scheduled interview's scorecard can be opened.
  it('"Start interview" on an interview that has not started, for its interviewer, starts that interview', async () => {
    const onStart = vi.fn();
    const mine = row({ id: 'i6', candidate: 'Maria Santos', today: false, status: 'scheduled' });
    const unscheduled = row({ id: 'i7', candidate: 'Omar Al Suwaidi', scheduledAt: null, status: 'to_schedule' });
    show(ready({ rows: [mine, unscheduled, karim], start: { pending: false, onStart } }));
    await userEvent.click(screen.getByRole('button', { name: 'Start interview with Maria Santos' }));
    expect(onStart).toHaveBeenCalledWith('i6');
    expect(screen.getByRole('button', { name: 'Start interview with Omar Al Suwaidi' })).toBeTruthy();
    // SAFETY: mutation check: `startable` offered it to any member -> this assertion failed (Karim's interview is
    // another interviewer's, and this member does not plan interviews).
    expect(screen.queryByRole('button', { name: 'Start interview with Karim Nasser' })).toBeNull();
  });

  it('a member who plans interviews may start any, beside "Schedule" while it has no time', () => {
    const schedule = { onOpen: vi.fn(), done: false, row: null } as unknown as NonNullable<
      Extract<InterviewsListView, { status: 'ready' }>['schedule']
    >;
    const unscheduled = row({
      id: 'i7',
      candidate: 'Omar Al Suwaidi',
      interviewer: 'Lina Haddad',
      scheduledAt: null,
      status: 'to_schedule',
    });
    show(ready({ rows: [unscheduled, karim], schedule }));
    expect(cellsOf('Omar Al Suwaidi').at(-1)).toBe('ScheduleStart interview');
    expect(cellsOf('Karim Nasser').at(-1)).toBe('Start interview');
  });

  // AIV-P1-220, WCAG 2.5.3 Label in Name: voice control reaches a control by the words it shows.
  // SAFETY: mutation check: restored "Open the interview guide for {name}" -> this test failed on "Guide ready"
  it('every action\'s accessible name starts with its visible text, a ready guide beside "Start interview" included', () => {
    const schedule = { onOpen: vi.fn(), done: false, row: null } as unknown as NonNullable<
      Extract<InterviewsListView, { status: 'ready' }>['schedule']
    >;
    const meetingLink = { onOpen: vi.fn(), done: null, row: null } as unknown as NonNullable<
      Extract<InterviewsListView, { status: 'ready' }>['meetingLink']
    >;
    const unscheduled = row({ id: 'i7', candidate: 'Omar Al Suwaidi', scheduledAt: null, status: 'to_schedule' });
    const linked = { ...karim, guide: 'ready' as const, meetingUrl: 'https://meet.credalent.example/k' };
    show(ready({ rows: [daniel, linked, unscheduled, anjali], schedule, meetingLink }));
    const seen = new Set<string>();
    for (const tr of screen.getAllByRole('row').slice(1)) {
      const action = within(tr).getAllByRole('cell').at(-1) as HTMLElement;
      for (const control of [...within(action).queryAllByRole('button'), ...within(action).queryAllByRole('link')]) {
        const visible = control.textContent ?? '';
        seen.add(visible);
        expect((control.getAttribute('aria-label') ?? visible).startsWith(visible), visible).toBe(true);
      }
    }
    expect([...seen]).toEqual(
      expect.arrayContaining(['Start interview', 'Schedule', 'Guide ready', 'Add meeting link', 'Change meeting link']),
    );
  });

  it('every status badge has an icon beside its word, never colour alone', () => {
    show(ready());
    for (const word of ['In progress', 'Scheduled', 'Scorecard due'])
      expect(screen.getByText(word, { selector: 'span' }).querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  });
});

describe('Scenario: Completed tab and summary', () => {
  it('choosing "Completed" reports the view', async () => {
    const onViewChange = vi.fn();
    show(ready({ onViewChange, counts: { ongoing: 3, completed: 14 } }));
    await userEvent.click(screen.getByRole('radio', { name: 'Completed 14' }));
    expect(onViewChange).toHaveBeenCalledWith('completed');
  });

  it('the summary counts interviews, people and jobs, and states its basis (AGENTS.md 1.7)', () => {
    show(ready({ counts: { ongoing: 5, completed: 14 }, people: 9, jobs: 2 }));
    const summary = screen.getByText('14 interviews completed with 9 people across 2 jobs so far.');
    expect(within(summary).getByText('Observed')).toBeTruthy();
  });

  it('one of each is singular, and nothing completed shows no summary', () => {
    show(ready({ counts: { ongoing: 0, completed: 1 }, people: 1, jobs: 1 }));
    expect(screen.getByText('1 interview completed with 1 person across 1 job so far.')).toBeTruthy();
    cleanup();
    show(ready());
    expect(screen.queryByText(/so far\.$/)).toBeNull();
  });
});

describe('Scenario: Plan the next round (AIV-P2-096)', () => {
  it('a completed interview with a next round on the plan offers it by name, and reports which', async () => {
    const onPlan = vi.fn();
    const held = row({ status: 'completed', nextRound: { round: 2, name: 'Technical' } });
    show(
      ready({
        view: 'completed',
        rows: [held, { ...anjali, status: 'completed' }],
        planNext: { pending: false, outcome: null, onPlan },
      }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Plan Technical for Daniel Novak' }));
    expect(onPlan).toHaveBeenCalledWith('i1');
    // None on the plan, or already planned: nothing is offered.
    expect(screen.getAllByRole('button', { name: /^Plan / })).toHaveLength(1);
  });
});

describe('Scenario: Empty state', () => {
  it('a workspace with no interviews says how to choose candidates', () => {
    show(ready({ rows: [], counts: { ongoing: 0, completed: 0 } }));
    expect(
      screen.getByText(
        'No interviews yet. To choose candidates for interview, open a job’s ranking, tick them and choose “Choose for interview”.',
      ),
    ).toBeTruthy();
  });

  // AIV-P1-165 §12: a job's Interviews tab teaches the next step in place of an empty table.
  it("with no interview at all, a job's tab shows its own empty state, and the table once there is one", () => {
    const teach = <p>Choose candidates from the ranking</p>;
    show(ready({ rows: [], counts: { ongoing: 0, completed: 0 } }), teach);
    expect(screen.getByText('Choose candidates from the ranking')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    cleanup();
    show(ready(), teach);
    expect(screen.queryByText('Choose candidates from the ranking')).toBeNull();
    expect(screen.getByRole('table', { name: 'Interviews' })).toBeTruthy();
  });

  it('an empty tab beside a full one says only that', () => {
    show(ready({ view: 'completed', rows: [], counts: { ongoing: 3, completed: 0 } }));
    expect(screen.getByText('No completed interviews yet.')).toBeTruthy();
  });
});

describe('Scenario: Loading and error', () => {
  it('skeleton rows with an accessible "Loading interviews…" status', () => {
    show({ status: 'loading' });
    expect(screen.getByRole('table', { name: 'Interviews' }).getAttribute('aria-busy')).toBe('true');
    expect(screen.getByRole('status').textContent).toBe('Loading interviews…');
  });

  it('a failed request says so and retries', async () => {
    const onRetry = vi.fn();
    show({ status: 'error', onRetry });
    expect(screen.getByRole('alert').textContent).toBe('We could not load the interviews. Try again.');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});
