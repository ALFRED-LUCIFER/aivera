import { recordFallback } from '@credalent/ai';
import type { Tx } from '@credalent/db';
import type { Action, InWorkspace, WorkspaceContext } from '@credalent/workspaces';
import type { NewEntry } from '@credalent/audit';
import { EvidenceError } from '../domain/evidence.ts';
import {
  canMove,
  DEFAULT_FOLLOW_UP,
  claimGroups,
  openClaims,
  PORTAL_TOKEN_DAYS,
  REISSUABLE,
  type FollowUpPolicy,
  type DeliveryFailure,
  type ListedProfileItem,
  type OpenClaim,
  type RequestChannel,
  type RequestStatus,
} from '../domain/request.ts';
import type { EvidenceStore } from './evidence.ts';
import type { MappingStore } from './mapping.ts';
import { listedProfileClaims, type ProfileExpansionStore } from './profileExpansion.ts';

export type EvidenceRequest = {
  id: string;
  workspaceId: string;
  candidateId: string;
  jobId: string;
  requestedBy: string;
  message: string | null;
  status: RequestStatus;
  followUpAfterDays: number;
  followUpMaxCount: number;
  /** Automatic reminders sent so far (AIV-P1-040). */
  followUpsSent: number;
  sentAt: Date | null;
  /** How it was sent: `email` until then. */
  sentChannel: RequestChannel;
  createdAt: Date;
  /** When the worker turned the sent answers into evidence (AIV-P1-042); null or absent before. */
  ingestedAt?: Date | null;
  /** Its latest email was not delivered (AIV-P1-170), and when; null or absent while none failed. */
  deliveryFailure?: DeliveryFailure | null;
  deliveryFailedAt?: Date | null;
  /**
   * The CV-profile repository whose GitHub login the request asks the candidate to confirm (AIV-P1-187), and the login
   * she confirmed on the upload page: her own claim, shown as candidate-confirmed; the authorship cap stays.
   */
  loginSourceId?: string | null;
  confirmedLogin?: string | null;
};

/** A sent request whose email was not delivered (AIV-P1-170), for My desk: ids, the failure and the message sent. */
export type UndeliveredRequest = {
  requestId: string;
  candidateId: string;
  jobId: string;
  failure: DeliveryFailure;
  failedAt: Date;
  /** The message as the candidate was sent it. */
  message: string;
};

/** EmailNotDelivered.v1 as the evidence module reads it (the notifications module's event, passed in by the worker). */
export type NotDelivered = { messageId: string; causedBy: string; template: string; status: DeliveryFailure };

/** A request with its claim items and, when it asks for one, its listed-profile item (AIV-P1-210). */
export type EvidenceRequestView = EvidenceRequest & { items: OpenClaim[]; listedProfile: ListedProfileItem | null };

/**
 * Where a candidate's open request for a job stands (AIV-P1-105): ids, status, send time and the automatic reminders
 * sent (My desk's "Reminded automatically twice", AIV-P2-017) only.
 */
export type OpenRequestStatus = Pick<EvidenceRequest, 'candidateId' | 'status' | 'sentAt' | 'followUpsSent'>;

/** One request item as `evidence.draftRequest` reads it: its claim and, when the mapping named one, what would show it. */
export type DraftSource = { itemId: string; text: string };

/** What the model wrote for a draft (AIV-P1-038): one phrase per item, in the items' order, and two or three examples. */
export type DraftedAsks = { phrases: string[]; examples: string[] };

/**
 * A draft request and its message's parts: `drafted` null when the template stands in (no model, a refusal, a
 * rejected answer) or a message is already saved on the draft, which is then the message.
 */
export type RequestDraft = { request: EvidenceRequestView; drafted: DraftedAsks | null };

/** A sent request and its portal token, returned once (only its SHA-256 is stored). */
export type SentRequest = { request: EvidenceRequestView; portalToken: string };
/** Queues the candidate's email for a sent request, in the send's transaction; the notifications module's message id. */
export type QueueRequestEmail = (sent: SentRequest) => Promise<{ messageId: string }>;
/**
 * One draft a person sends: the message they confirmed, their follow-up choice, and how: its email queued by Credalent,
 * or a link the person copies and sends themselves (AIV-P1-204), which queues nothing and is never followed up.
 */
