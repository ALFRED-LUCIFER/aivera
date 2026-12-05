import {
  ForbiddenError,
  WorkspacePausedError,
  type Role,
  type WorkspaceContext,
  type WorkspaceStatus,
} from '@credalent/workspaces';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { POST } from '../app/api/mcp/route';
import { mcpEndpoint, mcpTool } from './mcp';

// AIV-P1-226: the MCP endpoint and its bearer-token workspace guard, through the real SDK transport, with the token
// store and the workspaces module faked (the store is tests/integration/src/oauth.test.ts; the workspace chain on
// PostgreSQL is tests/integration/src/mcp.test.ts). Synthetic cast only (personas.md).

const ORIGIN = 'https://app.credalent.example';
const RESOURCE = `${ORIGIN}/api/mcp`;
const MERIDIAN = '0190d4a2-0000-7000-8000-00000000e001';
const DEMO = '0190d4a2-0000-7000-8000-00000000e002';
const CANDIDATE = '0190d4a2-0000-7000-8000-00000000ca01';

const h = vi.hoisted(() => ({
  env: { APP_ENV: 'test', COMMIT_SHA: 'local' },
  // token -> the grant behind it: the user, the client, the audience it was issued for, and whether its user said which
  // workspace on it (AIV-P1-245)
  grants: {} as Record<
    string,
    { grantId: string; userId: string; clientId: string; resource: string; workspaceChosen: boolean }
  >,
  members: {} as Record<string, { workspaceId: string; role: string; name: string }>,
  connectorOn: new Set<string>(),
  status: 'active' as WorkspaceStatus,
  markWorkspaceChosen: vi.fn(),
  record: vi.fn(),
  workspaces: {
    activeWorkspace: vi.fn(),
    withWorkspace: vi.fn(),
    authorize: vi.fn(),
    getWorkspace: vi.fn(),
    getSettings: vi.fn(),
    listMyWorkspaces: vi.fn(),
    switchWorkspace: vi.fn(),
  },
  telemetry: {
    annotateSpan: vi.fn(),
    withSpan: vi.fn((_name: string, fn: () => Promise<unknown>) => fn()),
    log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
  },
}));
vi.mock('./env', () => ({ env: () => h.env }));
vi.mock('./oauth', () => ({
  oauthServer: () => ({ issuer: ORIGIN, resource: RESOURCE, redirects: {} }),
  getOAuth: () => ({
    findAccessToken: async (token: string, resource: string) => {
      const grant = h.grants[token];
      return grant && grant.resource === resource ? grant : null;
    },
    markWorkspaceChosen: h.markWorkspaceChosen,
  }),
}));
// `workspaceAction`: the evidence-requests feature's API, which request_evidence imports, declares its actions on load.
vi.mock('./workspace', () => ({ getWorkspaces: () => h.workspaces, workspaceAction: () => vi.fn() }));
vi.mock('./operator', () => ({ getAudit: () => ({ record: h.record }) }));
// The tools' modules (AIV-P1-229 to 248), which the route registers; their own tests are in features/mcp.
vi.mock('./jobs', () => ({}));
vi.mock('./assessment', () => ({}));
vi.mock('./intake', () => ({}));
vi.mock('./evidence', () => ({}));
vi.mock('./files', () => ({}));
vi.mock('./interviews', () => ({}));
vi.mock('./notifications', () => ({}));
vi.mock('./people', () => ({}));
vi.mock('./auth', () => ({
  getIdentity: () => ({ getUser: async (id: string) => ({ id, displayName: h.members[id]?.name ?? null }) }),
}));
// Partial: modules the endpoint's tools import create their metrics (`meter`) when loaded.
vi.mock('@credalent/observability', async (actual) => ({ ...(await actual<object>()), ...h.telemetry }));

// A grant whose user has already said which workspace to use on it, unless `workspaceChosen` is false (AIV-P1-245).
const member = (
  token: string,
  userId: string,
  workspaceId: string,
  role: Role,
  name: string,
  workspaceChosen = true,
) => {
  h.grants[token] = {
    grantId: `grant-${token}`,
    userId,
    clientId: 'https://claude.ai/oauth/mcp-client-metadata.json',
    resource: RESOURCE,
    workspaceChosen,
  };
  h.members[userId] = { workspaceId, role, name };
};
const nameOf = (workspaceId: string) => (workspaceId === MERIDIAN ? 'Meridian Talent' : 'Demo');

const rpc = (method: string, params: object, headers: Record<string, string> = {}) =>
  new Request(RESOURCE, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
const initialize = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'Claude', version: '1' } };

type ToolResult = { isError?: boolean; content: { text: string }[]; structuredContent?: unknown };
const callTool = async (
  endpoint: (request: Request) => Promise<Response>,
  token: string,
  name: string,
  args: object = {},
): Promise<ToolResult> => {
  const response = await endpoint(rpc('tools/call', { name, arguments: args }, { authorization: `Bearer ${token}` }));
  expect(response.status).toBe(200);
  return ((await response.json()) as { result: ToolResult }).result;
};

