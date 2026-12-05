import type { InterviewView } from '@credalent/interviews';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { countOngoingInterviews, loadInterviews } from './loadInterviews.ts';

// AIV-P2-002: the Interviews list's read, with the workspace context and every module faked. Synthetic cast and ids only.
const ME = 'u-me';
const CPO = 'u-cpo';
const ctx = { userId: ME, workspaceId: 'w1', role: 'recruiter', tx: {} };
const fake = vi.hoisted(() => ({
  list: vi.fn(),
  job: vi.fn(),
  applicants: vi.fn(),
  rubric: vi.fn(),
  membership: vi.fn(),
  user: vi.fn(),
  workspace: vi.fn(),
  members: vi.fn(async (): Promise<unknown[]> => []),
}));
vi.mock('@/server/workspace', () => ({
  inActiveWorkspace: (fn: (c: typeof ctx) => Promise<unknown>) => fake.workspace(fn),
  getWorkspaces: () => ({ getMembership: fake.membership, listMembers: fake.members }),
}));
vi.mock('@/server/interviews', () => ({
  getInterviews: () => ({
    listInterviews: fake.list,
    guideStatuses: async () => new Map(),
    // AIV-P2-096: every job plans two rounds, the second named.
    getRoundPlan: async () => ({ rounds: [{ name: null }, { name: 'Technical' }], source: 'job' }),
  }),
}));
vi.mock('@/server/intake', () => ({ getIntake: () => ({ listApplicationsForJob: fake.applicants }) }));
vi.mock('@/server/jobs', () => ({
  getApprovedRubricReads: () => ({ approvedRubric: fake.rubric }),
  getJobs: () => ({ getJob: fake.job }),
}));
vi.mock('@/server/auth', () => ({ getIdentity: () => ({ getUser: fake.user }) }));
vi.mock('@/server/notifications', () => ({ outboundOn: () => true }));
// No shortlist link answered here, so no "I'll join" (AIV-P1-282).
vi.mock('@/server/decisions', () => ({
  getDecisions: () => ({ listPacks: async () => [], listShares: async () => [] }),
}));

const interview = (over: Partial<InterviewView>): InterviewView => ({
  id: 'i1',
  workspaceId: 'w1',
  applicationId: 'a-daniel',
  jobId: 'j-ai',
  candidateId: 'p-daniel',
  round: 1,
  roundName: null,
  roundFormat: null,
  interviewerUserId: ME,
  scheduledAt: null,
  status: 'to_schedule',
  rubricVersionId: 'v2',
  competencyIds: ['c1', 'c2'],
  meetingUrl: null,
  meetingTool: null,
  createdBy: ME,
  createdAt: new Date('2026-11-14T08:00:00Z'),
  ...over,
});

const done = (id: string, candidateId: string, jobId: string) =>
  interview({ id, candidateId, jobId, status: 'completed' });

