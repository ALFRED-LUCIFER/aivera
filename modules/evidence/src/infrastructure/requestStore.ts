import { DbQueryError, type Tx } from '@credalent/db/client';
import { and, asc, eq, inArray, isNotNull, isNull, ne, or } from 'drizzle-orm';
import { EvidenceError } from '../domain/evidence.ts';
import { WAITING } from '../domain/request.ts';
import { heldByLoginCap } from '../domain/repository.ts';
import type { AnswerStore } from '../application/portal.ts';
import type { RequestStore } from '../application/requests.ts';
import {
  portalToken,
  profileExpansion,
  repositoryRead,
  request,
  requestAnswer,
  requestItem,
  requestProfileItem,
} from './schema.ts';

/**
 * The evidence request store over a workspace-scoped transaction. The `workspace_id` filter here is the first layer;
 * row-level security on the transaction's `app.workspace_id` is the second (ADR-005).
 */
export function requestStore(tx: Tx): RequestStore {
  const withItems = async (row: typeof request.$inferSelect) => {
    const items = await tx
      .select({ competencyId: requestItem.competencyId, itemId: requestItem.itemId, claim: requestItem.claim })
      .from(requestItem)
      .where(and(eq(requestItem.workspaceId, row.workspaceId), eq(requestItem.requestId, row.id)))
      .orderBy(asc(requestItem.competencyId));
    const [listedProfile] = await tx
      .select({ expansionId: requestProfileItem.expansionId, login: profileExpansion.login })
      .from(requestProfileItem)
      .innerJoin(
        profileExpansion,
        and(
          eq(profileExpansion.workspaceId, requestProfileItem.workspaceId),
          eq(profileExpansion.id, requestProfileItem.expansionId),
        ),
      )
      .where(and(eq(requestProfileItem.workspaceId, row.workspaceId), eq(requestProfileItem.requestId, row.id)));
    return { ...row, items, listedProfile: listedProfile ?? null };
  };
  return {
    async insert(row, items, expansionId) {
      // The partial unique index keeps one open request per candidate and job, even when two drafts race.
      await tx
        .insert(request)
        .values(row)
        .catch((error: unknown) => {
          if (error instanceof DbQueryError && error.constraint === 'request_open_key')
            throw new EvidenceError('open_request');
          throw error;
        });
      if (items.length > 0)
        await tx
          .insert(requestItem)
          .values(items.map((i) => ({ ...i, workspaceId: row.workspaceId, requestId: row.id })));
      if (expansionId !== null)
        await tx.insert(requestProfileItem).values({ workspaceId: row.workspaceId, requestId: row.id, expansionId });
    },
    async removeListedProfile(workspaceId, requestId) {
      await tx
        .delete(requestProfileItem)
        .where(and(eq(requestProfileItem.workspaceId, workspaceId), eq(requestProfileItem.requestId, requestId)));
    },
    async get(workspaceId, requestId, forUpdate) {
      const query = tx
        .select()
        .from(request)
        .where(and(eq(request.workspaceId, workspaceId), eq(request.id, requestId)));
      const [row] = forUpdate ? await query.for('update') : await query;
      return row ? withItems(row) : null;
    },
    async getOpen(workspaceId, candidateId, jobId) {
      // The partial unique index `request_open_key` keeps at most one.
      const [row] = await tx
        .select()
        .from(request)
        .where(
          and(
            eq(request.workspaceId, workspaceId),
            eq(request.candidateId, candidateId),
            eq(request.jobId, jobId),
            ne(request.status, 'closed'),
          ),
        );
      return row ? withItems(row) : null;
    },
    openForJob: (workspaceId, jobId) =>
      tx
        .select({
          candidateId: request.candidateId,
          status: request.status,
          sentAt: request.sentAt,
          followUpsSent: request.followUpsSent,
        })
        .from(request)
        .where(and(eq(request.workspaceId, workspaceId), eq(request.jobId, jobId), ne(request.status, 'closed'))),
    async loginCappedSource(workspaceId, candidateId) {
      const reads = await tx
        .select()
        .from(repositoryRead)
        .where(and(eq(repositoryRead.workspaceId, workspaceId), eq(repositoryRead.candidateId, candidateId)))
        .orderBy(asc(repositoryRead.url));
      const held = reads.find((r) =>
        heldByLoginCap({
          ...r,
          authorship:
            r.totalCommits === null || r.authoredCommits === null
              ? null
              : {
                  totalCommits: r.totalCommits,
                  authoredCommits: r.authoredCommits,
                  generatedOnlyCommits: r.generatedOnlyCommits ?? 0,
                  generatedChecked: r.generatedChecked ?? 0,
                  truncated: r.commitsTruncated ?? false,
                },
        }),
      );
      return held?.sourceId ?? null;
    },
    async setConfirmedLogin(workspaceId, requestId, login) {
      await tx
        .update(request)
        .set({ confirmedLogin: login })
        .where(and(eq(request.workspaceId, workspaceId), eq(request.id, requestId), isNotNull(request.loginSourceId)));
    },
    async setEmailMessage(workspaceId, requestId, messageId) {
      await tx
        .update(request)
        .set({ emailMessageId: messageId })
        .where(and(eq(request.workspaceId, workspaceId), eq(request.id, requestId)));
    },
    // shortcut: a request sent before migration 0045 has no email_message_id, so its failure is never recorded; none
    // was sent in the pilot before it, so nothing to backfill.
    async markNotDelivered(workspaceId, requestId, messageId, failure, at) {
      const changed = await tx
        .update(request)
        .set({ deliveryFailure: failure, deliveryFailedAt: at })
        .where(
          and(
            eq(request.workspaceId, workspaceId),
            eq(request.id, requestId),
            eq(request.emailMessageId, messageId),
            eq(request.status, 'sent'),
            isNull(request.deliveryFailedAt),
          ),
        )
        .returning({ id: request.id });
      return changed.length === 1;
    },
    async clearNotDelivered(workspaceId, requestId) {
      // Compare-and-set: a racing second resend waits on the row lock, then finds no failure and changes nothing.
      const changed = await tx
        .update(request)
        .set({ deliveryFailure: null, deliveryFailedAt: null })
        .where(
          and(eq(request.workspaceId, workspaceId), eq(request.id, requestId), isNotNull(request.deliveryFailedAt)),
        )
        .returning({ id: request.id });
      return changed.length === 1;
    },
    async listUndelivered(workspaceId) {
      const rows = await tx
        .select({
          requestId: request.id,
          candidateId: request.candidateId,
          jobId: request.jobId,
          failure: request.deliveryFailure,
          failedAt: request.deliveryFailedAt,
          message: request.message,
        })
        .from(request)
        .where(
          and(eq(request.workspaceId, workspaceId), eq(request.status, 'sent'), isNotNull(request.deliveryFailedAt)),
        )
        .orderBy(asc(request.deliveryFailedAt));
      // request_delivery_check keeps failure and time together, and a sent request always has its message.
      return rows.flatMap((r) =>
        r.failure && r.failedAt && r.message !== null
          ? [{ ...r, failure: r.failure, failedAt: r.failedAt, message: r.message }]
          : [],
      );
    },
    async setMessage(workspaceId, requestId, message) {
      const changed = await tx
        .update(request)
        .set({ message })
        .where(and(eq(request.workspaceId, workspaceId), eq(request.id, requestId), eq(request.status, 'draft')))
        .returning({ id: request.id });
      return changed.length === 1;
    },
    async setStatus(workspaceId, requestId, from, to, sent) {
      // Compare-and-set: the move applies only if the status is still `from`, so racing moves cannot skip the table.
      const changed = await tx
        .update(request)
        .set({ status: to, ...sent })
        .where(and(eq(request.workspaceId, workspaceId), eq(request.id, requestId), eq(request.status, from)))
        .returning({ id: request.id });
      return changed.length === 1;
    },
    async markFollowUp(workspaceId, requestId, slot) {
      // Compare-and-set on the count: of two deliveries of one slot only one moves it; the check caps it at the policy.
      const changed = await tx
        .update(request)
        .set({ followUpsSent: slot })
        .where(
          and(
            eq(request.workspaceId, workspaceId),
            eq(request.id, requestId),
            eq(request.followUpsSent, slot - 1),
            inArray(request.status, WAITING),
          ),
        )
        .returning({ id: request.id });
      return changed.length === 1;
    },
    async insertToken(workspaceId, requestId, tokenHash, expiresAt, createdAt) {
      await tx.insert(portalToken).values({ workspaceId, requestId, tokenHash, expiresAt, createdAt });
    },
    async tokenHash(workspaceId, requestId) {
      const [row] = await tx
        .select({ tokenHash: portalToken.tokenHash })
        .from(portalToken)
        .where(and(eq(portalToken.workspaceId, workspaceId), eq(portalToken.requestId, requestId)));
      return row?.tokenHash ?? null;
    },
    async replaceToken(workspaceId, requestId, fromHash, tokenHash, expiresAt, createdAt) {
      // Compare-and-set on the current hash: of two racing reissues only one replaces it; the old hash opens nothing.
      const changed = await tx
        .update(portalToken)
        .set({ tokenHash, expiresAt, createdAt })
        .where(
          and(
            eq(portalToken.workspaceId, workspaceId),
            eq(portalToken.requestId, requestId),
            eq(portalToken.tokenHash, fromHash),
          ),
        )
        .returning({ requestId: portalToken.requestId });
      return changed.length === 1;
    },
  };
}

