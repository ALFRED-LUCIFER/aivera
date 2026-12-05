import type { Tx } from '@credalent/db';
import type { WorkspaceContext } from '@credalent/workspaces';
import { notesOf, submissionsOf } from '../domain/request.ts';
import { queueDocumentRead, type DocumentPorts } from './documentRead.ts';
import type { Ports } from './evidence.ts';
import { queueLinkRead, type LinkPorts } from './linkRead.ts';
import type { AnswerStore } from './portal.ts';
import type { RequestStore } from './requests.ts';

/** How a citation names what the candidate sent: never their words or the file's name, which could name them. */
export const PORTAL_SOURCE_LABEL = 'Sent for the evidence request';

/** What a note the candidate wrote on the portal cannot show (AIV-P1-286). */
export const NOTE_LIMIT = 'The candidate’s own account: there is nothing to inspect behind it yet.';

/** A request whose answers have been turned into evidence and read, for My desk (AIV-P1-042). */
export type AnsweredRequest = { requestId: string; candidateId: string; jobId: string; ingestedAt: Date };

/** Over one workspace-scoped transaction; every method filters by `workspaceId`. */
export type PortalSubmissionStore = {
  insert(
    rows: { workspaceId: string; requestId: string; sourceId: string; candidateId: string; competencyId: string }[],
  ): Promise<void>;
  /** The sources made from the request's answers. */
  sourcesOf(workspaceId: string, requestId: string): Promise<string[]>;
  /**
   * Deletes the sources, their items and every row that cites them (reads, notes, flags, links, comparisons, and a
   * later request's line quoting one of their mapped items); returns how many such request lines went.
   */
  deleteSources(workspaceId: string, sourceIds: string[]): Promise<number>;
  /** Stamps the request as turned into evidence; false when it was already (a second delivery does nothing). */
  markIngested(workspaceId: string, requestId: string, at: Date): Promise<boolean>;
  /** True when every claim the request asks about is synthetic, so its sources are marked synthetic too. */
  synthetic(workspaceId: string, requestId: string): Promise<boolean>;
  /**
   * For mapping the candidate for the job: each portal source's requested competencies, and the competencies the
   * candidate chose to walk through in the interview on an answered (or since closed) request that was turned into evidence.
   */
  scope(
    workspaceId: string,
    candidateId: string,
    jobId: string,
  ): Promise<{ requested: Map<string, Set<string>>; deferred: Set<string> }>;
  /**
   * Answered requests `requestedBy` sent, turned into evidence, with answers left (none after a deletion) and no read of
   * theirs still to run; newest first.
   */
  answered(workspaceId: string, requestedBy: string): Promise<AnsweredRequest[]>;
};

export type IngestPorts = Pick<Ports, 'storeFor' | 'publishMappingRequested' | 'newId' | 'now'> &
  Pick<DocumentPorts, 'documentStoreFor' | 'publishReadRequested'> &
  Pick<LinkPorts, 'linkStoreFor' | 'publishLinkReadRequested'> & {
    requestStoreFor(tx: Tx): Pick<RequestStore, 'get'>;
    answerStoreFor(tx: Tx): Pick<AnswerStore, 'list'>;
    submissionStoreFor(tx: Tx): PortalSubmissionStore;
  };

/**
 * The worker job `evidence.request.answered` (AIV-P1-042), on `EvidenceRequestAnswered.v1`: each file the candidate
 * sent becomes a `portal_submission` source read by `evidence.document.read` once its malware scan is clean (an infected
 * one is never read), and each link one read by `evidence.link.read`; mapping then links each only to the competencies
 * its ask named. A note (AIV-P1-286) becomes a source with one claim item and no read, mapped at once with the
 * "I cannot share this" answers, which map as "To check in interview". Submitted work stays
 * Candidate-submitted: nothing here corroborates it (AIV-P1-029). Runs once per request; the request row is locked,
 * so it waits for a deletion in flight and then finds nothing to read.
 */
