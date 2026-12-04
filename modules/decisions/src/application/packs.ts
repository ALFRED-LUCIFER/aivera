import type { Tx } from '@credalent/db';
import { ForbiddenError, type Action, type JobResource, type WorkspaceContext } from '@credalent/workspaces';
import { z } from 'zod';
import {
  changedFields,
  memberFactsSchema,
  NO_FACTS,
  packNoteSchema,
  type FactField,
  type MemberFacts,
  type MemberFactsInput,
} from '../domain/facts.ts';
import {
  coversMembers,
  DECISIONS,
  NAME_MAX,
  newMembers,
  NOTE_MAX,
  PackError,
  type Decision,
  type DecisionPack,
  type Hire,
  type PackMember,
  type PackStatus,
} from '../domain/pack.ts';
import type { StoredMemberSummary } from '../domain/summary.ts';

/** The store over one workspace-scoped transaction. Every method filters by `workspaceId`. */
export type PackStore = {
  insertPack(pack: DecisionPack): Promise<void>;
  /** With `lock`, holds the pack's row until commit, so adding members and recording decisions cannot interleave. */
  findPack(workspaceId: string, packId: string, lock?: boolean): Promise<DecisionPack | null>;
  setStatus(workspaceId: string, packId: string, status: PackStatus): Promise<void>;
  /** Members are only ever inserted: a snapshot is never rewritten. */
  insertMembers(members: PackMember[]): Promise<void>;
  /** In pack order. */
  listMembers(workspaceId: string, packId: string): Promise<PackMember[]>;
  insertDecisions(decisions: Decision[]): Promise<void>;
  listDecisions(workspaceId: string, packId: string): Promise<Decision[]>;
  /** False, writing nothing, when the job already has its hire recorded (one opening per job). */
  insertHire(hire: Hire): Promise<boolean>;
  /** The pack's recorded hires, oldest first. */
  listHires(workspaceId: string, packId: string): Promise<Hire[]>;
  /** The job's packs, newest first, each with its members' candidate ids in pack order. */
  listForJob(workspaceId: string, jobId: string): Promise<PackSummary[]>;
  /**
   * Deletes the workspace's packs with their members, decisions and summaries (AIV-P2-089) through
   * `decisions.purge_synthetic_packs`, which the app role may run but whose deletes it may not make itself. False,
   * deleting nothing, when any pack of the workspace is not synthetic.
   */
  purgeSynthetic(workspaceId: string): Promise<boolean>;
  /** The members' summaries written so far (AIV-P2-011), in no particular order. */
  listSummaries(workspaceId: string, packId: string): Promise<StoredMemberSummary[]>;
  /** Written once per member: a second write for the same member is ignored. */
  insertSummary(summary: StoredMemberSummary): Promise<void>;
  /** The recruiter's note on the pack (AIV-P1-174), or null when none was written or it was cleared. */
  findNote(workspaceId: string, packId: string): Promise<string | null>;
  /** Inserts or replaces the pack's note. */
  saveNote(row: {
    workspaceId: string;
    packId: string;
    note: string | null;
    updatedBy: string;
    updatedAt: Date;
  }): Promise<void>;
  /** What the recruiter knows about each member, for the members with any stored. */
  listFacts(workspaceId: string, packId: string): Promise<StoredFacts[]>;
  /** Inserts or replaces one member's facts. */
  saveFacts(row: {
    workspaceId: string;
    packId: string;
    candidateId: string;
    facts: MemberFacts;
    updatedBy: string;
    updatedAt: Date;
  }): Promise<void>;
};

/** One member's facts as stored: what the recruiter knows and Credalent has not checked (AIV-P1-174). */
export type StoredFacts = MemberFacts & { candidateId: string };

/** A pack as the ranking needs it (AIV-P2-010): which packs the job has and who is in each. */
export type PackSummary = Pick<DecisionPack, 'id' | 'name' | 'status' | 'preparedAt'> & { candidateIds: string[] };

/** The job a pack belongs to, as the context may see it, with the member who owns its hiring decision. */
export type PackJob = JobResource & { hiringOwnerUserId: string | null };

