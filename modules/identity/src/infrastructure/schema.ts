import { sql } from 'drizzle-orm';
import { check, pgSchema, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';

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

// One row per authorization an MCP client obtained (AIV-P1-224): the code, then the access token it was exchanged for.
// Codes and tokens are stored as SHA-256 only. Refresh tokens and revocation (AIV-P1-225) and the list of connected
// apps (AIV-P1-228) build on this row.
// shortcut: expired and revoked rows are kept, and the user_id key has no ON DELETE; AIV-P1-225 deletes rows whose
// code and tokens have all expired, and a person's deletion removes theirs when the identity module gains one.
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
    accessTokenHash: text('access_token_hash').unique('oauth_grant_access_token_hash_unique'),
    accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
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
