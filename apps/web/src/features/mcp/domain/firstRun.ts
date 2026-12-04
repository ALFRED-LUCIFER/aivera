import { defaultLocale, type getTranslations } from '@credalent/i18n';
import type { MyWorkspace } from '@credalent/workspaces';

// The first call after a recruiter connects ChatGPT or Claude (AIV-P1-245): before a workspace tool runs, the guard
// (`mcpTool`) checks that the member has a workspace, has said which one to use on this grant when they have several,
// and that it is open. Only names and roles the member already has; no audit entry (ADR-021 point 4).

type T = Awaited<ReturnType<typeof getTranslations>>;
type Mine = readonly Pick<MyWorkspace, 'id' | 'name' | 'status'>[];

/** What the guard does with a workspace tool's call: run it, or say why not. */
export type FirstRun = 'run' | 'no_workspace' | 'choose_workspace' | 'pending_approval' | 'rejected';

/**
 * `activeId` is the member's active workspace (`activeWorkspace`), `mine` their active memberships, `chosen` whether
 * they answered "which workspace?" on this grant (`switch_workspace`). A suspended (paused) workspace runs: `authorize`
 * refuses its writes and keeps its reads (`WorkspacePausedError`).
 */
export function firstRun(activeId: string | null, mine: Mine, chosen: boolean): FirstRun {
  const active = mine.find((w) => w.id === activeId);
  if (!active) return 'no_workspace';
  if (mine.length > 1 && !chosen) return 'choose_workspace';
  return active.status === 'pending_approval' || active.status === 'rejected' ? active.status : 'run';
}

/** The app's own no-workspace copy, with the page that shows "Create your workspace"; the link carries no one's data. */
export const noWorkspaceText = (t: T, origin: string) =>
  `${t('mcp.firstRun.noWorkspace', { link: `${origin}/app` })}\n${t('access.noWorkspace')}`;

/** Why a workspace tool did not run, as the chat shows it. */
export function firstRunText(
  t: T,
  origin: string,
  why: Exclude<FirstRun, 'run'>,
  activeId: string | null,
  mine: Mine,
): string {
  switch (why) {
    case 'no_workspace':
      return noWorkspaceText(t, origin);
    case 'choose_workspace': {
      const names = mine.map((w) => (w.id === activeId ? t('mcp.firstRun.active', { workspace: w.name }) : w.name));
      return t('mcp.firstRun.choose', {
        count: mine.length,
        workspaces: new Intl.ListFormat(defaultLocale, { type: 'conjunction' }).format(names),
      });
    }
    case 'pending_approval':
      return t('mcp.firstRun.waiting');
    case 'rejected':
      return t('mcp.firstRun.rejected', { link: `${origin}/app` });
  }
}
