import { getWorkspaces, inActiveWorkspace } from '@/server/workspace';
import { brandingView, type BrandingView } from '../domain/branding.ts';

/** The active workspace's branding as the decision pack draws it (AIV-P2-077); null with no workspace. Every member. */
export async function loadBranding(): Promise<BrandingView | null> {
  const result = await inActiveWorkspace((ctx) => getWorkspaces().getBranding(ctx));
  return result && brandingView(result.value);
}
