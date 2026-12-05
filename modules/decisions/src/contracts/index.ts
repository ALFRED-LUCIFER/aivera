// The only public surface of @credalent/decisions (ADR-002).
import type { EventDefinition } from '@credalent/db/outbox';
import type { WorkspaceContext } from '@credalent/workspaces';
import { z } from 'zod';
import type {
  CreatePackInput,
  MemberInput,
  PackSummary,
  PackView,
  RecordDecisionsInput,
  RecordHireInput,
} from '../application/packs.ts';
import type { MemberFactsInput } from '../domain/facts.ts';
import type {
  Alongside,
  MyClientLink,
  OpenedShare,
  RespondAlongside,
  RespondOutcome,
  ShareInput,
  ShareSummary,
} from '../application/shares.ts';
import type { WorkspacePack } from '../application/workspacePacks.ts';

export { PackError } from '../domain/pack.ts';
export type { Decision, DecisionPack, DecisionValue, Hire, PackMember, PackStatus } from '../domain/pack.ts';
export type { CitedStatement, MemberSummary, StoredMemberSummary } from '../domain/summary.ts';
export type {
  CreatePackInput,
  MemberInput,
  PackSummary,
  PackView,
  RecordDecisionsInput,
  RecordHireInput,
  StoredFacts,
} from '../application/packs.ts';
export type { FactField, MemberFacts, MemberFactsInput } from '../domain/facts.ts';
export {
  AVAILABILITY_MAX,
  LANGUAGE_MAX,
  LANGUAGES_MAX,
  LOCATION_MAX,
  memberFactsSchema,
  NOTICE_MAX_DAYS,
  packNoteSchema,
  SALARY_CURRENCIES,
} from '../domain/facts.ts';
export { DECISIONS, NAME_MAX, NOTE_MAX } from '../domain/pack.ts';
export {
  CLIENT_CHOICES,
  JOIN_TIMES_MAX,
  CLIENT_NAME_MAX,
  FEEDBACK_MAX,
  RECIPIENTS_MAX,
  UNDO_MS,
  calendarDate,
  carriesRawFileOrContact,
  hasDuplicateEmail,
  undoable,
} from '../domain/share.ts';
export type { ClientChoice, ClientResponse, ClientView, ShareState, TimeRange } from '../domain/share.ts';
export type {
  Alongside,
  MyClientLink,
  OpenedShare,
  RespondAlongside,
  RespondOutcome,
  ShareInput,
  ShareSummary,
} from '../application/shares.ts';
export type { WorkspacePack } from '../application/workspacePacks.ts';

const packEvent = z.strictObject({ packId: z.uuid(), jobId: z.uuid() });

/**
 * Written to `decisions.outbox` in the transaction that creates a pack. Strict and opaque ids only, so a name or a
 * score in the payload is refused (AGENTS.md 1.2, 3.1).
 */
export const PackReadyV1 = {
  type: 'PackReady.v1',
  payload: packEvent,
} satisfies EventDefinition<z.infer<typeof packEvent>>;

/**
 * Written in the transaction that adds members to a pack (AIV-P2-011), so the worker summarises them as it does a new
 * pack's: the same shape as `PackReady.v1`, opaque ids only.
 */
export const PackMembersAddedV1 = {
  type: 'PackMembersAdded.v1',
  payload: packEvent,
} satisfies EventDefinition<z.infer<typeof packEvent>>;

/**
 * Written once per `recordDecisions`, in its transaction, the same shape as `PackReady.v1`. It carries no decision:
 * its consumer reads them with the composition's `readDecisionsAsSystem`. Intake's consumer moves each decided
 * candidate's stage (AIV-P2-012). It is not a notification: nothing here contacts a candidate (AGENTS.md 1.5).
 */
export const DecisionsRecordedV1 = {
  type: 'DecisionsRecorded.v1',
  payload: packEvent,
} satisfies EventDefinition<z.infer<typeof packEvent>>;

const hireEvent = z.strictObject({ jobId: z.uuid(), candidateId: z.uuid() });

/**
 * Written in the transaction that records a hire (AIV-P2-032): the hire completes. Strict and opaque ids only. The
 * insights consumer counts it for "Interviews per completed hire". It is not a notification: nothing contacts a
 * candidate (AGENTS.md 1.5).
 */
export const HireCompletedV1 = {
  type: 'HireCompleted.v1',
  payload: hireEvent,
} satisfies EventDefinition<z.infer<typeof hireEvent>>;

