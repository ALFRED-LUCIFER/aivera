import type { Tx } from '@credalent/db';
import { and, asc, eq, gt, isNull, lt, sql } from 'drizzle-orm';
import type { OAuthStore } from '../application/oauth.ts';
import { oauthClient, oauthGrant, oauthRefreshToken } from './schema.ts';

const grantColumns = {
  id: oauthGrant.id,
  userId: oauthGrant.userId,
  clientId: oauthGrant.clientId,
  redirectUri: oauthGrant.redirectUri,
  resource: oauthGrant.resource,
  codeChallenge: oauthGrant.codeChallenge,
  codeExpiresAt: oauthGrant.codeExpiresAt,
  codeUsedAt: oauthGrant.codeUsedAt,
  endsAt: oauthGrant.endsAt,
  revokedAt: oauthGrant.revokedAt,
};

// A grant's last moment: its 30-day end once exchanged, its code's expiry before. Compared with ISO strings: an untyped
// expression has no column to encode a Date for the driver.
const grantEnd = sql`coalesce(${oauthGrant.endsAt}, ${oauthGrant.codeExpiresAt})`;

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
    async issueTokens(id, { accessTokenHash, accessTokenExpiresAt, refreshTokenHash, endsAt }) {
      await tx.update(oauthGrant).set({ accessTokenHash, accessTokenExpiresAt, endsAt }).where(eq(oauthGrant.id, id));
      await tx.insert(oauthRefreshToken).values({ tokenHash: refreshTokenHash, grantId: id });
    },
    async lockByRefreshToken(tokenHash) {
      const [row] = await tx
        .select({ grant: grantColumns, usedAt: oauthRefreshToken.usedAt })
        .from(oauthRefreshToken)
        .innerJoin(oauthGrant, eq(oauthGrant.id, oauthRefreshToken.grantId))
        .where(eq(oauthRefreshToken.tokenHash, tokenHash))
        .for('update');
      return row ?? null;
    },
    async markRefreshTokenUsed(tokenHash, at) {
      await tx.update(oauthRefreshToken).set({ usedAt: at }).where(eq(oauthRefreshToken.tokenHash, tokenHash));
    },
    async revoke(id, at) {
      await tx.update(oauthGrant).set({ revokedAt: at }).where(eq(oauthGrant.id, id));
    },
    async revokeOwn(id, userId, at) {
      const rows = await tx
        .update(oauthGrant)
        .set({ revokedAt: at })
        // SAFETY: the user's own grant only, so a known id of another person's grant changes nothing.
        .where(
          and(
            eq(oauthGrant.id, id),
            eq(oauthGrant.userId, userId),
            isNull(oauthGrant.revokedAt),
            gt(oauthGrant.endsAt, at),
          ),
        )
        .returning({ id: oauthGrant.id });
      return rows.length === 1;
    },
    async listLive(userId, at) {
      const rows = await tx
        .select({
          id: oauthGrant.id,
          redirectUri: oauthGrant.redirectUri,
          connectedAt: oauthGrant.codeUsedAt,
          accessTokenExpiresAt: oauthGrant.accessTokenExpiresAt,
        })
        .from(oauthGrant)
        .where(and(eq(oauthGrant.userId, userId), isNull(oauthGrant.revokedAt), gt(oauthGrant.endsAt, at)))
        .orderBy(asc(oauthGrant.codeUsedAt));
      // `ends_at` is set at the code's exchange, with the first token (the check constraint keeps both together).
      return rows.flatMap(({ connectedAt, accessTokenExpiresAt, ...row }) =>
        connectedAt && accessTokenExpiresAt ? [{ ...row, connectedAt, accessTokenExpiresAt }] : [],
      );
    },
    async revokeAllOf(userId, at) {
      const rows = await tx
        .update(oauthGrant)
        .set({ revokedAt: at })
        .where(and(eq(oauthGrant.userId, userId), isNull(oauthGrant.revokedAt), gt(grantEnd, at.toISOString())))
        .returning({ id: oauthGrant.id });
      return rows.map((row) => row.id);
    },
    async findByAccessToken(tokenHash) {
      const [row] = await tx
        .select({
          id: oauthGrant.id,
          userId: oauthGrant.userId,
          clientId: oauthGrant.clientId,
          resource: oauthGrant.resource,
          expiresAt: oauthGrant.accessTokenExpiresAt,
          revokedAt: oauthGrant.revokedAt,
          workspaceChosenAt: oauthGrant.workspaceChosenAt,
        })
        .from(oauthGrant)
        .where(eq(oauthGrant.accessTokenHash, tokenHash));
      // The check constraint gives every row with a token its expiry.
      return row?.expiresAt ? { ...row, expiresAt: row.expiresAt } : null;
    },
    async markWorkspaceChosen(id, at) {
      await tx.update(oauthGrant).set({ workspaceChosenAt: at }).where(eq(oauthGrant.id, id));
    },
    async findGrantIdByToken(tokenHash) {
      const [access] = await tx
        .select({ id: oauthGrant.id })
        .from(oauthGrant)
        .where(eq(oauthGrant.accessTokenHash, tokenHash));
      if (access) return access.id;
      const [refresh] = await tx
        .select({ id: oauthRefreshToken.grantId })
        .from(oauthRefreshToken)
        .where(eq(oauthRefreshToken.tokenHash, tokenHash));
      return refresh?.id ?? null;
    },
    async deleteEndedGrants(at) {
      await tx.delete(oauthGrant).where(lt(grantEnd, at.toISOString()));
    },
    async insertClient(client) {
      await tx.insert(oauthClient).values(client);
    },
    async touchClient(id, at) {
      const [row] = await tx
        .update(oauthClient)
        .set({ lastUsedAt: at })
        .where(eq(oauthClient.id, id))
        .returning({ redirectUris: oauthClient.redirectUris });
      return row?.redirectUris ?? null;
    },
    async deleteClientsUnusedSince(at) {
      await tx.delete(oauthClient).where(lt(oauthClient.lastUsedAt, at));
    },
  };
}
