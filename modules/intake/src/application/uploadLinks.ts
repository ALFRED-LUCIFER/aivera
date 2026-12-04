import { createHash, randomBytes } from 'node:crypto';
import type { Tx } from '@credalent/db';
import { ForbiddenError, type Action, type JobResource, type WorkspaceContext } from '@credalent/workspaces';
import { IntakeError } from '../domain/application.ts';

// A recruiter's one-time CV upload link (AIV-P1-231, ADR-021 point 1): CVs go to Credalent through a page of its own,
// never through the chat. The link is bound to the member it was issued to, its workspace and its job, works for 30
// minutes, and is used once, by the transaction that confirms its first batch. Its token is 32 random bytes, stored as
// its hash only: unguessable, and a database read never yields a working link (as invitations' tokens).

export const UPLOAD_LINK_TTL_MS = 30 * 60_000;

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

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
      const token = randomBytes(32).toString('base64url');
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
    async openUploadLink(ctx: WorkspaceContext, token: string): Promise<string | null> {
      // A member whose role no longer adds candidates reads the link as gone, not as a page that refuses on save.
      try {
        await p.authorize(ctx, 'candidate.create');
      } catch (error) {
        if (error instanceof ForbiddenError) return null;
        throw error;
      }
      return p.storeFor(ctx.tx).findOpen(ctx.workspaceId, match(ctx, token));
    },
    useUploadLink: (ctx: WorkspaceContext, token: string): Promise<string | null> =>
      p.storeFor(ctx.tx).use(ctx.workspaceId, match(ctx, token)),
  };
}
