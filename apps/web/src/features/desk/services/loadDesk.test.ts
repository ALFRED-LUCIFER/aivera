import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadDesk } from './loadDesk.ts';

// AIV-P2-016 to AIV-P2-018: what the desk reads and shows per role, with the workspace context and every source
// module faked (each module authorises its own read; the integration suites prove those). Synthetic cast and ids only.
const ME = 'u-me';
const OTHER = 'u-other';
const ctx = { userId: ME, workspaceId: 'w1', role: 'recruiter', tx: {} };
const at = new Date('2026-11-14T08:00:00.000Z');
const deskJob = {
  id: 'j1',
  title: 'Senior AI Engineer',
  stage: 'collecting_evidence',
  stageChangedAt: at,
  closedAt: null,
  rubric: { approved: true },
};
const fake = vi.hoisted(() => ({
  jobs: vi.fn(async (): Promise<unknown[]> => []),
  approvals: vi.fn(async (): Promise<unknown[]> => []),
  toApprove: vi.fn(async (): Promise<unknown[]> => []),
  packs: vi.fn(async (): Promise<unknown[]> => []),
  requests: vi.fn(async (): Promise<unknown[]> => []),
  fresh: vi.fn(async (): Promise<unknown[]> => []),
  interviews: vi.fn(async (): Promise<unknown[]> => []),
  rows: vi.fn(async (_ctx: unknown, _mine: unknown[], _now: Date): Promise<unknown[]> => []),
}));
vi.mock('@/server/workspace', () => ({
  inActiveWorkspace: async (fn: (c: typeof ctx) => Promise<unknown>) => ({ value: await fn(ctx) }),
  getWorkspaces: () => ({
    listMembers: async () => [{ userId: OTHER, title: 'VP Engineering' }],
    getSettings: async () => ({ monthlyCloseTarget: 15 }),
  }),
}));
vi.mock('@/server/jobs', () => ({
  getJobs: () => ({
    listJobsForDesk: fake.jobs,
    listRubricApprovals: fake.approvals,
    listRubricsToApprove: fake.toApprove,
    getJob: async () => ({ title: 'Senior AI Engineer' }),
  }),
}));
vi.mock('@/server/decisions', () => ({
  getDecisions: () => ({ listPacks: fake.packs, listMyClientLinks: async () => [] }),
}));
vi.mock('@/server/evidence', () => ({
  getEvidence: () => ({
    listOpenRequests: fake.requests,
    listAnsweredRequests: async () => [],
    listUndeliveredRequests: async () => [],
  }),
}));
vi.mock('@/server/intake', () => ({ getIntake: () => ({ listNewApplications: fake.fresh }) }));
vi.mock('@/server/interviews', () => ({ getInterviews: () => ({ listInterviews: fake.interviews }) }));
vi.mock('@/features/interviews', () => ({ toInterviewRows: fake.rows }));
vi.mock('@/server/files', () => ({ getFiles: () => null }));
vi.mock('@/server/people', () => ({ getCandidates: () => ({ getPerson: async () => null }) }));
vi.mock('@/server/auth', () => ({ getIdentity: () => ({ getUser: async () => null }) }));

const pack = { id: 'pk1', status: 'ready', candidateIds: ['p1'], preparedAt: at };
const scorecard = { id: 'i1', status: 'scorecard_due', job: 'Senior AI Engineer', candidate: 'Daniel Novak', round: 1 };
const approval = (hiringOwnerUserId: string) => ({
  versionId: 'v1',
  jobId: 'j1',
  title: 'Staff Backend Engineer',
  version: 2,
  status: 'awaiting_approval',
  hiringOwnerUserId,
  sentAt: at,
});

const setUp = (role: string) => {
  ctx.role = role;
  fake.jobs.mockResolvedValue([deskJob]);
  fake.packs.mockResolvedValue([pack]);
  fake.interviews.mockResolvedValue([{ interviewerUserId: ME }, { interviewerUserId: OTHER }]);
  // The faked row builder returns one scorecard per interview it is handed: only my interviews reach it.
  fake.rows.mockImplementation(async (_c: unknown, mine: unknown[]) => mine.map(() => scorecard));
};
const kinds = (items: { kind: string }[] | undefined) => (items ?? []).map((i) => i.kind);

afterEach(() => vi.clearAllMocks());

describe('loadDesk per role', () => {
  it('a recruiter gets the packs, the pace table and the target', async () => {
    setUp('recruiter');
    const desk = await loadDesk();
    expect(kinds(desk?.you)).toEqual(expect.arrayContaining(['pack', 'scorecard']));
    expect(desk?.pace).not.toBeNull();
    expect(desk?.target).not.toBeNull();
  });

  it('a hiring owner gets the rubric sent to them and a pack, but not the pace table or the target', async () => {
    setUp('hiring_owner');
    fake.approvals.mockResolvedValue([approval(ME)]);
    const desk = await loadDesk();
    expect(kinds(desk?.you)).toEqual(expect.arrayContaining(['ownerRubric', 'pack']));
    expect(kinds(desk?.others)).not.toContain('approval');
    expect(desk?.pace).toBeNull();
    expect(desk?.target).toBeNull();
  });

  it('Scenario: an interviewer sees only their own scorecards, with no pack', async () => {
    setUp('interviewer');
    const desk = await loadDesk();
    expect(kinds(desk?.you)).toEqual(['scorecard']);
    expect(fake.rows).toHaveBeenCalledWith(ctx, [{ interviewerUserId: ME }], expect.any(Date));
    expect(fake.packs).not.toHaveBeenCalled();
    expect(fake.fresh).not.toHaveBeenCalled();
    expect(desk?.pace).toBeNull();
    expect(desk?.target).toBeNull();
  });

  it('a rubric approval whose owner holds a title names the title', async () => {
    setUp('recruiter');
    fake.approvals.mockResolvedValue([approval(OTHER)]);
    const desk = await loadDesk();
    expect(desk?.others).toContainEqual(
      expect.objectContaining({ kind: 'approval', owner: { name: 'VP Engineering', titled: true } }),
    );
  });
});
