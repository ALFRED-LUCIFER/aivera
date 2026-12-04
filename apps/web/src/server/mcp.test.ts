import { ForbiddenError, type Role, type WorkspaceContext } from '@credalent/workspaces';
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
  // token -> the grant behind it: the user, the client and the audience it was issued for
  grants: {} as Record<string, { userId: string; clientId: string; resource: string }>,
  members: {} as Record<string, { workspaceId: string; role: string; name: string }>,
  connectorOn: new Set<string>(),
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
      return grant && grant.resource === resource ? { userId: grant.userId, clientId: grant.clientId } : null;
    },
  }),
}));
vi.mock('./workspace', () => ({ getWorkspaces: () => h.workspaces }));
// The read tools' modules (AIV-P1-229), which the route registers; their own tests are in features/mcp.
vi.mock('./jobs', () => ({}));
vi.mock('./assessment', () => ({}));
vi.mock('./auth', () => ({
  getIdentity: () => ({ getUser: async (id: string) => ({ id, displayName: h.members[id]?.name ?? null }) }),
}));
vi.mock('@credalent/observability', () => h.telemetry);

const member = (token: string, userId: string, workspaceId: string, role: Role, name: string) => {
  h.grants[token] = { userId, clientId: 'https://claude.ai/oauth/mcp-client-metadata.json', resource: RESOURCE };
  h.members[userId] = { workspaceId, role, name };
};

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
        status: 'active',
        tx: {} as WorkspaceContext['tx'],
      }),
  );
  // The app's rule for a job-scoped action: a hiring owner needs a grant on the job (none here).
  h.workspaces.authorize.mockImplementation(async (ctx: WorkspaceContext, _action: string, resource?: unknown) => {
    if (ctx.role === 'hiring_owner' && resource) throw new ForbiddenError();
  });
  h.workspaces.getWorkspace.mockImplementation(async (ctx: WorkspaceContext) => ({
    id: ctx.workspaceId,
    name: ctx.workspaceId === MERIDIAN ? 'Meridian Talent' : 'Demo',
  }));
  // A workspace admin has turned ChatGPT and Claude on in both workspaces unless a test turns them off (AIV-P1-227).
  h.connectorOn = new Set([MERIDIAN, DEMO]);
  h.workspaces.getSettings.mockImplementation(async (ctx: WorkspaceContext) => ({
    connectorEnabled: h.connectorOn.has(ctx.workspaceId),
  }));
  h.workspaces.listMyWorkspaces.mockImplementation(async () => [
    {
      id: MERIDIAN,
      name: 'Meridian Talent',
      type: 'in_house',
      role: 'admin',
      connectorEnabled: h.connectorOn.has(MERIDIAN),
    },
    { id: DEMO, name: 'Demo', type: 'in_house', role: 'recruiter', connectorEnabled: h.connectorOn.has(DEMO) },
  ]);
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

describe('Scenario: A token for another audience is refused', () => {
  // SAFETY: mutation check: refused on `!token` instead of `!grant` (findAccessToken's answer ignored) -> this test failed
  it('a token issued for another resource is 401 and no tool runs', async () => {
    h.grants['t-other'] = { userId: 'user-ayesha', clientId: 'https://claude.ai/c.json', resource: `${ORIGIN}/api/x` };
    const response = await jobTool(
      rpc('tools/call', { name: 'whoami', arguments: { applicationId: 'app-1' } }, { authorization: 'Bearer t-other' }),
    );
    expect(response.status).toBe(401);
    expect(readJob).not.toHaveBeenCalled();
    expect(h.workspaces.withWorkspace).not.toHaveBeenCalled();
  });
});

describe("Scenario: whoami answers in the member's active workspace", () => {
  it('returns her name, role and workspace, in her active workspace', async () => {
    const result = await callTool(POST, 't-ayesha', 'whoami');
    expect(result.structuredContent).toEqual({
      name: 'Ayesha Perera',
      role: 'Workspace admin',
      workspace: 'Meridian Talent',
    });
    expect(h.workspaces.withWorkspace).toHaveBeenCalledWith({ userId: 'user-ayesha' }, MERIDIAN, expect.any(Function));
    expect(h.workspaces.authorize).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: MERIDIAN }),
      'member.self',
      undefined,
    );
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

  it('is listed with its description and as read-only', async () => {
    const response = await POST(rpc('tools/list', {}, { authorization: 'Bearer t-ayesha' }));
    const { tools } = (
      (await response.json()) as { result: { tools: { name: string; description: string; annotations: object }[] } }
    ).result;
    expect(tools.map((tool) => tool.name)).toEqual([
      'whoami',
      'list_workspaces',
      'switch_workspace',
      'list_jobs',
      'get_job',
    ]);
    expect(tools[0]).toEqual(
      expect.objectContaining({
        description: expect.stringContaining('your role'),
        annotations: { readOnlyHint: true, openWorldHint: false },
      }),
    );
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

  it('a user with no active workspace is refused the same way (AIV-P1-245 asks them later)', async () => {
    h.grants['t-new'] = { userId: 'user-new', clientId: 'https://claude.ai/c.json', resource: RESOURCE };
    const result = await callTool(POST, 't-new', 'whoami');
    expect(result.content[0]?.text).toBe('You do not have access to this. Ask your workspace admin.');
    expect(h.workspaces.withWorkspace).not.toHaveBeenCalled();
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

  // SAFETY: mutation check: dropped 'whoami' from CONNECTOR_OFF_TOOLS -> this test failed (the off message came back)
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
    expect(result.content).toEqual([{ type: 'text', text: 'You are now working in Demo.' }]);
    expect(h.workspaces.switchWorkspace).toHaveBeenCalledWith({ userId: 'user-ayesha' }, DEMO);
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
