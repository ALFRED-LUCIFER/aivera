// The only public surface of @credalent/identity (ADR-002).
import type { Tx } from '@credalent/db/client';
import type { AuthorizeRequest, TokenRequest } from '../domain/oauth.ts';
import type { IdTokenIdentity, User } from '../domain/user.ts';

export { IdentityError } from '../domain/user.ts';
export type { IdTokenIdentity, User } from '../domain/user.ts';
export {
  checkAuthorizeRequest,
  checkClientMetadata,
  HOST_REDIRECTS,
  OAuthError,
  parseTokenRequest,
} from '../domain/oauth.ts';
export type { AuthorizeRequest, OAuthServer, TokenRequest } from '../domain/oauth.ts';

/** Credalent's OAuth authorization server for MCP clients (AIV-P1-224, ADR-021 point 9). */
export interface OAuthContract {
  /** Stores a grant for the signed-in user who allowed the client and returns its single-use code. */
  issueCode(userId: string, request: AuthorizeRequest): Promise<string>;
  /**
   * The code exchanged once for a 10-minute access token. Refusals are `OAuthError('invalid_target')` for another
   * resource and `OAuthError('invalid_grant')` for anything else.
   */
  exchangeCode(request: TokenRequest): Promise<{ accessToken: string; expiresIn: number }>;
  /** Who a live access token acts for, when its audience is `resource`; otherwise null. */
  findAccessToken(token: string, resource: string): Promise<{ userId: string; clientId: string } | null>;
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