// A job-scoped tool as the tool tickets will write them: the job comes from the stored application, never the input.
const STORED_JOB: Record<string, string> = { 'app-1': 'job-senior-ai-engineer' };
const jobOf = vi.fn(async (_ctx: WorkspaceContext, input: { applicationId: string }) => ({
  jobId: STORED_JOB[input.applicationId] ?? 'none',
}));
const readJob = vi.fn(async (_ctx: WorkspaceContext, _input: { applicationId: string }) => ({
  title: 'Senior AI Engineer',
}));
// The tool name is the one listed today; only the guard around it is under test.
const jobTool = mcpEndpoint([
  mcpTool('job.view', readJob, {
    name: 'whoami',
    input: z.object({ applicationId: z.string() }),
    output: z.object({ title: z.string() }),
    annotations: { readOnlyHint: true },
    resource: jobOf,
  }),
]);

beforeEach(() => {
  vi.clearAllMocks();
  h.env.APP_ENV = 'test';
  h.workspaces.activeWorkspace.mockImplementation(async (userId: string) => h.members[userId]?.workspaceId ?? null);
  h.workspaces.withWorkspace.mockImplementation(
    async ({ userId }: { userId: string }, workspaceId: string, fn: (ctx: WorkspaceContext) => unknown) =>
      fn({
        userId,
        workspaceId,
        role: h.members[userId]?.role as Role,
        status: h.status,
        tx: {} as WorkspaceContext['tx'],
      }),
  );
  // The app's rule for a job-scoped action: a hiring owner needs a grant on the job (none here).
  h.workspaces.authorize.mockImplementation(async (ctx: WorkspaceContext, _action: string, resource?: unknown) => {
    if (ctx.role === 'hiring_owner' && resource) throw new ForbiddenError();
  });
  h.workspaces.getWorkspace.mockImplementation(async (ctx: WorkspaceContext) => ({
    id: ctx.workspaceId,
    name: nameOf(ctx.workspaceId),
  }));
  h.status = 'active';
  // A workspace admin has turned ChatGPT and Claude on in both workspaces unless a test turns them off (AIV-P1-227).
  h.connectorOn = new Set([MERIDIAN, DEMO]);
  h.workspaces.getSettings.mockImplementation(async (ctx: WorkspaceContext) => ({
    connectorEnabled: h.connectorOn.has(ctx.workspaceId),
  }));
  // Ayesha is admin of Meridian Talent and a recruiter in Demo; everyone else belongs to their one workspace only.
  const membership = (id: string, role: string) => ({
    id,
    name: nameOf(id),
    type: 'in_house',
    status: h.status,
    role,
    connectorEnabled: h.connectorOn.has(id),
  });
  h.workspaces.listMyWorkspaces.mockImplementation(async (userId: string) => {
    const own = h.members[userId];
    if (userId === 'user-ayesha') return [membership(MERIDIAN, 'admin'), membership(DEMO, 'recruiter')];
    return own ? [membership(own.workspaceId, own.role)] : [];
  });
  h.workspaces.switchWorkspace.mockImplementation(async ({ userId }: { userId: string }, workspaceId: string) => {
    const own = h.members[userId];
    if (own) own.workspaceId = workspaceId;
  });
  h.markWorkspaceChosen.mockImplementation(async (grantId: string) => {
    const grant = Object.values(h.grants).find((g) => g.grantId === grantId);
    if (grant) grant.workspaceChosen = true;
  });
  member('t-ayesha', 'user-ayesha', MERIDIAN, 'admin', 'Ayesha Perera');
  member('t-hana', 'user-hana', DEMO, 'hiring_owner', 'Hana Owner');
});

describe('Scenario: A call without a token starts the OAuth flow', () => {
  const metadata = `resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/api/mcp"`;
  it.each([
    ['no Authorization header', {}, `Bearer ${metadata}`],
    ['another scheme', { authorization: 'Basic dXNlcjpwYXNz' }, `Bearer ${metadata}`],
    ['a token nobody issued', { authorization: 'Bearer not-a-token' }, `Bearer error="invalid_token", ${metadata}`],
  ])('%s: 401 with the resource metadata URL', async (_case, headers, challenge) => {
    const response = await POST(rpc('initialize', initialize, headers));
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe(challenge);
  });

  it('is served in every environment, behind the workspace switch (AIV-P1-227)', async () => {
    h.env.APP_ENV = 'dev';
    expect((await POST(rpc('initialize', initialize, { authorization: 'Bearer t-ayesha' }))).status).toBe(200);
  });
});