const answersOf = (workspaceId: string, requestId: string) =>
  and(eq(requestAnswer.workspaceId, workspaceId), eq(requestAnswer.requestId, requestId));

/** The portal's answers over a workspace-scoped transaction; filtered by `workspaceId`, with RLS the second layer. */
export function answerStore(tx: Tx): AnswerStore {
  return {
    list: (workspaceId, requestId) =>
      tx
        .select({
          competencyId: requestAnswer.competencyId,
          link: requestAnswer.link,
          fileId: requestAnswer.fileId,
          interview: requestAnswer.interview,
          note: requestAnswer.note,
        })
        .from(requestAnswer)
        .where(answersOf(workspaceId, requestId))
        .orderBy(asc(requestAnswer.competencyId)),
    async replace(workspaceId, requestId, answers, at) {
      await tx.delete(requestAnswer).where(answersOf(workspaceId, requestId));
      if (answers.length > 0)
        await tx.insert(requestAnswer).values(answers.map((a) => ({ ...a, workspaceId, requestId, updatedAt: at })));
    },
    async listedProfileAnswer(workspaceId, requestId) {
      const [row] = await tx
        .select({
          competencyId: requestProfileItem.expansionId,
          link: requestProfileItem.link,
          interview: requestProfileItem.interview,
        })
        .from(requestProfileItem)
        .where(
          and(
            eq(requestProfileItem.workspaceId, workspaceId),
            eq(requestProfileItem.requestId, requestId),
            or(isNotNull(requestProfileItem.link), eq(requestProfileItem.interview, true)),
          ),
        );
      return row ? { ...row, fileId: null } : null;
    },
    async setListedProfileAnswer(workspaceId, requestId, answer, at) {
      await tx
        .update(requestProfileItem)
        .set({ link: answer?.link ?? null, interview: answer?.interview ?? false, updatedAt: at })
        .where(and(eq(requestProfileItem.workspaceId, workspaceId), eq(requestProfileItem.requestId, requestId)));
    },
  };
}
