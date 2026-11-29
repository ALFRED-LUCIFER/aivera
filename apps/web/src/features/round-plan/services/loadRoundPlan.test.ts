import type { WorkspaceContext } from '@credalent/workspaces';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadRoundPlan } from './loadRoundPlan.ts';

// AIV-P2-096: what the rounds editor reads. The interviews contract (which authorises) and the rubric are replaced.
const JOB = '0190d4a2-0000-7000-9000-000000001031';
const fake = vi.hoisted(() => ({ plan: vi.fn(), rubric: vi.fn(), role: 'recruiter' }));
vi.mock('@/server/interviews', () => ({ getInterviews: () => ({ getRoundPlan: fake.plan }) }));
vi.mock('@/server/jobs', () => ({ getApprovedRubricReads: () => ({ approvedRubric: fake.rubric }) }));
vi.mock('@/server/workspace', () => ({
  inActiveWorkspace: async (fn: (c: WorkspaceContext) => unknown) => ({
    value: await fn({ workspaceId: 'w1', userId: 'u1', role: fake.role, tx: {} } as WorkspaceContext),
  }),
}));

beforeEach(() => {
  fake.role = 'recruiter';
  fake.plan.mockResolvedValue({
    rounds: [{ name: 'Technical', format: 'phone', competencyIds: ['c1', 'c-old'] }],
    source: 'job',
    roundsInUse: 1,
  });
  fake.rubric.mockResolvedValue({ id: 'v2', competencies: [{ id: 'c1', name: 'System design' }] });
});

describe('loadRoundPlan', () => {
  it("drops a round's competencies the approved rubric no longer has, so they never block a save", async () => {
    expect(await loadRoundPlan(JOB)).toEqual({
      jobId: JOB,
      rounds: [{ name: 'Technical', format: 'phone', competencyIds: ['c1'] }],
      source: 'job',
      roundsInUse: 1,
      competencies: [{ id: 'c1', name: 'System design' }],
      canEdit: true,
    });
  });

  it.each(['hiring_owner', 'interviewer'])('a %s reads the rounds and cannot change them', async (role) => {
    fake.role = role;
    expect(await loadRoundPlan(JOB)).toMatchObject({ canEdit: false });
  });

  it('a job the member cannot see reads nothing more', async () => {
    fake.plan.mockResolvedValueOnce(null);
    expect(await loadRoundPlan(JOB)).toBeNull();
    expect(fake.rubric).not.toHaveBeenCalled();
  });
});