describe('serverInfo (AIV-P1-242)', () => {
  it("names itself Credalent with the brand mark from this server's origin (AIV-P1-242)", async () => {
    const response = await POST(rpc('initialize', initialize, { authorization: 'Bearer t-ayesha' }));
    expect(((await response.json()) as { result: { serverInfo: object } }).result.serverInfo).toMatchObject({
      name: 'credalent',
      title: 'Credalent',
      websiteUrl: ORIGIN,
      icons: [{ src: `${ORIGIN}/brand/credalent-mark.png`, mimeType: 'image/png', sizes: ['512x512'] }],
    });
  });
});

describe('Scenario: A token for another audience is refused', () => {
  // SAFETY: mutation check: refused on `!token` instead of `!grant` (findAccessToken's answer ignored) -> this test failed
  it('a token issued for another resource is 401 and no tool runs', async () => {
    h.grants['t-other'] = {
      grantId: 'grant-other',
      userId: 'user-ayesha',
      clientId: 'https://claude.ai/c.json',
      resource: `${ORIGIN}/api/x`,
      workspaceChosen: true,
    };
    const response = await jobTool(
      rpc('tools/call', { name: 'whoami', arguments: { applicationId: 'app-1' } }, { authorization: 'Bearer t-other' }),
    );
    expect(response.status).toBe(401);
    expect(readJob).not.toHaveBeenCalled();
    expect(h.workspaces.withWorkspace).not.toHaveBeenCalled();
  });
});

describe("Scenario: whoami answers in the member's active workspace", () => {
  // A session tool since AIV-P1-245: her own memberships, keyed on the token's user; no workspace is opened.
  it('returns her name, role and workspace, in her active workspace', async () => {
    const result = await callTool(POST, 't-ayesha', 'whoami');
    expect(result.structuredContent).toEqual({
      name: 'Ayesha Perera',
      role: 'Workspace admin',
      workspace: 'Meridian Talent',
    });
    expect(h.workspaces.listMyWorkspaces).toHaveBeenCalledWith('user-ayesha');
    expect(h.workspaces.withWorkspace).not.toHaveBeenCalled();
    expect((await callTool(POST, 't-hana', 'whoami')).structuredContent).toEqual({
      name: 'Hana Owner',
      role: 'Hiring owner',
      workspace: 'Demo',
    });
  });

  // SAFETY: mutation check: opened `parsed.workspaceId ?? activeWorkspace(...)` in mcpTool -> this test failed (Demo opened)
  it("a tool whose input names another workspace still runs in the caller's active one", async () => {
    const named = mcpEndpoint([
      mcpTool('member.self', async (ctx) => ({ workspace: ctx.workspaceId }), {
        name: 'whoami',
        input: z.object({ workspaceId: z.string() }),
        output: z.object({ workspace: z.string() }),
        annotations: { readOnlyHint: true },
      }),
    ]);
    const result = await callTool(named, 't-ayesha', 'whoami', { workspaceId: DEMO });
    expect(result.structuredContent).toEqual({ workspace: MERIDIAN });
    expect(h.workspaces.withWorkspace).not.toHaveBeenCalledWith(expect.anything(), DEMO, expect.anything());
  });

  // AIV-P1-236, AIV-P1-237, AIV-P1-247 "No tool rejects anyone or moves many at once" (AGENTS.md 1.5).
  // SAFETY: mutation check: list_interviews_to_schedule marked readOnlyHint false (one more write tool) -> this test failed
  // SAFETY: mutation check: choose_for_interview took `candidateIds: z.array(z.uuid())` -> this test failed
  it('lists no tool that rejects, decides, scores or moves more than one candidate', async () => {
    const response = await POST(rpc('tools/list', {}, { authorization: 'Bearer t-ayesha' }));
    const { tools } = (
      (await response.json()) as {
        result: {
          tools: { name: string; annotations: { readOnlyHint?: boolean }; inputSchema: { properties: object } }[];
        };
      }
    ).result;
    // Every tool that changes anything (the upload link is issued, not previewed: it changes no record); the others
    // each behind a confirmed preview, and choose_for_interview alone moves a stage.
    expect(tools.filter((tool) => !tool.annotations.readOnlyHint).map((tool) => tool.name)).toEqual([
      'create_job_draft',
      'get_cv_upload_link',
      'add_cvs_from_chat',
      'request_evidence',
      'choose_for_interview',
      'schedule_interview',
      'send_interview_invitation',
    ]);
    expect(tools.map((tool) => tool.name).join(' ')).not.toMatch(/reject|decision|decide|scorecard|advance|stage/);
    const choose = tools.find((tool) => tool.name === 'choose_for_interview')?.inputSchema.properties;
    expect(choose).toMatchObject({ candidateId: { type: 'string' } });
    expect(Object.values(choose ?? {}).some((field: { type?: string }) => field.type === 'array')).toBe(false);
  });

  it('is listed with its description and as read-only', async () => {
    const response = await POST(rpc('tools/list', {}, { authorization: 'Bearer t-ayesha' }));
    const { tools } = (
      (await response.json()) as {
        result: { tools: { name: string; description: string; annotations: object; inputSchema: object }[] };
      }
    ).result;
    expect(tools.map((tool) => tool.name)).toEqual([
      'whoami',
      'list_workspaces',
      'switch_workspace',
      'list_jobs',
      'get_job',
      'list_job_types',
      'create_job_draft',
      'get_cv_upload_link',
      'add_cvs_from_chat',
      'get_job_progress',
      'get_ranking',
      'get_candidate_evidence',
      'request_evidence',
      'choose_for_interview',
      'list_interviews_to_schedule',
      'schedule_interview',
      'send_interview_invitation',
      'get_interview_links',
    ]);
    // ChatGPT passes attached files to the field its descriptor names (AIV-P1-232).
    expect(tools.find((tool) => tool.name === 'add_cvs_from_chat')).toMatchObject({
      _meta: { 'openai/fileParams': ['files'] },
    });
    // A write tool takes the preview's confirmationId beside its own input (AIV-P1-230).
    expect(tools.find((tool) => tool.name === 'create_job_draft')?.inputSchema).toMatchObject({
      properties: { confirmationId: { type: 'string' }, title: { type: 'string' } },
      required: ['title', 'jobTypeId', 'description'],
      additionalProperties: false,
    });
    expect(tools[0]).toEqual(
      expect.objectContaining({
        description: expect.stringContaining('your role'),
        annotations: { readOnlyHint: true, openWorldHint: false },
      }),
    );
  });

  // SAFETY: mutation check: dropped `title` from registerTool -> this test failed (hosts show `list_jobs`)
  it('every tool has a plain title, never its id, and the server tells the host not to invent data', async () => {
    const listed = await POST(rpc('tools/list', {}, { authorization: 'Bearer t-ayesha' }));
    const { tools } = ((await listed.json()) as { result: { tools: { name: string; title?: string }[] } }).result;
    expect(tools.find((tool) => tool.name === 'list_workspaces')?.title).toBe('List your workspaces');
    expect(tools.find((tool) => tool.name === 'get_ranking')?.title).toBe("Show a job's ranking");
    for (const tool of tools) expect(tool.title, tool.name).toMatch(/^[A-Z][^_]+$/);
    const init = await POST(rpc('initialize', initialize, { authorization: 'Bearer t-ayesha' }));
    const { instructions } = ((await init.json()) as { result: { instructions?: string } }).result;
    expect(instructions).toContain('never by its id');
    expect(instructions).toContain('never invent example candidates, scores, jobs or any other data');
  });
});