export type RequestSend = {
  requestId: string;
  message: string;
  followUp: boolean;
  /** The person left the listed-profile item out (AIV-P1-210): it is removed before the send. */
  withoutListedProfile?: boolean;
  /** The assistant and MCP tool the send came through (AIV-P1-235), recorded on its audit entry as `via: connector`. */
  connector?: { client: string; tool: string };
} & ({ channel: 'email'; queueEmail: QueueRequestEmail } | { channel: 'link' });

/** The outcomes the system records after a person sent the request; "sent" is never one of them. */
export type RequestOutcome = 'opened' | 'answered' | 'quiet';

/** The store over one workspace-scoped transaction. Every method filters by `workspaceId`. */
export type RequestStore = {
  /** `expansionId`: the listed-profile item's expansion (AIV-P1-210), or null for none. */
  insert(request: EvidenceRequest, items: OpenClaim[], expansionId: string | null): Promise<void>;
  /** Removes a draft's listed-profile item (AIV-P1-210). */
  removeListedProfile(workspaceId: string, requestId: string): Promise<void>;
  /** `forUpdate` locks the row to the transaction's end (the portal's writes, AIV-P1-041). */
  get(workspaceId: string, requestId: string, forUpdate?: boolean): Promise<EvidenceRequestView | null>;
  /**
   * Moves `from` → `to` only if the status is still `from`; false when it changed meanwhile. `sent` also stores what a
   * person sent: the time, the message as shown and the follow-up count.
   */
  setStatus(
    workspaceId: string,
    requestId: string,
    from: RequestStatus,
    to: RequestStatus,
    sent?: {
      sentAt: Date;
      message: string;
      followUpAfterDays: number;
      followUpMaxCount: number;
      sentChannel: RequestChannel;
    },
  ): Promise<boolean>;
  /** The candidate's open (not closed) request for the job, or null. */
  getOpen(workspaceId: string, candidateId: string, jobId: string): Promise<EvidenceRequestView | null>;
  /** The job's open (not closed) requests, without their items. */
  openForJob(workspaceId: string, jobId: string): Promise<OpenRequestStatus[]>;
  /** The candidate's first CV-profile repository read held down only by the missing login (AIV-P1-187), or null. */
  loginCappedSource(workspaceId: string, candidateId: string): Promise<string | null>;
  /** Sets (null clears) the login the candidate confirmed on a request that asks for one. */
  setConfirmedLogin(workspaceId: string, requestId: string, login: string | null): Promise<void>;
  /** Stores the id of the request's latest email (AIV-P1-170). */
  setEmailMessage(workspaceId: string, requestId: string, messageId: string): Promise<void>;
  /**
   * Records that the email `messageId` was not delivered, only while it is the request's latest and the request is
   * still `sent` with no failure recorded; false otherwise (an older email, a repeat, a request opened or closed).
   */
  markNotDelivered(
    workspaceId: string,
    requestId: string,
    messageId: string,
    failure: DeliveryFailure,
    at: Date,
  ): Promise<boolean>;
  /** Clears a recorded failure only if one is still recorded (compare-and-set); false when another resend cleared it. */
  clearNotDelivered(workspaceId: string, requestId: string): Promise<boolean>;
  /** The workspace's `sent` requests whose email was not delivered, oldest failure first. */
  listUndelivered(workspaceId: string): Promise<UndeliveredRequest[]>;
  /** Saves the message on a draft; false when the request is no longer a draft. */
  setMessage(workspaceId: string, requestId: string, message: string): Promise<boolean>;
  /**
   * Records automatic reminder `slot` as sent (AIV-P1-040) only if it is the next one and the request still waits;
   * false otherwise (sent already, answered, closed), so a slot delivered twice sends one reminder.
   */
  markFollowUp(workspaceId: string, requestId: string, slot: number): Promise<boolean>;
  insertToken(
    workspaceId: string,
    requestId: string,
    tokenHash: string,
    expiresAt: Date,
    createdAt: Date,
  ): Promise<void>;
  /** The request's current portal token hash, or null. */
  tokenHash(workspaceId: string, requestId: string): Promise<string | null>;
  /** Replaces the token only if its hash is still `fromHash` (compare-and-set); false when it changed meanwhile. */
  replaceToken(
    workspaceId: string,
    requestId: string,
    fromHash: string,
    toHash: string,
    expiresAt: Date,
    createdAt: Date,
  ): Promise<boolean>;
};

