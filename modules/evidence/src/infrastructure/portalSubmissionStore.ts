import type { Tx } from '@credalent/db/client';
import { and, desc, eq, exists, inArray, isNotNull, isNull, notExists, or, sql } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import type { PortalSubmissionStore } from '../application/portalSubmissions.ts';
import {
  comparison,
  competencyLink,
  documentRead,
  duplicateFlag,
  item,
  linkRead,
  portalSubmission,
  request,
  requestAnswer,
  requestItem,
  source,
  sourceNote,
} from './schema.ts';

/** Portal submissions (AIV-P1-042) over a workspace-scoped transaction; filtered by `workspaceId`, RLS the second layer. */
export function portalSubmissionStore(tx: Tx): PortalSubmissionStore {
  const pendingRead = (table: typeof documentRead | typeof linkRead) =>
    tx
      .select({ one: sql`1` })
      .from(portalSubmission)
      .innerJoin(
        table,
        and(eq(table.workspaceId, portalSubmission.workspaceId), eq(table.sourceId, portalSubmission.sourceId)),
      )
      .where(
        and(
          eq(portalSubmission.workspaceId, request.workspaceId),
          eq(portalSubmission.requestId, request.id),
          eq(table.status, 'pending'),
        ),
      );
  return {
    async insert(rows) {
      if (rows.length) await tx.insert(portalSubmission).values(rows).onConflictDoNothing();
    },
    async sourcesOf(workspaceId, requestId) {
      const rows = await tx
        .selectDistinct({ sourceId: portalSubmission.sourceId })
        .from(portalSubmission)
        .where(and(eq(portalSubmission.workspaceId, workspaceId), eq(portalSubmission.requestId, requestId)));
      return rows.map((r) => r.sourceId);
    },
    async deleteSources(workspaceId, sourceIds) {
      if (!sourceIds.length) return 0;
      let otherRequestLines = 0;
      const inWorkspace = (t: { workspaceId: PgColumn }) => eq(t.workspaceId, workspaceId);
      const items = (
        await tx
          .select({ id: item.id })
          .from(item)
          .where(and(inWorkspace(item), inArray(item.sourceId, sourceIds)))
      ).map((r) => r.id);
      if (items.length) {
        await tx
          .delete(comparison)
          .where(
            and(inWorkspace(comparison), or(inArray(comparison.itemId, items), inArray(comparison.otherItemId, items))),
          );
        await tx.delete(competencyLink).where(and(inWorkspace(competencyLink), inArray(competencyLink.itemId, items)));
        // A later request asking about a mapped line of this submission quotes it: it goes too (its answers cascade).
        otherRequestLines = (
          await tx
            .delete(requestItem)
            .where(and(inWorkspace(requestItem), inArray(requestItem.itemId, items)))
            .returning({ requestId: requestItem.requestId })
        ).length;
      }
      await tx
        .delete(duplicateFlag)
        .where(
          and(
            inWorkspace(duplicateFlag),
            or(inArray(duplicateFlag.sourceId, sourceIds), inArray(duplicateFlag.otherSourceId, sourceIds)),
          ),
        );
      await tx.delete(sourceNote).where(and(inWorkspace(sourceNote), inArray(sourceNote.sourceId, sourceIds)));
      await tx.delete(documentRead).where(and(inWorkspace(documentRead), inArray(documentRead.sourceId, sourceIds)));
      await tx.delete(linkRead).where(and(inWorkspace(linkRead), inArray(linkRead.sourceId, sourceIds)));
      await tx.delete(item).where(and(inWorkspace(item), inArray(item.sourceId, sourceIds)));
      // Its portal_submission rows cascade.
      await tx.delete(source).where(and(inWorkspace(source), inArray(source.id, sourceIds)));
      return otherRequestLines;
    },
    async markIngested(workspaceId, requestId, at) {
      const changed = await tx
        .update(request)
        .set({ ingestedAt: at })
        .where(and(eq(request.workspaceId, workspaceId), eq(request.id, requestId), isNull(request.ingestedAt)))
        .returning({ id: request.id });
      return changed.length === 1;
    },
    async synthetic(workspaceId, requestId) {
      const [row] = await tx
        .select({ all: sql<boolean | null>`bool_and(${item.synthetic})` })
        .from(requestItem)
        .innerJoin(item, and(eq(item.workspaceId, requestItem.workspaceId), eq(item.id, requestItem.itemId)))
        .where(and(eq(requestItem.workspaceId, workspaceId), eq(requestItem.requestId, requestId)));
      // No claim left to read (a request for the listed profile only, AIV-P1-210, never reaches here: the ingest stops
      // first): marked synthetic, so it is never taken for real data.
      return row?.all ?? true;
    },
    async scope(workspaceId, candidateId, jobId) {
      const requested = new Map<string, Set<string>>();
      const rows = await tx
        .select({ sourceId: portalSubmission.sourceId, competencyId: portalSubmission.competencyId })
        .from(portalSubmission)
        .where(and(eq(portalSubmission.workspaceId, workspaceId), eq(portalSubmission.candidateId, candidateId)));
      for (const { sourceId, competencyId } of rows)
        requested.set(sourceId, (requested.get(sourceId) ?? new Set()).add(competencyId));
      const deferred = await tx
        .select({ competencyId: requestAnswer.competencyId })
        .from(requestAnswer)
        .innerJoin(
          request,
          and(eq(request.workspaceId, requestAnswer.workspaceId), eq(request.id, requestAnswer.requestId)),
        )
        .where(
          and(
            eq(requestAnswer.workspaceId, workspaceId),
            eq(requestAnswer.interview, true),
            eq(request.candidateId, candidateId),
            eq(request.jobId, jobId),
            inArray(request.status, ['answered', 'closed']),
            isNotNull(request.ingestedAt),
          ),
        );
      return { requested, deferred: new Set(deferred.map((r) => r.competencyId)) };
    },
    // shortcut: a request that asked only for the listed profile (AIV-P1-210) has no request_answer row, so once answered
    // it is not listed here; list it when AIV-P1-042's follow-up (#106) reads the submitted repository.
    async answered(workspaceId, requestedBy) {
      const rows = await tx
        .select({
          requestId: request.id,
          candidateId: request.candidateId,
          jobId: request.jobId,
          ingestedAt: request.ingestedAt,
        })
        .from(request)
        .where(
          and(
            eq(request.workspaceId, workspaceId),
            eq(request.requestedBy, requestedBy),
            eq(request.status, 'answered'),
            isNotNull(request.ingestedAt),
            exists(
              tx
                .select({ one: sql`1` })
                .from(requestAnswer)
                .where(
                  and(eq(requestAnswer.workspaceId, request.workspaceId), eq(requestAnswer.requestId, request.id)),
                ),
            ),
            notExists(pendingRead(documentRead)),
            notExists(pendingRead(linkRead)),
          ),
        )
        .orderBy(desc(request.ingestedAt));
      return rows.flatMap((r) => (r.ingestedAt ? [{ ...r, ingestedAt: r.ingestedAt }] : []));
    },
  };
}