describe('Scenario: Role and job scoping are the same as in the app', () => {
  // SAFETY: mutation check: dropped the authorize call from mcpTool -> this test failed (the job title came back)
  // SAFETY: mutation check: authorized with no resource (`authorize(ctx, action)`) -> this test failed
  it('a hiring owner with no job granted gets the access refusal and nothing about the job', async () => {
    const result = await callTool(jobTool, 't-hana', 'whoami', { applicationId: 'app-1' });
    expect(result).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'You do not have access to this. Ask your workspace admin.' }],
    });
    expect(JSON.stringify(result)).not.toContain('Senior AI Engineer');
    expect(readJob).not.toHaveBeenCalled();
    expect(h.workspaces.authorize).toHaveBeenCalledWith(expect.anything(), 'job.view', {
      jobId: 'job-senior-ai-engineer',
    });
  });

  it("authorises the stored record's job before the handler runs", async () => {
    const result = await callTool(jobTool, 't-ayesha', 'whoami', { applicationId: 'app-1' });
    expect(result.structuredContent).toEqual({ title: 'Senior AI Engineer' });
    expect(jobOf).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: MERIDIAN }), { applicationId: 'app-1' });
    const [authorized] = h.workspaces.authorize.mock.invocationCallOrder;
    const [handled] = readJob.mock.invocationCallOrder;
    expect(authorized).toBeLessThan(handled ?? 0);
  });
});

describe('Scenario: The rate limit applies per user', () => {
  // SAFETY: mutation check: removed the allowCall check from mcpTool -> this test failed (the 61st answered)
  it('the 61st call within a minute is refused; another user is not', async () => {
    member('t-noor', 'user-noor', DEMO, 'interviewer', 'Noor Panel');
    for (let i = 0; i < 60; i += 1) expect((await callTool(POST, 't-noor', 'whoami')).isError).toBeUndefined();
    expect(await callTool(POST, 't-noor', 'whoami')).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'Too many requests. Try again in a minute.' }],
    });
    expect((await callTool(POST, 't-hana', 'whoami')).isError).toBeUndefined();
  });
});

const NAME = 'Sara Al Qahtani';
const candidateTool = (handler: () => Promise<{ name: string }>) =>
  mcpEndpoint([
    mcpTool('candidate.view', handler, {
      name: 'whoami',
      input: z.object({ candidateId: z.string() }),
      output: z.object({ name: z.string() }),
      annotations: { readOnlyHint: true },
    }),
  ]);