export type RequestPorts = {
  storeFor(tx: Tx): EvidenceStore;
  requestStoreFor(tx: Tx): RequestStore;
  authorize(ctx: WorkspaceContext, action: Action): Promise<void>;
  /** Writes the entry in `ctx.tx`: the last statement before commit (AGENTS.md 3.6). */
  audit(ctx: WorkspaceContext, entry: NewEntry): Promise<void>;
  /** Writes the request's event to the outbox in `tx`, so it commits only with the change. */
  publishRequestEvent(tx: Tx, request: EvidenceRequest, status: 'sent' | RequestOutcome): Promise<void>;
  /** A new random portal token (at least 256 bits, URL-safe) and its SHA-256 hex. */
  newToken(): { token: string; hash: string };
  newId(): string;
  now(): Date;
  /** The workspace's follow-up policy (its settings, `followUpPolicy`), read at the send. */
  followUpSettings(ctx: WorkspaceContext): Promise<FollowUpPolicy>;
  mappingStoreFor(tx: Tx): Pick<MappingStore, 'newest'>;
  profileStoreFor(tx: Tx): Pick<ProfileExpansionStore, 'listForCandidate'>;
  /**
   * The `evidence.draftRequest` call through `@credalent/ai`, with the candidate's identifiers redacted; absent when the
   * app has no AI, and the template is used. Reads the identifiers in `ctx.tx`, then returns the call, which uses no
   * transaction (AIV-P1-169). The call throws on anything but a checked answer.
   */
  draftAsks?: (ctx: WorkspaceContext, candidateId: string) => Promise<(sources: DraftSource[]) => Promise<DraftedAsks>>;
  /** Ids and the error's name only (AGENTS.md 1.2). */
  logDraftFailed(requestId: string, errorType: string): void;
};

const DAY_MS = 86_400_000;
const expiry = (from: Date) => new Date(from.getTime() + PORTAL_TOKEN_DAYS * DAY_MS);