/** Every call takes the request context from `WorkspacesContract.withWorkspace` and runs in its scoped transaction. */
export interface DecisionsContract {
  /**
   * A pack for one job on its approved rubric version, `ready`, with at least one member; each member carries a
   * snapshot of their latest assessment (its id, backed score and "up to N"), which later score changes never touch.
   * A candidate named twice is taken once. Each member records who added it and when. Writes `PackReady.v1`, then
   * audits `pack.created` and one `pack.member_added` per member, each with the required `reason` as its note. Admins and recruiters on the job (`pack.prepare`).
   * Throws, writing nothing: `PackError` `job_not_found` (unknown, or hidden from the context),
   * `rubric_not_approved`, `candidate_not_assessed` (not ranked on the approved version); `ForbiddenError` for any
   * other role; a zod error for a malformed input.
   */
  createPack(ctx: WorkspaceContext, input: CreatePackInput): Promise<{ packId: string }>;
  /**
   * Adds candidates after the pack's last member, each with their snapshot taken now and who added them, writes
   * `PackMembersAdded.v1`, and audits one `pack.member_added` per candidate added, with `reason` as its note; one already in the pack is ignored and keeps the snapshot it has.
   * Admins and recruiters on the job. Throws `PackError` `pack_not_found`, `pack_decided`, `candidate_not_assessed`
   * (also once the job's approved rubric version is no longer the pack's).
   */
  addMembers(ctx: WorkspaceContext, packId: string, members: MemberInput[], reason: string): Promise<{ added: number }>;
  /**
   * The job's packs, newest first, each with its name, status, when it was prepared (My desk's waiting time,
   * AIV-P2-017) and members' candidate ids in pack order (AIV-P2-010): the ranking's "Add to decision pack" and its
   * "In shortlist pack". No scores or decisions. Admins, recruiters and hiring owners on the job (`pack.view`);
   * `ForbiddenError` for an interviewer. Throws `PackError('job_not_found')` for a job the context cannot see.
   */
  listPacks(ctx: WorkspaceContext, jobId: string): Promise<PackSummary[]>;
  /**
   * Every pack of the workspace the context may read, across jobs, newest first (AIV-P1-219, the Decision packs page):
   * each with its job id, name, status, member count, when it was prepared and its client links by state. No candidate,
   * score or decision. `pack.view` per job: admins and recruiters get every job's packs, a hiring owner only those of
   * the jobs they are granted; `ForbiddenError` for an interviewer.
   */
  listWorkspacePacks(ctx: WorkspaceContext): Promise<WorkspacePack[]>;
  /**
   * The pack, its members in order, its decisions and the members' summaries written so far (AIV-P2-011: a member with
   * none is still being prepared; `unavailable` when no usable cited answer came), or null when it does not exist or
   * its job is hidden from the context, and whether the reader may record its decisions (`mayDecide`, from `decision.record`: an admin or recruiter, AIV-P1-217).
   * Admins, recruiters and hiring owners on the job (`pack.view`); `ForbiddenError` for an interviewer. With the
   * recruiter's note and each member's facts (AIV-P1-174), and whether the reader may write them (`mayPrepare`).
   */
  getPack(ctx: WorkspaceContext, packId: string): Promise<PackView | null>;
  /**
   * Records one decision with its reason for every member, once: the pack becomes `decided`, one
   * `DecisionsRecorded.v1` is written, and each decision is audited (`decision.recorded`: who, when, why). Admins and
   * recruiters on the job (`decision.record`, AIV-P1-217): `ForbiddenError` (HTTP 403) for anyone else, storing nothing. It changes
   * no stage itself (intake's consumer of the event does, AIV-P2-012) and contacts no candidate. Throws `PackError` `pack_not_found`, `pack_decided`, `pack_not_ready`,
   * `decisions_incomplete` (a member missing, named twice, or a candidate not in the pack). Returns when they were
   * recorded, for the page's confirmation.
   */
  recordDecisions(ctx: WorkspaceContext, input: RecordDecisionsInput): Promise<{ decidedAt: Date }>;
  /**
   * Records "Hired" for a member advanced on the decided pack (AIV-P2-032), with the required reason:
   * the hire completes (one opening per job). Writes `HireCompleted.v1` and audits `hire.recorded` (who, when, why)
   * last. Contacts no candidate. Admins and recruiters on the job (`decision.record`): `ForbiddenError` (HTTP 403) for
   * anyone else, storing nothing. Throws `PackError` `pack_not_found`, `pack_not_ready` (not decided yet), `not_advanced`,
   * `hire_recorded` (the job already has its hire: one opening per job); a zod error for a malformed input.
   */
  recordHire(ctx: WorkspaceContext, input: RecordHireInput): Promise<{ recordedAt: Date }>;
  /**
   * Stores the recruiter's note for the hiring owner on the pack (AIV-P1-174), not checked by Credalent: trimmed, 1 to
   * 1,000 characters, or null (or empty) to clear it. Audits `pack.note.updated` (the pack, never the note) last; an
   * unchanged note writes nothing. Admins and recruiters on the job (`pack.prepare`): `ForbiddenError` otherwise.
   * Throws, writing nothing: `PackError('pack_not_found')`; a zod error whose message is the i18n key of the refused
   * limit (`decisionPack.note.max`), never the value.
   */
  setPackNote(ctx: WorkspaceContext, packId: string, note: string | null): Promise<void>;
  /**
   * Replaces what the recruiter knows about one member (AIV-P1-174): notice period, salary expectation, location,
   * languages and interview availability, each optional (`memberFactsSchema`). Audits `pack.member.facts.updated`
   * with the names of the changed fields, never their values, last; unchanged, nothing is written. Access as
   * `setPackNote`. Throws, writing nothing: `PackError` `pack_not_found`, `not_a_member`; a zod error as `setPackNote`.
   */
  setMemberFacts(ctx: WorkspaceContext, packId: string, candidateId: string, facts: MemberFactsInput): Promise<void>;
  /**
   * Deletes the workspace's packs with their members, decisions and summaries, for the demo seed's reset (AIV-P2-089);
   * the workspaces purge follows in the same `ctx.tx` and its `workspace.purged` audit entry covers these deletes. The
   * deletes run in `decisions.purge_synthetic_packs`, a `SECURITY DEFINER` function: the app role keeps no `UPDATE` or
   * `DELETE` on members and decisions. Admins. Throws `PackError('not_synthetic')`, deleting nothing, unless the
   * workspace and every pack in it are synthetic (`createPack` marks a pack from its workspace's flag).
   */
  purgeSyntheticPacks(ctx: WorkspaceContext): Promise<void>;
  /**
   * Shares the pack with 1 to 10 recipients (AIV-P1-218), each by their own secure link (AIV-P2-013): a random 256-bit
   * token per recipient, of which only the SHA-256 is stored, opening that recipient's `view` (the client read model the
   * recruiter previewed) until the workspace's `clientShareLinkDays` setting from now. All in the caller's transaction:
   * every link or none. `alongside` runs per link before the audit writes: the caller queues each email there. Audits
   * one `pack.shared` per recipient (their name as the note, never the address), last. Returns each token once, for its
   * link; none is stored or logged. An address listed twice is a zod error. Admins and recruiters on the job (`pack.prepare`). Throws, storing nothing:
   * `PackError` `pack_not_found`, `raw_data_in_view` (a Blob or SAS URL, an email or a phone number in the view);
   * `ForbiddenError`; a zod error.
   */
  sharePack(
    ctx: WorkspaceContext,
    input: ShareInput,
    alongside?: Alongside,
  ): Promise<{ links: { shareId: string; clientName: string; token: string; expiresAt: Date }[] }>;
  /** The pack's client links, newest first, with their state; never a token or the view. Access as `sharePack`. */
  listShares(ctx: WorkspaceContext, packId: string): Promise<ShareSummary[]>;
  /**
   * Revokes a link at once and audits `pack.share_revoked` last; an already revoked one changes nothing. Access as
   * `sharePack`. Throws `PackError` `share_not_found`.
   */
  revokeShare(ctx: WorkspaceContext, shareId: string): Promise<void>;
  /**
   * "Undo send" (AIV-P1-268): within `UNDO_MS` of a send, revokes every link of it on the pack, takes back its emails
   * through `cancel` (the notifications contract's `cancelQueued`), and audits `pack.share_undone` per link, last. Access
   * as `sharePack`. Throws `PackError` `pack_not_found`, `undo_expired` (past the window, or an email already left).
   */
  undoSend(
    ctx: WorkspaceContext,
    packId: string,
    cancel?: (shareId: string) => Promise<boolean>,
  ): Promise<{ undone: number }>;
  /**
   * The member's own client links on jobs they can see, newest first, each with its pack's job, the client's name, its
   * state and when the client responded (AIV-P2-015): My desk's "Client decisions received" and what waits on a client.
   * Empty for anyone but admins and recruiters.
   */
  listMyClientLinks(ctx: WorkspaceContext): Promise<MyClientLink[]>;
}

/**
 * The client's side of a shared pack (AIV-P2-013), built by `createClientShares`: no session, the link's token is the
 * only credential. A malformed or unknown token is `unknown`; an expired, revoked (or suspended workspace's) link says
 * only which, with no candidate data. Each open of a live link sets its `last_opened_at` and audits
 * `pack.share_opened` as the client.
 */
export interface ClientShares {
  /** The view, and whether the pack is decided now (`decided`: the page shows no reply form, AIV-P1-218). */
  openShare(token: string): Promise<OpenedShare>;
  /**
   * The client's choices through the link (AIV-P2-014): Interview, Hold or Pass for every candidate in the shared view,
   * each with optional feedback (up to 1,000 characters), once per link. Stored on the share as the client's responses,
   * never as hiring decisions: it moves no stage and contacts no candidate (AGENTS.md 1.5). Audits
   * `pack.client_responded` as the client last. `incomplete` names the candidates with no choice; `already_sent` once
   * sent; `decided` once the pack's decisions are recorded, as recipients then only review (AIV-P1-218); `invalid` for
   * a malformed input or a candidate the client was not shown; a dead link as `openShare`.
   */
  respond(token: string, responses: unknown, alongside?: RespondAlongside): Promise<RespondOutcome>;
}