/** Everything the call put on spans and in logs. */
const recorded = () =>
  JSON.stringify([
    h.telemetry.annotateSpan.mock.calls,
    h.telemetry.withSpan.mock.calls.map(([name]) => name),
    h.telemetry.log.error.mock.calls,
    h.telemetry.log.warn.mock.calls,
    h.telemetry.log.info.mock.calls,
  ]);

describe('Scenario: Arguments and results stay out of telemetry', () => {
  // SAFETY: mutation check: added annotateSpan({ 'credalent.mcp.args': JSON.stringify(args) }) to mcpTool -> this test failed
  it('the span holds the tool name, outcome, workspace id and client only; no log line', async () => {
    const result = await callTool(
      candidateTool(async () => ({ name: NAME })),
      't-ayesha',
      'whoami',
      {
        candidateId: CANDIDATE,
      },
    );
    expect(result.structuredContent).toEqual({ name: NAME });
    expect(h.telemetry.withSpan).toHaveBeenCalledWith('mcp tool whoami', expect.any(Function));
    expect(Object.assign({}, ...h.telemetry.annotateSpan.mock.calls.map(([a]) => a))).toEqual({
      'credalent.mcp.tool': 'whoami',
      'credalent.mcp.client': 'Claude',
      'workspace.id': MERIDIAN,
      'credalent.mcp.outcome': 'ok',
    });
    expect(recorded()).not.toContain(CANDIDATE);
    expect(recorded()).not.toContain(NAME);
    expect(h.telemetry.log.error).not.toHaveBeenCalled();
  });

  // SAFETY: mutation check: rethrew the error from mcpTool (the SDK sends its message) -> this test failed
  it("a failing tool sends a fixed sentence, and logs the error's type, never its message", async () => {
    const result = await callTool(
      candidateTool(async () => {
        throw new TypeError(`${NAME} (${CANDIDATE}) not found`);
      }),
      't-ayesha',
      'whoami',
      { candidateId: CANDIDATE },
    );
    expect(result).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'Credalent could not finish this. Try again.' }],
    });
    expect(h.telemetry.log.error).toHaveBeenCalledWith({ area: 'mcp', 'error.type': 'TypeError' }, 'mcp tool failed');
    expect(recorded()).not.toContain(NAME);
    expect(recorded()).toContain('"credalent.mcp.outcome":"error"');
  });

  // SAFETY: mutation check: returned the handler's result without output.parse -> this test failed (the email left)
  it('a result field the output schema does not name never leaves', async () => {
    const result = await callTool(
      candidateTool(async () => ({ name: NAME, email: 'sara@example.com' }) as { name: string }),
      't-ayesha',
      'whoami',
      { candidateId: CANDIDATE },
    );
    expect(JSON.stringify(result)).not.toContain('sara@example.com');
  });
});

// AIV-P1-233 (ADR-021 point 5): a tool that returns candidate data is audited `connector.tool_called`, last.
describe('The call is audited, last', () => {
  const handler = vi.fn(async () => ({ name: NAME }));
  const audited = mcpEndpoint([
    mcpTool('candidate.view', handler, {
      name: 'whoami',
      input: z.object({ candidateId: z.string() }),
      output: z.object({ name: z.string() }),
      annotations: { readOnlyHint: true },
      resource: async () => ({ jobId: 'job-senior-ai-engineer' }),
      audit: ({ candidateId }) => ({ subject: { type: 'candidate', id: candidateId }, after: { count: 1 } }),
    }),
  ]);

  // SAFETY: mutation check: dropped the getAudit().record call from mcpTool -> this test failed
  it('records the tool, the client and opaque ids after the handler, in its transaction, never the result', async () => {
    const result = await callTool(audited, 't-ayesha', 'whoami', { candidateId: CANDIDATE });
    expect(result.structuredContent).toEqual({ name: NAME });
    expect(h.record).toHaveBeenCalledExactlyOnceWith(
      { tx: expect.anything(), workspaceId: MERIDIAN, actor: { type: 'user', id: 'user-ayesha' } },
      {
        action: 'connector.tool_called',
        subject: { type: 'candidate', id: CANDIDATE },
        after: { count: 1, tool: 'whoami', client: 'Claude' },
      },
    );
    expect(JSON.stringify(h.record.mock.calls)).not.toContain(NAME);
    const [handled] = handler.mock.invocationCallOrder;
    const [recordedAt] = h.record.mock.invocationCallOrder;
    expect(handled).toBeLessThan(recordedAt ?? 0);
  });

  // SAFETY: mutation check: recorded the entry without awaiting it -> this test failed (the name came back)
  it('a failed entry fails the call, and nothing about the candidate comes back', async () => {
    h.record.mockRejectedValueOnce(new Error('audit down'));
    const result = await callTool(audited, 't-ayesha', 'whoami', { candidateId: CANDIDATE });
    expect(result).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'Credalent could not finish this. Try again.' }],
    });
  });

  it('a refused call is not audited as a tool call', async () => {
    const result = await callTool(audited, 't-hana', 'whoami', { candidateId: CANDIDATE });
    expect(result.isError).toBe(true);
    expect(h.record).not.toHaveBeenCalled();
  });
});

