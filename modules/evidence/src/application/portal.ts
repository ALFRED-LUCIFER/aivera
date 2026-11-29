import type { Tx } from '@credalent/db';
import { EvidenceError } from '../domain/evidence.ts';
import {
  answeredAll,
  answersFor,
  claimGroups,
  portalOpen,
  spreadAnswers,
  type PortalAnswer,
} from '../domain/request.ts';
import { recordRequestOutcome, type EvidenceRequestView, type OutcomePorts } from './requests.ts';

/** What the portal page shows for one request, and nothing else: no recruiter, score or other candidate. */
export type PortalView = {
  jobTitle: string;
  /** The candidate's name as recorded; null for an applicant still unnamed. */
  candidateName: string | null;
  /**
   * The request's asks in its order, one per claim sentence (AIV-P1-172), each with the names of the competencies it
   * rests on (a competency the rubric no longer has is left out). An answer is given against `competencyId`, the
   * claim's first competency, and saved for all of them.
   */
  items: { competencyId: string; itemId: string; names: string[]; claim: string }[];
  /** What the candidate saved so far. */
  answers: PortalAnswer[];
};

/** The request a live link opened, in its workspace's scoped transaction. */
export type PortalScope = { tx: Tx; workspaceId: string; request: EvidenceRequestView };

export type AnswerStore = {
  list(workspaceId: string, requestId: string): Promise<PortalAnswer[]>;
  /** Replaces every answer of the request with `answers`. */
  replace(workspaceId: string, requestId: string, answers: PortalAnswer[], at: Date): Promise<void>;
};

export type PortalPorts = OutcomePorts & {
  /** SHA-256 hex of a token, as `sendRequest` stored it. */
  hash(token: string): string;
  /** The link with this hash, read across workspaces as aivera_public (its hash, workspace, request, expiry only). */
  findToken(hash: string): Promise<{ workspaceId: string; requestId: string; expiresAt: Date } | null>;
  /** Runs `work` in the workspace's row-level security scope. */
  inWorkspace<T>(workspaceId: string, work: (tx: Tx) => Promise<T>): Promise<T>;
  answerStoreFor(tx: Tx): AnswerStore;
  /** True only for a clean `portal` file uploaded through this request's link. */
  cleanPortalFile(tx: Tx, workspaceId: string, requestId: string, fileId: string): Promise<boolean>;
  /** False for a workspace that takes no new work (suspended, pending, rejected), read as the system in `tx`. */
  workspaceActive(tx: Tx, workspaceId: string): Promise<boolean>;
  /** The job's title, the candidate's name and the job's competency names, read as the system in `tx`. */
  describe(
    tx: Tx,
    request: EvidenceRequestView,
  ): Promise<{ jobTitle: string; candidateName: string | null; competencyNames: Map<string, string> }>;
  now(): Date;
};

export type SaveOutcome = 'saved' | 'sent' | 'answered' | 'incomplete' | 'invalid';

/**
 * The candidate upload portal (AIV-P1-041). The token is the only credential: only its hash is looked up, and every
 * read and write after that runs in the token's workspace under row-level security. An unknown or expired link, or one
 * whose request no longer waits for an answer, opens nothing (null) and says nothing about why.
 */
