// Builds the identity module for an app (ADR-002: only apps import this).
// Not the @credalent/db index: it also exports the migrator, whose module paths do not resolve inside a Next.js bundle.
import type { Db } from '@credalent/db';
import { uuidv7 } from '@credalent/db/uuidv7';
import { randomBytes } from 'node:crypto';
import { identityUseCases } from './application/identity.ts';
import { oauthUseCases } from './application/oauth.ts';
import type { IdentityContract, OAuthContract } from './contracts/index.ts';
import { oauthStore } from './infrastructure/oauthRepository.ts';
import { identityStore } from './infrastructure/repository.ts';

/** `trustedIssuer` is the app's own External ID tenant issuer (ADR-009 point 4). */
export function createIdentity(db: Db, { trustedIssuer }: { trustedIssuer: string }): IdentityContract {
  return identityUseCases({
    trustedIssuer,
    inTransaction: (work) => db.transaction((tx) => work(identityStore(tx))),
    storeFor: identityStore,
    newId: () => uuidv7(),
  });
}

/** The OAuth authorization server's store and secrets (AIV-P1-224); `now` is the clock, injectable for tests. */
export function createOAuth(db: Db, { now = () => new Date() }: { now?: () => Date } = {}): OAuthContract {
  return oauthUseCases({
    inTransaction: (work) => db.transaction((tx) => work(oauthStore(tx))),
    storeFor: oauthStore,
    newId: () => uuidv7(),
    newSecret: () => randomBytes(32).toString('base64url'),
    now,
  });
}
