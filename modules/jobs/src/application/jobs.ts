import type { NewEntry } from '@credalent/audit';
import type { Tx } from '@credalent/db';
import {
  ForbiddenError,
  type Action,
  type Client,
  type JobResource,
  type SetJobOwnerInput,
  type WorkspaceContext,
} from '@credalent/workspaces';
import {
  codeAnchorsOf,
  offeredJobTypes,
  type CatalogueVersion,
  type CompetencyCodeAnchors,
} from '../domain/catalogue.ts';
import {
  approvesAs,
  assertTransition,
  assertValidCompetencies,
  assertValidPayBand,
  changedDetails,
  describeChanges,
  editsInPlace,
  JobError,
  nextAction,
  rebalanceWeights,
  toPublicListing,
  validPublicDescriptor,
  validDeadline,
  validReason,
  validReturnNote,
  type Competency,
  type DeskJob,
  type Job,
  type JobDetails,
  type JobHeader,
  type JobStage,
  type PublicListing,
  type Rubric,
  type RubricApproval,
  type RubricToApprove,
  type RubricVersion,
} from '../domain/job.ts';
import { slugFor } from '../domain/public-job.ts';

/**
 * The store over one workspace-scoped transaction. Every method filters by `workspaceId`, and every job read also by
 * the transaction's job scope (ADR-005 point 6), so a hiring owner's query returns only granted jobs.
 */
export type JobStore = {
  insertJob(job: Job): Promise<void>;
  getJob(workspaceId: string, jobId: string, opts?: { lock: boolean }): Promise<Job | null>;
  listJobs(workspaceId: string): Promise<Job[]>;
  /** Per job with any rubric version: whether one is approved, and the latest version's status. */
  rubricStates(workspaceId: string): Promise<{ jobId: string; approved: boolean; latest: RubricVersion['status'] }[]>;
  /** The job's highest-numbered version, or null when it has none. */
  latestVersion(workspaceId: string, jobId: string): Promise<RubricVersion | null>;
  getVersion(workspaceId: string, versionId: string): Promise<RubricVersion | null>;
  /** Every version of the job, newest first. */
  listVersions(workspaceId: string, jobId: string): Promise<RubricVersion[]>;
  approvedVersion(workspaceId: string, jobId: string): Promise<RubricVersion | null>;
  competencies(workspaceId: string, versionId: string): Promise<Competency[]>;
  /** The version's competencies by id and name, in position order (AIV-P1-190). */
  competencyNames(workspaceId: string, versionId: string): Promise<{ id: string; name: string }[]>;
  insertVersion(version: RubricVersion, competencies: Competency[]): Promise<void>;
  /** Replaces a not-yet-approved version's statement, note, revision and competencies, and sets it back to draft. */
  replaceDraft(version: RubricVersion, competencies: Competency[]): Promise<void>;
  setHiringOwner(workspaceId: string, jobId: string, hiringOwnerUserId: string | null): Promise<void>;
  setDetails(workspaceId: string, jobId: string, details: JobDetails): Promise<void>;
  /**
   * Sets the stage and when it changed (`at`, also the close time when `closed`, cleared otherwise); `stageBeforeClose`
   * is kept only while the job is closed, and cleared otherwise.
   */
  setStage(
    workspaceId: string,
    jobId: string,
    stage: JobStage,
    at: Date,
    stageBeforeClose?: JobStage | null,
  ): Promise<void>;
  /** Sets whether the job is listed on the candidate site, with its descriptor and publish time. */
  setPublication(
    workspaceId: string,
    jobId: string,
    publication: Pick<Job, 'published' | 'publicDescriptor' | 'publishedAt'>,
  ): Promise<void>;
  /**
   * Writes the job's public listing (AIV-P3-002), open. A job published before keeps its first slug, so its links
   * keep working; everything else is replaced.
   */
  upsertPublicJob(row: PublicJobRow): Promise<void>;
  /** The slug of the job's public listing, or null when it was never published. */
  publicSlug(workspaceId: string, jobId: string): Promise<string | null>;
  /** Marks the job's public listing as no longer open. */
  closePublicJob(workspaceId: string, jobId: string): Promise<void>;
  /** Hides (or shows again) every public listing of the workspace, open or not, without changing `open`. */
  pausePublicJobs(workspaceId: string, paused: boolean): Promise<void>;
  setStatus(
    workspaceId: string,
    versionId: string,
    status: RubricVersion['status'],
    change?: Partial<Pick<RubricVersion, 'approvedBy' | 'approvedAt' | 'submittedBy' | 'returnNote'>> & {
      submittedAt?: Date;
    },
  ): Promise<void>;
  /** Per visible job: the version awaiting approval, and any version approved at or after `approvedSince`. */
  rubricApprovals(
    workspaceId: string,
    approvedSince: Date,
  ): Promise<(Omit<RubricApproval, 'status'> & { status: RubricVersion['status']; approvedBy: string | null })[]>;
  /** Each job's open draft or returned version, oldest job first (AIV-P1-084). */
  openRubrics(workspaceId: string): Promise<RubricToApprove[]>;
  /** Deletes every job of the workspace and its rubrics and listings; false, deleting nothing, if any is not synthetic. */
  deleteSyntheticJobs(workspaceId: string): Promise<boolean>;
};