// AIV-P1-227 (ADR-021 point 2): off until a workspace admin turns it on. A tool the switch governs, under list_jobs's
// name with a stand-in handler; the real list_jobs and get_job are refused through the route below (AIV-P1-229).
const listJobs = vi.fn(async () => ({ titles: ['Senior AI Engineer'] }));
const governed = mcpEndpoint([
  mcpTool('job.view', listJobs, {
    name: 'list_jobs',
    input: z.object({}),
    output: z.object({ titles: z.array(z.string()) }),
    annotations: { readOnlyHint: true },
  }),
]);
const OFF = 'ChatGPT and Claude are off for Meridian Talent. Ask your workspace admin to turn them on in Settings.';

describe('Scenario: A new workspace starts with the connector off', () => {
  // SAFETY: mutation check: removed the connectorEnabled check from mcpTool -> this test failed (the job titles came back)
  it('"list_jobs" returns the off message, no data, and runs nothing', async () => {
    h.connectorOn.clear();
    const result = await callTool(governed, 't-ayesha', 'list_jobs');
    expect(result).toEqual({ isError: true, content: [{ type: 'text', text: OFF }] });
    expect(listJobs).not.toHaveBeenCalled();
    expect(h.workspaces.authorize).not.toHaveBeenCalled();
    expect(Object.assign({}, ...h.telemetry.annotateSpan.mock.calls.map(([a]) => a))).toMatchObject({
      'credalent.mcp.outcome': 'connector_off',
    });
  });
});

describe('Scenario: Turning it off stops every tool at once', () => {
  it('on, the tool answers; off, the next call returns the off message and no data', async () => {
    expect((await callTool(governed, 't-ayesha', 'list_jobs')).structuredContent).toEqual({
      titles: ['Senior AI Engineer'],
    });
    h.connectorOn.delete(MERIDIAN);
    const result = await callTool(governed, 't-ayesha', 'list_jobs');
    expect(result).toEqual({ isError: true, content: [{ type: 'text', text: OFF }] });
    expect(JSON.stringify(result)).not.toContain('Senior AI Engineer');
    expect(listJobs).toHaveBeenCalledTimes(1);
  });

  // SAFETY: mutation check: put whoami back on mcpTool('member.self') -> this test failed (the off message came back)
  it('whoami still answers while it is off, about the caller only', async () => {
    h.connectorOn.clear();
    expect((await callTool(POST, 't-ayesha', 'whoami')).structuredContent).toEqual({
      name: 'Ayesha Perera',
      role: 'Workspace admin',
      workspace: 'Meridian Talent',
    });
  });
});

// AIV-P1-229: list_workspaces and switch_workspace are session tools (`mcpSessionTool`): they open no workspace, so the
// switch never stops them, and the member can see where it is on and move there. The job tools stay refused.
describe('With ChatGPT and Claude off, the workspace tools answer and the job tools refuse', () => {
  beforeEach(() => h.connectorOn.clear());

  // SAFETY: mutation check: put list_workspaces back on mcpTool('member.self') -> this test failed (the off message came back)
  // SAFETY: mutation check: made the text content JSON.stringify(result) again -> this test failed (no summary text)
  it('list_workspaces lists her workspaces, each shown off, with the summary as its text', async () => {
    const result = await callTool(POST, 't-ayesha', 'list_workspaces');
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      workspaces: [
        { id: MERIDIAN, on: false, active: true },
        { id: DEMO, on: false, active: false },
      ],
    });
    expect(result.content).toEqual([
      {
        type: 'text',
        text: 'Meridian Talent · Workspace admin · ChatGPT and Claude off · active\nDemo · Recruiter · ChatGPT and Claude off',
      },
    ]);
    expect(h.workspaces.withWorkspace).not.toHaveBeenCalled();
  });

  // SAFETY: mutation check: put switch_workspace back on mcpTool('member.self') -> this test failed (the off message came back)
  it('switch_workspace moves her, through the module, without opening a workspace', async () => {
    const result = await callTool(POST, 't-ayesha', 'switch_workspace', { workspaceId: DEMO });
    expect(result.content).toEqual([
      { type: 'text', text: 'Credalent now opens Demo for you everywhere, including in your browser.' },
    ]);
    expect(h.workspaces.switchWorkspace).toHaveBeenCalledWith({ userId: 'user-ayesha' }, DEMO, 'connector');
    expect(h.workspaces.withWorkspace).not.toHaveBeenCalled();
  });

  // SAFETY: mutation check: added list_jobs and get_job to CONNECTOR_OFF_TOOLS -> these cases failed (no off message)
  it.each([
    ['list_jobs', {}],
    ['get_job', { jobId: '0190d4a2-0000-7000-9000-000000001001' }],
  ])('%s returns the off message and no data', async (name, args) => {
    const result = await callTool(POST, 't-ayesha', name, args);
    expect(result).toEqual({ isError: true, content: [{ type: 'text', text: OFF }] });
    expect(h.workspaces.authorize).not.toHaveBeenCalled();
  });
});