// shortcut: requests are open to admins and recruiters (`candidate.create`), as evidence recording is; hiring owners
// and interviewers reach them through an application's job once the inbox screens use them (AIV-P1-021).
export function requestUseCases(ports: RequestPorts) {
  const { storeFor, requestStoreFor, authorize, audit, publishRequestEvent, newToken, newId, now } = ports;
  const { mappingStoreFor, profileStoreFor, draftAsks, logDraftFailed, followUpSettings } = ports;

  const loadDraft = async (ctx: WorkspaceContext, requestId: string) => {
    const found = await load(ctx, requestId);
    if (found.status !== 'draft') throw new EvidenceError('request_status');
    return found;
  };

  const load = async (ctx: WorkspaceContext, requestId: string) => {
    const found = await requestStoreFor(ctx.tx).get(ctx.workspaceId, requestId);
    if (!found) throw new EvidenceError('request_not_found');
    return found;
  };

  const sendAll = async (ctx: WorkspaceContext, sends: RequestSend[]): Promise<SentRequest[]> => {
    await authorize(ctx, 'candidate.create');
    const requests = requestStoreFor(ctx.tx);
    // The policy the preview stated (AIV-P1-107): the workspace's at the send, not the draft's default.
    // An admin's change between preview and send applies the new policy; the stored row and audit say which.
    const policy = await followUpSettings(ctx);
    const done: { sent: SentRequest; entry: NewEntry }[] = [];
    for (const send of sends) {
      const { requestId, message, followUp, channel } = send;
      let found = await load(ctx, requestId);
      const hadListedProfile = found.listedProfile !== null;
      if (!canMove(found.status, 'sent', 'user')) throw new EvidenceError('request_status');
      if (send.withoutListedProfile && found.listedProfile) {
        // Its only item: leaving it out leaves nothing to send.
        if (found.items.length === 0 && !found.loginSourceId) throw new EvidenceError('nothing_to_request');
        await requests.removeListedProfile(ctx.workspaceId, requestId);
        found = { ...found, listedProfile: null };
      }
      const sentAt = now();
      const { token, hash } = newToken();
      // SAFETY: automatic follow-ups are emails, so a link the person sent is never chased.
      // SAFETY: mutation check: `channel === 'email' &&` removed -> "a link send queues nothing, is never followed up, and records its channel last in the audit" failed
      const followUpMaxCount = channel === 'email' && followUp ? policy.maxCount : 0;
      const sent = { sentAt, message, followUpAfterDays: policy.afterDays, followUpMaxCount, sentChannel: channel };
      // Compare-and-set from draft: of two racing sends only one moves the row, so only one email or link is made.
      if (!(await requests.setStatus(ctx.workspaceId, requestId, 'draft', 'sent', sent)))
        throw new EvidenceError('request_status');
      await requests.insertToken(ctx.workspaceId, requestId, hash, expiry(sentAt), sentAt);
      const request = { ...found, status: 'sent' as const, ...sent };
      await publishRequestEvent(ctx.tx, request, 'sent');
      // SAFETY: "sent" by email only with its email queued in the same transaction; a failure rolls the send back.
      if (send.channel === 'email') {
        const { messageId } = await send.queueEmail({ request, portalToken: token });
        await requests.setEmailMessage(ctx.workspaceId, requestId, messageId);
      }
      done.push({
        sent: { request, portalToken: token },
        entry: {
          action: 'evidence_request.sent',
          subject: { type: 'evidence_request', id: requestId },
          before: { status: found.status },
          after: {
            status: 'sent',
            followUpAfterDays: policy.afterDays,
            followUpMaxCount,
            channel,
            // Whether the listed-profile item went out or the person left it out (AIV-P1-210).
            ...(hadListedProfile && { listedProfile: found.listedProfile !== null }),
            ...(send.connector && { via: 'connector', client: send.connector.client, tool: send.connector.tool }),
          },
        },
      });
    }
    for (const { entry } of done) await audit(ctx, entry);
    return done.map(({ sent }) => sent);
  };

  return {
    /**
     * A draft naming only the candidate's open claims for the job and, when the CV lists a GitHub profile Credalent
     * could not read, one listed-profile item (AIV-P1-210), with the default follow-up policy. Throws
     * `EvidenceError('nothing_to_request')` "Nothing rests on a claim for this job" and creates nothing when there are
     * none, and `open_request` when the candidate already has an open request for the job.
     */
    async createDraftRequest(
      ctx: WorkspaceContext,
      input: { candidateId: string; jobId: string },
    ): Promise<EvidenceRequestView> {
      await authorize(ctx, 'candidate.create');
      const items = openClaims(
        input.jobId,
        await storeFor(ctx.tx).list(ctx.workspaceId, { candidateId: input.candidateId }, input.jobId),
      );
      // At most one per request (the table's key): the first by login.
      const [listed] = listedProfileClaims(
        await profileStoreFor(ctx.tx).listForCandidate(ctx.workspaceId, input.candidateId),
      );
      const requests = requestStoreFor(ctx.tx);
      // A repository the authorship cap holds down only for want of a login (AIV-P1-187): ask her to confirm it.
      const loginSourceId = await requests.loginCappedSource(ctx.workspaceId, input.candidateId);
      if (items.length === 0 && !listed && !loginSourceId) throw new EvidenceError('nothing_to_request');
      const listedProfile = listed ? { expansionId: listed.id, login: listed.login } : null;
      const request: EvidenceRequest = {
        id: newId(),
        workspaceId: ctx.workspaceId,
        candidateId: input.candidateId,
        jobId: input.jobId,
        requestedBy: ctx.userId,
        message: null,
        status: 'draft',
        followUpAfterDays: DEFAULT_FOLLOW_UP.afterDays,
        followUpMaxCount: DEFAULT_FOLLOW_UP.maxCount,
        followUpsSent: 0,
        sentAt: null,
        sentChannel: 'email',
        createdAt: now(),
        loginSourceId,
      };
      await requests.insert(request, items, listedProfile?.expansionId ?? null);
      await audit(ctx, {
        action: 'evidence_request.created',
        subject: { type: 'evidence_request', id: request.id },
        after: {
          candidateId: request.candidateId,
          jobId: request.jobId,
          items: items.length,
          ...(listedProfile && { listedProfile: true }),
          // That it asks, never the login (AGENTS.md 1.2).
          ...(loginSourceId && { confirmLogin: true }),
        },
      });
      return { ...request, items, listedProfile };
    },

    /**
     * A person sends the draft with the message they confirmed (stored as sent) and their follow-up choice (`false`:
     * none, AIV-P1-040 reads it): it becomes "sent", a portal token is issued (stored hashed, valid 30 days) and
     * returned once, `EvidenceRequestSent.v1` is written, and `queueEmail` queues the candidate's email in `ctx.tx`.
     * They commit together: when queuing throws, nothing is saved and the request stays a draft, "Not sent", to send
     * again (AIV-P2-063). Throws `EvidenceError('request_status')` for anything but a draft, so a second send of the
     * same request (a double click, a retry) sends nothing.
     */
    async sendRequest(
      ctx: WorkspaceContext,
      requestId: string,
      choice: { message: string; followUp: boolean },
      queueEmail: QueueRequestEmail,
    ): Promise<SentRequest> {
      const [sent] = await sendAll(ctx, [{ requestId, ...choice, channel: 'email', queueEmail }]);
      // Unreachable: sendAll returns one result per send or throws; this only narrows the type.
      if (!sent) throw new EvidenceError('request_status');
      return sent;
    },

    /**
     * Several drafts sent in one transaction, each as `sendRequest` does, all or none: every audit entry is written
     * after every other write, the last statements before commit (AGENTS.md 3.6).
     */
    sendRequests: (ctx: WorkspaceContext, sends: RequestSend[]): Promise<SentRequest[]> => sendAll(ctx, sends),

    /**
     * "Make a new link" (AIV-P1-204): a link request still waiting for the candidate gets a new portal token, valid 30
     * days, returned once (only its SHA-256 is stored); the old link opens nothing from then on. Audited
     * (`evidence_request.link_reissued`) last. Throws `EvidenceError('request_status')` for an emailed request, one no
     * longer waiting, or when another reissue replaced the token first (a double click issues one link).
     */
    async reissuePortalLink(ctx: WorkspaceContext, requestId: string): Promise<SentRequest> {
      await authorize(ctx, 'candidate.create');
      // Not locked: a lock would queue a double click's two reissues one after the other, and the second would read
      // the first's new hash and issue a second link. A close or answer racing it leaves a link that opens nothing.
      const found = await load(ctx, requestId);
      if (found.sentChannel !== 'link' || !REISSUABLE.includes(found.status)) throw new EvidenceError('request_status');
      const requests = requestStoreFor(ctx.tx);
      const current = await requests.tokenHash(ctx.workspaceId, requestId);
      const at = now();
      const { token, hash } = newToken();
      if (current === null || !(await requests.replaceToken(ctx.workspaceId, requestId, current, hash, expiry(at), at)))
        throw new EvidenceError('request_status');
      await audit(ctx, {
        action: 'evidence_request.link_reissued',
        subject: { type: 'evidence_request', id: requestId },
        after: { status: found.status, channel: 'link' },
      });
      return { request: found, portalToken: token };
    },

    /** The workspace's sent requests whose email was not delivered (AIV-P1-170), oldest first. Admins and recruiters. */
    async listUndeliveredRequests(ctx: WorkspaceContext): Promise<UndeliveredRequest[]> {
      await authorize(ctx, 'candidate.create');
      return requestStoreFor(ctx.tx).listUndelivered(ctx.workspaceId);
    },

    /**
     * "Send again" on My desk (AIV-P1-170), only from a person's confirm: a sent request whose email was not delivered
     * gets a new email with the message it was sent with and a new portal link (the old one opens nothing), returned
     * once; the failure is cleared and the new email's id stored. Audited (`evidence_request.resent`) last. Throws
     * `EvidenceError('request_status')` for any other request, or when a racing resend cleared the failure first.
     */
    async resendRequest(ctx: WorkspaceContext, requestId: string, queueEmail: QueueRequestEmail): Promise<SentRequest> {
      await authorize(ctx, 'candidate.create');
      const found = await load(ctx, requestId);
      if (found.status !== 'sent' || found.sentChannel !== 'email' || !found.deliveryFailedAt || found.message === null)
        throw new EvidenceError('request_status');
      const requests = requestStoreFor(ctx.tx);
      // SAFETY: compare-and-set on the recorded failure: of two racing resends (a double click) only one sends.
      if (!(await requests.clearNotDelivered(ctx.workspaceId, requestId))) throw new EvidenceError('request_status');
      const current = await requests.tokenHash(ctx.workspaceId, requestId);
      const at = now();
      const { token, hash } = newToken();
      if (current === null || !(await requests.replaceToken(ctx.workspaceId, requestId, current, hash, expiry(at), at)))
        throw new EvidenceError('request_status');
      const request = { ...found, deliveryFailure: null, deliveryFailedAt: null };
      const { messageId } = await queueEmail({ request, portalToken: token });
      await requests.setEmailMessage(ctx.workspaceId, requestId, messageId);
      await audit(ctx, {
        action: 'evidence_request.resent',
        subject: { type: 'evidence_request', id: requestId },
        before: { status: 'not_delivered', failure: found.deliveryFailure ?? null },
        after: { status: 'sent' },
      });
      return { request, portalToken: token };
    },

    /** A person closes the request. Audited. Throws `EvidenceError('request_status')` when it is already closed. */
    async closeRequest(ctx: WorkspaceContext, requestId: string): Promise<void> {
      await authorize(ctx, 'candidate.create');
      const found = await load(ctx, requestId);
      if (!canMove(found.status, 'closed', 'user')) throw new EvidenceError('request_status');
      if (!(await requestStoreFor(ctx.tx).setStatus(ctx.workspaceId, requestId, found.status, 'closed')))
        throw new EvidenceError('request_status');
      await audit(ctx, {
        action: 'evidence_request.closed',
        subject: { type: 'evidence_request', id: requestId },
        before: { status: found.status },
        after: { status: 'closed' },
      });
    },

    /** The candidate's open request for the job, whatever its status but closed, or null. Admins and recruiters. */
    async getOpenRequest(ctx: WorkspaceContext, candidateId: string, jobId: string) {
      await authorize(ctx, 'candidate.create');
      return requestStoreFor(ctx.tx).getOpen(ctx.workspaceId, candidateId, jobId);
    },

    async listOpenRequests(ctx: WorkspaceContext, jobId: string) {
      await authorize(ctx, 'evidence_request.view');
      return requestStoreFor(ctx.tx).openForJob(ctx.workspaceId, jobId);
    },

    /**
     * The parts of a draft's message (AIV-P1-038): the model's phrase for each item and its examples, from the items
     * and, for each, the mapping's "What would change this" for its competency (AIV-P1-027). Nothing else about the
     * candidate reaches the model. `drafted` is null, and the caller shows its template, when a message is already saved
     * on the draft or the model is unavailable, refuses or answers off the contract. Nothing is saved or sent.
     * Throws `EvidenceError('request_status')` unless a draft. The draft and what the model reads are read, and the
     * member authorised, in one `inWorkspace` step; the model is asked after it, with no transaction open (AIV-P1-169).
     */
    async draftRequestMessage(inWorkspace: InWorkspace, requestId: string): Promise<RequestDraft> {
      const { request, sources, ask } = await inWorkspace(async (ctx) => {
        await authorize(ctx, 'candidate.create');
        const found = await loadDraft(ctx, requestId);
        // A request asking only for the listed profile has no claim to phrase: its template asks for the repository.
        if (found.message !== null || !draftAsks || found.items.length === 0)
          return { request: found, sources: [], ask: null };
        const mapping = await mappingStoreFor(ctx.tx).newest(ctx.workspaceId, found.candidateId, found.jobId);
        // One source per claim sentence (AIV-P1-172): a claim on two competencies is asked once.
        const read = claimGroups(found.items).map((group) => {
          const shows = group.competencyIds.flatMap(
            (id) => mapping?.changes.find((c) => c.competencyId === id && c.text)?.text ?? [],
          );
          return {
            itemId: group.itemId,
            text: [group.claim, ...shows.map((text) => `Evidence that would show it: ${text}`)].join('\n'),
          };
        });
        return { request: found, sources: read, ask: await draftAsks(ctx, found.candidateId) };
      });
      if (!ask) return { request, drafted: null };
      try {
        // SAFETY: no transaction of ours is open here: a slow model holds no pooled connection (AIV-P1-169). An
        // `inWorkspace` that reuses an open transaction (request_evidence, AIV-P1-235) keeps its own open, by its shortcut.
        return { request, drafted: await ask(sources) };
      } catch (error) {
        logDraftFailed(requestId, error instanceof Error ? error.name : 'unknown');
        // The template stands in for the drafted message (AIV-P1-125).
        await recordFallback('evidence.draftRequest', request.workspaceId, request.jobId);
        return { request, drafted: null };
      }
    },

    /**
     * A person's edit of a draft's message, saved on the draft; nothing is sent. Audited with the actor and time, never
     * the text. Throws `EvidenceError('request_status')` unless a draft.
     */
    async saveRequestMessage(
      ctx: WorkspaceContext,
      requestId: string,
      message: string,
      connector?: { client: string; tool: string },
    ): Promise<void> {
      await authorize(ctx, 'candidate.create');
      await loadDraft(ctx, requestId);
      if (!(await requestStoreFor(ctx.tx).setMessage(ctx.workspaceId, requestId, message)))
        throw new EvidenceError('request_status');
      await audit(ctx, {
        action: 'evidence_request.edited',
        subject: { type: 'evidence_request', id: requestId },
        // From the assistant (AIV-P1-235) the message is the one its preview showed, not the person's own edit.
        after: {
          status: 'draft',
          ...(connector && { via: 'connector', client: connector.client, tool: connector.tool }),
        },
      });
    },

    /** The request with its items, or null when the workspace has none. Admins and recruiters. */
    async getRequest(ctx: WorkspaceContext, requestId: string): Promise<EvidenceRequestView | null> {
      await authorize(ctx, 'candidate.view');
      return requestStoreFor(ctx.tx).get(ctx.workspaceId, requestId);
    },
  };
}