const inWorkspace = () =>
  fake.workspace.mockImplementation(async (fn: (c: typeof ctx) => Promise<unknown>) => ({ value: await fn(ctx) }));

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe('loadInterviews', () => {
  // AIV-P1-165 §12: a job's Interviews tab.
  it("with a job id, gives that job's interviews only, and counts only them", async () => {
    inWorkspace();
    const here = interview({ id: 'i1', jobId: 'j-ai' });
    const elsewhere = interview({ id: 'i2', jobId: 'j-pm', applicationId: 'a-karim', candidateId: 'p-karim' });
    fake.list.mockImplementation(async (_ctx, filter) =>
      filter === 'ongoing' ? [here, elsewhere] : [done('i3', 'p-sara', 'j-ai'), done('i4', 'p-omar', 'j-pm')],
    );
    fake.job.mockResolvedValue({ title: 'Senior AI Engineer' });
    fake.applicants.mockResolvedValue([]);
    fake.rubric.mockResolvedValue(null);

    const data = await loadInterviews('j-ai');

    expect(data?.ongoing.map((row) => row.id)).toEqual(['i1']);
    expect(data?.completed.map((row) => row.id)).toEqual(['i3']);
    expect([data?.people, data?.jobs]).toEqual([1, 1]);
    // The other job is not read at all.
    // Only that job is read (its names, and AIV-P1-282's hiring owner for an interview with no time yet).
    expect(new Set(fake.job.mock.calls.map(([, jobId]) => jobId))).toEqual(new Set(['j-ai']));
  });

  it('names each interview from the modules that own the names, on the viewer’s day', async () => {
    // 09:00 on 18 Nov in the Gulf: the Interviews artboard's "today".
    vi.useFakeTimers({ now: new Date('2026-11-18T05:00:00Z') });
    inWorkspace();
    const daniel = interview({ status: 'in_progress', scheduledAt: new Date('2026-11-18T10:00:00Z') });
    const anjali = interview({
      id: 'i2',
      applicationId: 'a-anjali',
      candidateId: 'p-anjali',
      interviewerUserId: CPO,
      status: 'scorecard_due',
      scheduledAt: new Date('2026-11-16T07:00:00Z'),
      // Planned on a version since replaced: its competency names are not the approved rubric's to give.
      rubricVersionId: 'v1',
    });
    // As the contract lists them, soonest first: the overdue 16 Nov interview leads; the page lists it after today's.
    fake.list.mockImplementation(async (_ctx, filter) => (filter === 'ongoing' ? [anjali, daniel] : []));
    fake.job.mockResolvedValue({ title: 'Senior AI Engineer' });
    fake.applicants.mockResolvedValue([
      { applicationId: 'a-daniel', displayName: 'Daniel Novak' },
      { applicationId: 'a-anjali', displayName: null },
    ]);
    fake.rubric.mockResolvedValue({
      id: 'v2',
      competencies: [
        { id: 'c1', name: 'Retrieval and evaluation' },
        { id: 'c2', name: 'Cost and reliability' },
      ],
    });
    fake.membership.mockResolvedValue({ title: 'CPO, Payments' });
    fake.members.mockResolvedValue([
      { userId: CPO, status: 'active' },
      { userId: 'u-gone', status: 'removed' },
    ]);
    fake.user.mockResolvedValue({ displayName: 'Head of Product', email: 'cpo@example.com' });

    const data = await loadInterviews();

    expect(data?.ongoing).toEqual([
      {
        id: 'i1',
        candidate: 'Daniel Novak',
        job: 'Senior AI Engineer',
        round: 1,
        roundName: null,
        interviewer: null,
        interviewerUserId: ME,
        scheduledAt: '2026-11-18T10:00:00.000Z',
        today: true,
        status: 'in_progress',
        dueDays: null,
        competencies: ['Retrieval and evaluation', 'Cost and reliability'],
        applicationId: 'a-daniel',
        jobId: 'j-ai',
        nextRound: null,
        panel: null,
        ownerJoin: null,
        guide: null,
        meetingUrl: null,
        meetingTool: null,
      },
      {
        id: 'i2',
        candidate: null,
        job: 'Senior AI Engineer',
        round: 1,
        roundName: null,
        interviewer: 'CPO, Payments',
        interviewerUserId: CPO,
        scheduledAt: '2026-11-16T07:00:00.000Z',
        today: false,
        status: 'scorecard_due',
        dueDays: 2,
        competencies: [],
        applicationId: 'a-anjali',
        jobId: 'j-ai',
        nextRound: null,
        panel: null,
        ownerJoin: null,
        guide: null,
        meetingUrl: null,
        meetingTool: null,
      },
    ]);
    expect(data).toMatchObject({ completed: [], people: 0, jobs: 0 });
    // One job, read once for both interviews; the signed-in member is never looked up to be called "You".
    expect(fake.job).toHaveBeenCalledOnce();
    expect(fake.membership).toHaveBeenCalledExactlyOnceWith(CPO, 'w1');
    // AIV-P2-007: a recruiter is offered the active members as interviewers, by name.
    expect(data?.interviewers).toEqual([{ value: CPO, label: 'Head of Product' }]);
    expect(fake.user).toHaveBeenCalledExactlyOnceWith(CPO, ctx);
  });

  it('the summary counts the people and jobs of the completed interviews', async () => {
    inWorkspace();
    fake.list.mockImplementation(async (_ctx, filter) =>
      filter === 'completed' ? [done('i1', 'p1', 'j1'), done('i2', 'p1', 'j1'), done('i3', 'p2', 'j2')] : [],
    );
    fake.job.mockResolvedValue({ title: 'Senior AI Engineer' });
    fake.applicants.mockResolvedValue([]);
    fake.rubric.mockResolvedValue(null);
    expect(await loadInterviews()).toMatchObject({ ongoing: [], people: 2, jobs: 2 });
  });

  it('offers no interviewers to a member who cannot schedule (AIV-P2-007)', async () => {
    fake.workspace.mockImplementation(async (fn: (c: typeof ctx) => Promise<unknown>) => ({
      value: await fn({ ...ctx, role: 'interviewer' }),
    }));
    fake.list.mockResolvedValue([]);
    expect(await loadInterviews()).toMatchObject({ interviewers: null });
    expect(fake.members).not.toHaveBeenCalled();
  });

  it('is null with no workspace', async () => {
    fake.workspace.mockResolvedValue(null);
    expect(await loadInterviews()).toBeNull();
  });
});

describe('countOngoingInterviews (the sidebar count)', () => {
  it('counts the ongoing list the page shows', async () => {
    inWorkspace();
    fake.list.mockResolvedValue([interview({}), interview({ id: 'i2' })]);
    expect(await countOngoingInterviews()).toBe(2);
    expect(fake.list).toHaveBeenCalledExactlyOnceWith(ctx, 'ongoing');
  });

  it('a failed read gives no count, never a made-up one, and logs no detail of the error', async () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    inWorkspace();
    fake.list.mockRejectedValue(new Error('Daniel Novak could not be read'));
    expect(await countOngoingInterviews()).toBeNull();
    expect(write.mock.calls.map(([chunk]) => String(chunk)).join('')).not.toContain('Daniel');
  });
});
