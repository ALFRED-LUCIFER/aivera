import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { getIdentity } from '@/server/auth';
import { mcpSessionTool } from '@/server/mcp';
import { getWorkspaces } from '@/server/workspace';
import { whoamiInput, whoamiOutput } from '../domain/tools';

// MCP tools (AIV-P1-226): every export here is one tool, declared with `mcpTool` or `mcpSessionTool` (entry-point
// architecture test).

/**
 * The signed-in member's display name, and their role and active workspace's name; null for both while they belong to
 * no workspace (AIV-P1-245). A session tool: it reads the member's own memberships, keyed on the token's user, so it
 * answers before the first run is settled and while ChatGPT and Claude are off (ADR-021 point 2).
 */
export const whoami = mcpSessionTool(
  async ({ userId }) => {
    const user = await getIdentity().getUser(userId);
    const activeId = await getWorkspaces().activeWorkspace(userId);
    const active = (await getWorkspaces().listMyWorkspaces(userId)).find((w) => w.id === activeId);
    const t = await getTranslations(defaultLocale, defaultTimeZone);
    return {
      name: user?.displayName ?? null,
      role: active ? t(`members.roles.${active.role}`) : null,
      workspace: active?.name ?? null,
    };
  },
  {
    name: 'whoami',
    input: whoamiInput,
    output: whoamiOutput,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
);