export function portalUseCases(p: PortalPorts) {
  /**
   * The request a live link opens, in its workspace's scoped transaction; 'answered' when it was sent already. `write`
   * locks the request row, so a save waits for a send in flight and then sees it answered, never overwriting it.
   */
  async function scoped<T>(
    token: string,
    write: boolean,
    work: (scope: PortalScope) => Promise<T>,
  ): Promise<{ value: T } | 'answered' | null> {
    const found = await p.findToken(p.hash(token));
    if (!found) return null;
    return p.inWorkspace(found.workspaceId, async (tx) => {
      // A suspended workspace takes no new work (AIV-P2-037): its links open nothing until it is reactivated.
      if (!(await p.workspaceActive(tx, found.workspaceId))) return null;
      const request = await p.requestStoreFor(tx).get(found.workspaceId, found.requestId, write);
      // portalOpen('sent', …) here asks only "is the link not expired".
      if (request?.status === 'answered' && portalOpen('sent', found.expiresAt, p.now())) return 'answered';
      // SAFETY: an expired link, or a request answered, closed or never sent, opens nothing.
      if (!request || !portalOpen(request.status, found.expiresAt, p.now())) return null;
      return { value: await work({ tx, workspaceId: found.workspaceId, request }) };
    });
  }

  /** Runs `work` as a live link, with the request row locked (the web app's uploads, as the request). */
  async function withToken<T>(token: string, work: (scope: PortalScope) => Promise<T>): Promise<{ value: T } | null> {
    const done = await scoped(token, true, work);
    return done === 'answered' ? null : done;
  }

  async function viewOf(tx: Tx, request: EvidenceRequestView, answers: PortalAnswer[]): Promise<PortalView> {
    const { jobTitle, candidateName, competencyNames } = await p.describe(tx, request);
    const items = claimGroups(request.items).map(({ competencyIds, itemId, claim }) => ({
      competencyId: competencyIds[0] as string,
      itemId,
      names: competencyIds.flatMap((id) => competencyNames.get(id) ?? []),
      claim,
    }));
    return { jobTitle, candidateName, items, answers };
  }

  /** Answers that name only this request's items, with only its own clean uploads; null otherwise. */
  async function checked({ tx, workspaceId, request }: PortalScope, answers: PortalAnswer[]) {
    const kept = answersFor(request.items, spreadAnswers(request.items, answers));
    if (!kept) return null;
    for (const { fileId } of kept)
      if (fileId !== null && !(await p.cleanPortalFile(tx, workspaceId, request.id, fileId))) return null;
    return kept;
  }

  return {
    withToken,

    /** The page for a live link; the first view of a sent request records it as opened. */
    async openPortal(token: string): Promise<PortalView | null> {
      // shortcut: a mail client that fetches links to scan them also records "opened"; tell a person's view apart (a
      // script-run beacon) if the follow-up worker (AIV-P1-040) acts on it wrongly.
      const opened = await scoped(token, false, async ({ tx, workspaceId, request }) => {
        if (request.status === 'sent')
          await recordRequestOutcome(p, tx, workspaceId, request.id, 'opened').catch((error: unknown) => {
            // Another view recorded it first: the compare-and-set changed nothing, so there is nothing to undo.
            if (!(error instanceof EvidenceError && error.code === 'request_status')) throw error;
          });
        return viewOf(tx, request, await p.answerStoreFor(tx).list(workspaceId, request.id));
      });
      return opened === 'answered' ? null : (opened?.value ?? null);
    },

    /**
     * Saves the answers against the link ("Save and finish later"), or with `send` sends them: then every item needs
     * a link, a file or the interview choice (`incomplete` otherwise, and nothing is saved), and the request is
     * recorded as answered, so the link opens nothing after. `invalid` for an item or file that is not this request's;
     * `answered` when it was sent already, a second tab's send among them: nothing is overwritten.
     */
    async saveAnswers(token: string, answers: PortalAnswer[], send: boolean): Promise<SaveOutcome | null> {
      const saved = await scoped(token, true, async (scope): Promise<SaveOutcome> => {
        const kept = await checked(scope, answers);
        if (!kept) return 'invalid';
        if (send && !answeredAll(scope.request.items, kept)) return 'incomplete';
        await p.answerStoreFor(scope.tx).replace(scope.workspaceId, scope.request.id, kept, p.now());
        if (!send) return 'saved';
        await recordRequestOutcome(p, scope.tx, scope.workspaceId, scope.request.id, 'answered');
        return 'sent';
      });
      return saved === 'answered' ? 'answered' : (saved?.value ?? null);
    },

    /**
     * The page as the candidate will see it, for a person who may read the request (the caller authorised it): no
     * answers and no outcome recorded (AIV-P1-038, "See what Sara will see").
     */
    previewOf: (tx: Tx, request: EvidenceRequestView) => viewOf(tx, request, []),
  };
}
