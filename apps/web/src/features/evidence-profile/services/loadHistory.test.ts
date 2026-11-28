import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadRoles } from './loadHistory.ts';

// AIV-P1-046: "Across your jobs" reads only the jobs the member may see (`listJobs`, which holds a hiring owner's or
// interviewer's job scope), with intake and assessment faked. Synthetic ids only; the job scope itself runs against
// PostgreSQL in tests/e2e/src/profile-history.spec.ts.
const SARA = '0190d4a2-0000-7000-8000-00000000c001';
const ctx = { userId: 'u1', workspaceId: '0190d4a2-0000-7000-8000-000000000001', role: 'hiring_owner', tx: {} };
const fake = vi.hoisted(() => ({ jobs: vi.fn(), applicants: vi.fn(), ranking: vi.fn() }));
vi.mock('@/server/workspace', () => ({
  inActiveWorkspace: async (fn: (c: typeof ctx) => Promise<unknown>) => ({ value: await fn(ctx) }),
}));
vi.mock('@/server/jobs', () => ({ getJobs: () => ({ listJobs: fake.jobs }), getApprovedRubricReads: vi.fn() }));
vi.mock('@/server/intake', () => ({ getIntake: () => ({ listApplicationsForJob: fake.applicants }) }));
vi.mock('@/server/assessment', () => ({ getAssessment: () => ({ listRanking: fake.ranking }) }));
vi.mock('@/server/interviews', () => ({ getInterviews: vi.fn() }));
vi.mock('@/server/auth', () => ({ getIdentity: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
  fake.jobs.mockResolvedValue([
    { id: 'j-ai', title: 'Senior AI Engineer' },
    { id: 'j-design', title: 'Senior Product Designer' },
    { id: 'j-other', title: 'Platform Engineer' },
  ]);
  fake.applicants.mockImplementation(async (_ctx, jobId: string) =>
    jobId === 'j-other' ? [{ personId: 'someone-else' }] : [{ personId: SARA }],
  );
  fake.ranking.mockImplementation(async (_ctx, jobId: string) =>
    jobId === 'j-design'
      ? { status: 'awaiting_rubric' }
      : {
          status: 'ranked',
          rows: [
            { candidateId: 'x', rank: 1 },
            { candidateId: SARA, rank: 2, backedScore: 46, upperBound: 63, meetsNeed: 3, competencyCount: 6 },
          ],
        },
  );
});

describe('loadRoles', () => {
  it('lists the visible jobs the person applied to, each with its fit, and counts every visible job', async () => {
    expect(await loadRoles(SARA)).toEqual({
      total: 3,
      jobs: [
        {
          jobId: 'j-ai',
          title: 'Senior AI Engineer',
          href: `/app/candidates/${SARA}?job=j-ai`,
          best: false,
          fit: {
            status: 'scored',
            rank: 2,
            ranked: 2,
            backedScore: 46,
            upperBound: 63,
            meetsNeed: 3,
            competencyCount: 6,
          },
        },
        {
          jobId: 'j-design',
          title: 'Senior Product Designer',
          href: `/app/candidates/${SARA}?job=j-design`,
          best: false,
          fit: { status: 'awaiting_rubric' },
        },
      ],
    });
    // No ranking is read for a job the person did not apply to.
    expect(fake.ranking).not.toHaveBeenCalledWith(ctx, 'j-other');
  });

  it('reads nothing for a malformed id', async () => {
    expect(await loadRoles('not-an-id')).toBeNull();
    expect(fake.jobs).not.toHaveBeenCalled();
  });
});
