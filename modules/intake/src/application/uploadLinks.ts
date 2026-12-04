import { createHash, randomBytes } from 'node:crypto';
import type { Tx } from '@credalent/db';
import type { Action, JobResource, WorkspaceContext } from '@credalent/workspaces';
import { IntakeError } from '../domain/application.ts';

// A recruiter's one-time CV upload link (AIV-P1-231, ADR-021 point 1): CVs go to Credalent through a page of its own,
// never through the chat. The link is bound to the member it was issued to, its workspace and its job, works for 30
// minutes, and is used once, by the transaction that confirms its first batch.

export const UPLOAD_LINK_TTL_MS = 30 * 60_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Only this hash of a link's token is stored, so a database read never yields a working link. */
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/**
 * The workspace a link was issued in, from its token, so the page can open that workspace's scoped transaction and
 * read the link under its row-level security; null for a token not shaped as one.
 */
export const uploadLinkWorkspace = (token: string): string | null => {
  const workspaceId = token.split('.', 1)[0] ?? '';
  return UUID.test(workspaceId) ? workspaceId : null;
};

export type UploadLinkRow = {
  id: string;
  workspaceId: string;
  userId: string;
  jobId: string;
  tokenHash: string;
  expiresAt: Date;
};

export type UploadLinkStore = {
  insert(link: UploadLinkRow): Promise<void>;
  /** The job of the member's link with this hash, unused and unexpired at `at`; null otherwise. */
  findOpen(workspaceId: string, match: { userId: string; tokenHash: string; at: Date }): Promise<string | null>;
  /** As `findOpen`, and marks it used in the same statement: of two concurrent calls only one gets the job. */
  use(workspaceId: string, match: { userId: string; tokenHash: string; at: Date }): Promise<string | null>;
};

export type UploadLinkPorts = {
  storeFor(tx: Tx): UploadLinkStore;
  authorize(ctx: WorkspaceContext, action: Action, resource?: JobResource): Promise<void>;
  jobResource(ctx: WorkspaceContext, jobId: string): Promise<JobResource | null>;
  newId(): string;
  now(): Date;
};

export function uploadLinkUseCases(p: UploadLinkPorts) {
  const match = (ctx: WorkspaceContext, token: string) => ({
    userId: ctx.userId,
    tokenHash: hashToken(token),
    at: p.now(),
  });
  return {
    async issueUploadLink(ctx: WorkspaceContext, jobId: string): Promise<{ token: string; expiresAt: Date }> {
      await p.authorize(ctx, 'candidate.create');
      const resource = await p.jobResource(ctx, jobId);
      if (!resource) throw new IntakeError('job_not_found');
      // `<workspace id>.<32 random bytes>`: unguessable, and the workspace lets the page read it under RLS (ADR-005).
      const token = `${ctx.workspaceId}.${randomBytes(32).toString('base64url')}`;
      const expiresAt = new Date(p.now().getTime() + UPLOAD_LINK_TTL_MS);
      await p.storeFor(ctx.tx).insert({
        id: p.newId(),
        workspaceId: ctx.workspaceId,
        userId: ctx.userId,
        jobId: resource.jobId,
        tokenHash: hashToken(token),
        expiresAt,
      });
      return { token, expiresAt };
    },
    openUploadLink: (ctx: WorkspaceContext, token: string): Promise<string | null> =>
      p.storeFor(ctx.tx).findOpen(ctx.workspaceId, match(ctx, token)),
    useUploadLink: (ctx: WorkspaceContext, token: string): Promise<string | null> =>
      p.storeFor(ctx.tx).use(ctx.workspaceId, match(ctx, token)),
  };
}
