import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listWorkspaces, switchWorkspace } from './workspaces.ts';

// AIV-P1-229: list_workspaces and switch_workspace through the real `mcpSessionTool` guard. The workspaces module is a
// stand-in here; the module chain (membership re-check, active workspace kept on refusal) is proven against PostgreSQL
// in tests/integration/src/mcp-read-tools.test.ts. Synthetic cast only (personas.md).
const AYESHA = '0190d4a2-0000-7000-8000-00000000e229';
const MERIDIAN = '0190d4a2-0000-7000-8000-00000000c001';
const GULF = '0190d4a2-0000-7000-8000-00000000c002';
const DEMO = '0190d4a2-0000-7000-8000-00000000c003';
const caller = { userId: AYESHA, client: 'Claude' as const };

// Session tools: no workspace transaction is opened, so none of the workspace-scoped calls exist on the stand-in.
const workspaces = vi.hoisted(() => ({
  activeWorkspace: vi.fn(),
  listMyWorkspaces: vi.fn(),
  switchWorkspace: vi.fn(),
}));
vi.mock('@/server/workspace', () => ({ getWorkspaces: () => workspaces }));
vi.mock('@/server/oauth', () => ({ oauthServer: () => ({ issuer: 'https://app.credalent.example' }) }));
vi.mock('@/server/env', () => ({ env: () => ({}) }));

beforeEach(() => {
  vi.clearAllMocks();
  workspaces.activeWorkspace.mockResolvedValue(MERIDIAN);
  workspaces.listMyWorkspaces.mockResolvedValue([
    { id: MERIDIAN, name: 'Meridian Talent', type: 'in_house', role: 'admin', connectorEnabled: true },
    { id: GULF, name: 'Gulf Talent Partners', type: 'agency', role: 'recruiter', connectorEnabled: false },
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

  it('switch_workspace moves her to a workspace she belongs to, through the module', async () => {
    const result = await switchWorkspace.call(caller, { workspaceId: GULF });
    expect(result.structuredContent).toEqual({
      workspace: { id: GULF, name: 'Gulf Talent Partners' },
      summary: 'You are now working in Gulf Talent Partners.',
    });
    expect(workspaces.switchWorkspace).toHaveBeenCalledWith({ userId: AYESHA }, GULF);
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
  });
});
