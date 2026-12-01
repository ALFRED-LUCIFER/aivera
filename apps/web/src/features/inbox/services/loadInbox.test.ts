import { afterEach, describe, expect, it, vi } from 'vitest';
import { countWorthYourTime, loadInbox } from './loadInbox.ts';

// AIV-P1-021: the Inbox read, with the workspace context, jobs, intake and assessment faked. Synthetic cast and ids only.
const ctx = { userId: 'u1', workspaceId: '0190d4a2-0000-7000-8000-000000000001', role: 'recruiter', tx: {} };
const fake = vi.hoisted(() => ({ workspace: vi.fn(), jobs: vi.fn(), list: vi.fn(), firstPasses: vi.fn() }));
vi.mock('@/server/workspace', () => ({ inActiveWorkspace: fake.workspace }));
vi.mock('@/server/jobs', () => ({ getJobs: () => ({ listJobs: fake.jobs }) }));
vi.mock('@/server/intake', () => ({ getIntake: () => ({ listNewApplications: fake.list }) }));
vi.mock('@/server/assessment', () => ({ getAssessment: () => ({ listFirstPasses: fake.firstPasses }) }));
vi.mock('@credalent/observability', () => ({ log: { error: vi.fn() } }));

const fatima = {
  applicationId: 'a-fatima',
  personId: 'p-fatima',
  displayName: 'Fatima Al Hammadi',
  submittedToClientAt: null,
  arrivals: [{ source: 'linkedin', receivedAt: new Date('2026-11-14T08:00:00.000Z') }],
};
const passed = {
  status: 'ready',
  firstPasses: [
    {
      candidateId: 'p-fatima',
      resultId: 'r1',
      backed: 3,
      mustHaves: [1, 2, 3].map((i) => ({ competencyId: `c${i}`, status: 'backed', itemIds: [] })),
      nextStep: 'assess_fully',
      restsOn: { source: 'cv_only' },
    },
  ],
};

afterEach(() => vi.clearAllMocks());

describe('loadInbox', () => {
  it('reads every open job of the active workspace, never a closed one', async () => {
    fake.workspace.mockImplementation(async (fn: (c: typeof ctx) => Promise<unknown>) => ({ value: await fn(ctx) }));
    fake.jobs.mockResolvedValue([
      { id: 'j-qa', title: 'QA Automation Engineer', stage: 'collecting_evidence' },
      { id: 'j-old', title: 'Data Engineer', stage: 'closed' },
    ]);
    fake.list.mockResolvedValue([fatima]);
    fake.firstPasses.mockResolvedValue(passed);
    const data = await loadInbox();
    expect(fake.list.mock.calls.map(([, jobId]) => jobId)).toEqual(['j-qa']);
    expect(fake.firstPasses.mock.calls.map(([, jobId]) => jobId)).toEqual(['j-qa']);
    expect(data?.rows.map((r) => [r.name, r.jobTitle])).toEqual([['Fatima Al Hammadi', 'QA Automation Engineer']]);
    expect(data?.worth).toEqual(['p-fatima']);
  });

  it('is null with no workspace', async () => {
    fake.workspace.mockResolvedValue(null);
    expect(await loadInbox()).toBeNull();
  });
});

describe('countWorthYourTime', () => {
  it('counts the rows worth your time today', async () => {
    fake.workspace.mockImplementation(async (fn: (c: typeof ctx) => Promise<unknown>) => ({ value: await fn(ctx) }));
    fake.jobs.mockResolvedValue([{ id: 'j-qa', title: 'QA Automation Engineer', stage: 'collecting_evidence' }]);
    fake.list.mockResolvedValue([fatima]);
    fake.firstPasses.mockResolvedValue(passed);
    expect(await countWorthYourTime(loadInbox)).toBe(1);
  });

  it('is null when the read fails, so the sidebar shows no count', async () => {
    fake.workspace.mockRejectedValue(new Error('database down'));
    expect(await countWorthYourTime(loadInbox)).toBeNull();
  });
});
