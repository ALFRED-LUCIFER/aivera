import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadDesk } from './loadDesk.ts';

// AIV-P1-266 (before it AIV-P2-016 to AIV-P2-018): what the desk reads and shows per role, with the workspace context
// and every source module faked (each module authorises its own read; the integration suites prove those). Synthetic
// cast and ids only.
const ME = 'u-me';
const OTHER = 'u-other';
const ctx = { userId: ME, workspaceId: 'w1', role: 'recruiter', tx: {} };
const at = new Date('2026-11-14T08:00:00.000Z');
const job = (id: string, title: string, stage = 'collecting_evidence') => ({ id, title, stage, clientId: 'falcon' });
const fake = vi.hoisted(() => ({
  jobs: vi.fn(async (): Promise<unknown[]> => []),
  approvals: vi.fn(async (): Promise<unknown[]> => []),
  toApprove: vi.fn(async (): Promise<unknown[]> => []),
  packs: vi.fn(async (): Promise<unknown[]> => []),
  clients: vi.fn(async (): Promise<unknown[]> => [{ id: 'falcon', name: 'Falcon Pay' }]),
  rankings: vi.fn(async (): Promise<Record<string, unknown>> => ({})),
  applications: vi.fn(async (): Promise<unknown[]> => []),
  requests: vi.fn(async (): Promise<unknown[]> => []),
  undelivered: vi.fn(async (): Promise<unknown[]> => []),
  interviews: vi.fn(async (): Promise<unknown[]> => []),
  rows: vi.fn(async (_ctx: unknown, _mine: unknown[], _now: Date): Promise<unknown[]> => []),
}));
vi.mock('@/server/workspace', () => ({
  inActiveWorkspace: async (fn: (c: typeof ctx) => Promise<unknown>) => ({ value: await fn(ctx) }),
  getWorkspaces: () => ({
    listMembers: async () => [{ userId: OTHER, title: 'VP Engineering' }],
    listClients: fake.clients,
  }),
}));
vi.mock('@/server/jobs', () => ({
  getJobs: () => ({
    listJobs: fake.jobs,
    listRubricApprovals: fake.approvals,
    listRubricsToApprove: fake.toApprove,
    getJob: async () => ({ title: 'Senior AI Engineer' }),
  }),
}));
vi.mock('@/server/assessment', () => ({ getAssessment: () => ({ listRankings: fake.rankings }) }));
vi.mock('@/server/decisions', () => ({
  getDecisions: () => ({ listWorkspacePacks: fake.packs, listMyClientLinks: async () => [] }),
}));
vi.mock('@/server/evidence', () => ({
  getEvidence: () => ({
    listOpenRequests: fake.requests,
    listAnsweredRequests: async () => [],
    listUndeliveredRequests: fake.undelivered,
  }),
}));
vi.mock('@/server/intake', () => ({ getIntake: () => ({ listApplicationsForJob: fake.applications }) }));
vi.mock('@/server/interviews', () => ({ getInterviews: () => ({ listInterviews: fake.interviews }) }));
vi.mock('@/features/interviews', () => ({ toInterviewRows: fake.rows }));
vi.mock('@/server/files', () => ({ getFiles: () => null }));
vi.mock('@/server/people', () => ({ getCandidates: () => ({ getPerson: async () => null }) }));
vi.mock('@/server/auth', () => ({ getIdentity: () => ({ getUser: async () => null }) }));

const scorecard = { id: 'i1', status: 'scorecard_due', job: 'Senior AI Engineer', candidate: 'Daniel Novak', round: 1 };
const approval = (hiringOwnerUserId: string) => ({
  versionId: 'v1',
  jobId: 'qa',
  title: 'Staff Backend Engineer',
  version: 2,
  status: 'awaiting_approval',
  hiringOwnerUserId,
  sentAt: at,
});
const row = (candidateId: string, backedScore: number, verifiedScore: number) => ({
  candidateId,
  backedScore,
  verifiedScore,
});

