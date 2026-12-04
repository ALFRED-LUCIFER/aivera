import {
  ACCESS_TOKEN_TTL_SECONDS,
  CLIENT_IDLE_SECONDS,
  CODE_TTL_SECONDS,
  GRANT_TTL_SECONDS,
  OAuthError,
  sha256,
  type AuthorizeRequest,
  type RefreshRequest,
  type TokenRequest,
} from '../domain/oauth.ts';

export type Grant = {
  id: string;
  userId: string;
  clientId: string;
  redirectUri: string;
  resource: string;
  codeChallenge: string;
  codeExpiresAt: Date;
  codeUsedAt: Date | null;
  /** The grant's absolute end, 30 days after its code was exchanged; null before. */
  endsAt: Date | null;
  revokedAt: Date | null;
};

export type AccessGrant = {
  id: string;
  userId: string;
  clientId: string;
  resource: string;
  expiresAt: Date;
  revokedAt: Date | null;
  workspaceChosenAt: Date | null;
};

/** Who a live access token acts for, on which grant, and whether its user has chosen a workspace on it (AIV-P1-245). */
export type TokenHolder = { grantId: string; userId: string; clientId: string; workspaceChosen: boolean };

export type Tokens = { accessToken: string; refreshToken: string; expiresIn: number };

/** A live connection of a user's, for "Connected apps" (AIV-P1-228): the redirect names the host (HOST_REDIRECTS). */
export type ConnectedGrant = { id: string; redirectUri: string; connectedAt: Date; lastUsedAt: Date };

/** The store a use case sees inside one transaction. `identity` tables are global, not workspace-owned. */
export type OAuthStore = {
  insertGrant(grant: Omit<Grant, 'codeUsedAt' | 'endsAt' | 'revokedAt'> & { codeHash: string }): Promise<void>;
  /** The grant for a code, locked until the transaction ends, so two presentations of one code are serialised. */
  lockByCode(codeHash: string): Promise<Grant | null>;
  markCodeUsed(id: string, at: Date): Promise<void>;
  /** Replaces the grant's access token (the old one stops working) and adds its one live refresh token. */
  issueTokens(
    id: string,
    tokens: {
      accessTokenHash: string;
      accessTokenExpiresAt: Date;
      refreshTokenHash: string;
      endsAt?: Date | undefined;
    },
  ): Promise<void>;
  /** A refresh token with its grant, both locked until the transaction ends, so two presentations are serialised. */
  lockByRefreshToken(tokenHash: string): Promise<{ grant: Grant; usedAt: Date | null } | null>;
  markRefreshTokenUsed(tokenHash: string, at: Date): Promise<void>;
  revoke(id: string, at: Date): Promise<void>;
  /** Revokes the grant only when it is the user's and live; false for another's, a revoked, an ended or no grant. */
  revokeOwn(id: string, userId: string, at: Date): Promise<boolean>;
  /** The user's exchanged grants, not revoked or ended, oldest first, with the expiry of their latest access token. */
  listLive(
    userId: string,
    at: Date,
  ): Promise<{ id: string; redirectUri: string; connectedAt: Date; accessTokenExpiresAt: Date }[]>;
  /** Revokes every grant of the user not yet revoked or ended, returning their ids. */
  revokeAllOf(userId: string, at: Date): Promise<string[]>;
  findByAccessToken(tokenHash: string): Promise<AccessGrant | null>;
  markWorkspaceChosen(id: string, at: Date): Promise<void>;
  /** The grant an access or refresh token (used or not) belongs to. */
  findGrantIdByToken(tokenHash: string): Promise<string | null>;
  /** Deletes grants whose code expired unused, or which ended, with their refresh tokens. */
  deleteEndedGrants(at: Date): Promise<void>;
  insertClient(client: { id: string; redirectUris: string[]; lastUsedAt: Date }): Promise<void>;
  /** Marks a registered client used and returns its redirects; null when there is no such client. */
  touchClient(id: string, at: Date): Promise<string[] | null>;
  deleteClientsUnusedSince(at: Date): Promise<void>;
};

export type OAuthPorts<Tx> = {
  inTransaction<T>(work: (store: OAuthStore) => Promise<T>): Promise<T>;
  storeFor(tx: Tx): OAuthStore;
  newId(): string;
  /** 256 random bits, base64url: a code, a token or a registered client's id. */
  newSecret(): string;
  now(): Date;
};

