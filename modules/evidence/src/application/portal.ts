import type { NewEntry } from '@credalent/audit';
import type { Tx } from '@credalent/db';
import { EvidenceError } from '../domain/evidence.ts';
import { confirmedLoginOf } from '../domain/repository.ts';
import {
  answeredAll,
  answersFor,
  claimGroups,
  portalOpen,
  splitProfileAnswer,
  spreadAnswers,
  type PortalAnswer,
} from '../domain/request.ts';
import type { Ports } from './evidence.ts';
import type { PortalSubmissionStore } from './portalSubmissions.ts';
import { recordRequestOutcome, type EvidenceRequestView, type OutcomePorts } from './requests.ts';

/** What the portal page shows for one request, and nothing else: no recruiter, score or other candidate. */
export type PortalView = {
  jobTitle: string;
  /** The candidate's name as recorded; null for an applicant still unnamed. */
  candidateName: string | null;
  /**
   * The request's asks in its order, one per claim sentence (AIV-P1-172), each with the names of the competencies it
   * rests on (a competency the rubric no longer has is left out). An answer is given against `competencyId`, the
   * claim's first competency, and saved for all of them. The listed-profile item (AIV-P1-210), last when the request
   * has one, is `listedProfile`: keyed (`competencyId` and `itemId`) by its expansion id, with no names, and its claim
   * the GitHub login the CV lists.
   */
  items: { competencyId: string; itemId: string; names: string[]; claim: string; listedProfile: boolean }[];
  /** What the candidate saved so far. */
  answers: PortalAnswer[];
  /**
   * The request asks her to confirm the GitHub login her CV lists (AIV-P1-187), and the one she confirmed so far, or
   * null. It is her own claim: it never lifts the authorship cap.
   */
  confirmLogin: boolean;
  login: string | null;
  /**
   * Sent to the hiring team already (AIV-P1-042): the page then offers only "Delete what I sent", until the link
   * expires. With no answers left, what was sent has been deleted.
   */
  answered: boolean;
};

/** The request a live link opened, in its workspace's scoped transaction. */
export type PortalScope = { tx: Tx; workspaceId: string; request: EvidenceRequestView };

