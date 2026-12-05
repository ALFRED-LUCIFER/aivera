// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { InterviewsList } from '@/features/interviews/components/InterviewsList.tsx';
import type { InterviewRow } from '@/features/interviews/domain/interviews.ts';
import type { MeetingLinkResult } from '@/features/interviews/domain/meetingLink.ts';
import { useMeetingLinkController } from '@/features/interviews/hooks/useMeetingLinkController.ts';

// AIV-P1-197: the meeting-link dialog with its controller, the action faked. Synthetic cast and made-up meeting ids.
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const TEAMS = 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_synthetic%40thread.v2/0';
const row = (over: Partial<InterviewRow> = {}): InterviewRow => ({
  id: '0190d4a2-0000-7000-9000-000000000060',
  candidate: 'Daniel Novak',
  job: 'Senior AI Engineer',
  round: 1,
  roundName: null,
  interviewer: 'Rami Panel',
  interviewerUserId: '0190d4a2-0000-7000-8000-0000000011aa',
  scheduledAt: '2099-11-21T10:00:00.000Z',
  today: false,
  status: 'scheduled',
  dueDays: null,
  competencies: ['Retrieval and evaluation'],
  nextRound: null,
  guide: null,
  meetingUrl: null,
  meetingTool: null,
  applicationId: 'a-daniel',
  jobId: 'j-ai',
  panel: null,
  ownerJoin: null,
  ...over,
});

function Harness({ rows, save }: { rows: InterviewRow[]; save: (input: unknown) => Promise<MeetingLinkResult> }) {
  const meetingLink = useMeetingLinkController({ setMeetingLink: save });
  return (
    <InterviewsList
      view={{
        status: 'ready',
        view: 'ongoing',
        onViewChange: () => {},
        rows,
        counts: { ongoing: rows.length, completed: 0 },
        people: 0,
        jobs: 0,
        schedule: null,
        meetingLink,
        start: { pending: false, onStart: () => {} },
        planNext: { pending: false, outcome: null, onPlan: () => {} },
        panel: null,
      }}
    />
  );
}

const show = (rows: InterviewRow[], save = vi.fn(async (): Promise<MeetingLinkResult> => ({ ok: true }))) => {
  render(
    <IntlProvider {...intl}>
      <Harness rows={rows} save={save} />
    </IntlProvider>,
  );
  return save;
};

describe('Meeting link dialog', () => {
  it('saves a Teams link from the row and says so', async () => {
    const save = show([row()]);
    await userEvent.click(screen.getByRole('button', { name: 'Add meeting link for Daniel Novak' }));
    const dialog = screen.getByRole('dialog', { name: 'Meeting link' });
    await userEvent.type(within(dialog).getByLabelText('Meeting link'), TEAMS);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save link' }));
    expect(save).toHaveBeenCalledWith({ interviewId: row().id, url: TEAMS });
    expect(await screen.findByText('Meeting link saved.')).toBeTruthy();
  });

  it('refuses another host before posting, without repeating the link', async () => {
    const save = show([row()]);
    await userEvent.click(screen.getByRole('button', { name: 'Add meeting link for Daniel Novak' }));
    const dialog = screen.getByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('Meeting link'), 'https://evilzoom.us/j/1');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save link' }));
    const alert = within(dialog).getByRole('alert');
    expect(alert.textContent).toBe('Paste the meeting link from your Teams, Google Meet or Zoom invitation.');
    expect(alert.textContent).not.toContain('evilzoom');
    expect(save).not.toHaveBeenCalled();
  });

  it('changes or removes a saved link, and offers nothing on a completed interview', async () => {
    const save = show([row({ meetingUrl: TEAMS, meetingTool: 'teams' }), row({ id: 'i2', status: 'completed' })]);
    expect(screen.getAllByRole('button', { name: /meeting link for/ })).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Change meeting link for Daniel Novak' }));
    const dialog = screen.getByRole('dialog');
    expect((within(dialog).getByLabelText('Meeting link') as HTMLInputElement).value).toBe(TEAMS);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove link' }));
    expect(save).toHaveBeenCalledWith({ interviewId: row().id, url: null });
    expect(await screen.findByText('Meeting link removed.')).toBeTruthy();
  });

  it('says when the interview has ended meanwhile, keeping the dialog open', async () => {
    show(
      [row()],
      vi.fn(async (): Promise<MeetingLinkResult> => ({ ok: false, error: 'ended' })),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Add meeting link for Daniel Novak' }));
    const dialog = screen.getByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('Meeting link'), TEAMS);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save link' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe('This interview has ended.');
  });
});
