import type { Tx } from '@credalent/db/client';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { GuideStore } from '../application/guide.ts';
import { guides, interview } from './schema.ts';

/** Interview guides (AIV-P2-003) over a workspace-scoped transaction: the workspace filter, then row-level security. */
export function guideStore(tx: Tx): GuideStore {
  return {
    async find(workspaceId, interviewId) {
      const [row] = await tx
        .select({ status: guides.status, gaps: guides.gaps, createdAt: guides.createdAt })
        .from(guides)
        .where(and(eq(guides.workspaceId, workspaceId), eq(guides.interviewId, interviewId)));
      return row ?? null;
    },
    async insert(row) {
      const stored = await tx.insert(guides).values(row).onConflictDoNothing().returning({ id: guides.interviewId });
      return stored.length === 1;
    },
    statuses(workspaceId, interviewIds) {
      return tx
        .select({ interviewId: guides.interviewId, status: guides.status })
        .from(guides)
        .where(and(eq(guides.workspaceId, workspaceId), inArray(guides.interviewId, [...interviewIds])));
    },
    async probes(workspaceId, candidateId, jobId) {
      const [row] = await tx
        .select({ gaps: guides.gaps })
        .from(guides)
        .innerJoin(interview, and(eq(interview.workspaceId, guides.workspaceId), eq(interview.id, guides.interviewId)))
        .where(
          and(
            eq(guides.workspaceId, workspaceId),
            eq(guides.status, 'ready'),
            eq(interview.candidateId, candidateId),
            eq(interview.jobId, jobId),
          ),
        )
        .orderBy(desc(guides.createdAt))
        .limit(1);
      return (row?.gaps ?? []).flatMap((g) => (g.probe ? [{ competencyId: g.competencyId, text: g.probe }] : []));
    },
  };
}
