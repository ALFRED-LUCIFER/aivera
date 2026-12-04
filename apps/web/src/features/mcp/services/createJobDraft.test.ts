import { LISTED } from '@credalent/observability';
import { ForbiddenError } from '@credalent/workspaces';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createJobDraft, listJobTypes } from './jobs.ts';

// AIV-P1-230: create_job_draft and list_job_types through the real `mcpWriteTool` and `mcpTool` guards. The workspaces
// module (its confirmations a map here), the jobs module and the model are stand-ins; the confirmation's single use, its
// expiry, its user binding, row-level security and the audit entry run on PostgreSQL in
// tests/integration/src/mcp-create-job.test.ts. Synthetic cast (personas.md).
const AYESHA = '0190d4a2-0000-7000-8000-00000000e229';
const ZAID = '0190d4a2-0000-7000-8000-00000000e230';
const MERIDIAN = '0190d4a2-0000-7000-8000-00000000c230';
const JOB = '0190d4a2-0000-7000-9000-000000002301';
const FALCON_PAY = '0190d4a2-0000-7000-8000-00000000f001';
const ORIGIN = 'https://app.credalent.example';
const NOTHING_CHANGES = 'Nothing changes until you confirm.';
const UNCONFIRMED = 'This preview has expired or changed. Ask me to prepare it again.';
const REFUSED = 'You do not have access to this. Ask your workspace admin.';

const ctx = { userId: AYESHA, workspaceId: MERIDIAN, role: 'admin' as string };
const caller = (userId = AYESHA) => ({ userId, grantId: 'grant-1', workspaceChosen: false, client: 'Claude' as const });

// The confirmations store: who asked, for which tool and input; used once.
const confirmations = vi.hoisted(
  () => new Map<string, { userId: string; tool: string; input: string; used: boolean }>(),
);
const workspaces = vi.hoisted(() => ({
  activeWorkspace: async () => '0190d4a2-0000-7000-8000-00000000c230',
  listMyWorkspaces: async () => [
    { id: '0190d4a2-0000-7000-8000-00000000c230', name: 'Meridian Talent', status: 'active' },
  ],
  withWorkspace: vi.fn(),
  authorize: vi.fn(),
  getSettings: async () => ({ connectorEnabled: true }),
  getWorkspace: async () => ({ synthetic: true }),
  listClients: vi.fn(),
  prepareConfirmation: vi.fn(),
  useConfirmation: vi.fn(),
}));
const jobs = vi.hoisted(() => ({
  createJob: vi.fn(),
  getJob: vi.fn(),
  listRubricVersions: vi.fn(),
  saveRubric: vi.fn(),
}));
const draftCompetencies = vi.hoisted(() => vi.fn());
const after = vi.hoisted(() => vi.fn());
vi.mock('@/server/workspace', () => ({ getWorkspaces: () => workspaces }));
vi.mock('@/server/jobs', () => ({
  getJobs: () => jobs,
  getCatalogue: () => ({
    getPublishedCatalogue: async () => (await import('@/test/catalogue-v1.ts')).CATALOGUE_V1,
  }),
  getCompetencyDrafting: () => ({ draftCompetencies }),
}));
vi.mock('next/server', () => ({ after }));
vi.mock('@/server/oauth', () => ({ oauthServer: () => ({ issuer: 'https://app.credalent.example' }) }));
vi.mock('@/server/env', () => ({ env: () => ({}) }));

const input = {
  title: 'Platform Engineer',
  jobTypeId: 'software_engineering',
  description: 'Runs the platform the product teams ship on. Synthetic.',
};
const text = (result: { content: unknown[] }) => (result.content[0] as { text: string }).text;
const call = (args: object, userId = AYESHA) => createJobDraft.call(caller(userId), args);
/** The work the confirm call handed to `after`, the i-th time. */
const afterTask = (i: number) => {
  const task: unknown = after.mock.calls[i]?.[0];
  if (typeof task !== 'function') throw new Error(`no after task ${i}`);
  return task as () => Promise<void>;
};
const preview = async (args: object = input) => {
  const result = await call(args);
  return (result.structuredContent as { confirmationId: string }).confirmationId;
};

