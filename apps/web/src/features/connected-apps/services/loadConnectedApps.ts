import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { HOST_REDIRECTS, isLoopbackRedirect } from '@credalent/identity';
import type { WorkspaceContext } from '@credalent/workspaces';
import { getOAuth, oauthServer } from '@/server/oauth';
import type { ConnectedApp } from '../domain/connectedApps.ts';

/**
 * The signed-in member's own connections (AIV-P1-228), read in the request's transaction: the user comes from the
 * session (`ctx.userId`), so nobody lists another person's. Each is named by the hosts' allowlist ("ChatGPT", "Claude"),
 * and a loopback connection (Claude Code, AIV-P1-254) as its consent named it: no app is provable there.
 */
export async function loadConnectedApps(ctx: WorkspaceContext): Promise<ConnectedApp[]> {
  const names = oauthServer()?.redirects ?? HOST_REDIRECTS;
  const t = await getTranslations(defaultLocale, defaultTimeZone);
  return (await getOAuth().listGrantsOf(ctx.userId, ctx)).map((grant) => ({
    id: grant.id,
    // A redirect the allowlist no longer names (the local stand-in client turned off) shows its host, never a name a
    // client sent.
    name:
      names[grant.redirectUri] ??
      (isLoopbackRedirect(grant.redirectUri) ? t('oauthConsent.localClient') : new URL(grant.redirectUri).host),
    connectedAt: grant.connectedAt.toISOString(),
    lastUsedAt: grant.lastUsedAt.toISOString(),
  }));
}
