import type { Tx } from '@credalent/db';
import { ForbiddenError, type WorkspaceContext } from '@credalent/workspaces';
import type { DecisionPack } from '../domain/pack.ts';
import type { Ports } from './packs.ts';

/** A pack as the cross-job Decision packs page lists it (AIV-P1-219): no candidate id, score or decision. */
export type WorkspacePack = Pick<DecisionPack, 'id' | 'jobId' | 'name' | 'status' | 'preparedAt'> & {
  members: number;
  /** Its client links by state at `now` (`shareState`: revoked wins over expired). */
  links: { active: number; expired: number; revoked: number };
};

type WorkspacePacksPorts = Pick<Ports, 'authorize' | 'job' | 'now'> & {
  /** Every pack of the workspace, newest first, in one query filtered by `workspaceId`. */
  listWorkspacePacks(tx: Tx, workspaceId: string, now: Date): Promise<WorkspacePack[]>;
};

export function workspacePacksUseCases(ports: WorkspacePacksPorts) {
  return {
    async listWorkspacePacks(ctx: WorkspaceContext): Promise<WorkspacePack[]> {
      // Mirrors pack.view's roles (workspaces permissions.ts): an interviewer is refused even with no pack to check.
      if (ctx.role === 'interviewer') throw new ForbiddenError();
      const packs = await ports.listWorkspacePacks(ctx.tx, ctx.workspaceId, ports.now());
      const visible = new Set<string>();
      // One after another: they share the request's one transaction.
      for (const jobId of new Set(packs.map((p) => p.jobId))) {
        // A job hidden from the context (a hiring owner not granted it) keeps its packs off the list.
        const job = await ports.job(ctx, jobId);
        if (!job) continue;
        // getJob and pack.view apply the same job scope, so a visible job passes; a refusal here is a real 403.
        await ports.authorize(ctx, 'pack.view', job);
        visible.add(jobId);
      }
      return packs.filter((p) => visible.has(p.jobId));
    },
  };
}
