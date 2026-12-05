import { HOST_REDIRECTS } from '@credalent/identity';
import type { WorkspaceContext } from '@credalent/workspaces';
import { expect, it, vi } from 'vitest';
import { loadConnectedApps } from './loadConnectedApps.ts';

// AIV-P1-228 and AIV-P1-254: how "Connected apps" names each connection, with the store faked. Synthetic ids only.
const AT = new Date('2026-12-05T09:00:00Z');
const grant = (id: string, redirectUri: string) => ({ id, redirectUri, connectedAt: AT, lastUsedAt: AT });
vi.mock('@/server/oauth', () => ({
  oauthServer: () => ({ issuer: 'https://app.credalent.example', resource: '', redirects: HOST_REDIRECTS }),
  getOAuth: () => ({
    listGrantsOf: async () => [
      grant('g1', 'https://claude.ai/api/mcp/auth_callback'),
      grant('g2', 'http://localhost:53682/callback'),
      grant('g3', 'http://127.0.0.1:41000/callback'),
      grant('g4', 'https://client.credalent.example/callback'),
    ],
  }),
}));

it('names a host by the allowlist, a loopback connection as its consent did, and anything else by its host', async () => {
  const apps = await loadConnectedApps({ userId: 'u1' } as WorkspaceContext);
  expect(apps.map((app) => app.name)).toEqual([
    'Claude',
    'Claude Code or another app on this computer',
    'Claude Code or another app on this computer',
    'client.credalent.example',
  ]);
});
