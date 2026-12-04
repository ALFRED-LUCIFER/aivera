import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { ForbiddenError } from '@credalent/workspaces';
import { mcpSessionTool } from '@/server/mcp';
import { getWorkspaces } from '@/server/workspace';
import {
  listWorkspacesInput,
  listWorkspacesOutput,
  listWorkspacesResult,
  switchWorkspaceInput,
  switchWorkspaceOutput,
} from '../domain/tools';

// MCP tools (AIV-P1-229): every export here is one tool, declared with `mcpTool` or `mcpSessionTool` (entry-point
// architecture test). These two read the member's own memberships, keyed on the token's user, never on an id from the
// chat; they open no workspace, so they answer while ChatGPT and Claude are off in the active one (ADR-021 point 2).

/** The member's workspaces with their role in each, whether ChatGPT and Claude are on there, and which one is active. */
export const listWorkspaces = mcpSessionTool(
  async (userId) =>
    listWorkspacesResult(
      await getTranslations(defaultLocale, defaultTimeZone),
      await getWorkspaces().activeWorkspace(userId),
      await getWorkspaces().listMyWorkspaces(userId),
    ),
  {
    name: 'list_workspaces',
    input: listWorkspacesInput,
    output: listWorkspacesOutput,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
);

/**
 * Makes another of the member's workspaces the active one, as the app's switcher does (AIV-P1-055). It changes no
 * hiring state, so there is no preview (ADR-021 point 3); one the member is not in is refused and nothing changes.
 */
export const switchWorkspace = mcpSessionTool(
  async (userId, { workspaceId }) => {
    const target = (await getWorkspaces().listMyWorkspaces(userId)).find((w) => w.id === workspaceId);
    if (!target) throw new ForbiddenError();
    // The module re-checks the membership and keeps the active workspace when it refuses.
    await getWorkspaces().switchWorkspace({ userId }, workspaceId);
    const t = await getTranslations(defaultLocale, defaultTimeZone);
    return {
      workspace: { id: target.id, name: target.name },
      summary: t('mcp.workspaces.switched', { workspace: target.name }),
    };
  },
  {
    name: 'switch_workspace',
    input: switchWorkspaceInput,
    output: switchWorkspaceOutput,
    // Read-only as the ticket has it: it moves only the member's own pointer to a workspace, no workspace record.
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
);
