import { sql } from 'drizzle-orm';
import { check, index, pgSchema, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

export const identity = pgSchema('identity');

// Global, not workspace-owned: a person signs in before any workspace is chosen, and one user belongs to many
// workspaces (ADR-009). No row-level security; workspaces reach a user only through workspaces.member.user_id.
export const user = identity.table(
  'user',
  {
    id: uuid().primaryKey(),
    // Lower-case text with a check instead of citext: the citext extension needs an allow-list change on Azure.
    email: text().notNull().unique('user_email_unique'),
    displayName: text('display_name'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('user_email_lower_case', sql`${t.email} = lower(${t.email})`)],
);

export const signInMethod = identity.table(
  'sign_in_method',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id),
    issuer: text().notNull(),
    subject: text().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: 'sign_in_method_pkey', columns: [t.issuer, t.subject] })],
);

// One row per authorization an MCP client obtained (AIV-P1-224): the code, then the access token it was exchanged for
// (the latest only) and the grant's 30-day end (AIV-P1-225). Codes and tokens are stored as SHA-256 only. A row whose
// code expired unused, or which ended, is deleted when the next code is issued (issueCode); the list of connected apps
// (AIV-P1-228) builds on it.
// shortcut: the user_id key has no ON DELETE; a person's deletion removes their grants when the identity module gains one.
export const oauthGrant = identity.table(
  'oauth_grant',
  {
    id: uuid().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id),
    clientId: text('client_id').notNull(),
    redirectUri: text('redirect_uri').notNull(),
    resource: text().notNull(),
    codeChallenge: text('code_challenge').notNull(),
    codeHash: text('code_hash').notNull().unique('oauth_grant_code_hash_unique'),
    codeExpiresAt: timestamp('code_expires_at', { withTimezone: true }).notNull(),
    codeUsedAt: timestamp('code_used_at', { withTimezone: true }),
    endsAt: timestamp('ends_at', { withTimezone: true }),
    accessTokenHash: text('access_token_hash').unique('oauth_grant_access_token_hash_unique'),
    accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    // When the user answered "which workspace?" on this grant (AIV-P1-245); a new grant (a reconnect) asks again.
    workspaceChosenAt: timestamp('workspace_chosen_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // A token exists only for a code already presented, and always with its expiry.
    check(
      'oauth_grant_token_after_code',
      sql`${t.accessTokenHash} is null or (${t.codeUsedAt} is not null and ${t.accessTokenExpiresAt} is not null)`,
    ),
  ],
);

// Every refresh token a grant was given (AIV-P1-225), as SHA-256: the live one, and the used ones, kept so that a used
// one presented again is recognised and revokes the grant. Deleted with the grant.
export const oauthRefreshToken = identity.table(
  'oauth_refresh_token',
  {
    tokenHash: text('token_hash').primaryKey(),
    grantId: uuid('grant_id')
      .notNull()
      .references(() => oauthGrant.id, { onDelete: 'cascade' }),
    usedAt: timestamp('used_at', { withTimezone: true }),
  },
  (t) => [
    index('oauth_refresh_token_grant_id').on(t.grantId),
    // A grant has one live refresh token at a time.
    uniqueIndex('oauth_refresh_token_one_live')
      .on(t.grantId)
      .where(sql`${t.usedAt} is null`),
  ],
);

// A client registered dynamically (RFC 7591, AIV-P1-225): an opaque id and redirects from the hosts' allowlist only.
// Deleted after 30 days unused (registerClient).
export const oauthClient = identity.table('oauth_client', {
  id: text().primaryKey(),
  redirectUris: text('redirect_uris').array().notNull(),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }).notNull(),
});
