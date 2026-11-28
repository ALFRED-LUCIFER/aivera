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
} from '../application/packs.ts';

export { PackError } from '../domain/pack.ts';
export type { Decision, DecisionPack, DecisionValue, PackMember, PackStatus } from '../domain/pack.ts';
export type { CitedStatement, MemberSummary, StoredMemberSummary } from '../domain/summary.ts';
export type {
  CreatePackInput,
  MemberInput,
  PackSummary,
  PackView,
  RecordDecisionsInput,
} from '../application/packs.ts';
export { DECISIONS, NAME_MAX, NOTE_MAX } from '../domain/pack.ts';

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
   * The job's packs, newest first, each with its name, status and members' candidate ids in pack order (AIV-P2-010):
   * the ranking's "Add to decision pack" and its "In shortlist pack". No scores or decisions. Admins, recruiters and
   * hiring owners on the job (`pack.view`); `ForbiddenError` for an interviewer. Throws `PackError('job_not_found')`
   * for a job the context cannot see.
   */
  listPacks(ctx: WorkspaceContext, jobId: string): Promise<PackSummary[]>;
  /**
   * The pack, its members in order, its decisions and the members' summaries written so far (AIV-P2-011: a member with
   * none is still being prepared; `unavailable` when no usable cited answer came), or null when it does not exist or
   * its job is hidden from the context, and whether the reader may record its decisions (`mayDecide`, AIV-P2-012).
   * Admins, recruiters and hiring owners on the job (`pack.view`); `ForbiddenError` for an interviewer.
   */
  getPack(ctx: WorkspaceContext, packId: string): Promise<PackView | null>;
  /**
   * Records one decision with its reason for every member, once: the pack becomes `decided`, one
   * `DecisionsRecorded.v1` is written, and each decision is audited (`decision.recorded`: who, when, why). Only the
   * member named as the job's hiring owner: `ForbiddenError` (HTTP 403) for anyone else, storing nothing. It changes
   * no stage itself (intake's consumer of the event does, AIV-P2-012) and contacts no candidate. Throws `PackError` `pack_not_found`, `pack_decided`, `pack_not_ready`,
   * `decisions_incomplete` (a member missing, named twice, or a candidate not in the pack). Returns when they were
   * recorded, for the page's confirmation.
   */
  recordDecisions(ctx: WorkspaceContext, input: RecordDecisionsInput): Promise<{ decidedAt: Date }>;
  /**
   * Deletes the workspace's packs with their members, decisions and summaries, for the demo seed's reset (AIV-P2-089);
   * the workspaces purge follows in the same `ctx.tx` and its `workspace.purged` audit entry covers these deletes. The
   * deletes run in `decisions.purge_synthetic_packs`, a `SECURITY DEFINER` function: the app role keeps no `UPDATE` or
   * `DELETE` on members and decisions. Admins. Throws `PackError('not_synthetic')`, deleting nothing, unless the
   * workspace and every pack in it are synthetic (`createPack` marks a pack from its workspace's flag).
   */
  purgeSyntheticPacks(ctx: WorkspaceContext): Promise<void>;
}