export type Ports = {
  storeFor(tx: Tx): PackStore;
  /** Writes `PackReady.v1` to the outbox in `tx`, so it commits only with the pack (AIV-P0-014). */
  publishPackReady(tx: Tx, pack: DecisionPack): Promise<void>;
  /** Writes `PackMembersAdded.v1` to the outbox in `tx` for members added from `position` on (AIV-P2-011). */
  publishMembersAdded(tx: Tx, pack: DecisionPack, position: number, at: Date): Promise<void>;
  /** Writes one `DecisionsRecorded.v1` for the pack to the outbox in `tx`. */
  publishDecisionsRecorded(tx: Tx, pack: DecisionPack, at: Date): Promise<void>;
  /** Writes `HireCompleted.v1` for the hire to the outbox in `tx` (AIV-P2-032). */
  publishHireCompleted(tx: Tx, hire: Hire): Promise<void>;
  authorize(ctx: WorkspaceContext, action: Action, resource?: JobResource): Promise<void>;
  /** Whether the context's workspace is flagged synthetic (the workspaces contract), for the demo seed's reset. */
  isSyntheticWorkspace(ctx: WorkspaceContext): Promise<boolean>;
  /** The job, or null when the context cannot see it (the jobs contract's `getJob`, under RLS). */
  job(ctx: WorkspaceContext, jobId: string): Promise<PackJob | null>;
  /** The job's approved rubric version and the candidates ranked on it, or null while none is approved. */
  ranking(ctx: WorkspaceContext, jobId: string): Promise<{ rubricVersionId: string; candidateIds: string[] } | null>;
  /** The candidate's latest stored assessment for the job, or null. */
  latestAssessment(
    ctx: WorkspaceContext,
    candidateId: string,
    jobId: string,
  ): Promise<{ id: string; rubricVersionId: string; backedScore: number; upperBound: number } | null>;
  /** Writes `decision.recorded` to the audit log in `ctx.tx`: the last statements before commit (AGENTS.md 3.6). */
  auditDecision(ctx: WorkspaceContext, jobId: string, decision: Decision): Promise<void>;
  /** Writes `hire.recorded` to the audit log in `ctx.tx`: the last statement before commit (AGENTS.md 3.6). */
  auditHire(ctx: WorkspaceContext, hire: Hire): Promise<void>;
  /** Writes `pack.created` with the reason to the audit log in `ctx.tx`, after the pack's other writes (AGENTS.md 3.6). */
  auditPackCreated(ctx: WorkspaceContext, pack: DecisionPack, reason: string): Promise<void>;
  /** Writes `pack.member_added` for one member, with the reason, to the audit log in `ctx.tx`, after the pack's other writes. */
  auditMemberAdded(ctx: WorkspaceContext, jobId: string, member: PackMember, reason: string): Promise<void>;
  /** Writes `pack.note.updated` (the pack and its job, never the note) to the audit log in `ctx.tx`, last. */
  auditNoteUpdated(ctx: WorkspaceContext, pack: DecisionPack): Promise<void>;
  /** Writes `pack.member.facts.updated` with the changed fields' names, never their values, in `ctx.tx`, last. */
  auditFactsUpdated(ctx: WorkspaceContext, pack: DecisionPack, candidateId: string, fields: FactField[]): Promise<void>;
  newId(): string;
  now(): Date;
};

const memberInput = z.strictObject({ candidateId: z.uuid() });
const membersInput = z.array(memberInput).min(1).max(50);
/** Why the candidates join a pack: audited as the note of each addition (AIV-P1-165, AGENTS.md 1.5: who, when, why). */
const reasonInput = z.string().trim().min(1).max(NOTE_MAX);

/** Validated in the use case, whatever the caller checked (AGENTS.md 3.7). */
export const createPackInputSchema = z.strictObject({
  jobId: z.uuid(),
  name: z.string().trim().min(1).max(NAME_MAX),
  members: membersInput,
  reason: reasonInput,
});
export type CreatePackInput = z.input<typeof createPackInputSchema>;
export type MemberInput = z.input<typeof memberInput>;

export const recordDecisionsInputSchema = z.strictObject({
  packId: z.uuid(),
  decisions: z
    .array(
      z.strictObject({
        candidateId: z.uuid(),
        decision: z.enum(DECISIONS),
        note: z.string().trim().min(1).max(NOTE_MAX),
      }),
    )
    .min(1)
    .max(50),
});
export type RecordDecisionsInput = z.input<typeof recordDecisionsInputSchema>;