// AIV-P1-245: the first call after a recruiter connects ChatGPT or Claude lands in the right workspace. The real tools
// through the route, and a stand-in workspace tool under list_jobs's name (`ran`) that reports where it ran.
const ran = vi.fn(async (ctx: WorkspaceContext) => ({ workspace: ctx.workspaceId }));
const standIn = mcpEndpoint([
  mcpTool('job.list', ran, {
    name: 'list_jobs',
    input: z.strictObject({}),
    output: z.object({ workspace: z.string() }),
    annotations: { readOnlyHint: true },
  }),
]);
const NO_WORKSPACE =
  'You are signed in and not in a workspace yet. Create your workspace in Credalent: https://app.credalent.example/app\n' +
  'Joining a team instead? Ask your workspace admin to add you to their workspace.';
const outcome = () =>
  Object.assign({}, ...h.telemetry.annotateSpan.mock.calls.map(([a]) => a))['credalent.mcp.outcome'] as string;

describe('Scenario: A user with no workspace is sent to create one', () => {
  beforeEach(() => {
    h.grants['t-nadia'] = {
      grantId: 'grant-nadia',
      userId: 'user-nadia',
      clientId: 'https://claude.ai/oauth/mcp-client-metadata.json',
      resource: RESOURCE,
      workspaceChosen: false,
    };
  });

  // SAFETY: mutation check: removed the first-run stop (`throw new FirstRunStop`) from mcpTool -> this test failed (list_jobs and get_job opened a workspace)
  // SAFETY: mutation check: dropped the `mine.length === 0` stop from switch_workspace -> this test failed (the access refusal came back)
  it.each([
    ['list_jobs', {}],
    ['get_job', { jobId: '0190d4a2-0000-7000-9000-000000001001' }],
    ['switch_workspace', { workspaceId: MERIDIAN }],
  ])('%s returns the no-workspace copy and the link, and opens no workspace', async (name, args) => {
    const result = await callTool(POST, 't-nadia', name, args);
    expect(result).toEqual({ isError: true, content: [{ type: 'text', text: NO_WORKSPACE }] });
    expect(h.workspaces.withWorkspace).not.toHaveBeenCalled();
    expect(h.workspaces.switchWorkspace).not.toHaveBeenCalled();
    expect(h.markWorkspaceChosen).not.toHaveBeenCalled();
    expect(outcome()).toBe('no_workspace');
  });

  it('whoami and list_workspaces still answer: who she is, and no workspaces with the same link', async () => {
    expect((await callTool(POST, 't-nadia', 'whoami')).structuredContent).toEqual({
      name: null,
      role: null,
      workspace: null,
    });
    const listed = await callTool(POST, 't-nadia', 'list_workspaces');
    expect(listed.structuredContent).toEqual({ workspaces: [], summary: NO_WORKSPACE });
    expect(listed.content).toEqual([{ type: 'text', text: NO_WORKSPACE }]);
    expect(h.workspaces.withWorkspace).not.toHaveBeenCalled();
  });
});

describe('Scenario: One workspace runs without asking', () => {
  it('Zaid, in Meridian Talent only, on a new grant: list_jobs runs there', async () => {
    member('t-zaid', 'user-zaid', MERIDIAN, 'recruiter', 'Zaid Recruiter', false);
    expect((await callTool(standIn, 't-zaid', 'list_jobs')).structuredContent).toEqual({ workspace: MERIDIAN });
  });
});

// Ayesha's calls: list_jobs is the stand-in; switch_workspace is the real tool, through the route.
const call = (name: string, args: object = {}) =>
  callTool(name === 'list_jobs' ? standIn : POST, 't-ayesha', name, args);

