// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { InterviewRow } from '@/features/interviews/domain/interviews.ts';
import type { ScheduleResult } from '@/features/interviews/domain/schedule.ts';
import { useScheduleController } from '@/features/interviews/hooks/useScheduleController.ts';
import { InterviewsList } from '@/features/interviews/components/InterviewsList.tsx';

// AIV-P2-007: the Schedule dialog with its controller, the action faked. Synthetic cast only (personas.md).
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const LINA = '0190d4a2-0000-7000-8000-0000000011aa';
const daniel: InterviewRow = {
  id: '0190d4a2-0000-7000-9000-000000000060',
  candidate: 'Daniel Novak',
  job: 'Senior AI Engineer',
  round: 1,
  roundName: null,
  interviewer: null,
  interviewerUserId: '',
  scheduledAt: null,
  today: false,
  status: 'to_schedule',
  dueDays: null,
  competencies: ['Retrieval and evaluation'],
  nextRound: null,
  guide: null,
  meetingUrl: null,
  meetingTool: null,
  applicationId: 'a-daniel',
  jobId: 'j-ai',
};

function Harness({ schedule }: { schedule: (input: unknown) => Promise<ScheduleResult> }) {
  const view = useScheduleController([{ value: LINA, label: 'Lina Haddad' }], { scheduleInterview: schedule });
  return (
    <InterviewsList
      view={{
        status: 'ready',
        view: 'ongoing',
        onViewChange: () => {},
        rows: [daniel],
        counts: { ongoing: 1, completed: 0 },
        people: 0,
        jobs: 0,
        schedule: view,
        meetingLink: null,
        start: { pending: false, onStart: () => {} },
        planNext: { pending: false, outcome: null, onPlan: () => {} },
      }}
    />
  );
}

const show = (schedule: (input: unknown) => Promise<ScheduleResult>) =>
  render(
    <IntlProvider {...intl}>
      <Harness schedule={schedule} />
    </IntlProvider>,
  );

describe('Schedule dialog', () => {
  it('asks for an interviewer, then a future time, before posting anything', async () => {
    const schedule = vi.fn(async (): Promise<ScheduleResult> => ({ ok: true }));
    show(schedule);
    await userEvent.click(screen.getByRole('button', { name: 'Schedule Daniel Novak' }));
    const dialog = screen.getByRole('dialog', { name: 'Schedule Round 1' });
    expect(within(dialog).getByText('Nobody is contacted.', { exact: false })).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Schedule' }));
    expect(within(dialog).getByRole('alert').textContent).toBe('Choose an interviewer');
    await userEvent.selectOptions(within(dialog).getByLabelText('Interviewer'), LINA);
    await userEvent.type(within(dialog).getByLabelText('Date'), '2020-01-01');
    await userEvent.type(within(dialog).getByLabelText('Time (Asia/Dubai)'), '11:00');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Schedule' }));
    expect(within(dialog).getByRole('alert').textContent).toBe('Choose a future time');
    expect(schedule).not.toHaveBeenCalled();
  });

  it('warns of a clash and keeps the time when asked, then says nobody was contacted', async () => {
    const schedule = vi
      .fn<(input: unknown) => Promise<ScheduleResult>>()
      .mockResolvedValueOnce({ ok: false, error: 'clash', clashAt: '2099-11-21T07:00:00.000Z' })
      .mockResolvedValueOnce({ ok: true });
    show(schedule);
    await userEvent.click(screen.getByRole('button', { name: 'Schedule Daniel Novak' }));
    const dialog = screen.getByRole('dialog');
    await userEvent.selectOptions(within(dialog).getByLabelText('Interviewer'), LINA);
    await userEvent.type(within(dialog).getByLabelText('Date'), '2099-11-21');
    await userEvent.type(within(dialog).getByLabelText('Time (Asia/Dubai)'), '11:30');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Schedule' }));
    expect(within(dialog).getByRole('alert').textContent).toContain(
      'The interviewer already has an interview at this time (21 Nov, 11:00)',
    );
    expect(schedule).toHaveBeenLastCalledWith({
      interviewId: daniel.id,
      scheduledAt: '2099-11-21T07:30:00.000Z',
      interviewerUserId: LINA,
      keepClash: false,
    });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep this time' }));
    expect(schedule).toHaveBeenLastCalledWith(expect.objectContaining({ keepClash: true }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('Scheduled. Nobody has been contacted.')).toBeTruthy();
  });
});

/** Fills the dialog for a future time with `link` and saves (AIV-P1-197). */
const fill = async (dialog: HTMLElement, link: string) => {
  await userEvent.selectOptions(within(dialog).getByLabelText('Interviewer'), LINA);
  await userEvent.type(within(dialog).getByLabelText('Date'), '2099-11-21');
  await userEvent.type(within(dialog).getByLabelText('Time (Asia/Dubai)'), '11:00');
  await userEvent.type(within(dialog).getByLabelText('Meeting link (optional)'), link);
  await userEvent.click(within(dialog).getByRole('button', { name: 'Schedule' }));
};

describe('Schedule dialog: meeting link (AIV-P1-197)', () => {
  it('posts the link with the time', async () => {
    const schedule = vi.fn(async (): Promise<ScheduleResult> => ({ ok: true }));
    show(schedule);
    await userEvent.click(screen.getByRole('button', { name: 'Schedule Daniel Novak' }));
    await fill(screen.getByRole('dialog'), 'https://us02web.zoom.us/j/81000000000');
    expect(schedule).toHaveBeenCalledWith(
      expect.objectContaining({ meetingUrl: 'https://us02web.zoom.us/j/81000000000' }),
    );
  });

  it('refuses another host before posting, without repeating the link', async () => {
    const schedule = vi.fn(async (): Promise<ScheduleResult> => ({ ok: true }));
    show(schedule);
    await userEvent.click(screen.getByRole('button', { name: 'Schedule Daniel Novak' }));
    const dialog = screen.getByRole('dialog');
    await fill(dialog, 'http://teams.microsoft.com/l/meetup-join/19%3a0/0');
    const alert = within(dialog).getByRole('alert');
    expect(alert.textContent).toBe('Paste the meeting link from your Teams, Google Meet or Zoom invitation.');
    expect(alert.textContent).not.toContain('meetup-join');
    expect(schedule).not.toHaveBeenCalled();
  });
});