// shortcut: a link the candidate already gave elsewhere (a CV link read before, or sent for an earlier request) is not
// read again or tied to this ask; it maps as it did, and deleting the earlier request's submission removes it. Tie it to
// each ask if pilot recruiters expect it under the requested competency only.
export async function ingestAnswered(
  ports: IngestPorts,
  tx: Tx,
  workspaceId: string,
  requestId: string,
): Promise<{ sources: number; deferred: number } | null> {
  const request = await ports.requestStoreFor(tx).get(workspaceId, requestId, true);
  // Only this event runs it, so the request was answered; a person may have closed it since, and it is read anyway.
  if (request?.status !== 'answered' && request?.status !== 'closed') return null;
  const store = ports.submissionStoreFor(tx);
  if (!(await store.markIngested(workspaceId, requestId, ports.now()))) return null;
  // SAFETY: a request asking only for the listed profile (AIV-P1-210) has nothing to read or map: its answer is never
  // evidence (it is not in `list` either), so it counts zero and nothing is re-assessed.
  if (request.items.length === 0) return { sources: 0, deferred: 0 };
  const { candidateId, jobId } = request;
  const answers = await ports.answerStoreFor(tx).list(workspaceId, requestId);
  const { sent, deferred } = submissionsOf(answers);
  const base = { candidateId, label: PORTAL_SOURCE_LABEL, synthetic: await store.synthetic(workspaceId, requestId) };
  let sources = 0;
  for (const submission of sent) {
    const sourceId =
      submission.fileId !== null
        ? (
            await queueDocumentRead(ports, tx, workspaceId, {
              ...base,
              fileId: submission.fileId,
              kind: 'portal_submission',
            })
          ).sourceId
        : await queueLinkRead(ports, tx, workspaceId, {
            ...base,
            url: submission.link,
            kind: 'portal_submission',
          }).then((r) => (r.queued ? r.sourceId : null));
    if (sourceId === null) continue;
    sources++;
    await store.insert(
      submission.competencyIds.map((competencyId) => ({ workspaceId, requestId, sourceId, candidateId, competencyId })),
    );
  }
  // A note is the candidate's word with nothing to inspect (AGENTS.md 1.6): stored as written, with no read, as one
  // claim item. SAFETY: the mapping keeps every link from it a claim whatever the model says, and never an origin that
  // corroborates (`claimOnly`, domain/mapping.ts guardLinks), so it counts zero in the backed score.
  const notes = notesOf(answers);
  for (const { note, competencyIds } of notes) {
    const createdAt = ports.now();
    const sourceId = ports.newId();
    const common = { workspaceId, candidateId, synthetic: base.synthetic, createdAt };
    await ports.storeFor(tx).insert(
      {
        ...common,
        id: sourceId,
        kind: 'portal_submission',
        label: PORTAL_SOURCE_LABEL,
        url: null,
        blobFileId: null,
        capturedAt: createdAt,
        checkedAt: null,
        checkMethod: null,
        textFingerprint: null,
      },
      [
        {
          ...common,
          id: ports.newId(),
          sourceId,
          excerpt: note,
          excerptSpan: null,
          provenance: 'claim',
          strength: 'claim',
          limit: NOTE_LIMIT,
        },
      ],
      [],
    );
    await store.insert(
      competencyIds.map((competencyId) => ({ workspaceId, requestId, sourceId, candidateId, competencyId })),
    );
  }
  // A read's EvidenceRecorded.v1 maps the candidate again; with nothing to read, the notes and interview choices are
  // mapped now.
  if (deferred.length || notes.length || !sources)
    await ports.publishMappingRequested(tx, { workspaceId, candidateId, jobId }, ports.now());
  return { sources: sources + notes.length, deferred: deferred.length };
}

export function portalSubmissionUseCases(
  p: Pick<Ports, 'authorize'> & { submissionStoreFor(tx: Tx): PortalSubmissionStore },
) {
  return {
    /**
     * My desk's "answered your evidence request" items (AIV-P1-042): the member's own answered requests whose answers
     * have been read. Admins and recruiters, as every request is.
     */
    async listAnsweredRequests(ctx: WorkspaceContext): Promise<AnsweredRequest[]> {
      await p.authorize(ctx, 'candidate.create');
      return p.submissionStoreFor(ctx.tx).answered(ctx.workspaceId, ctx.userId);
    },
  };
}