beforeEach(() => {
  vi.clearAllMocks();
  confirmations.clear();
  ctx.role = 'admin';
  ctx.userId = AYESHA;
  workspaces.withWorkspace.mockImplementation((session: { userId: string }, _id: string, fn: (c: object) => unknown) =>
    fn({ ...ctx, userId: session.userId }),
  );
  workspaces.authorize.mockImplementation(async (c: { role: string }, action: string) => {
    if (action === 'job.create' && c.role !== 'admin' && c.role !== 'recruiter') throw new ForbiddenError();
  });
  workspaces.listClients.mockResolvedValue([{ id: FALCON_PAY, name: 'Falcon Pay', archivedAt: null }]);
  workspaces.prepareConfirmation.mockImplementation(async (c: { userId: string }, tool: string, args: object) => {
    const id = `0190d4a2-0000-7000-a000-00000000000${confirmations.size}`;
    confirmations.set(id, { userId: c.userId, tool, input: JSON.stringify(args), used: false });
    return id;
  });
  workspaces.useConfirmation.mockImplementation(
    async (c: { userId: string }, id: string, tool: string, args: object) => {
      const found = confirmations.get(id);
      if (!found || found.used || found.userId !== c.userId || found.tool !== tool) return false;
      if (found.input !== JSON.stringify(args)) return false;
      found.used = true;
      return true;
    },
  );
  jobs.createJob.mockImplementation(async () => ({ id: JOB, ...input, jobType: input.jobTypeId }));
  jobs.listRubricVersions.mockResolvedValue([]);
  jobs.getJob.mockResolvedValue({ id: JOB });
});

