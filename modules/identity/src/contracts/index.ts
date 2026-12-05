// The only public surface of @credalent/identity (ADR-002).
import type { Tx } from '@credalent/db/client';
import type { ConnectedGrant, TokenHolder, Tokens } from '../application/oauth.ts';
import type { AuthorizeRequest, RefreshRequest, TokenRequest } from '../domain/oauth.ts';
import type { IdTokenIdentity, User } from '../domain/user.ts';

export { IdentityError } from '../domain/user.ts';
export type { IdTokenIdentity, User } from '../domain/user.ts';
export {
  checkAuthorizeRequest,
  checkClientMetadata,
  HOST_REDIRECTS,
  isLoopbackRedirect,
  OAuthError,
  parseRegistration,
  parseRevokeRequest,
  parseTokenRequest,
} from '../domain/oauth.ts';
export type { AuthorizeRequest, OAuthServer, RefreshRequest, TokenRequest } from '../domain/oauth.ts';
export type { ConnectedGrant, TokenHolder, Tokens } from '../application/oauth.ts';

/** Credalent's OAuth authorization server for MCP clients (AIV-P1-224, ADR-021 point 9). */
export interface OAuthContract {
  /** Stores a grant for the signed-in user who allowed the client and returns its single-use code. */
  issueCode(userId: string, request: AuthorizeRequest): Promise<string>;
  /**
   * The code exchanged once for a 10-minute access token and a refresh token. Refusals are
   * `OAuthError('invalid_target')` for another resource and `OAuthError('invalid_grant')` for anything else.
   */
  exchangeCode(request: TokenRequest): Promise<Tokens>;
  /**
   * Rotates a refresh token: new tokens, and the presented one stops working. A used one presented again revokes the
   * grant. Refusals as for `exchangeCode`; `invalid_grant` also 30 days after the code's exchange (AIV-P1-225).
   */
  refresh(request: RefreshRequest): Promise<Tokens>;
  /** Revokes the grant an access or refresh token belongs to (RFC 7009); an unknown token changes nothing. */
  revokeToken(token: string): Promise<void>;
  /**
   * Revokes every live grant of the user inside the caller's transaction (`{ tx }`), when their membership ends;
   * returns their ids, for the caller's audit entries.
   */
  revokeGrantsOf(userId: string, within: { tx: Tx }): Promise<string[]>;
  /**
   * The user's live connections, oldest first, read in the caller's transaction (AIV-P1-228): when each was connected
   * and last used (when its latest token was issued). Name each by `HOST_REDIRECTS[redirectUri]`, never a client's own.
   */
  listGrantsOf(userId: string, within: { tx: Tx }): Promise<ConnectedGrant[]>;
  /**
   * Revokes one live grant of the user's own inside the caller's transaction, for the caller's audit entry: its access
   * token and refresh token stop working. False, changing nothing, for another person's grant, a revoked, ended or
   * unknown one.
   */
  revokeGrantOf(userId: string, grantId: string, within: { tx: Tx }): Promise<boolean>;
  /** Registers a public client for redirects `parseRegistration` allowed (RFC 7591); returns its opaque id. */
  registerClient(redirectUris: string[]): Promise<string>;
  /** A registered client's id and redirects, the shape `checkClientMetadata` takes, marking it used; or null. */
  findClient(id: string): Promise<{ client_id: string; redirect_uris: string[] } | null>;
  /** Who a live access token acts for, on which grant, when its audience is `resource`; otherwise null. */
  findAccessToken(token: string, resource: string): Promise<TokenHolder | null>;
  /** Records that the grant's user chose a workspace on it, so the MCP guard stops asking on this grant (AIV-P1-245). */
  markWorkspaceChosen(grantId: string): Promise<void>;
}

export interface IdentityContract {
  /**
   * Finds the user by sign-in method, or by verified email (attaching the method), or creates one; updates the display
   * name. Throws `IdentityError('unverified_email')` for an unknown method whose email is not verified: neither
   * `email_verified: true` nor the trusted tenant without the claim.
   */
  upsertUserFromIdToken(token: IdTokenIdentity): Promise<User>;
  /**
   * Pass the request context (`{ tx }`) when one is open, so the read shares its connection instead of taking a second
   * one from the pool while the first is held (AIV-P2-061).
   */
  getUser(id: string, within?: { tx: Tx }): Promise<User | null>;
}