export type Ports = {
  storeFor(tx: Tx): JobStore;
  /** The workspaces contract's `authorize`: role, and for job-scoped roles a job grant (ADR-005 point 6). */
  authorize(ctx: WorkspaceContext, action: Action, resource?: JobResource): Promise<void>;
  /** The workspaces contract's `listClients`, to check a job's client belongs to the workspace. */
  listClients(ctx: WorkspaceContext): Promise<Client[]>;
  /**
   * The workspaces contract's `setJobOwner` (AIV-P1-056): the hiring owner gets the job's grant, the previous one loses
   * it. Refuses an owner who is not an active hiring owner.
   */
  setJobOwner(ctx: WorkspaceContext, input: SetJobOwnerInput): Promise<void>;
  /** The latest published catalogue (ADR-013 point 15), or published version `version`, read in `ctx.tx`. */
  publishedCatalogue(ctx: WorkspaceContext, version?: number): Promise<CatalogueVersion>;
  /** Whether the context's workspace is flagged synthetic (AGENTS.md 1.1). */
  isSyntheticWorkspace(ctx: WorkspaceContext): Promise<boolean>;
  /**
   * Writes `RubricApproved.v1` to the jobs outbox in `ctx.tx`, so it commits only with the approval; it is what starts
   * assessment (AIV-P1-031). Nothing else publishes it.
   */
  publishRubricApproved(ctx: WorkspaceContext, event: RubricApprovedEvent): Promise<void>;
  /** Writes `JobPublished.v1` or `JobUnpublished.v1` to the jobs outbox in `ctx.tx` (AIV-P1-015). */
  publishListingChange(
    ctx: WorkspaceContext,
    event: { listed: boolean; jobId: string; occurredAt: Date },
  ): Promise<void>;
  /** The audit contract's `record` in `ctx.tx`; always the last write before commit (AGENTS.md 3.6). */
  audit(ctx: WorkspaceContext, entry: NewEntry): Promise<void>;
  newId(): string;
  now(): Date;
};

/** What the new-job form knows. Its server action validates the shape with zod (AGENTS.md 3.7). */
export type CreateJobInput = Pick<Job, 'title' | 'jobType' | 'description' | 'synthetic'> &
  Partial<Pick<Job, 'team' | 'clientId' | 'location' | 'hiringOwnerUserId' | 'payBand'>>;

/** The assistant ("Claude") and MCP tool a change came through (AIV-P1-230, ADR-021 point 5), for its audit entry. */
export type Connector = { client: string; tool: string };

/** A new job with its first rubric's competencies, in display order (AIV-P1-010). */
export type CreateJobWithDraftRubricInput = CreateJobInput & { competencies: Competency[] };

/**
 * A rubric as the recruiter saves it; competencies in display order. `base` is the version the editor opened (the open
 * draft, or the approved version when none is open) and its revision; a save from an older copy is refused. With no
 * `changeNote`, the note is written from the changes to the approved version.
 */
export type SaveRubricInput = {
  successStatement: string;
  changeNote?: string | null;
  competencies: Competency[];
  base?: { versionId: string; revision: number };
};

/** One row of the candidate site's read model, as the publishing transaction writes it. */
export type PublicJobRow = {
  jobId: string;
  workspaceId: string;
  slug: string;
  listing: PublicListing & { descriptor: string };
  postedAt: Date;
};

/** RubricApproved.v1's payload: opaque ids only (AGENTS.md 3.1). */
export type RubricApprovedEvent = {
  jobId: string;
  rubricVersionId: string;
  supersededVersionId: string | null;
  occurredAt: Date;
};

/** How long an approval stays on the desk as done. shortcut: fixed at a week; desk queues (AIV-P2-017) replace it. */
const DONE_ON_DESK_MS = 7 * 24 * 60 * 60 * 1000;

/** What the recruiter confirms in the publish preview. */
export type PublishJobInput = { publicDescriptor: string };

const resourceOf = (job: Job): JobResource => ({ jobId: job.id, clientId: job.clientId });

