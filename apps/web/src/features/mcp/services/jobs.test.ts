import { ForbiddenError } from '@credalent/workspaces';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getJob, listJobs } from './jobs.ts';

// AIV-P1-229: get_job and list_jobs through the real `mcpTool` guard: authorised on the stored job, client names by
// role. The workspaces module and the jobs repository are stand-ins here; the module chain, job scoping and row-level
// security are proven against PostgreSQL in tests/integration/src/mcp-read-tools.test.ts. Synthetic cast (personas.md).
const HUDA = '0190d4a2-0000-7000-8000-00000000b001';
const GULF = '0190d4a2-0000-7000-8000-00000000c002';
const PRODUCT_MANAGER = '0190d4a2-0000-7000-9000-000000001002';
const STAFF_BACKEND = '0190d4a2-0000-7000-9000-000000001004';
const FALCON_PAY = '0190d4a2-0000-7000-8000-00000000f001';
const caller = { userId: HUDA, grantId: 'grant-huda', workspaceChosen: false, client: 'Claude' as const };
const ctx = { userId: HUDA, workspaceId: GULF, role: 'hiring_owner' as string };
const stored = {
  id: PRODUCT_MANAGER,
  title: 'Senior Product Manager, Payments',
  team: 'Product',
  location: 'Dubai Internet City',
  stage: 'round_1',
  clientId: FALCON_PAY,
};

// Huda's grant covers Falcon Pay's jobs: the client of the stored job, never an id from the chat.
const authorize = vi.hoisted(() => vi.fn());
const jobs = vi.hoisted(() => ({ getJob: vi.fn(), listRubricVersions: vi.fn(), listJobsForDesk: vi.fn() }));
const listClients = vi.hoisted(() => vi.fn());
vi.mock('@/server/workspace', () => ({
  getWorkspaces: () => ({
    activeWorkspace: async () => GULF,
    listMyWorkspaces: async () => [{ id: GULF, name: 'Gulf Talent Partners', status: 'active' }],
    withWorkspace: (_session: unknown, _id: string, fn: (c: object) => unknown) => fn(ctx),
    authorize,
    listClients,
    getSettings: async () => ({ connectorEnabled: true }),
  }),
}));
vi.mock('@/server/jobs', () => ({ getJobs: () => jobs }));
vi.mock('@/server/assessment', () => ({ getAssessment: () => ({ countAssessed: async () => ({}) }) }));
vi.mock('@/server/oauth', () => ({ oauthServer: () => ({ issuer: 'https://app.credalent.example' }) }));
vi.mock('@/server/env', () => ({ env: () => ({}) }));

const text = (result: { content: unknown[] }) => (result.content[0] as { text: string }).text;

beforeEach(() => {
  vi.clearAllMocks();
  ctx.role = 'hiring_owner';
  listClients.mockResolvedValue([{ id: FALCON_PAY, name: 'Falcon Pay', archivedAt: null }]);
  authorize.mockImplementation(async (_ctx, action: string, resource?: { jobId: string; clientId?: string | null }) => {
    if (action === 'job.view' && resource?.clientId !== FALCON_PAY) throw new ForbiddenError();
  });
  jobs.getJob.mockImplementation(async (_ctx, id: string) => (id === PRODUCT_MANAGER ? stored : null));
  jobs.listRubricVersions.mockImplementation(async (_ctx, id: string) =>
    id === PRODUCT_MANAGER ? [{ status: 'approved', competencies: [] }] : null,
  );
});

describe('get_job for a hiring owner (Scenario: A hiring owner sees only granted jobs)', () => {
  // SAFETY: mutation check: removed `resource` from get_job -> this test failed (refused: no job named)
  // SAFETY: mutation check: resource returned { jobId } from the input, not the stored job -> this test failed (no client)
  it('opens her granted job, authorised on the stored job and its client', async () => {
    const result = await getJob.call(caller, { jobId: PRODUCT_MANAGER });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      title: 'Senior Product Manager, Payments',
      rubricStatus: 'Approved',
    });
    expect(authorize).toHaveBeenCalledWith(ctx, 'job.view', { jobId: PRODUCT_MANAGER, clientId: FALCON_PAY });
  });

  it('is refused a job she is not granted, with the fixed sentence and nothing about the job', async () => {
    const result = await getJob.call(caller, { jobId: STAFF_BACKEND });
    expect(result).toEqual({
      content: [{ type: 'text', text: 'You do not have access to this. Ask your workspace admin.' }],
      isError: true,
    });
    expect(jobs.listRubricVersions).not.toHaveBeenCalled();
  });
});

describe('list_jobs', () => {
  it('Scenario: Empty state', async () => {
    jobs.listJobsForDesk.mockResolvedValue([]);
    const result = await listJobs.call(caller, {});
    expect(result.structuredContent).toEqual({
      jobs: [],
      summary: 'No jobs yet. Ask me to create one, or add one in Credalent.',
    });
    expect(text(result)).toContain('No jobs yet.');
  });

  it('lists only the jobs at the stage asked for', async () => {
    jobs.listJobsForDesk.mockResolvedValue([
      { ...stored, rubric: { approved: true, latest: 'approved' } },
      { ...stored, id: STAFF_BACKEND, stage: 'collecting_evidence', rubric: { approved: true, latest: 'approved' } },
    ]);
    const result = await listJobs.call(caller, { stage: 'collecting_evidence' });
    // The key it returns is the one the filter takes.
    expect((result.structuredContent as { jobs: { id: string; stageKey: string }[] }).jobs).toMatchObject([
      { id: STAFF_BACKEND, stageKey: 'collecting_evidence' },
    ]);
  });

  // SAFETY: mutation check: listed clients for every role -> the hiring_owner and interviewer cases failed
  it.each([
    ['admin', 'Falcon Pay'],
    ['recruiter', 'Falcon Pay'],
    ['hiring_owner', null],
    ['interviewer', null],
  ])("names an agency job's client to a %s: %s", async (role, client) => {
    ctx.role = role;
    jobs.listJobsForDesk.mockResolvedValue([{ ...stored, rubric: { approved: true, latest: 'approved' } }]);
    const result = await listJobs.call(caller, {});
    expect((result.structuredContent as { jobs: { client: string | null }[] }).jobs[0]?.client).toBe(client);
    expect(text(result).includes('Falcon Pay')).toBe(client !== null);
  });
});