export const recordHireInputSchema = z.strictObject({ packId: z.uuid(), candidateId: z.uuid(), reason: reasonInput });
export type RecordHireInput = z.input<typeof recordHireInputSchema>;

/**
 * A pack with its members in order, the decisions recorded on it (none until it is `decided`), and the members'
 * summaries written so far (AIV-P2-011): a member with none is still being prepared.
 */
export type PackView = DecisionPack & {
  members: PackMember[];
  decisions: Decision[];
  /** The hires recorded on the pack's members (AIV-P2-032), oldest first. */
  hires: Hire[];
  summaries: StoredMemberSummary[];
  /** Whether the reader may record the pack's decisions (`decision.record`), so the page shows the controls read-only otherwise. */
  mayDecide: boolean;
  /** The recruiter's note for the hiring owner (AIV-P1-174), or null. */
  note: string | null;
  /** What the recruiter knows about each member who has any stored (AIV-P1-174). */
  facts: StoredFacts[];
  /** Whether the reader may write the note and the facts (`pack.prepare` on the job), so the page offers the forms. */
  mayPrepare: boolean;
};

export function packUseCases(ports: Ports) {
  const { storeFor, authorize, now } = ports;

  /** The stored pack and its job when the context may see the job; the job comes from the pack, never the request. */
  async function visible(ctx: WorkspaceContext, packId: string, lock = false) {
    const pack = await storeFor(ctx.tx).findPack(ctx.workspaceId, packId, lock);
    const job = pack && (await ports.job(ctx, pack.jobId));
    return pack && job ? { pack, job } : null;
  }

  /** The pack, locked until commit, when the context may see it and prepare packs on its job (`pack.prepare`). */
  async function preparing(ctx: WorkspaceContext, packId: string) {
    const found = z.uuid().safeParse(packId).success ? await visible(ctx, packId, true) : null;
    if (!found) throw new PackError('pack_not_found');
    await authorize(ctx, 'pack.prepare', found.job);
    return found;
  }

  /** A member per candidate, each with the scores of their latest assessment on the pack's rubric version, read now. */
  async function snapshot(
    ctx: WorkspaceContext,
    pack: Pick<DecisionPack, 'id' | 'jobId' | 'rubricVersionId'>,
    ranked: readonly string[],
    adding: readonly z.output<typeof memberInput>[],
    from: number,
    addedAt: Date,
  ): Promise<PackMember[]> {
    const members: PackMember[] = [];
    for (const [i, { candidateId }] of adding.entries()) {
      // Ranked: assessed on the approved version and still applying to this job (a merged person is not).
      const latest = ranked.includes(candidateId) && (await ports.latestAssessment(ctx, candidateId, pack.jobId));
      if (!latest || latest.rubricVersionId !== pack.rubricVersionId) throw new PackError('candidate_not_assessed');
      members.push({
        workspaceId: ctx.workspaceId,
        packId: pack.id,
        candidateId,
        assessmentId: latest.id,
        backedScore: latest.backedScore,
        upperBound: latest.upperBound,
        position: from + i,
        addedBy: ctx.userId,
        addedAt,
      });
    }
    return members;
  }

  return {
    async createPack(ctx: WorkspaceContext, raw: CreatePackInput): Promise<{ packId: string }> {
      const input = createPackInputSchema.parse(raw);
      const job = await ports.job(ctx, input.jobId);
      if (!job) throw new PackError('job_not_found');
      await authorize(ctx, 'pack.prepare', job);
      const ranking = await ports.ranking(ctx, job.jobId);
      if (!ranking) throw new PackError('rubric_not_approved');
      const pack: DecisionPack = {
        id: ports.newId(),
        workspaceId: ctx.workspaceId,
        jobId: job.jobId,
        rubricVersionId: ranking.rubricVersionId,
        name: input.name,
        preparedBy: ctx.userId,
        preparedAt: now(),
        status: 'ready',
        // From the workspace, never the caller: the demo seed's reset purges only synthetic packs (AIV-P2-089).
        synthetic: await ports.isSyntheticWorkspace(ctx),
      };
      const members = await snapshot(
        ctx,
        pack,
        ranking.candidateIds,
        newMembers([], input.members),
        0,
        pack.preparedAt,
      );
      const store = storeFor(ctx.tx);
      await store.insertPack(pack);
      await store.insertMembers(members);
      await ports.publishPackReady(ctx.tx, pack);
      await ports.auditPackCreated(ctx, pack, input.reason);
      for (const member of members) await ports.auditMemberAdded(ctx, pack.jobId, member, input.reason);
      return { packId: pack.id };
    },

    /** The demo seed's reset (AIV-P2-089): admins; refuses, deleting nothing, a workspace that is not synthetic. */
    async purgeSyntheticPacks(ctx: WorkspaceContext): Promise<void> {
      await authorize(ctx, 'workspace.settings');
      if (!(await ports.isSyntheticWorkspace(ctx))) throw new PackError('not_synthetic');
      if (!(await storeFor(ctx.tx).purgeSynthetic(ctx.workspaceId))) throw new PackError('not_synthetic');
    },

    async addMembers(
      ctx: WorkspaceContext,
      packId: string,
      raw: MemberInput[],
      rawReason: string,
    ): Promise<{ added: number }> {
      const adding = membersInput.parse(raw);
      const reason = reasonInput.parse(rawReason);
      const found = z.uuid().safeParse(packId).success ? await visible(ctx, packId, true) : null;
      if (!found) throw new PackError('pack_not_found');
      const { pack, job } = found;
      await authorize(ctx, 'pack.prepare', job);
      if (pack.status === 'decided') throw new PackError('pack_decided');
      const store = storeFor(ctx.tx);
      const inPack = await store.listMembers(ctx.workspaceId, pack.id);
      const fresh = newMembers(
        inPack.map((m) => m.candidateId),
        adding,
      );
      if (fresh.length === 0) return { added: 0 };
      // A pack is on one rubric version: once the job's approved version moves on, nobody ranked on it can join.
      const ranking = await ports.ranking(ctx, job.jobId);
      const ranked = ranking?.rubricVersionId === pack.rubricVersionId ? ranking.candidateIds : [];
      const addedAt = now();
      const members = await snapshot(ctx, pack, ranked, fresh, inPack.length, addedAt);
      await store.insertMembers(members);
      await ports.publishMembersAdded(ctx.tx, pack, inPack.length, addedAt);
      for (const member of members) await ports.auditMemberAdded(ctx, pack.jobId, member, reason);
      return { added: fresh.length };
    },

    async listPacks(ctx: WorkspaceContext, jobId: string): Promise<PackSummary[]> {
      const job = z.uuid().safeParse(jobId).success ? await ports.job(ctx, jobId) : null;
      if (!job) throw new PackError('job_not_found');
      await authorize(ctx, 'pack.view', job);
      return storeFor(ctx.tx).listForJob(ctx.workspaceId, job.jobId);
    },

    async getPack(ctx: WorkspaceContext, packId: string): Promise<PackView | null> {
      const found = z.uuid().safeParse(packId).success ? await visible(ctx, packId) : null;
      if (!found) return null;
      await authorize(ctx, 'pack.view', found.job);
      const store = storeFor(ctx.tx);
      return {
        ...found.pack,
        members: await store.listMembers(ctx.workspaceId, packId),
        decisions: await store.listDecisions(ctx.workspaceId, packId),
        hires: await store.listHires(ctx.workspaceId, packId),
        summaries: await store.listSummaries(ctx.workspaceId, packId),
        mayDecide: await authorize(ctx, 'decision.record', found.job).then(
          () => true,
          (error: unknown) => (error instanceof ForbiddenError ? false : Promise.reject(error)),
        ),
        note: await store.findNote(ctx.workspaceId, packId),
        facts: await store.listFacts(ctx.workspaceId, packId),
        mayPrepare: await authorize(ctx, 'pack.prepare', found.job).then(
          () => true,
          (error: unknown) => (error instanceof ForbiddenError ? false : Promise.reject(error)),
        ),
      };
    },

    /** The note for the hiring owner (AIV-P1-174); null or empty clears it. Unchanged, nothing is written or audited. */
    async setPackNote(ctx: WorkspaceContext, packId: string, raw: string | null): Promise<void> {
      const note = packNoteSchema.parse(raw);
      const { pack } = await preparing(ctx, packId);
      const store = storeFor(ctx.tx);
      if ((await store.findNote(ctx.workspaceId, pack.id)) === note) return;
      await store.saveNote({
        workspaceId: ctx.workspaceId,
        packId: pack.id,
        note,
        updatedBy: ctx.userId,
        updatedAt: now(),
      });
      await ports.auditNoteUpdated(ctx, pack);
    },

    /** One member's facts (AIV-P1-174), replacing what was stored. Unchanged, nothing is written or audited. */
    async setMemberFacts(
      ctx: WorkspaceContext,
      packId: string,
      candidateId: string,
      raw: MemberFactsInput,
    ): Promise<void> {
      const facts = memberFactsSchema.parse(raw);
      const { pack } = await preparing(ctx, packId);
      const store = storeFor(ctx.tx);
      if (!(await store.listMembers(ctx.workspaceId, pack.id)).some((m) => m.candidateId === candidateId))
        throw new PackError('not_a_member');
      const before = (await store.listFacts(ctx.workspaceId, pack.id)).find((f) => f.candidateId === candidateId);
      const fields = changedFields(before ?? NO_FACTS, facts);
      if (fields.length === 0) return;
      await store.saveFacts({
        workspaceId: ctx.workspaceId,
        packId: pack.id,
        candidateId,
        facts,
        updatedBy: ctx.userId,
        updatedAt: now(),
      });
      await ports.auditFactsUpdated(ctx, pack, candidateId, fields);
    },

    /** Stores the decisions and one event. It moves no stage and contacts nobody (AGENTS.md 1.5). */
    async recordDecisions(ctx: WorkspaceContext, raw: RecordDecisionsInput): Promise<{ decidedAt: Date }> {
      const input = recordDecisionsInputSchema.parse(raw);
      const found = await visible(ctx, input.packId, true);
      if (!found) throw new PackError('pack_not_found');
      const { pack, job } = found;
      // SAFETY: admins and recruiters alone record; every hiring owner and interviewer is refused (AIV-P1-217).
      await authorize(ctx, 'decision.record', job);
      if (pack.status !== 'ready') throw new PackError(pack.status === 'decided' ? 'pack_decided' : 'pack_not_ready');
      const store = storeFor(ctx.tx);
      const members = (await store.listMembers(ctx.workspaceId, pack.id)).map((m) => m.candidateId);
      const decided = input.decisions.map((d) => d.candidateId);
      if (!coversMembers(members, decided)) throw new PackError('decisions_incomplete');
      const decidedAt = now();
      const decisions: Decision[] = input.decisions.map((d) => ({
        workspaceId: ctx.workspaceId,
        packId: pack.id,
        candidateId: d.candidateId,
        decision: d.decision,
        decidedBy: ctx.userId,
        decidedAt,
        note: d.note,
      }));
      await store.insertDecisions(decisions);
      await store.setStatus(ctx.workspaceId, pack.id, 'decided');
      await ports.publishDecisionsRecorded(ctx.tx, pack, decidedAt);
      for (const decision of decisions) await ports.auditDecision(ctx, job.jobId, decision);
      return { decidedAt };
    },

    async recordHire(ctx: WorkspaceContext, raw: RecordHireInput): Promise<{ recordedAt: Date }> {
      const input = recordHireInputSchema.parse(raw);
      const found = await visible(ctx, input.packId, true);
      if (!found) throw new PackError('pack_not_found');
      const { pack, job } = found;
      // SAFETY: admins and recruiters alone record a hire, as they record the decisions (AIV-P1-217).
      await authorize(ctx, 'decision.record', job);
      if (pack.status !== 'decided') throw new PackError('pack_not_ready');
      const store = storeFor(ctx.tx);
      const decided = (await store.listDecisions(ctx.workspaceId, pack.id)).find(
        (d) => d.candidateId === input.candidateId,
      );
      if (decided?.decision !== 'advance') throw new PackError('not_advanced');
      const hire: Hire = {
        workspaceId: ctx.workspaceId,
        packId: pack.id,
        jobId: pack.jobId,
        candidateId: input.candidateId,
        recordedBy: ctx.userId,
        recordedAt: now(),
        note: input.reason,
      };
      if (!(await store.insertHire(hire))) throw new PackError('hire_recorded');
      await ports.publishHireCompleted(ctx.tx, hire);
      await ports.auditHire(ctx, hire);
      return { recordedAt: hire.recordedAt };
    },
  };
}
