import type { Tx } from '@credalent/db';
import { eq } from 'drizzle-orm';
import type { OAuthStore } from '../application/oauth.ts';
import { oauthGrant } from './schema.ts';

const grantColumns = {
  id: oauthGrant.id,
  userId: oauthGrant.userId,
  clientId: oauthGrant.clientId,
  redirectUri: oauthGrant.redirectUri,
  resource: oauthGrant.resource,
  codeChallenge: oauthGrant.codeChallenge,
  codeExpiresAt: oauthGrant.codeExpiresAt,
  codeUsedAt: oauthGrant.codeUsedAt,
  revokedAt: oauthGrant.revokedAt,
};

export function oauthStore(tx: Tx): OAuthStore {
  return {
    async insertGrant(grant) {
      await tx.insert(oauthGrant).values(grant);
    },
    async lockByCode(codeHash) {
      const [row] = await tx
        .select(grantColumns)
        .from(oauthGrant)
        .where(eq(oauthGrant.codeHash, codeHash))
        .for('update');
      return row ?? null;
    },
    async markCodeUsed(id, at) {
      await tx.update(oauthGrant).set({ codeUsedAt: at }).where(eq(oauthGrant.id, id));
    },
    async setAccessToken(id, tokenHash, expiresAt) {
      await tx
        .update(oauthGrant)
        .set({ accessTokenHash: tokenHash, accessTokenExpiresAt: expiresAt })
        .where(eq(oauthGrant.id, id));
    },
    async revoke(id, at) {
      await tx.update(oauthGrant).set({ revokedAt: at }).where(eq(oauthGrant.id, id));
    },
    async findByAccessToken(tokenHash) {
      const [row] = await tx
        .select({
          userId: oauthGrant.userId,
          clientId: oauthGrant.clientId,
          resource: oauthGrant.resource,
          expiresAt: oauthGrant.accessTokenExpiresAt,
          revokedAt: oauthGrant.revokedAt,
        })
        .from(oauthGrant)
        .where(eq(oauthGrant.accessTokenHash, tokenHash));
      // The check constraint gives every row with a token its expiry.
      return row?.expiresAt ? { ...row, expiresAt: row.expiresAt } : null;
    },
  };
}