describe('Scenario: The first call previews and changes nothing', () => {
  // SAFETY: mutation check: mcpWriteTool took the confirm path without a confirmationId -> this test failed
  it('returns the preview, "Nothing changes until you confirm." and a confirmationId, and creates no job', async () => {
    const result = await call(input);
    expect(result.isError).toBeUndefined();
    expect(text(result)).toBe(
      [
        'Credalent will create this job: Platform Engineer · Software engineering · Writing the scoring guide',
        'Credalent will draft the scoring guide from this description. You approve it in Credalent, not here.',
        NOTHING_CHANGES,
      ].join('\n'),
    );
    expect(result.structuredContent).toMatchObject({
      job: {
        title: 'Platform Engineer',
        jobType: 'Software engineering',
        stage: 'Writing the scoring guide',
        rubricStatus: 'Draft',
      },
      confirmationId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    expect(jobs.createJob).not.toHaveBeenCalled();
    expect(workspaces.prepareConfirmation).toHaveBeenCalledWith(expect.anything(), 'create_job_draft', input);
  });

  it("names an agency's client in the preview", async () => {
    const result = await call({ ...input, clientId: FALCON_PAY, team: 'Platform', location: 'Dubai' });
    expect(text(result)).toContain('Platform Engineer · Software engineering · Platform · Dubai · Falcon Pay');
  });

  it.each([
    [
      'a job type Credalent does not offer',
      { ...input, jobTypeId: 'astronaut' },
      'Credalent does not offer that job type.',
    ],
    [
      'a client that is not one of the workspace’s',
      { ...input, clientId: '0190d4a2-0000-7000-8000-00000000f0ff' },
      "That client is not one of this workspace's clients.",
    ],
  ])('refuses %s with a sentence, and records no preview', async (_case, args, sentence) => {
    const result = await call(args);
    expect(result.isError).toBe(true);
    expect(text(result)).toContain(sentence);
    expect(workspaces.prepareConfirmation).not.toHaveBeenCalled();
  });
});

describe('Scenario: The confirm call creates the job and starts drafting', () => {
  it('creates the job through the jobs contract, audited via Claude, and gives the scoring guide link', async () => {
    const confirmationId = await preview();
    const result = await call({ ...input, confirmationId });
    expect(result.isError).toBeUndefined();
    expect(jobs.createJob).toHaveBeenCalledWith(
      expect.objectContaining({ userId: AYESHA }),
      {
        title: 'Platform Engineer',
        jobType: 'software_engineering',
        description: input.description,
        team: null,
        location: null,
        clientId: null,
        synthetic: true,
      },
      { client: 'Claude', tool: 'create_job_draft' },
    );
    expect(text(result)).toBe(
      [
        'Created: Platform Engineer · Software engineering · Writing the scoring guide',
        `Review and approve the scoring guide: ${ORIGIN}/app/jobs/${JOB}/rubric`,
      ].join('\n'),
    );
    expect(result.structuredContent).toMatchObject({
      job: { id: JOB, stage: 'Writing the scoring guide', rubricStatus: 'Draft' },
      rubricLink: `${ORIGIN}/app/jobs/${JOB}/rubric`,
    });
    // Drafting is handed to `after`, so the call does not wait for the model.
    expect(after).toHaveBeenCalledTimes(1);
    expect(draftCompetencies).not.toHaveBeenCalled();
  });

  it('after the response, drafts the guide and saves it as version 1, without the suggestions, weights totalling 100', async () => {
    draftCompetencies.mockResolvedValue({
      competencies: [
        {
          name: 'Kubernetes operations',
          evidenceExpected: 'Clusters run.',
          weightPercent: 30,
          levelNeeded: 3,
          type: 'mandatory',
          origin: 'from_description',
          citations: [{ start: 0, end: 5 }],
        },
        {
          name: 'Incident response',
          evidenceExpected: 'Incidents led.',
          weightPercent: 30,
          levelNeeded: 3,
          type: 'desirable',
          origin: 'from_description',
          citations: [],
        },
      ],
      suggestions: [{ name: 'Cost control', weightPercent: 40 }],
      leftOutNonSkill: false,
    });
    await call({ ...input, confirmationId: await preview() });
    await afterTask(0)();
    expect(jobs.saveRubric).toHaveBeenCalledWith(expect.objectContaining({ userId: AYESHA }), JOB, {
      successStatement: '',
      competencies: [
        expect.not.objectContaining({ citations: expect.anything() }),
        expect.objectContaining({ name: 'Incident response' }),
      ],
    });
    const saved = jobs.saveRubric.mock.calls[0]?.[2] as { competencies: { weightPercent: number }[] };
    expect(saved.competencies.reduce((sum, c) => sum + c.weightPercent, 0)).toBe(100);
  });

  it('keeps a guide a person saved meanwhile, and a failed draft leaves none', async () => {
    draftCompetencies.mockResolvedValue({
      competencies: [{ name: 'x', weightPercent: 100, citations: [] }],
      suggestions: [],
    });
    jobs.listRubricVersions.mockResolvedValue([{ status: 'draft' }]);
    await call({ ...input, confirmationId: await preview() });
    await afterTask(0)();
    draftCompetencies.mockRejectedValue(new Error('model down'));
    await call({ ...input, confirmationId: await preview() });
    await expect(afterTask(1)()).resolves.toBeUndefined();
    expect(jobs.saveRubric).not.toHaveBeenCalled();
  });

  // SAFETY: mutation check: dropped the job read-back from draftRubric -> this test failed (the model was asked)
  it('asks the model nothing when the confirm rolled back and the job was never saved', async () => {
    jobs.getJob.mockResolvedValue(null);
    await call({ ...input, confirmationId: await preview() });
    await afterTask(0)();
    expect(draftCompetencies).not.toHaveBeenCalled();
  });
});

describe('Scenario Outline: A confirmation that does not match changes nothing', () => {
  // SAFETY: mutation check: dropped the useConfirmation check in mcpWriteTool -> these cases failed (job created)
  it.each([
    ['a different title', async () => ({ ...input, title: 'Platform Engineer II', confirmationId: await preview() })],
    [
      'a confirmationId used once already',
      async () => {
        const confirmationId = await preview();
        await call({ ...input, confirmationId });
        jobs.createJob.mockClear();
        return { ...input, confirmationId };
      },
    ],
    ['an unknown confirmationId', async () => ({ ...input, confirmationId: '0190d4a2-0000-7000-a000-0000000000ff' })],
  ])('%s', async (_fault, args) => {
    const result = await call(await args());
    expect(result.isError).toBe(true);
    expect(text(result)).toBe(UNCONFIRMED);
    expect(jobs.createJob).not.toHaveBeenCalled();
  });

  it("another user's confirmationId", async () => {
    const confirmationId = await preview();
    const result = await call({ ...input, confirmationId }, ZAID);
    expect(text(result)).toBe(UNCONFIRMED);
    expect(jobs.createJob).not.toHaveBeenCalled();
  });
});

describe('Scenario Outline: Roles that may not create jobs are refused', () => {
  // SAFETY: mutation check: authorised 'job.view' instead of 'job.create' on create_job_draft -> this test failed
  it.each(['hiring_owner', 'interviewer'])(
    'a %s is refused, preview or confirm, and no job is created',
    async (role) => {
      const confirmationId = await preview();
      ctx.role = role;
      for (const args of [input, { ...input, confirmationId }]) expect(text(await call(args))).toBe(REFUSED);
      expect(text(await listJobTypes.call(caller(), {}))).toBe(REFUSED);
      expect(jobs.createJob).not.toHaveBeenCalled();
    },
  );
});

describe('list_job_types', () => {
  it('lists the ten job types the catalogue offers, each with its id', async () => {
    const result = await listJobTypes.call(caller(), {});
    const { jobTypes } = result.structuredContent as { jobTypes: { id: string; name: string }[] };
    expect(jobTypes).toHaveLength(10);
    expect(jobTypes[0]).toEqual({ id: 'software_engineering', name: 'Software engineering' });
    expect(text(result)).toContain('Software engineering (software_engineering)');
  });
});

describe('Scenario: No tool approves a rubric', () => {
  // Every tool's name is on this list (`ToolName`), so a tool that approved, edited or published would be named here.
  it('no MCP tool approves, edits or publishes a scoring guide', () => {
    expect(
      LISTED['credalent.mcp.tool'].filter((name) => /approve|rubric|guide|weight|publish|edit/.test(name)),
    ).toEqual([]);
  });
});
