import { InterviewError } from '@credalent/interviews';
import { log } from '@credalent/observability';
import { ForbiddenError } from '@credalent/workspaces';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setMeetingLink } from './setMeetingLink.ts';

// AIV-P1-197: the action the meeting-link dialog posts. The interviews module is replaced; its rules and role checks
// are proven against PostgreSQL in tests/integration/src/interviews.test.ts.
const INTERVIEW = '0190d4a2-0000-7000-9000-000000000060';
const TEAMS = 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_synthetic%40thread.v2/0';
const interviews = { setMeetingLink: vi.fn() };
vi.mock('@/server/interviews', () => ({ getInterviews: () => interviews }));
vi.mock('@/server/workspace', () => ({
  inActiveWorkspace: async (fn: (ctx: object) => unknown) => ({ value: await fn({}) }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  forbidden: () => {
    throw new Error('NEXT_HTTP_ERROR_FALLBACK;403');
  },
  notFound: () => {
    throw new Error('NEXT_HTTP_ERROR_FALLBACK;404');
  },
  unstable_rethrow: (error: unknown) => {
    if (error instanceof Error && error.message.startsWith('NEXT_')) throw error;
  },
}));

beforeEach(() => vi.clearAllMocks());

describe('the meeting link action', () => {
  it('stores a Teams link and logs ids only', async () => {
    const info = vi.spyOn(log, 'info');
    interviews.setMeetingLink.mockResolvedValueOnce(undefined);
    expect(await setMeetingLink({ interviewId: INTERVIEW, url: TEAMS })).toEqual({ ok: true });
    expect(interviews.setMeetingLink).toHaveBeenCalledWith({}, INTERVIEW, TEAMS);
    expect(JSON.stringify(info.mock.calls)).not.toContain('meetup-join');
  });

  it('refuses another host without calling the module', async () => {
    expect(await setMeetingLink({ interviewId: INTERVIEW, url: 'https://evilzoom.us/j/1' })).toEqual({
      ok: false,
      error: 'refused',
    });
    expect(interviews.setMeetingLink).not.toHaveBeenCalled();
  });

  it('refuses an over-long link at the boundary, without calling the module', async () => {
    expect(await setMeetingLink({ interviewId: INTERVIEW, url: 'x'.repeat(2002) })).toEqual({
      ok: false,
      error: 'refused',
    });
    expect(interviews.setMeetingLink).not.toHaveBeenCalled();
  });

  it('says a malformed id failed, not that the link is wrong', async () => {
    expect(await setMeetingLink({ interviewId: 'not-an-id', url: null })).toEqual({ ok: false, error: 'failed' });
  });

  it('maps an ended interview, a 403 and an unseen interview', async () => {
    interviews.setMeetingLink.mockRejectedValueOnce(new InterviewError('interview_ended'));
    expect(await setMeetingLink({ interviewId: INTERVIEW, url: TEAMS })).toEqual({ ok: false, error: 'ended' });
    interviews.setMeetingLink.mockRejectedValueOnce(new ForbiddenError());
    await expect(setMeetingLink({ interviewId: INTERVIEW, url: TEAMS })).rejects.toThrow('403');
    interviews.setMeetingLink.mockRejectedValueOnce(new InterviewError('interview_not_found'));
    await expect(setMeetingLink({ interviewId: INTERVIEW, url: null })).rejects.toThrow('404');
  });
});
