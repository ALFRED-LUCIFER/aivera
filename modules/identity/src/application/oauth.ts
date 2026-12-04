import {
  ACCESS_TOKEN_TTL_SECONDS,
  CODE_TTL_SECONDS,
  OAuthError,
  sha256,
  type AuthorizeRequest,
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
  revokedAt: Date | null;
};

export type AccessGrant = {
  userId: string;
  clientId: string;
  resource: string;
  expiresAt: Date;
  revokedAt: Date | null;
};

/** The store a use case sees inside one transaction. `identity` tables are global, not workspace-owned. */
export type OAuthStore = {
  insertGrant(grant: Omit<Grant, 'codeUsedAt' | 'revokedAt'> & { codeHash: string }): Promise<void>;
  /** The grant for a code, locked until the transaction ends, so two presentations of one code are serialised. */
  lockByCode(codeHash: string): Promise<Grant | null>;
  markCodeUsed(id: string, at: Date): Promise<void>;
  setAccessToken(id: string, tokenHash: string, expiresAt: Date): Promise<void>;
  revoke(id: string, at: Date): Promise<void>;
  findByAccessToken(tokenHash: string): Promise<AccessGrant | null>;
};

export type OAuthPorts = {
  inTransaction<T>(work: (store: OAuthStore) => Promise<T>): Promise<T>;
  newId(): string;
  /** 256 random bits, base64url: a code or an access token. */
  newSecret(): string;
  now(): Date;
};

const after = (from: Date, seconds: number) => new Date(from.getTime() + seconds * 1000);

export function oauthUseCases({ inTransaction, newId, newSecret, now }: OAuthPorts) {
  return {
    /** Stores a grant for the signed-in user who allowed the client, and returns its code (in clear only here). */
    async issueCode(userId: string, request: AuthorizeRequest): Promise<string> {
      const code = newSecret();
      await inTransaction((store) =>
        store.insertGrant({
          id: newId(),
          userId,
          clientId: request.client_id,
          redirectUri: request.redirect_uri,
          resource: request.resource,
          codeChallenge: request.code_challenge,
          codeHash: sha256(code),
          codeExpiresAt: after(now(), CODE_TTL_SECONDS),
        }),
      );
      return code;
    },

    /**
     * Exchanges a code once for a 10-minute access token. The first presentation uses the code up, whatever its result;
     * a second one revokes the grant and the token issued from it (RFC 6749 4.1.2). A `resource` other than the
     * grant's is `invalid_target` (RFC 8707); every other refusal is `invalid_grant`.
     */
    async exchangeCode(request: TokenRequest): Promise<{ accessToken: string; expiresIn: number }> {
      const at = now();
      // The refusal is thrown after the commit, so a revocation or a used-up code is kept.
      const result = await inTransaction(async (store): Promise<string | OAuthError> => {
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
        const accessToken = newSecret();
        await store.setAccessToken(grant.id, sha256(accessToken), after(at, ACCESS_TOKEN_TTL_SECONDS));
        return accessToken;
      });
      if (result instanceof OAuthError) throw result;
      return { accessToken: result, expiresIn: ACCESS_TOKEN_TTL_SECONDS };
    },

    /** Who an access token acts for, when it is live and its audience is `resource`; otherwise null (AIV-P1-226). */
    async findAccessToken(token: string, resource: string): Promise<{ userId: string; clientId: string } | null> {
      const grant = await inTransaction((store) => store.findByAccessToken(sha256(token)));
      // SAFETY: a token is only good for the resource it was issued for (its audience).
      if (!grant || grant.revokedAt || grant.expiresAt <= now() || grant.resource !== resource) return null;
      return { userId: grant.userId, clientId: grant.clientId };
    },
  };
}