const setUp = (role: string) => {
  ctx.role = role;
  fake.jobs.mockResolvedValue([job('qa', 'QA Automation Engineer'), job('old', 'Closed job', 'closed')]);
  fake.rankings.mockResolvedValue({
    qa: { status: 'ranked', rubricVersionId: 'v1', rows: [row('priya', 82, 60), row('ali', 64, 0)] },
  });
  fake.applications.mockResolvedValue([
    { applicationId: 'a-priya', personId: 'priya', stage: 'assessing', receivedAt: at },
    { applicationId: 'a-ali', personId: 'ali', stage: 'assessing', receivedAt: at },
    { applicationId: 'a-new', personId: 'new', stage: 'new', receivedAt: at },
  ]);
  fake.packs.mockResolvedValue([
    { id: 'pk1', jobId: 'qa', status: 'ready', preparedAt: at, links: { active: 0, expired: 0, revoked: 0 } },
  ]);
  fake.requests.mockResolvedValue([{ candidateId: 'ali', status: 'sent', sentAt: at }]);
  fake.interviews.mockResolvedValue([{ interviewerUserId: ME }, { interviewerUserId: OTHER }]);
  // The faked row builder returns one scorecard per interview it is handed: only my interviews reach it.
  fake.rows.mockImplementation(async (_c: unknown, mine: unknown[]) => mine.map(() => scorecard));
};
const kinds = (items: { kind: string }[] | undefined) => (items ?? []).map((i) => i.kind);

afterEach(() => vi.clearAllMocks());

describe('loadDesk per role', () => {
  it("a recruiter gets the cards in the board's order and a card per open job, from one ranking read", async () => {
    setUp('recruiter');
    const desk = await loadDesk();
    expect(kinds(desk?.you)).toEqual(['interview', 'proof', 'pack', 'triage', 'scorecard']);
    expect(desk?.you[0]).toMatchObject({ kind: 'interview', applicationIds: ['a-priya'] });
    expect(desk?.you[2]).toMatchObject({ kind: 'pack', client: 'Falcon Pay' });
    // X6: every open job's ranking in one assessment read; a closed job has no card.
    expect(fake.rankings).toHaveBeenCalledExactlyOnceWith(ctx, ['qa']);
    expect(desk?.jobs).toEqual([
      {
        jobId: 'qa',
        title: 'QA Automation Engineer',
        client: 'Falcon Pay',
        cvs: 3,
        best: 82,
        counts: { interview: 1, verifyFirst: 1, maybe: 0, moreEvidence: 0 },
        next: { kind: 'sendShortlist', packId: 'pk1' },
      },
    ]);
    expect(desk?.canAddJob).toBe(true);
  });

  it('a hiring owner gets the rubric sent to them, but no shortlist, invite, proof, triage or client names', async () => {
    setUp('hiring_owner');
    fake.approvals.mockResolvedValue([approval(ME)]);
    const desk = await loadDesk();
    expect(kinds(desk?.you)).toEqual(['ownerRubric', 'scorecard']);
    expect(kinds(desk?.others)).not.toContain('approval');
    expect(fake.clients).not.toHaveBeenCalled();
    expect(fake.requests).not.toHaveBeenCalled();
    expect(desk?.jobs?.[0]).toMatchObject({ client: null, next: { kind: 'openCandidates' } });
    expect(desk?.canAddJob).toBe(false);
  });

  it('Scenario: an interviewer sees only their own scorecards, with no job field and no pack', async () => {
    setUp('interviewer');
    const desk = await loadDesk();
    expect(kinds(desk?.you)).toEqual(['scorecard']);
    expect(fake.rows).toHaveBeenCalledWith(ctx, [{ interviewerUserId: ME }], expect.any(Date));
    expect(fake.packs).not.toHaveBeenCalled();
    expect(desk?.jobs).toBeNull();
    expect(fake.rankings).not.toHaveBeenCalled();
  });

  it('a request whose email bounced is its "Send again" card, not also waiting on proof', async () => {
    setUp('recruiter');
    fake.undelivered.mockResolvedValue([
      { requestId: 'r1', candidateId: 'ali', jobId: 'qa', failure: 'bounced', failedAt: at, message: 'Hi,' },
    ]);
    const desk = await loadDesk();
    expect(kinds(desk?.you)).toEqual(['interview', 'pack', 'triage', 'undelivered', 'scorecard']);
  });

  it('a rubric approval whose owner holds a title names the title, moving on its own', async () => {
    setUp('recruiter');
    fake.approvals.mockResolvedValue([approval(OTHER)]);
    const desk = await loadDesk();
    expect(desk?.others).toContainEqual(
      expect.objectContaining({ kind: 'approval', owner: { name: 'VP Engineering', titled: true } }),
    );
  });
});
