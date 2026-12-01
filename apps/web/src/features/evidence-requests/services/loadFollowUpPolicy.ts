import { DEFAULT_FOLLOW_UP, followUpPolicy, type FollowUpPolicy } from '@credalent/evidence';
import { getWorkspaces, inActiveWorkspace } from '@/server/workspace';

/**
 * The workspace's evidence follow-up policy (AIV-P1-107), as the send stores it: every preview of a request states it.
 * Settings are every member's to read; the default with no workspace (the page then shows create-workspace instead).
 */
export async function loadFollowUpPolicy(): Promise<FollowUpPolicy> {
  const result = await inActiveWorkspace((ctx) => getWorkspaces().getSettings(ctx));
  return result ? followUpPolicy(result.value) : DEFAULT_FOLLOW_UP;
}