export type AnswerStore = {
  list(workspaceId: string, requestId: string): Promise<PortalAnswer[]>;
  /** Replaces every answer of the request with `answers`. */
  replace(workspaceId: string, requestId: string, answers: PortalAnswer[], at: Date): Promise<void>;
  /**
   * The listed-profile item's answer (AIV-P1-210), keyed by its expansion id, with no file; null when unanswered. Kept
   * apart from `list`, which the evidence ingest reads, so it is never read as evidence.
   */
  listedProfileAnswer(workspaceId: string, requestId: string): Promise<PortalAnswer | null>;
  /** Sets the listed-profile item's answer (null clears it); nothing for a request without the item. */
  setListedProfileAnswer(workspaceId: string, requestId: string, answer: PortalAnswer | null, at: Date): Promise<void>;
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
  /** Deletes the request's own `portal` uploads, blob and record, and returns how many there were (AIV-P1-042). */
  deletePortalFiles(tx: Tx, workspaceId: string, requestId: string): Promise<number>;
  submissionStoreFor(tx: Tx): Pick<PortalSubmissionStore, 'sourcesOf' | 'deleteSources'>;
  publishMappingRequested: Ports['publishMappingRequested'];
  /** Writes the entry in `tx` as the candidate: the last statement before commit (AGENTS.md 3.6). */
  audit(tx: Tx, workspaceId: string, candidateId: string, entry: NewEntry): Promise<void>;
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
    /**
     * 'answered': run `work` only for a request already answered, or answered and since closed by a person (its answers
     * turned into evidence), while its link has not expired (AIV-P1-042): a close never ends the right to deletion.
     */
    when: 'waiting' | 'answered' = 'waiting',
  ): Promise<{ value: T } | 'answered' | null> {
    const found = await p.findToken(p.hash(token));
    if (!found) return null;
    return p.inWorkspace(found.workspaceId, async (tx) => {
      // A suspended workspace takes no new work (AIV-P2-037): its links open nothing until it is reactivated.
      if (!(await p.workspaceActive(tx, found.workspaceId))) return null;
      const request = await p.requestStoreFor(tx).get(found.workspaceId, found.requestId, write);
      // portalOpen('sent', …) here asks only "is the link not expired".
      const answered = request?.status === 'answered' && portalOpen('sent', found.expiresAt, p.now());
      if (when === 'answered') {
        const sent = answered || (request?.status === 'closed' && !!request.ingestedAt);
        // SAFETY: only a request the candidate sent opens as sent; a waiting or never-answered one does not.
        return sent && portalOpen('sent', found.expiresAt, p.now())
          ? { value: await work({ tx, workspaceId: found.workspaceId, request }) }
          : null;
      }
      if (answered) return 'answered';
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

  async function viewOf(
    tx: Tx,
    request: EvidenceRequestView,
    answers: PortalAnswer[],
    answered = false,
  ): Promise<PortalView> {
    const { jobTitle, candidateName, competencyNames } = await p.describe(tx, request);
    const items = claimGroups(request.items).map(({ competencyIds, itemId, claim }) => ({
      competencyId: competencyIds[0] as string,
      itemId,
      names: competencyIds.flatMap((id) => competencyNames.get(id) ?? []),
      claim,
      listedProfile: false,
    }));
    const listed = request.listedProfile;
    if (listed)
      items.push({
        competencyId: listed.expansionId,
        itemId: listed.expansionId,
        names: [],
        claim: listed.login,
        listedProfile: true,
      });
    return {
      jobTitle,
      candidateName,
      items,
      answers,
      answered,
      confirmLogin: !!request.loginSourceId,
      login: request.confirmedLogin ?? null,
    };
  }

  /** Every saved answer of the request: the claim items' and the listed-profile item's. */
  async function answersOf(tx: Tx, workspaceId: string, requestId: string) {
    const store = p.answerStoreFor(tx);
    const profile = await store.listedProfileAnswer(workspaceId, requestId);
    return [...(await store.list(workspaceId, requestId)), ...(profile ? [profile] : [])];
  }

  /**
   * Answers that name only this request's items, with only its own clean uploads, split into the claim items' and the
   * listed-profile item's; null otherwise.
   */
  async function checked({ tx, workspaceId, request }: PortalScope, answers: PortalAnswer[]) {
    const split = splitProfileAnswer(request.listedProfile?.expansionId ?? null, answers);
    const kept = split && answersFor(request.items, spreadAnswers(request.items, split.claims));
    if (!split || !kept) return null;
    for (const { fileId } of kept)
      if (fileId !== null && !(await p.cleanPortalFile(tx, workspaceId, request.id, fileId))) return null;
    return { kept, profile: split.profile };
  }

  return {
    withToken,

    /**
     * The page for a live link; the first view of a sent request records it as opened. A request already answered opens
     * with `answered` (and only "Delete what I sent") while its link has not expired.
     */
    async openPortal(token: string): Promise<PortalView | null> {
      // shortcut: a mail client that fetches links to scan them also records "opened"; tell a person's view apart (a
      // script-run beacon) if the follow-up worker (AIV-P1-040) acts on it wrongly.
      const opened = await scoped(token, false, async ({ tx, workspaceId, request }) => {
        if (request.status === 'sent')
          await recordRequestOutcome(p, tx, workspaceId, request.id, 'opened').catch((error: unknown) => {
            // Another view recorded it first: the compare-and-set changed nothing, so there is nothing to undo.
            if (!(error instanceof EvidenceError && error.code === 'request_status')) throw error;
          });
        return viewOf(tx, request, await answersOf(tx, workspaceId, request.id));
      });
      if (opened && opened !== 'answered') return opened.value;
      // Sent already (answered, or since closed): the page as sent, or nothing for any other link.
      const sent = await scoped(
        token,
        false,
        async ({ tx, workspaceId, request }) => viewOf(tx, request, await answersOf(tx, workspaceId, request.id), true),
        'answered',
      );
      return sent === 'answered' ? null : (sent?.value ?? null);
    },

    /**
     * "Delete what I sent" (AIV-P1-042): the candidate's deletion request, through the link of an answered request while
     * it has not expired. Deletes the evidence made from the answers (sources, items and what cites them), the uploaded
     * files (blob and record) and the answers, asks for the candidate to be mapped and assessed again without them, and
     * audits the deletion as the candidate with counts only, never contents, last. Null for any other link; a second
     * request finds nothing left and changes and audits nothing.
     */
    // shortcut: earlier assessment results' cached explanations and suggested questions may still quote the deleted
    // submission until the candidate's data deletion (AIV-P3-014) clears the assessment module's copies.
    async deleteSubmission(token: string): Promise<'deleted' | null> {
      const done = await scoped(
        token,
        true,
        async ({ tx, workspaceId, request }) => {
          const store = p.submissionStoreFor(tx);
          const sources = await store.sourcesOf(workspaceId, request.id);
          const answers = await answersOf(tx, workspaceId, request.id);
          const otherRequestLines = await store.deleteSources(workspaceId, sources);
          const files = await p.deletePortalFiles(tx, workspaceId, request.id);
          // Nothing left (deleted already): nothing to change, re-assess or audit again.
          if (!sources.length && !files && !answers.length && !request.confirmedLogin) return 'deleted' as const;
          await p.answerStoreFor(tx).replace(workspaceId, request.id, [], p.now());
          await p.answerStoreFor(tx).setListedProfileAnswer(workspaceId, request.id, null, p.now());
          // The confirmed login is something she sent too (AIV-P1-187).
          await p.requestStoreFor(tx).setConfirmedLogin(workspaceId, request.id, null);
          const { candidateId, jobId } = request;
          // The listed-profile answer alone was never evidence (AIV-P1-210): nothing to map again.
          if (sources.length || files || request.items.length)
            await p.publishMappingRequested(tx, { workspaceId, candidateId, jobId }, p.now());
          await p.audit(tx, workspaceId, candidateId, {
            action: 'evidence_request.submission_deleted',
            subject: { type: 'evidence_request', id: request.id },
            after: { sources: sources.length, files, answers: answers.length, otherRequestLines },
          });
          return 'deleted' as const;
        },
        'answered',
      );
      return done === 'answered' ? null : (done?.value ?? null);
    },

    /**
     * Saves the answers against the link ("Save and finish later"), or with `send` sends them: then every item needs
     * a link, a file, a note (AIV-P1-286) or the interview choice (`incomplete` otherwise, and nothing is saved), and the request is
     * recorded as answered, so the link opens nothing after. `invalid` for an item or file that is not this request's,
     * or a GitHub login GitHub would refuse (AIV-P1-187: `login`, kept lower-cased; it also needs one to send);
     * `answered` when it was sent already, a second tab's send among them: nothing is overwritten.
     */
    async saveAnswers(
      token: string,
      answers: PortalAnswer[],
      send: boolean,
      login: string | null = null,
    ): Promise<SaveOutcome | null> {
      const saved = await scoped(token, true, async (scope): Promise<SaveOutcome> => {
        const done = await checked(scope, answers);
        if (!done) return 'invalid';
        const confirmed = login === null ? null : confirmedLoginOf(login);
        // SAFETY: a login GitHub would refuse, or one for a request that asks none, is never stored.
        if (login !== null && (confirmed === null || !scope.request.loginSourceId)) return 'invalid';
        const { kept, profile } = done;
        const listed = scope.request.listedProfile;
        const items = [...scope.request.items, ...(listed ? [{ competencyId: listed.expansionId }] : [])];
        if (send && !answeredAll(items, [...kept, ...(profile ? [profile] : [])])) return 'incomplete';
        if (send && scope.request.loginSourceId && confirmed === null) return 'incomplete';
        const store = p.answerStoreFor(scope.tx);
        await store.replace(scope.workspaceId, scope.request.id, kept, p.now());
        await store.setListedProfileAnswer(scope.workspaceId, scope.request.id, profile, p.now());
        await p.requestStoreFor(scope.tx).setConfirmedLogin(scope.workspaceId, scope.request.id, confirmed);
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