describe('Scenario: Several workspaces are asked about once per grant', () => {
  beforeEach(() => member('t-ayesha', 'user-ayesha', MERIDIAN, 'admin', 'Ayesha Perera', false));

  // SAFETY: mutation check: removed `if (mine.length > 1 && !chosen)` from firstRun -> this test failed (list_jobs ran in Meridian)
  it('asks which one, runs nothing, then runs in the one she chose without asking again', async () => {
    expect(await call('list_jobs')).toEqual({
      isError: true,
      content: [
        { type: 'text', text: 'You are in 2 workspaces: Meridian Talent (active) and Demo. Which one should I use?' },
      ],
    });
    expect(ran).not.toHaveBeenCalled();
    expect(h.workspaces.withWorkspace).not.toHaveBeenCalled();
    expect(outcome()).toBe('choose_workspace');
    // Scenario: Nothing personal in URLs or logs: the question names her workspaces to her, never to telemetry.
    // SAFETY: mutation check: logged `error.mine` names in the FirstRunStop branch of toolCall -> this test failed
    expect(recorded()).not.toContain('Meridian Talent');
    expect(recorded()).not.toContain('Demo');

    const switched = await call('switch_workspace', { workspaceId: DEMO });
    expect(switched.content).toEqual([
      { type: 'text', text: 'Credalent now opens Demo for you everywhere, including in your browser.' },
    ]);
    // The pointer the app reads, so her next page load opens Demo (on PostgreSQL: tests/integration/src/mcp.test.ts).
    expect(h.workspaces.switchWorkspace).toHaveBeenCalledWith({ userId: 'user-ayesha' }, DEMO, 'connector');
    expect(h.markWorkspaceChosen).toHaveBeenCalledWith('grant-t-ayesha');

    expect((await call('list_jobs')).structuredContent).toEqual({ workspace: DEMO });
  });

  it('Scenario: Keeping the active workspace answers the question', async () => {
    await call('switch_workspace', { workspaceId: MERIDIAN });
    expect(h.members['user-ayesha']?.workspaceId).toBe(MERIDIAN);
    expect((await call('list_jobs')).structuredContent).toEqual({ workspace: MERIDIAN });
  });

  it('a reconnect (a new grant) asks again', async () => {
    await call('switch_workspace', { workspaceId: MERIDIAN });
    member('t-ayesha', 'user-ayesha', MERIDIAN, 'admin', 'Ayesha Perera', false);
    expect((await call('list_jobs')).isError).toBe(true);
    expect(ran).not.toHaveBeenCalled();
  });
});

describe('Scenario Outline: A workspace that is not open says why', () => {
  // Under get_job's name: a write tool, as create_job_draft will be (AIV-P1-231). The module refuses a write while the
  // workspace is not active (`allowedWhile`, proven in modules/workspaces/src/application/context.test.ts).
  const write = vi.fn(async () => ({ id: 'draft' }));
  const writeTool = mcpEndpoint([
    mcpTool('job.create', write, {
      name: 'get_job',
      input: z.strictObject({}),
      output: z.object({ id: z.string() }),
      annotations: { readOnlyHint: false },
    }),
  ]);
  beforeEach(() => {
    h.workspaces.authorize.mockImplementation(async (ctx: WorkspaceContext, action: string) => {
      if (ctx.status !== 'active' && action === 'job.create') throw new WorkspacePausedError(ctx.status);
    });
  });

  // SAFETY: mutation check: dropped the pending_approval stop from firstRun -> this test failed (the read ran)
  it('waiting for approval: list_jobs says an operator reviews it, and nothing runs', async () => {
    h.status = 'pending_approval';
    expect(await callTool(standIn, 't-hana', 'list_jobs')).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'A Credalent operator reviews every new workspace before it opens.' }],
    });
    expect(ran).not.toHaveBeenCalled();
    expect(outcome()).toBe('pending_approval');
  });

  // SAFETY: mutation check: removed the WorkspacePausedError branch from toolCall -> this test failed (the access refusal came back)
  it('paused: a write tool says new work is paused, and the write never runs', async () => {
    h.status = 'suspended';
    expect(await callTool(writeTool, 't-hana', 'get_job')).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'New work is paused until Credalent reactivates the workspace.' }],
    });
    expect(write).not.toHaveBeenCalled();
    expect(outcome()).toBe('paused');
  });

  it('Scenario: A paused workspace still answers read tools', async () => {
    h.status = 'suspended';
    expect((await callTool(standIn, 't-hana', 'list_jobs')).structuredContent).toEqual({ workspace: DEMO });
  });
});

describe('Scenario: The workspace never comes from the tool input', () => {
  // SAFETY: mutation check: made listJobsInput z.object again (unknown keys stripped) -> this test failed (list_jobs ran)
  it.each([
    ['list_jobs', { workspaceId: DEMO }],
    ['get_job', { jobId: '0190d4a2-0000-7000-9000-000000001001', workspaceId: DEMO }],
    ['whoami', { workspaceId: DEMO }],
    ['list_workspaces', { workspaceId: DEMO }],
  ])('%s with a workspaceId in its arguments is refused by its schema and runs nowhere', async (name, args) => {
    const result = await callTool(POST, 't-ayesha', name, args);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('workspaceId');
    expect(h.workspaces.withWorkspace).not.toHaveBeenCalled();
    expect(h.workspaces.listMyWorkspaces).not.toHaveBeenCalled();
  });
});