const after = (from: Date, seconds: number) => new Date(from.getTime() + seconds * 1000);

export function oauthUseCases<Tx>({ inTransaction, storeFor, newId, newSecret, now }: OAuthPorts<Tx>) {
  /** A new access token and refresh token for the grant, stored as hashes; `endsAt` is set at the code's exchange only. */
  async function issueTokens(store: OAuthStore, grantId: string, at: Date, endsAt?: Date): Promise<Tokens> {
    const accessToken = newSecret();
    const refreshToken = newSecret();
    await store.issueTokens(grantId, {
      accessTokenHash: sha256(accessToken),
      accessTokenExpiresAt: after(at, ACCESS_TOKEN_TTL_SECONDS),
      refreshTokenHash: sha256(refreshToken),
      endsAt,
    });
    return { accessToken, refreshToken, expiresIn: ACCESS_TOKEN_TTL_SECONDS };
  }

  return {
    /**
     * Stores a grant for the signed-in user who allowed the client, and returns its code (in clear only here). Grants
     * whose code expired unused, or which ended, are deleted on the way.
     */
    async issueCode(userId: string, request: AuthorizeRequest): Promise<string> {
      const code = newSecret();
      const at = now();
      await inTransaction(async (store) => {
        await store.deleteEndedGrants(at);
        await store.insertGrant({
          id: newId(),
          userId,
          clientId: request.client_id,
          redirectUri: request.redirect_uri,
          resource: request.resource,
          codeChallenge: request.code_challenge,
          codeHash: sha256(code),
          codeExpiresAt: after(at, CODE_TTL_SECONDS),
        });
      });
      return code;
    },

    /**
     * Exchanges a code once for a 10-minute access token and a refresh token. The first presentation uses the code up,
     * whatever its result; a second one revokes the grant and the tokens issued from it (RFC 6749 4.1.2). A `resource`
     * other than the grant's is `invalid_target` (RFC 8707); every other refusal is `invalid_grant`.
     */
    async exchangeCode(request: TokenRequest): Promise<Tokens> {
      const at = now();
      // The refusal is thrown after the commit, so a revocation or a used-up code is kept.
      const result = await inTransaction(async (store): Promise<Tokens | OAuthError> => {
        const grant = await store.lockByCode(sha256(request.code));
        if (!grant || grant.revokedAt) return new OAuthError('invalid_grant');
        // SAFETY: a code presented twice revokes everything issued from it, so a stolen code is worth nothing.
        if (grant.codeUsedAt) {
          await store.revoke(grant.id, at);
          return new OAuthError('invalid_grant');
        }
        await store.markCodeUsed(grant.id, at);
        if (request.resource !== undefined && request.resource !== grant.resource)
          return new OAuthError('invalid_target');
        const valid =
          grant.codeExpiresAt > at &&
          grant.clientId === request.client_id &&
          grant.redirectUri === request.redirect_uri &&
          // SAFETY: only the holder of the verifier behind the S256 challenge gets a token.
          sha256(request.code_verifier) === grant.codeChallenge;
        if (!valid) return new OAuthError('invalid_grant');
        return issueTokens(store, grant.id, at, after(at, GRANT_TTL_SECONDS));
      });
      if (result instanceof OAuthError) throw result;
      return result;
    },

    /**
     * Rotates a refresh token (OAuth 2.1 section 4.3.1): a new access token and refresh token, and the presented one
     * stops working. A used one presented again revokes the grant and every token from it. `invalid_grant` once the
     * grant's 30 days are over or it is revoked; `invalid_target` for another resource.
     */
    async refresh(request: RefreshRequest): Promise<Tokens> {
      const at = now();
      const tokenHash = sha256(request.refresh_token);
      // The refusal is thrown after the commit, so a revocation is kept.
      const result = await inTransaction(async (store): Promise<Tokens | OAuthError> => {
        const found = await store.lockByRefreshToken(tokenHash);
        if (!found || found.grant.revokedAt) return new OAuthError('invalid_grant');
        const { grant } = found;
        // SAFETY: a refresh token presented twice has two holders; revoking the grant cuts the thief and the host alike.
        if (found.usedAt) {
          await store.revoke(grant.id, at);
          return new OAuthError('invalid_grant');
        }
        if (grant.clientId !== request.client_id) return new OAuthError('invalid_grant');
        if (request.resource !== undefined && request.resource !== grant.resource)
          return new OAuthError('invalid_target');
        // The grant's foreign key keeps its user's row, and a membership's end revokes the grant (revokeGrantsOf).
        if (!grant.endsAt || grant.endsAt <= at) return new OAuthError('invalid_grant');
        await store.markRefreshTokenUsed(tokenHash, at);
        // A registered client in use is kept (a no-op for a CIMD client), so the host can authorize again on day 30.
        await store.touchClient(grant.clientId, at);
        return issueTokens(store, grant.id, at);
      });
      if (result instanceof OAuthError) throw result;
      return result;
    },

    /** Revokes the grant an access or refresh token belongs to, and every token from it (RFC 7009); unknown is a no-op. */
    async revokeToken(token: string): Promise<void> {
      const at = now();
      await inTransaction(async (store) => {
        const grantId = await store.findGrantIdByToken(sha256(token));
        if (grantId) await store.revoke(grantId, at);
      });
    },

    /** Revokes every live grant of the user inside the caller's transaction, returning their ids for the audit. */
    revokeGrantsOf(userId: string, within: { tx: Tx }): Promise<string[]> {
      return storeFor(within.tx).revokeAllOf(userId, now());
    },

    /** The user's live grants, for "Connected apps" (AIV-P1-228), read in the caller's transaction. */
    async listGrantsOf(userId: string, within: { tx: Tx }): Promise<ConnectedGrant[]> {
      const rows = await storeFor(within.tx).listLive(userId, now());
      // shortcut: "last used" is when the latest token was issued (the exchange or a refresh), so a host is seen within
      // a token's 10 minutes; store each tool call's time if a member needs it to the minute.
      return rows.map(({ accessTokenExpiresAt, ...row }) => ({
        ...row,
        lastUsedAt: after(accessTokenExpiresAt, -ACCESS_TOKEN_TTL_SECONDS),
      }));
    },

    /**
     * "Disconnect" (AIV-P1-228): revokes one live grant of the user's own inside the caller's transaction, for its
     * audit entry; false, changing nothing, when it is someone else's, already revoked, ended or unknown.
     */
    revokeGrantOf(userId: string, grantId: string, within: { tx: Tx }): Promise<boolean> {
      return storeFor(within.tx).revokeOwn(grantId, userId, now());
    },

    /**
     * Registers a public client for redirects already checked against the allowlist (RFC 7591) and returns its id.
     * Clients unused for 30 days are deleted on the way.
     */
    async registerClient(redirectUris: string[]): Promise<string> {
      const id = newSecret();
      const at = now();
      await inTransaction(async (store) => {
        await store.deleteClientsUnusedSince(after(at, -CLIENT_IDLE_SECONDS));
        await store.insertClient({ id, redirectUris, lastUsedAt: at });
      });
      return id;
    },

    /** A registered client as a metadata document (its id and redirects), marked used; null when there is none. */
    async findClient(id: string): Promise<{ client_id: string; redirect_uris: string[] } | null> {
      const redirectUris = await inTransaction((store) => store.touchClient(id, now()));
      return redirectUris && { client_id: id, redirect_uris: redirectUris };
    },

    /** Who an access token acts for, when it is live and its audience is `resource`; otherwise null (AIV-P1-226). */
    async findAccessToken(token: string, resource: string): Promise<TokenHolder | null> {
      const grant = await inTransaction((store) => store.findByAccessToken(sha256(token)));
      // SAFETY: a token is only good for the resource it was issued for (its audience).
      if (!grant || grant.revokedAt || grant.expiresAt <= now() || grant.resource !== resource) return null;
      return {
        grantId: grant.id,
        userId: grant.userId,
        clientId: grant.clientId,
        workspaceChosen: grant.workspaceChosenAt !== null,
      };
    },

    /** Records that the grant's user chose a workspace on it (AIV-P1-245); the grant comes from the token, never input. */
    async markWorkspaceChosen(grantId: string): Promise<void> {
      await inTransaction((store) => store.markWorkspaceChosen(grantId, now()));
    },
  };
}