export type OutcomePorts = Pick<RequestPorts, 'requestStoreFor' | 'publishRequestEvent'>;

/**
 * What happened after a person sent the request, recorded by the system (the follow-up worker, AIV-P1-040; the portal,
 * AIV-P1-041): opened, answered or quiet, with its event. It runs in the caller's workspace-scoped transaction with no
 * member, like the repository read job. A move the system may not make, "sent" above all, throws
 * `EvidenceError('request_status')` and changes nothing.
 */
// shortcut: the portal's outcomes (opened, answered) are not audited; the follow-up worker audits "quiet" itself
// (application/followUps.ts). Audit them with actor `candidate` when the portal's history is shown.
export async function recordRequestOutcome(
  { requestStoreFor, publishRequestEvent }: OutcomePorts,
  tx: Tx,
  workspaceId: string,
  requestId: string,
  outcome: RequestOutcome,
): Promise<void> {
  const requests = requestStoreFor(tx);
  const found = await requests.get(workspaceId, requestId);
  if (!found) throw new EvidenceError('request_not_found');
  if (
    !canMove(found.status, outcome, 'system') ||
    !(await requests.setStatus(workspaceId, requestId, found.status, outcome))
  )
    throw new EvidenceError('request_status');
  await publishRequestEvent(tx, { ...found, status: outcome }, outcome);
}

/**
 * On EmailNotDelivered.v1 (AIV-P1-170), as the system in the event's workspace transaction: an evidence request's own
 * latest email that was not delivered is recorded on the request, whose status stays `sent`. Any other template, an
 * older email of the request or a repeat changes nothing. True when it was recorded.
 */
export async function recordNotDelivered(
  { requestStoreFor }: Pick<RequestPorts, 'requestStoreFor'>,
  tx: Tx,
  workspaceId: string,
  event: NotDelivered,
  at: Date,
): Promise<boolean> {
  if (event.template !== 'evidence-request') return false;
  return requestStoreFor(tx).markNotDelivered(workspaceId, event.causedBy, event.messageId, event.status, at);
}