export function jobsUseCases({
  storeFor,
  authorize,
  listClients,
  setJobOwner,
  publishedCatalogue,
  isSyntheticWorkspace,
  publishRubricApproved,
  publishListingChange,
  audit,
  newId,
  now,
}: Ports) {
  /** The job if the context may see it (row-level security and the repository hide the rest), else `not_found`. */
  async function visibleJob(ctx: WorkspaceContext, jobId: string, action: Action, lock = false): Promise<Job> {
    const job = await storeFor(ctx.tx).getJob(ctx.workspaceId, jobId, { lock });
    if (!job) throw new JobError('not_found');
    await authorize(ctx, action, resourceOf(job));
    return job;
  }

  /**
   * Writes the published job's public listing from its approved rubric, in the same transaction (AIV-P3-002).
   * shortcut: a job published before AIV-P3-002 has no listing until it is published again or its next rubric version
   * is approved (no publish screen existed, so none is expected); a migration cannot backfill, as FORCE RLS hides
   * every workspace's jobs from the migrator.
   */
  async function writePublicJob(
    ctx: WorkspaceContext,
    job: Job,
    versionId: string,
    publicDescriptor: string,
    postedAt: Date,
  ) {
    const store = storeFor(ctx.tx);
    const listing = toPublicListing({ ...job, publicDescriptor }, await store.competencies(ctx.workspaceId, versionId));
    // The last 48 random bits of a fresh UUIDv7 (its head is a timestamp): unique across every workspace's same-titled
    // jobs in practice, and says nothing about the job's id. Ignored when the job already has a listing.
    const slug = slugFor(job.title, newId().slice(-12));
    await store.upsertPublicJob({
      jobId: job.id,
      workspaceId: ctx.workspaceId,
      slug,
      listing: { ...listing, descriptor: publicDescriptor },
      postedAt,
    });
  }

  /** Takes a published job off the candidate site and audits it; the caller has authorised and locked the job. */
  async function takeDown(ctx: WorkspaceContext, job: Job) {
    const store = storeFor(ctx.tx);
    await store.setPublication(ctx.workspaceId, job.id, {
      published: false,
      publicDescriptor: job.publicDescriptor,
      publishedAt: job.publishedAt,
    });
    await store.closePublicJob(ctx.workspaceId, job.id);
    await publishListingChange(ctx, { listed: false, jobId: job.id, occurredAt: now() });
    await audit(ctx, {
      action: 'job.unpublished',
      subject: { type: 'job', id: job.id },
      before: { published: true },
      after: { published: false },
    });
  }

  /**
   * A version the context may approve or return, locked through its job row so decisions on one job run one after the
   * other: `rubric.approve` (admins, recruiters and granted hiring owners), then only the job's own hiring owner, an
   * admin or a recruiter (ADR-014). A draft or returned version is approved directly only by an admin or recruiter: the
   * hiring owner decides only what was sent to them.
   */
  async function decidable(ctx: WorkspaceContext, versionId: string, to: 'approved' | 'returned', revision?: number) {
    const store = storeFor(ctx.tx);
    const found = await store.getVersion(ctx.workspaceId, versionId);
    if (!found) throw new JobError('not_found');
    const job = await visibleJob(ctx, found.jobId, 'rubric.approve', true);
    const actingAs = approvesAs(ctx.role, ctx.userId, job);
    if (!actingAs) throw new ForbiddenError();
    const version = await store.getVersion(ctx.workspaceId, versionId);
    if (!version) throw new JobError('not_found');
    // Authorised first, so a refused caller always gets 403: a hiring owner decides only a version sent to them, and
    // only the job's hiring owner returns one (a recruiter would edit it instead).
    if (version.status !== 'awaiting_approval' && ctx.role === 'hiring_owner') throw new ForbiddenError();
    if (to === 'returned' && actingAs !== 'owner') throw new ForbiddenError();
    if (revision !== undefined && version.revision !== revision) throw new JobError('stale');
    assertTransition(version.status, to);
    return { job, version, actingAs };
  }

  /**
   * Validates and inserts a new job at stage "defining rubric"; the caller has authorised `job.create` and audits. The
   * job type must be one the published catalogue offers: a retired one stays on old jobs but starts no new one.
   */
  async function insertNewJob(ctx: WorkspaceContext, input: CreateJobInput, catalogue: CatalogueVersion): Promise<Job> {
    const title = input.title.trim();
    if (!title) throw new JobError('title');
    if (!offeredJobTypes(catalogue).some((t) => t.key === input.jobType)) throw new JobError('job_type');
    const payBand = input.payBand ?? null;
    assertValidPayBand(payBand);
    const clientId = input.clientId ?? null;
    // listClients checks client.manage, which allows the same roles as job.create.
    if (clientId && !(await listClients(ctx)).some((c) => c.id === clientId && !c.archivedAt))
      throw new JobError('client_not_found');
    const job: Job = {
      id: newId(),
      workspaceId: ctx.workspaceId,
      title,
      jobType: input.jobType,
      description: input.description.trim(),
      team: input.team?.trim() || null,
      clientId,
      location: input.location?.trim() || null,
      hiringOwnerUserId: input.hiringOwnerUserId ?? null,
      stage: 'defining_rubric',
      stageBeforeClose: null,
      published: false,
      publicDescriptor: null,
      publishedAt: null,
      payBand,
      synthetic: input.synthetic,
      createdBy: ctx.userId,
      createdAt: now(),
      stageChangedAt: now(),
      closedAt: null,
      nextDeadline: null,
    };
    await storeFor(ctx.tx).insertJob(job);
    return job;
  }

  /**
   * The new job's hiring owner gets its grant, and only it (AIV-P1-056); setJobOwner refuses anyone but an active hiring
   * owner. Called after the job's own writes, so only audit entries follow (AGENTS.md 3.6).
   */
  async function grantOwner(ctx: WorkspaceContext, job: Job) {
    if (job.hiringOwnerUserId)
      await setJobOwner(ctx, { jobId: job.id, previousOwnerId: null, ownerId: job.hiringOwnerUserId });
  }

  return {
    async createJob(ctx: WorkspaceContext, input: CreateJobInput, connector?: Connector): Promise<Job> {
      await authorize(ctx, 'job.create');
      const job = await insertNewJob(ctx, input, await publishedCatalogue(ctx));
      await grantOwner(ctx, job);
      await audit(ctx, {
        action: 'job.created',
        subject: { type: 'job', id: job.id },
        after: {
          clientId: job.clientId,
          hiringOwnerUserId: job.hiringOwnerUserId,
          ...(connector && { via: 'connector', client: connector.client, tool: connector.tool }),
        },
      });
      return job;
    },

    /**
     * Saves a new job with its first rubric (AIV-P1-010), in the one transaction: the job, version 1 as a draft and its
     * competencies in display order, weights rebalanced to total 100. Nothing is written when any of it is refused.
     */
    async createJobWithDraftRubric(
      ctx: WorkspaceContext,
      input: CreateJobWithDraftRubricInput,
    ): Promise<{ job: Job; rubricVersion: RubricVersion }> {
      await authorize(ctx, 'job.create');
      const competencies = rebalanceWeights(input.competencies);
      const catalogue = await publishedCatalogue(ctx);
      assertValidCompetencies(competencies, catalogue);
      const job = await insertNewJob(ctx, input, catalogue);
      const rubricVersion: RubricVersion = {
        id: newId(),
        workspaceId: ctx.workspaceId,
        jobId: job.id,
        version: 1,
        status: 'draft',
        // The success statement is written on the rubric page (AIV-P1-012), before approval.
        successStatement: '',
        changeNote: null,
        createdBy: ctx.userId,
        createdAt: job.createdAt,
        approvedBy: null,
        approvedAt: null,
        submittedBy: null,
        returnNote: null,
        revision: 0,
        catalogueVersion: catalogue.version,
      };
      await storeFor(ctx.tx).insertVersion(rubricVersion, competencies);
      await grantOwner(ctx, job);
      await audit(ctx, {
        action: 'job.created',
        subject: { type: 'job', id: job.id },
        after: {
          clientId: job.clientId,
          hiringOwnerUserId: job.hiringOwnerUserId,
          rubricVersionId: rubricVersion.id,
          rubricStatus: rubricVersion.status,
        },
      });
      return { job, rubricVersion };
    },

    /**
     * Admins (AIV-P1-056, AIV-P1-097): the job's hiring owner becomes `ownerId` (null: none). The new owner gets a grant
     * on the job and the previous one loses theirs (audited by the workspaces module), `alongside` runs next (the
     * rubric email), and `job.hiring_owner_changed` with the reason is the last write.
     */
    async changeHiringOwner(
      ctx: WorkspaceContext,
      jobId: string,
      ownerId: string | null,
      options: { reason?: string; alongside?: (changed: Job) => Promise<void> } = {},
    ): Promise<void> {
      const job = await visibleJob(ctx, jobId, 'job.change_owner', true);
      if (job.hiringOwnerUserId === ownerId) return;
      await storeFor(ctx.tx).setHiringOwner(ctx.workspaceId, job.id, ownerId);
      await setJobOwner(ctx, {
        jobId: job.id,
        previousOwnerId: job.hiringOwnerUserId,
        ownerId,
        ...(options.reason && { reason: options.reason }),
      });
      await options.alongside?.({ ...job, hiringOwnerUserId: ownerId });
      await audit(ctx, {
        action: 'job.hiring_owner_changed',
        subject: { type: 'job', id: job.id },
        ...(options.reason && { note: options.reason }),
        before: { hiringOwnerUserId: job.hiringOwnerUserId },
        after: { hiringOwnerUserId: ownerId },
      });
    },

    /** Moves the job to `stage` (AIV-P1-067); past "defining rubric" only with an approved rubric. Audited. */
    async changeStage(ctx: WorkspaceContext, jobId: string, stage: JobStage): Promise<void> {
      const job = await visibleJob(ctx, jobId, 'job.change_stage', true);
      if (job.stage === stage) return;
      const store = storeFor(ctx.tx);
      if (stage !== 'defining_rubric' && !(await store.approvedVersion(ctx.workspaceId, job.id)))
        throw new JobError('stage_needs_rubric');
      await store.setStage(ctx.workspaceId, job.id, stage, now());
      await audit(ctx, {
        action: 'job.stage_changed',
        subject: { type: 'job', id: job.id },
        before: { stage: job.stage },
        after: { stage },
      });
    },

    /**
     * Closes the job (AIV-P1-206), keeping the stage it closes from for reopening; a published job leaves the candidate
     * site in the same transaction. No candidate is moved or contacted. Closing a closed job writes nothing.
     */
    async closeJob(ctx: WorkspaceContext, jobId: string, reason: string): Promise<void> {
      const job = await visibleJob(ctx, jobId, 'job.change_stage', true);
      const note = validReason(reason);
      if (job.stage === 'closed') return;
      await storeFor(ctx.tx).setStage(ctx.workspaceId, job.id, 'closed', now(), job.stage);
      if (job.published) await takeDown(ctx, job);
      await audit(ctx, {
        action: 'job.closed',
        subject: { type: 'job', id: job.id },
        note,
        before: { stage: job.stage },
        after: { stage: 'closed' },
      });
    },

    /** Returns a closed job to the stage it was closed from (AIV-P1-206). Reopening an open job writes nothing. */
    async reopenJob(ctx: WorkspaceContext, jobId: string, reason: string): Promise<void> {
      const job = await visibleJob(ctx, jobId, 'job.change_stage', true);
      const note = validReason(reason);
      if (job.stage !== 'closed') return;
      // A job closed through changeStage has no stage kept; it starts again from its rubric.
      const stage = job.stageBeforeClose ?? 'defining_rubric';
      await storeFor(ctx.tx).setStage(ctx.workspaceId, job.id, stage, now());
      await audit(ctx, {
        action: 'job.reopened',
        subject: { type: 'job', id: job.id },
        note,
        before: { stage: 'closed' },
        after: { stage },
      });
    },

    /**
     * Corrects the job's title, description and location (AIV-P1-207). Never touches the rubric: no new version, no
     * approval request, no re-draft, no re-score. A published job's listing is rewritten in the same transaction, so
     * candidates see the change. An unchanged submit writes nothing. Audited with the changed fields' names only.
     */
    async updateJobDetails(ctx: WorkspaceContext, jobId: string, input: JobDetails): Promise<void> {
      const job = await visibleJob(ctx, jobId, 'job.edit_details', true);
      const title = input.title.trim();
      if (!title) throw new JobError('title');
      const next: JobDetails = {
        title,
        description: input.description.trim(),
        location: input.location?.trim() || null,
        ...(input.nextDeadline !== undefined && { nextDeadline: validDeadline(input.nextDeadline) }),
      };
      const changed = changedDetails(job, next);
      if (changed.length === 0) return;
      const store = storeFor(ctx.tx);
      await store.setDetails(ctx.workspaceId, job.id, next);
      const approved = job.published && (await store.approvedVersion(ctx.workspaceId, job.id));
      if (approved && job.publicDescriptor && job.publishedAt)
        await writePublicJob(ctx, { ...job, ...next }, approved.id, job.publicDescriptor, job.publishedAt);
      // The changed fields' names only ("title,location"), never their text.
      await audit(ctx, {
        action: 'job.details_updated',
        subject: { type: 'job', id: job.id },
        after: { changed: changed.join(',') },
      });
    },

    /** Null when the job does not exist or the context's job scope does not reach it. */
    async getJob(ctx: WorkspaceContext, jobId: string): Promise<Job | null> {
      const job = await storeFor(ctx.tx).getJob(ctx.workspaceId, jobId);
      if (!job) return null;
      await authorize(ctx, 'job.view', resourceOf(job));
      return job;
    },

    // shortcut: no paging; the jobs list screen (AIV-P1-007) adds it.
    async listJobs(ctx: WorkspaceContext): Promise<Job[]> {
      await authorize(ctx, 'job.list');
      return storeFor(ctx.tx).listJobs(ctx.workspaceId);
    },

    /** The Jobs list: every visible job with its rubric state and next action (AIV-P1-006). */
    async listJobsForDesk(ctx: WorkspaceContext): Promise<DeskJob[]> {
      await authorize(ctx, 'job.list');
      const store = storeFor(ctx.tx);
      const list = await store.listJobs(ctx.workspaceId);
      const states = new Map((await store.rubricStates(ctx.workspaceId)).map((s) => [s.jobId, s]));
      return list.map((job) => {
        const state = states.get(job.id);
        const rubric = { approved: state?.approved ?? false, latest: state?.latest ?? null };
        // shortcut: coverage comes from assessment, open evidence requests from evidence requests (AIV-P1-037) and pack
        // readiness from the pack page with decisions (AIV-P2-011, #125); until then not yet available. The assessed count is composed in apps/web.
        return {
          ...job,
          rubric,
          coveragePercent: null,
          nextAction: nextAction(rubric, { packReady: null, openEvidenceRequests: null }),
        };
      });
    },

    /** Every job page's header (AIV-P1-011); null as `getJob`. */
    async getJobHeader(ctx: WorkspaceContext, jobId: string): Promise<JobHeader | null> {
      const store = storeFor(ctx.tx);
      const job = await store.getJob(ctx.workspaceId, jobId);
      if (!job) return null;
      await authorize(ctx, 'job.view', resourceOf(job));
      const approved = await store.approvedVersion(ctx.workspaceId, jobId);
      const latest = await store.latestVersion(ctx.workspaceId, jobId);
      const publicSlug = job.published ? await store.publicSlug(ctx.workspaceId, jobId) : null;
      // shortcut: interviews (AIV-P2-001) and decision packs (AIV-P2-011, #125) report nothing yet, so the header shows
      // them as not started.
      return { job, approved, latest, publicSlug };
    },

    /** The rubric page (AIV-P1-012): every version with its competencies, newest first; null as `getJob`. */
    async listRubricVersions(ctx: WorkspaceContext, jobId: string): Promise<Rubric[] | null> {
      const store = storeFor(ctx.tx);
      const job = await store.getJob(ctx.workspaceId, jobId);
      if (!job) return null;
      await authorize(ctx, 'job.view', resourceOf(job));
      // shortcut: one competency read per version; a job has a handful of versions. Join them if that grows.
      const versions = await store.listVersions(ctx.workspaceId, jobId);
      return Promise.all(
        versions.map(async (v) => ({ ...v, competencies: await store.competencies(ctx.workspaceId, v.id) })),
      );
    },

    /** What assessment reads: the job's approved version, never a draft; null when none is approved yet. */
    async getApprovedRubric(ctx: WorkspaceContext, jobId: string): Promise<Rubric | null> {
      const store = storeFor(ctx.tx);
      const job = await store.getJob(ctx.workspaceId, jobId);
      if (!job) return null;
      await authorize(ctx, 'job.view', resourceOf(job));
      const version = await store.approvedVersion(ctx.workspaceId, jobId);
      return version && { ...version, competencies: await store.competencies(ctx.workspaceId, version.id) };
    },

    /**
     * The code anchors of a rubric version's competencies (AIV-P1-190), from the catalogue version it was seeded from,
     * so a later catalogue never changes them; competencies without anchors are left out. `not_found` when the version
     * or its job is not visible (another workspace, or a job outside the member's scope).
     */
    async codeAnchorsFor(ctx: WorkspaceContext, rubricVersionId: string): Promise<CompetencyCodeAnchors[]> {
      const store = storeFor(ctx.tx);
      const version = await store.getVersion(ctx.workspaceId, rubricVersionId);
      if (!version) throw new JobError('not_found');
      const job = await visibleJob(ctx, version.jobId, 'job.view');
      if (version.catalogueVersion === null) return [];
      const jobType = (await publishedCatalogue(ctx, version.catalogueVersion)).jobTypes.find(
        (t) => t.key === job.jobType,
      );
      return (await store.competencyNames(ctx.workspaceId, version.id)).flatMap((c) => {
        const anchors = codeAnchorsOf(jobType, c.name);
        return anchors ? [{ competencyId: c.id, name: c.name, anchors }] : [];
      });
    },

    /**
     * Saves the job's rubric: edits the version not yet approved in place (back to draft), or, when the latest is
     * approved or there is none, starts the next version. The approved version stays in force meanwhile.
     */
    async saveRubric(ctx: WorkspaceContext, jobId: string, input: SaveRubricInput): Promise<RubricVersion> {
      // Locks the job row, so two saves cannot both take the same next version number.
      const job = await visibleJob(ctx, jobId, 'rubric.edit', true);
      const store = storeFor(ctx.tx);
      const latest = await store.latestVersion(ctx.workspaceId, job.id);
      // A competency from a pack retired since keeps it; a retired pack starts no new one.
      const kept = latest ? await store.competencies(ctx.workspaceId, latest.id) : [];
      const catalogue = await publishedCatalogue(ctx);
      assertValidCompetencies(input.competencies, catalogue, kept);
      // One open version per job (rubric_version_one_open_idx): editing resumes it.
      const open = latest && editsInPlace(latest) ? latest : null;
      const approved = await store.approvedVersion(ctx.workspaceId, job.id);
      // Optimistic concurrency: the job row lock orders saves, and an editor's copy must still be the latest.
      const expected = open ?? approved;
      if (input.base && (expected?.id !== input.base.versionId || expected.revision !== input.base.revision))
        throw new JobError('stale');
      const content = {
        successStatement: input.successStatement.trim(),
        changeNote:
          input.changeNote?.trim() ||
          (approved && describeChanges(await store.competencies(ctx.workspaceId, approved.id), input.competencies)) ||
          null,
        status: 'draft' as const,
      };
      // Audited, with the status it had: saving a version awaiting approval takes it back to draft (AIV-P1-013).
      const saved = async (version: RubricVersion) => {
        await audit(ctx, {
          action: 'rubric.saved',
          subject: { type: 'rubric_version', id: version.id },
          before: { status: open?.status ?? null, revision: open?.revision ?? null },
          after: { status: version.status, jobId: job.id, version: version.version, revision: version.revision },
        });
        return version;
      };
      if (open) {
        // Re-seeded: its competencies were just checked against this catalogue version.
        const version = { ...open, ...content, revision: open.revision + 1, catalogueVersion: catalogue.version };
        await store.replaceDraft(version, input.competencies);
        return saved(version);
      }
      const version: RubricVersion = {
        id: newId(),
        workspaceId: ctx.workspaceId,
        jobId: job.id,
        version: (latest?.version ?? 0) + 1,
        ...content,
        createdBy: ctx.userId,
        createdAt: now(),
        approvedBy: null,
        approvedAt: null,
        submittedBy: null,
        returnNote: null,
        revision: 0,
        catalogueVersion: catalogue.version,
      };
      await store.insertVersion(version, input.competencies);
      return saved(version);
    },

    /**
     * Sends a draft for the hiring owner's approval (AIV-P1-013). The approved version stays in force, so assessment
     * and ranking do not change until this one is approved. Records who sent it, whom the decision is reported to
     * (AIV-P1-014), and clears a previous return note. Audited.
     */
    async submitRubric(
      ctx: WorkspaceContext,
      versionId: string,
      alongside?: (sent: RubricVersion) => Promise<void>,
    ): Promise<RubricVersion> {
      const store = storeFor(ctx.tx);
      const found = await store.getVersion(ctx.workspaceId, versionId);
      if (!found) throw new JobError('not_found');
      await visibleJob(ctx, found.jobId, 'rubric.edit', true);
      const version = await store.getVersion(ctx.workspaceId, versionId);
      if (!version) throw new JobError('not_found');
      assertTransition(version.status, 'awaiting_approval');
      await store.setStatus(ctx.workspaceId, versionId, 'awaiting_approval', {
        submittedBy: ctx.userId,
        submittedAt: now(),
        returnNote: null,
      });
      const sent: RubricVersion = {
        ...version,
        status: 'awaiting_approval',
        submittedBy: ctx.userId,
        returnNote: null,
      };
      await alongside?.(sent);
      await audit(ctx, {
        action: 'rubric.submitted',
        subject: { type: 'rubric_version', id: versionId },
        before: { status: version.status },
        after: { status: 'awaiting_approval', jobId: version.jobId, version: version.version },
      });
      return sent;
    },

    /**
     * An admin or recruiter approves the job's open version (draft, returned or awaiting approval), or the job's hiring
     * owner the version sent to them (AIV-P1-014, ADR-014); `actingAs` records which. The previously approved version becomes superseded and RubricApproved.v1 is written to the outbox,
     * which starts assessment, in this transaction. `revision` is the copy the approver read; an older copy throws
     * `JobError('stale')`. `reason` is what the approver wrote when confirming (AIV-P1-165), kept as the audit note.
     */
    async approveRubric(
      ctx: WorkspaceContext,
      versionId: string,
      revision?: number,
      alongside?: () => Promise<void>,
      reason?: string,
    ): Promise<void> {
      const { job, version, actingAs } = await decidable(ctx, versionId, 'approved', revision);
      const store = storeFor(ctx.tx);
      const previous = await store.approvedVersion(ctx.workspaceId, job.id);
      // Superseded first: the partial unique index allows one approved version per job at any moment.
      if (previous) await store.setStatus(ctx.workspaceId, previous.id, 'superseded');
      const at = now();
      await store.setStatus(ctx.workspaceId, versionId, 'approved', { approvedBy: ctx.userId, approvedAt: at });
      // A published job's listing follows the approved version at once; a draft never reaches it.
      if (job.published && job.publicDescriptor && job.publishedAt)
        await writePublicJob(ctx, job, versionId, job.publicDescriptor, job.publishedAt);
      await publishRubricApproved(ctx, {
        jobId: job.id,
        rubricVersionId: versionId,
        supersededVersionId: previous?.id ?? null,
        occurredAt: at,
      });
      await alongside?.();
      await audit(ctx, {
        action: 'rubric.approved',
        subject: { type: 'rubric_version', id: versionId },
        ...(reason?.trim() && { note: reason.trim() }),
        before: { status: version.status, approvedVersionId: previous?.id ?? null },
        after: { status: 'approved', jobId: job.id, version: version.version, actingAs },
      });
    },

    /**
     * The job's hiring owner returns the version sent to them with a note (AIV-P1-014, ADR-014); a recruiter edits
     * their own version instead. The approved version stays in force. `revision` as `approveRubric`. Audited with the note.
     */
    async returnRubric(
      ctx: WorkspaceContext,
      versionId: string,
      note: string,
      revision?: number,
      alongside?: () => Promise<void>,
    ): Promise<void> {
      // Authorised first: a refused caller gets 403, never a note error.
      const { job, version, actingAs } = await decidable(ctx, versionId, 'returned', revision);
      const returnNote = validReturnNote(note);
      await storeFor(ctx.tx).setStatus(ctx.workspaceId, versionId, 'returned', { returnNote });
      await alongside?.();
      await audit(ctx, {
        action: 'rubric.returned',
        subject: { type: 'rubric_version', id: versionId },
        before: { status: version.status },
        after: { status: 'returned', jobId: job.id, version: version.version, note: returnNote, actingAs },
      });
    },

    /** The recruiter's desk (AIV-P1-014): versions awaiting their hiring owner, and those approved in the past week. */
    async listRubricApprovals(ctx: WorkspaceContext): Promise<RubricApproval[]> {
      await authorize(ctx, 'job.list');
      const since = new Date(now().getTime() - DONE_ON_DESK_MS);
      const rows = await storeFor(ctx.tx).rubricApprovals(ctx.workspaceId, since);
      // Done only when the hiring owner approved it: one a recruiter approved, sent or not, never waited on them
      // (ADR-014), so it never says "Waiting for {owner}".
      return rows.flatMap(({ status, approvedBy, ...row }) =>
        status === 'awaiting_approval' || (status === 'approved' && approvedBy === row.hiringOwnerUserId)
          ? [{ ...row, status }]
          : [],
      );
    },

    async listRubricsToApprove(ctx: WorkspaceContext): Promise<RubricToApprove[]> {
      // Only admins and recruiters approve a draft (ADR-014); anyone else has nothing waiting for them here.
      if (ctx.role !== 'admin' && ctx.role !== 'recruiter') return [];
      await authorize(ctx, 'rubric.edit');
      return storeFor(ctx.tx).openRubrics(ctx.workspaceId);
    },

    /**
     * What candidates would see, for the publish preview: the job with its approved rubric's competencies, through the
     * allow-list. Null when no version is approved yet. `job.publish`, since only those who can publish preview it.
     */
    async getPublicListing(ctx: WorkspaceContext, jobId: string): Promise<PublicListing | null> {
      const job = await visibleJob(ctx, jobId, 'job.publish');
      const store = storeFor(ctx.tx);
      const version = await store.approvedVersion(ctx.workspaceId, job.id);
      return version && toPublicListing(job, await store.competencies(ctx.workspaceId, version.id));
    },

    /** Lists the job on the candidate site. Needs an approved rubric. Publishing again updates the descriptor. Audited. */
    async publishJob(ctx: WorkspaceContext, jobId: string, input: PublishJobInput): Promise<void> {
      // Locks the job row, so a concurrent approval or unpublish runs before or after, never between.
      const job = await visibleJob(ctx, jobId, 'job.publish', true);
      const publicDescriptor = validPublicDescriptor(input.publicDescriptor);
      // The descriptor is shown to anyone, so it must not name the client (AGENTS.md 1.9); listClients needs
      // client.manage, which the same roles hold as job.publish.
      // shortcut: catches the literal name only, ignoring case (not "FalconPay" or an Arabic form); upgrade when clients
      // get aliases or Arabic names.
      const client = job.clientId && (await listClients(ctx)).find((c) => c.id === job.clientId);
      if (client && publicDescriptor.toLowerCase().includes(client.name.trim().toLowerCase()))
        throw new JobError('public_descriptor');
      const store = storeFor(ctx.tx);
      const approved = await store.approvedVersion(ctx.workspaceId, job.id);
      if (!approved) throw new JobError('rubric_not_approved');
      const publishedAt = now();
      await store.setPublication(ctx.workspaceId, job.id, { published: true, publicDescriptor, publishedAt });
      await writePublicJob(ctx, job, approved.id, publicDescriptor, publishedAt);
      await publishListingChange(ctx, { listed: true, jobId: job.id, occurredAt: publishedAt });
      await audit(ctx, {
        action: 'job.published',
        subject: { type: 'job', id: job.id },
        before: { published: job.published, publicDescriptor: job.publicDescriptor },
        after: { published: true, publicDescriptor },
      });
    },

    /** Takes the job off the candidate site. Applications already received stay where they are. Audited. */
    async unpublishJob(ctx: WorkspaceContext, jobId: string): Promise<void> {
      const job = await visibleJob(ctx, jobId, 'job.publish', true);
      if (job.published) await takeDown(ctx, job);
    },

    /** The demo seed's reset (AIV-P1-065): admins; refuses unless the workspace and every job in it is synthetic. */
    async purgeSyntheticJobs(ctx: WorkspaceContext): Promise<void> {
      await authorize(ctx, 'workspace.settings');
      if (!(await isSyntheticWorkspace(ctx))) throw new JobError('not_synthetic');
      if (!(await storeFor(ctx.tx).deleteSyntheticJobs(ctx.workspaceId))) throw new JobError('not_synthetic');
    },

    /** The workspace's public listings leave (or return to) the candidate site; `tx` is withWorkspace(<it>)'s. */
    pausePublicListings(tx: Tx, workspaceId: string, paused: boolean): Promise<void> {
      return storeFor(tx).pausePublicJobs(workspaceId, paused);
    },
  };
}
