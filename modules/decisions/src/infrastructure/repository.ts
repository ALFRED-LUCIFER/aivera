import type { Tx } from '@credalent/db/client';
import { and, asc, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import type { PackStore } from '../application/packs.ts';
import type { ShareStore } from '../application/shares.ts';
import { memberSummary as summaryRow } from '../domain/summary.ts';
import type { MemberFacts } from '../domain/facts.ts';
import {
  clientResponse,
  decision,
  hire,
  memberFacts,
  memberSummary,
  pack,
  packMember,
  packNote,
  packShare,
} from './schema.ts';

type FactsRow = typeof memberFacts.$inferSelect;

/** A stored row as the domain reads it; the salary's keys in `salarySchema` order, for `changedFields`. */
const factsOf = (r: FactsRow): MemberFacts & { candidateId: string } => ({
  candidateId: r.candidateId,
  notice: r.noticeDays,
  salary:
    r.salaryMinMinor === null || r.salaryMaxMinor === null || r.salaryCurrency === null
      ? null
      : { minMinor: r.salaryMinMinor, maxMinor: r.salaryMaxMinor, currency: r.salaryCurrency as 'AED' | 'SAR' },
  location: r.location,
  languages: r.languages,
  availability: r.availability,
});

/**
 * The decisions store over a workspace-scoped transaction. The `workspace_id` filter here is the first layer;
 * row-level security on the transaction's `app.workspace_id` is the second (ADR-005).
 * shortcut: only the demo seed's reset deletes here (`purgeSynthetic`; the app role cannot delete a member or a
 * decision), so a pack's rows, the scores and the decision note among them, outlive a candidate's erasure; AIV-P3-014
 * (delete my data) adds the erasure path.
 */
export function packStore(tx: Tx): PackStore {
  return {
    async insertPack(values) {
      await tx.insert(pack).values(values);
    },
    async purgeSynthetic(workspaceId) {
      const [row] = await tx.execute<{ purged: boolean }>(
        sql`select "decisions"."purge_synthetic_packs"(${workspaceId}::uuid) as purged`,
      );
      return row?.purged === true;
    },
    async findPack(workspaceId, packId, lock = false) {
      const query = tx
        .select()
        .from(pack)
        .where(and(eq(pack.workspaceId, workspaceId), eq(pack.id, packId)));
      const [row] = await (lock ? query.for('update') : query);
      return row ?? null;
    },
    async setStatus(workspaceId, packId, status) {
      await tx
        .update(pack)
        .set({ status })
        .where(and(eq(pack.workspaceId, workspaceId), eq(pack.id, packId)));
    },
    async insertMembers(members) {
      await tx.insert(packMember).values(members);
    },
    listMembers(workspaceId, packId) {
      return tx
        .select()
        .from(packMember)
        .where(and(eq(packMember.workspaceId, workspaceId), eq(packMember.packId, packId)))
        .orderBy(asc(packMember.position));
    },
    async insertDecisions(decisions) {
      await tx.insert(decision).values(decisions);
    },
    async listForJob(workspaceId, jobId) {
      const packs = await tx
        .select({ id: pack.id, name: pack.name, status: pack.status, preparedAt: pack.preparedAt })
        .from(pack)
        .where(and(eq(pack.workspaceId, workspaceId), eq(pack.jobId, jobId)))
        .orderBy(desc(pack.preparedAt), desc(pack.id));
      if (packs.length === 0) return [];
      const members = await tx
        .select({ packId: packMember.packId, candidateId: packMember.candidateId })
        .from(packMember)
        .where(
          and(
            eq(packMember.workspaceId, workspaceId),
            inArray(
              packMember.packId,
              packs.map((p) => p.id),
            ),
          ),
        )
        .orderBy(asc(packMember.position));
      return packs.map((p) => ({
        ...p,
        candidateIds: members.filter((m) => m.packId === p.id).map((m) => m.candidateId),
      }));
    },
    async listSummaries(workspaceId, packId) {
      const rows = await tx
        .select()
        .from(memberSummary)
        .where(and(eq(memberSummary.workspaceId, workspaceId), eq(memberSummary.packId, packId)));
      // Our own write, parsed again so a row that drifted from the schema fails loudly, not on the page.
      return rows.map((row) => ({ ...row, summary: row.summary && summaryRow.parse(row.summary) }));
    },
    async insertSummary(row) {
      await tx.insert(memberSummary).values(row).onConflictDoNothing();
    },
    async findNote(workspaceId, packId) {
      const [row] = await tx
        .select({ note: packNote.note })
        .from(packNote)
        .where(and(eq(packNote.workspaceId, workspaceId), eq(packNote.packId, packId)));
      return row ? row.note : null;
    },
    async saveNote({ workspaceId, packId, note, updatedBy, updatedAt }) {
      const values = { workspaceId, packId, note, updatedBy, updatedAt };
      await tx
        .insert(packNote)
        .values(values)
        .onConflictDoUpdate({ target: [packNote.workspaceId, packNote.packId], set: { note, updatedBy, updatedAt } });
    },
    async listFacts(workspaceId, packId) {
      const rows = await tx
        .select()
        .from(memberFacts)
        .where(and(eq(memberFacts.workspaceId, workspaceId), eq(memberFacts.packId, packId)));
      return rows.map(factsOf);
    },
    async saveFacts({ workspaceId, packId, candidateId, facts, updatedBy, updatedAt }) {
      const set = {
        noticeDays: facts.notice,
        salaryMinMinor: facts.salary?.minMinor ?? null,
        salaryMaxMinor: facts.salary?.maxMinor ?? null,
        salaryCurrency: facts.salary?.currency ?? null,
        location: facts.location,
        languages: facts.languages,
        availability: facts.availability,
        updatedBy,
        updatedAt,
      };
      await tx
        .insert(memberFacts)
        .values({ workspaceId, packId, candidateId, ...set })
        .onConflictDoUpdate({
          target: [memberFacts.workspaceId, memberFacts.packId, memberFacts.candidateId],
          set,
        });
    },
    async insertHire(values) {
      // The job's unique (one opening per job) or the pack's key: either way the job's hire is already recorded.
      const inserted = await tx.insert(hire).values(values).onConflictDoNothing().returning({ packId: hire.packId });
      return inserted.length > 0;
    },
    listHires(workspaceId, packId) {
      return tx
        .select()
        .from(hire)
        .where(and(eq(hire.workspaceId, workspaceId), eq(hire.packId, packId)))
        .orderBy(asc(hire.recordedAt));
    },
    listDecisions(workspaceId, packId) {
      return tx
        .select()
        .from(decision)
        .where(and(eq(decision.workspaceId, workspaceId), eq(decision.packId, packId)))
        .orderBy(asc(decision.candidateId));
    },
  };
}

const one = (workspaceId: string, shareId: string) =>
  and(eq(packShare.workspaceId, workspaceId), eq(packShare.id, shareId));

/** The client links of the workspace's packs (AIV-P2-013), over a workspace-scoped transaction; both layers as above. */
export function shareStore(tx: Tx): ShareStore {
  return {
    async insert(share) {
      await tx.insert(packShare).values(share);
    },
    async find(workspaceId, shareId, lock = false) {
      const query = tx.select().from(packShare).where(one(workspaceId, shareId));
      const [row] = await (lock ? query.for('update') : query);
      return row ?? null;
    },
    listForPack(workspaceId, packId) {
      return tx
        .select()
        .from(packShare)
        .where(and(eq(packShare.workspaceId, workspaceId), eq(packShare.packId, packId)))
        .orderBy(desc(packShare.sharedAt), desc(packShare.id));
    },
    async revoke(workspaceId, shareId, by, at) {
      await tx.update(packShare).set({ revokedAt: at, revokedBy: by }).where(one(workspaceId, shareId));
    },
    async markOpened(workspaceId, shareId, at) {
      await tx.update(packShare).set({ lastOpenedAt: at }).where(one(workspaceId, shareId));
    },
    listRemindable(workspaceId, at) {
      // Only the links that may still be due, so a reminded, answered or revoked link is not locked; reminderDue
      // (domain) decides each one.
      return tx
        .select()
        .from(packShare)
        .where(
          and(
            eq(packShare.workspaceId, workspaceId),
            eq(packShare.remind, true),
            gt(packShare.expiresAt, at),
            isNull(packShare.reminderSentAt),
            isNull(packShare.respondedAt),
            isNull(packShare.revokedAt),
          ),
        )
        .orderBy(asc(packShare.sharedAt))
        .for('update');
    },
    async markReminded(workspaceId, shareId, at) {
      await tx.update(packShare).set({ reminderSentAt: at }).where(one(workspaceId, shareId));
    },
    async markResponded(workspaceId, shareId, at) {
      await tx.update(packShare).set({ respondedAt: at }).where(one(workspaceId, shareId));
    },
    async insertResponses(workspaceId, shareId, responses) {
      await tx.insert(clientResponse).values(responses.map((r) => ({ workspaceId, shareId, ...r })));
    },
    async listSharedBy(workspaceId, userId) {
      const rows = await tx
        .select({ share: packShare, jobId: pack.jobId })
        .from(packShare)
        .innerJoin(pack, and(eq(pack.workspaceId, packShare.workspaceId), eq(pack.id, packShare.packId)))
        .where(and(eq(packShare.workspaceId, workspaceId), eq(packShare.sharedBy, userId)))
        .orderBy(desc(packShare.sharedAt), desc(packShare.id));
      return rows.map((r) => ({ ...r.share, jobId: r.jobId }));
    },
    listResponses(workspaceId, shareId) {
      return tx
        .select({
          candidateId: clientResponse.candidateId,
          choice: clientResponse.choice,
          feedback: clientResponse.feedback,
          willJoin: clientResponse.willJoin,
          times: clientResponse.times,
        })
        .from(clientResponse)
        .where(and(eq(clientResponse.workspaceId, workspaceId), eq(clientResponse.shareId, shareId)));
    },
  };
}
