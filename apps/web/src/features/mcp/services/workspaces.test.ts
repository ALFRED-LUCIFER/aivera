import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listWorkspaces, switchWorkspace } from './workspaces.ts';

// AIV-P1-229: list_workspaces and switch_workspace through the real `mcpSessionTool` guard. The workspaces module is a
// stand-in here; the module chain (membership re-check, active workspace kept on refusal) is proven against PostgreSQL
// in tests/integration/src/mcp-read-tools.test.ts. Synthetic cast only (personas.md).
const AYESHA = '0190d4a2-0000-7000-8000-00000000e229';
const MERIDIAN = '0190d4a2-0000-7000-8000-00000000c001';
const GULF = '0190d4a2-0000-7000-8000-00000000c002';
const DEMO = '0190d4a2-0000-7000-8000-00000000c003';
const caller = { userId: AYESHA, grantId: 'grant-ayesha', workspaceChosen: false, client: 'Claude' as const };

// Session tools: no workspace transaction is opened, so none of the workspace-scoped calls exist on the stand-in.
const workspaces = vi.hoisted(() => ({
  activeWorkspace: vi.fn(),
  listMyWorkspaces: vi.fn(),
  switchWorkspace: vi.fn(),
}));
vi.mock('@/server/workspace', () => ({ getWorkspaces: () => workspaces }));
const oauth = vi.hoisted(() => ({ markWorkspaceChosen: vi.fn() }));
vi.mock('@/server/oauth', () => ({
  oauthServer: () => ({ issuer: 'https://app.credalent.example' }),
  getOAuth: () => oauth,
}));
vi.mock('@/server/env', () => ({ env: () => ({}) }));

beforeEach(() => {
  vi.clearAllMocks();
  workspaces.activeWorkspace.mockResolvedValue(MERIDIAN);
  workspaces.listMyWorkspaces.mockResolvedValue([
    {
      id: MERIDIAN,
      name: 'Meridian Talent',
      type: 'in_house',
      status: 'active',
      role: 'admin',
      connectorEnabled: true,
    },
    {
      id: GULF,
      name: 'Gulf Talent Partners',
      type: 'agency',
      status: 'active',
      role: 'recruiter',
      connectorEnabled: false,
    },
  ]);
});

describe('Scenario: List workspaces and switch', () => {
  it("list_workspaces returns the member's workspaces, read for the token's user", async () => {
    const result = await listWorkspaces.call(caller, {});
    expect(result.structuredContent).toEqual({
      workspaces: [
        { id: MERIDIAN, name: 'Meridian Talent', role: 'Workspace admin', on: true, active: true },
        { id: GULF, name: 'Gulf Talent Partners', role: 'Recruiter', on: false, active: false },
      ],
      summary:
        'Meridian Talent · Workspace admin · ChatGPT and Claude on · active\n' +
        'Gulf Talent Partners · Recruiter · ChatGPT and Claude off',
    });
    expect(workspaces.listMyWorkspaces).toHaveBeenCalledWith(AYESHA);
  });

  // AIV-P1-245: Scenario: Several workspaces are asked about once per grant.
  // SAFETY: mutation check: dropped markWorkspaceChosen from switch_workspace -> this test failed (the grant not marked)
  it('switch_workspace moves her everywhere, audited via the connector, and answers the question on this grant', async () => {
    const result = await switchWorkspace.call(caller, { workspaceId: GULF });
    expect(result.structuredContent).toEqual({
      workspace: { id: GULF, name: 'Gulf Talent Partners' },
      summary: 'Credalent now opens Gulf Talent Partners for you everywhere, including in your browser.',
    });
    expect(workspaces.switchWorkspace).toHaveBeenCalledWith({ userId: AYESHA }, GULF, 'connector');
    // The grant the token belongs to, never one from the chat.
    expect(oauth.markWorkspaceChosen).toHaveBeenCalledWith('grant-ayesha');
  });

  it('Scenario: Keeping the active workspace answers the question', async () => {
    await switchWorkspace.call(caller, { workspaceId: MERIDIAN });
    expect(oauth.markWorkspaceChosen).toHaveBeenCalledWith('grant-ayesha');
  });
});

describe('Scenario: A user with no workspace is sent to create one', () => {
  beforeEach(() => {
    workspaces.activeWorkspace.mockResolvedValue(null);
    workspaces.listMyWorkspaces.mockResolvedValue([]);
  });

  it('list_workspaces returns no workspaces and the link', async () => {
    const result = await listWorkspaces.call(caller, {});
    expect(result.structuredContent).toEqual({
      workspaces: [],
      summary: expect.stringContaining('Create your workspace in Credalent: https://app.credalent.example/app'),
    });
  });

  it('switch_workspace returns the no-workspace copy and switches nothing', async () => {
    const result = await switchWorkspace.call(caller, { workspaceId: GULF });
    expect(result.isError).toBe(true);
    expect((result.content[0] as { text: string }).text).toContain('You are signed in and not in a workspace yet.');
    expect(workspaces.switchWorkspace).not.toHaveBeenCalled();
    expect(oauth.markWorkspaceChosen).not.toHaveBeenCalled();
  });
});

describe('Scenario: Switching to a workspace she is not in is refused', () => {
  // SAFETY: mutation check: removed the `if (!target)` refusal from switch_workspace -> this test failed
  it('returns the fixed sentence and never asks the module to switch', async () => {
    const result = await switchWorkspace.call(caller, { workspaceId: DEMO });
    expect(result).toEqual({
      content: [{ type: 'text', text: 'You do not have access to this. Ask your workspace admin.' }],
      isError: true,
    });
    expect(workspaces.switchWorkspace).not.toHaveBeenCalled();
    expect(oauth.markWorkspaceChosen).not.toHaveBeenCalled();
  });
});
