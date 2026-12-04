import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { ForbiddenError } from '@credalent/workspaces';
import { getIdentity } from '@/server/auth';
import { mcpTool } from '@/server/mcp';
import { getWorkspaces } from '@/server/workspace';
import { whoamiInput, whoamiOutput } from '../domain/tools';

// MCP tools (AIV-P1-226): every export here is one tool, declared with `mcpTool` (entry-point architecture test).

/** The signed-in member's display name, role and active workspace's name. */
export const whoami = mcpTool(
  'member.self',
  async (ctx) => {
    const user = await getIdentity().getUser(ctx.userId, { tx: ctx.tx });
    const workspace = await getWorkspaces().getWorkspace(ctx);
    if (!workspace) throw new ForbiddenError();
    const t = await getTranslations(defaultLocale, defaultTimeZone);
    return { name: user?.displayName ?? null, role: t(`members.roles.${ctx.role}`), workspace: workspace.name };
  },
  {
    name: 'whoami',
    input: whoamiInput,
    output: whoamiOutput,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
);
