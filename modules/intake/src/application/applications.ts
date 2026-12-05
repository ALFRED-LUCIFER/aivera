import type { Tx } from '@credalent/db';
import { UNNAMED_APPLICANT, type FindOrCreatePersonInput, type Identifier } from '@credalent/candidates';
import { ForbiddenError, type Action, type JobResource, type WorkspaceContext } from '@credalent/workspaces';
import { z } from 'zod';
import {
  CHOICE_REASON_MAX,
  chosenOrDecided,
  IntakeError,
  MAX_BATCH_ARRIVALS,
  MAX_INBOX_MOVE,
  NOT_YET_ASSESSED,
  type Application,
  type ApplicationSource,
  type CvCheck,
  type ImportBatch,
  type Source,
  type Stage,
  type StageActor,
  placesOf,
  wordingVersion,
} from '../domain/application.ts';

/** The store over one workspace-scoped transaction. Every method filters by `workspaceId`. */
export type IntakeStore = {
  /** Inserts the application, or returns the one this person already has for this job (unique per person and job). */
  insertOrGetApplication(application: Application): Promise<Application>;
  insertSource(source: ApplicationSource): Promise<void>;
  /** False, writing nothing, when a batch with this id exists already (the save's idempotency key). */
  insertBatch(batch: ImportBatch): Promise<boolean>;
  /** The people's applications on every job, oldest first. */
  listForPeople(
    workspaceId: string,
    personIds: string[],
  ): Promise<{ personId: string; jobId: string; submittedToClientAt: Date | null }[]>;
  /** The source filed from the apply form with this key, or null: one form is one application (AIV-P3-008). */
  findSourceByApplyKey(workspaceId: string, applyKey: string): Promise<{ id: string } | null>;
  /** Whether any arrival of the application came from the careers page. */
  hasCareersSource(workspaceId: string, applicationId: string): Promise<boolean>;
  /** Whether any arrival of the application carries the applicant's own consent (links added later inherit it). */
  hasApplicantConsent(workspaceId: string, applicationId: string): Promise<boolean>;
  /** The batch of any source of the application (links added later inherit it), or null when none has one. */
  batchOfApplication(workspaceId: string, applicationId: string): Promise<string | null>;
  findApplication(workspaceId: string, applicationId: string): Promise<Application | null>;
  /** The person's application for the job, or null (one per person and job). */
  findForPersonAndJob(workspaceId: string, personId: string, jobId: string): Promise<Application | null>;
  /**
   * Moves the stage only while it is still `from`, so two concurrent moves cannot both apply. Throws before writing
   * when `by` may not make the move (`assertMayMove`: only a person with a reason reaches "Not advanced").
   */
  moveStage(workspaceId: string, applicationId: string, from: Stage, to: Stage, by: StageActor): Promise<boolean>;
  /** An arrival with its application's person, or null when the workspace has no such source. */
  findSource(
    workspaceId: string,
    sourceId: string,
  ): Promise<{
    personId: string;
    links: string[];
    githubLogin: string | null;
    fileIds: string[];
    batchId: string | null;
    consented: boolean;
  } | null>;
  /** The job's applications, newest first, each with the source of its first arrival. */
  listForJob(
    workspaceId: string,
    jobId: string,
  ): Promise<{ applicationId: string; personId: string; stage: Stage; receivedAt: Date; source: Source }[]>;
  /** The job's applications not yet assessed (`NOT_YET_ASSESSED`), each with every arrival, oldest first. */
  listNewForJob(workspaceId: string, jobId: string): Promise<Omit<NewApplication, 'displayName'>[]>;
  /** How many applications the job has, from every source. */
  countForJob(workspaceId: string, jobId: string): Promise<number>;
  /** The job's newest confirmed batch: its CV count and the people its CVs were filed under; null with none. */
  latestBatch(workspaceId: string, jobId: string): Promise<{ cvs: number; personIds: string[] } | null>;
  /** Deletes every application, source and batch of the workspace. */
  deleteAll(workspaceId: string): Promise<void>;
};

/** One application's stage move, as audited (`application.stage_changed`): to `interview` with its Round 1 interview,
 * or out of the Inbox (AIV-P1-023) with none. */
export type StageChange = {
  applicationId: string;
  jobId: string;
  from: Stage;
  to: Stage;
  interviewId?: string;
  reason: string;
  /** The assistant and MCP tool the change came through (AIV-P1-247), recorded as `via: connector`. */
  connector?: Connector;
};

/** The assistant ("Claude") and MCP tool a change came through (AIV-P1-247), as the jobs module records it. */
type Connector = { client: string; tool: string };

/**
 * What a choice from the assistant adds (AIV-P1-247): the connector it came through, for the audit entries, and
 * `alongside`, run in the same transaction after the interviews are created and before the audit entries (scheduling
 * the chosen candidate's interview); what it throws rolls the whole choice back.
 */
export type ChooseOptions = {
  connector?: Connector;
  alongside?: (chosen: ChooseForInterviewResult['chosen']) => Promise<void>;
};

/**
 * What choosing for interview calls (AIV-P1-114). Apps wire them, so intake needs neither the interviews nor the
 * assessment package; without them `chooseForInterview` throws.
 */
export type InterviewPorts = {
  /**
   * The interviews contract's `createInterview`, in `ctx.tx`; it authorises `interview.schedule` on the job itself and
   * takes the round's competencies from the job's plan, or the candidate's evidence gaps (AIV-P2-095).
   */
  createInterview(
    ctx: WorkspaceContext,
    input: { applicationId: string; round: 1; interviewerUserId: string },
  ): Promise<{ interviewId: string }>;
};

export type Ports = {
  storeFor(tx: Tx): IntakeStore;
  /** Writes `ApplicationReceived.v1` to the outbox in `tx`, so it commits only with the source (AIV-P0-014). */
  publishApplicationReceived(tx: Tx, source: ApplicationSource): Promise<void>;
  authorize(ctx: WorkspaceContext, action: Action, resource?: JobResource): Promise<void>;
  /** Appends `intake.batch_confirmed` to the audit log in `ctx.tx` (the audit module's `record`). */
  /** `people` is how many people the CVs were, after exact duplicates merged (AIV-P1-102). */
  auditBatchConfirmed(ctx: WorkspaceContext, batch: ImportBatch, people: number): Promise<void>;
  /** Appends `application.stage_changed` to the audit log in `ctx.tx`, with the reason as its note. */
  auditStageChanged(ctx: WorkspaceContext, change: StageChange): Promise<void>;
  interviews?: InterviewPorts;
  /** The candidates contract's `findOrCreatePerson`. */
  findOrCreatePerson(ctx: WorkspaceContext, input: FindOrCreatePersonInput): Promise<{ personId: string }>;
  /** The candidates contract's `createUnverifiedPerson`: a person who is never matched to or merged into another. */
  createUnverifiedPerson(
    ctx: WorkspaceContext,
    input: { displayName: string; email: string; location?: string | null; synthetic: boolean },
  ): Promise<{ personId: string }>;
  /**
   * The candidates composition's `displayNamesInWorkspace`: unauthorised, so only `listApplicationsForJob`, `listNewApplications` and the
   * sheet import's duplicate check (its emails, AIV-P1-172) call it, after they authorised the job or the member's own
   * import, with that job's applicants alone.
   */
  displayNames(
    tx: Tx,
    workspaceId: string,
    personIds: string[],
  ): Promise<{ id: string; displayName: string; emails: string[] }[]>;
  /** The candidates contract's `findPerson`: who an identifier already belongs to, writing nothing. */
  findPerson(ctx: WorkspaceContext, identifier: Identifier): Promise<{ id: string; displayName: string } | null>;
  /** The job's title and client, or null when the context cannot see it (the jobs contract's `getJob`). */
  jobSummary(ctx: WorkspaceContext, jobId: string): Promise<{ title: string; clientId: string | null } | null>;
  /** The workspace's client names by id, archived ones included (the workspaces contract's `listClients`). */
  clientNames(ctx: WorkspaceContext): Promise<Map<string, string>>;
  /** The job and its client, or null when the context cannot see it (the jobs contract's `getJob`, under RLS). */
  jobResource(ctx: WorkspaceContext, jobId: string): Promise<JobResource | null>;
  isSyntheticWorkspace(ctx: WorkspaceContext): Promise<boolean>;
  newId(): string;
  now(): Date;
};

/** One arrival. Its caller (an intake channel, AIV-P1-019) validates the shape with zod (AGENTS.md 3.7). */
export type ReceiveApplicationInput = {
  jobId: string;
  /** Who applied: their name and identifiers (email, phone, CV hash), as `findOrCreatePerson` takes them. */
  person: FindOrCreatePersonInput;
  source: Source;
  fileIds?: string[];
  links?: string[];
  /** The GitHub login the candidate typed, if any; evidence reads their repository links by it (AIV-P1-076). */
  githubLogin?: string;
};

/**
 * The CVs of one save of "Add applicants": added together, under one confirmation. `rightToProcessConfirmed` is the
 * recruiter's tick; the command refuses anything else (AIV-P1-104).
 */
export type ReceiveBatchInput = {
  jobId: string;
  rightToProcessConfirmed: true;
  /** The app's message key for the wording shown, e.g. `import.rightToProcess.v1`; its version is stored. */
  wordingKey: string;
  arrivals: Omit<ReceiveApplicationInput, 'jobId'>[];
  /** The save's idempotency key, from the dialog that checked it (AIV-P1-102): a second confirm adds nobody. */
  batchId?: string;
};

/** The check before adding (AIV-P1-102): the job and the hashes of the clean CVs, in the dialog's order. */
const checkBatchInputSchema = z.strictObject({
  jobId: z.uuid(),
  cvHashes: z
    .array(z.string().regex(/^[0-9a-f]{64}$/))
    .min(1)
    .max(MAX_BATCH_ARRIVALS),
});
export type CheckBatchInput = z.input<typeof checkBatchInputSchema>;

/** Validated in the use case whatever the caller checked (AGENTS.md 3.7); the reason is checked after trimming. */
const chooseForInterviewInputSchema = z.strictObject({
  jobId: z.uuid(),
  applicationIds: z.array(z.uuid()).min(1).max(50),
  reason: z.string(),
});
export type ChooseForInterviewInput = z.input<typeof chooseForInterviewInputSchema>;

/** Out of the Inbox (AIV-P1-023): to full assessment, or the talent pool. */
const moveFromInboxInputSchema = z.strictObject({
  applicationIds: z.array(z.uuid()).min(1).max(MAX_INBOX_MOVE),
  to: z.enum(['assessing', 'in_pool']),
});
export type MoveFromInboxInput = z.input<typeof moveFromInboxInputSchema>;
/** What moved, and what had already left the Inbox (withdrawn, or moved by someone else meanwhile). */
export type MoveFromInboxResult = {
  moved: string[];
  skipped: { applicationId: string; reason: 'withdrawn' | 'moved' }[];
};
const INBOX_MOVE_REASON = {
  assessing: 'Assess fully, from the Inbox',
  in_pool: 'Added to the talent pool, from the Inbox',
};

/** Who was chosen, each with their new interview, and who was skipped because they were already chosen. */
export type ChooseForInterviewResult = { chosen: { applicationId: string; interviewId: string }[]; skipped: string[] };

/**
 * One application from the candidate site's apply form (AIV-P3-008). The caller (the apply server action) has checked
 * the job is published and holds the candidate's tick; `applicantConsented` states it again, so the use case refuses
 * anything else at runtime (AGENTS.md 3.7).
 */
export type ReceiveCareersApplicationInput = {
  jobId: string;
  /** The apply form's random key: sending the same form twice is one application. */
  applyKey: string;
  applicantConsented: true;
  /**
   * The applicant, as the form sent them. `emailVerified` is true only for a signed-in candidate, whose email the
   * identity provider verified: then the person is found or created by that email. Otherwise the person is new and
   * unmatched, so a typed email or CV never joins or reveals an existing record.
   */
  applicant: {
    displayName: string;
    email: string;
    location?: string | null;
    synthetic: boolean;
    emailVerified: boolean;
  };
  fileIds?: string[];
  links?: string[];
};

export type ReceiveApplicationResult = { applicationId: string; personId: string; sourceId: string; created: boolean };

/** One row of a job's applicant list (AIV-P1-086). `displayName` is null only if the person record is gone. */
export type ApplicationListItem = {
  applicationId: string;
  /** The opaque person id: the ranked table (AIV-P1-034) joins it to the assessment ranking's `candidateId`. */
  personId: string;
  displayName: string | null;
  stage: Stage;
  receivedAt: Date;
  source: Source;
};

/**
 * One application not yet assessed, for the Inbox (AIV-P1-021): every arrival oldest first, and when it was submitted
 * to a client. `displayName` is null only if the person record is gone.
 */
export type NewApplication = {
  applicationId: string;
  personId: string;
  displayName: string | null;
  submittedToClientAt: Date | null;
  /** `cvHash`: the CV the arrival came with, compared only, never shown (AIV-P1-022). */
  arrivals: { source: Source; receivedAt: Date; cvHash: string | null }[];
};

export function applicationUseCases({
  storeFor,
  publishApplicationReceived,
  authorize,
  auditBatchConfirmed,
  auditStageChanged,
  interviews,
  findOrCreatePerson,
  createUnverifiedPerson,
  findPerson,
  jobSummary,
  clientNames,
  displayNames,
  jobResource,
  isSyntheticWorkspace,
  newId,
  now,
}: Ports) {
  async function receive(
    ctx: WorkspaceContext,
    input: ReceiveApplicationInput,
    batchId: string | null,
  ): Promise<ReceiveApplicationResult> {
    // shortcut: every arrival of a batch re-runs this authorize and a getJob read (200 CVs = 200 job reads in one transaction); hoist both into receiveBatch when a batch gets slow.
    await authorize(ctx, 'candidate.create');
    // Checked before the person is found or created, so a refused application writes nothing.
    if (!(await jobResource(ctx, input.jobId))) throw new IntakeError('job_not_found');
    const { personId } = await findOrCreatePerson(ctx, input.person);
    // Normalised as candidates normalises it, so two arrivals of one CV compare equal.
    const cvHash =
      input.person.identifiers
        .find((i) => i.type === 'cv_hash')
        ?.value.trim()
        .toLowerCase() ?? null;
    return file(ctx, input, personId, cvHash, batchId, null);
  }

  /** Files the arrival under the person: the application (or the one it already has) and the source, then the event. */
  async function file(
    ctx: WorkspaceContext,
    input: Pick<ReceiveApplicationInput, 'jobId' | 'source' | 'fileIds' | 'links' | 'githubLogin'>,
    personId: string,
    cvHash: string | null,
    batchId: string | null,
    careers: { applyKey: string } | null,
  ): Promise<ReceiveApplicationResult> {
    const store = storeFor(ctx.tx);
    const receivedAt = now();
    const id = newId();
    const application = await store.insertOrGetApplication({
      id,
      workspaceId: ctx.workspaceId,
      personId,
      jobId: input.jobId,
      stage: 'new',
      receivedAt,
      submittedToClientAt: null,
    });
    // Only a verified person can reach an application already there; they already applied from the careers page: the
    // throw rolls back the person too.
    if (careers && application.id !== id && (await store.hasCareersSource(ctx.workspaceId, application.id)))
      throw new IntakeError('already_applied');
    const source: ApplicationSource = {
      id: newId(),
      workspaceId: ctx.workspaceId,
      applicationId: application.id,
      source: input.source,
      receivedAt,
      fileIds: input.fileIds ?? [],
      links: input.links ?? [],
      githubLogin: input.githubLogin ?? null,
      cvHash,
      batchId,
      applyKey: careers?.applyKey ?? null,
      applicantConsented: careers !== null,
    };
    await store.insertSource(source);
    // Every arrival can bring new files, so every arrival triggers ingestion.
    await publishApplicationReceived(ctx.tx, source);
    return { applicationId: application.id, personId, sourceId: source.id, created: application.id === id };
  }

  return {
    // shortcut: an arrival with no batch is stored but never read by the worker; the candidate site's own applications
    // (`receiveCareersApplication`) carry the applicant's consent instead.
    receiveApplication: (ctx: WorkspaceContext, input: ReceiveApplicationInput) => receive(ctx, input, null),

    async receiveCareersApplication(
      ctx: WorkspaceContext,
      input: ReceiveCareersApplicationInput,
    ): Promise<ReceiveApplicationResult> {
      // Checked first, at runtime too: the type is no control for a caller from the browser (AGENTS.md 3.7).
      if ((input.applicantConsented as unknown) !== true) throw new IntakeError('consent_required');
      await authorize(ctx, 'candidate.create');
      if (!(await jobResource(ctx, input.jobId))) throw new IntakeError('job_not_found');
      // The same form sent twice: the only thing "already applied" is ever raised on besides a verified person's own earlier
      // application, so it cannot be used to ask whether an email or CV is known (AIV-P3-008).
      if (await storeFor(ctx.tx).findSourceByApplyKey(ctx.workspaceId, input.applyKey))
        throw new IntakeError('already_applied');
      const { applicant } = input;
      const { personId } = applicant.emailVerified
        ? await findOrCreatePerson(ctx, {
            displayName: applicant.displayName,
            identifiers: [{ type: 'email', value: applicant.email }],
            location: applicant.location ?? null,
            synthetic: applicant.synthetic,
          })
        : await createUnverifiedPerson(ctx, applicant);
      return file(
        ctx,
        { jobId: input.jobId, source: 'careers_page', fileIds: input.fileIds ?? [], links: input.links ?? [] },
        personId,
        // No CV hash: a typed or uploaded CV is never a way to match a person (AIV-P3-008).
        null,
        null,
        { applyKey: input.applyKey },
      );
    },

    async receiveBatch(
      ctx: WorkspaceContext,
      input: ReceiveBatchInput,
    ): Promise<{ batchId: string; applications: ReceiveApplicationResult[] }> {
      // Checked first, at runtime too: the type is no control for a caller from the browser (AGENTS.md 3.7).
      if ((input.rightToProcessConfirmed as unknown) !== true) throw new IntakeError('confirmation_required');
      const version = wordingVersion(input.wordingKey);
      if (!version) throw new IntakeError('invalid_wording');
      if (input.arrivals.length > MAX_BATCH_ARRIVALS) throw new IntakeError('batch_too_large');
      await authorize(ctx, 'candidate.create');
      if (!(await jobResource(ctx, input.jobId))) throw new IntakeError('job_not_found');
      const batch: ImportBatch = {
        id: input.batchId ?? newId(),
        workspaceId: ctx.workspaceId,
        jobId: input.jobId,
        confirmedBy: ctx.userId,
        confirmedAt: now(),
        wordingKey: input.wordingKey,
        wordingVersion: version,
        cvs: input.arrivals.length,
      };
      if (!(await storeFor(ctx.tx).insertBatch(batch))) throw new IntakeError('batch_already_added');
      const applications = [];
      for (const arrival of input.arrivals) {
        applications.push(await receive(ctx, { ...arrival, jobId: input.jobId }, batch.id));
      }
      // The last statement before commit (AGENTS.md 3.6).
      await auditBatchConfirmed(ctx, batch, new Set(applications.map((a) => a.personId)).size);
      return { batchId: batch.id, applications };
    },

    async checkBatch(ctx: WorkspaceContext, input: CheckBatchInput): Promise<CvCheck[]> {
      const { jobId, cvHashes } = checkBatchInputSchema.parse(input);
      await authorize(ctx, 'candidate.create');
      const job = await jobResource(ctx, jobId);
      if (!job) throw new IntakeError('job_not_found');
      // shortcut: one findPerson (an authorize and a query) per distinct CV and one getJob per related job: a 200-CV
      // check is about 200 small queries; batch the lookup through candidates' findPeople if a check of a full save is
      // slow on Azure dev.
      const people = new Map<string, { id: string; displayName: string } | null>();
      for (const hash of new Set(cvHashes)) people.set(hash, await findPerson(ctx, { type: 'cv_hash', value: hash }));
      const known = [...new Set([...people.values()].flatMap((p) => (p ? [p.id] : [])))];
      const applications = await storeFor(ctx.tx).listForPeople(ctx.workspaceId, known);
      const jobs = new Map<string, { title: string; clientId: string | null }>();
      for (const id of new Set(applications.map((a) => a.jobId))) {
        const summary = await jobSummary(ctx, id);
        if (summary) jobs.set(id, summary);
      }
      const clients = job.clientId && known.length > 0 ? await clientNames(ctx) : new Map<string, string>();
      return cvHashes.map((hash) => {
        const person = people.get(hash) ?? null;
        if (!person) return { personId: null, displayName: null, onJob: false, alsoIn: [], submitted: null };
        const mine = applications.filter((a) => a.personId === person.id);
        const places = placesOf({ jobId, clientId: job.clientId ?? null }, mine, jobs);
        const client = job.clientId && clients.get(job.clientId);
        return {
          personId: person.id,
          displayName: person.displayName === UNNAMED_APPLICANT ? null : person.displayName,
          onJob: places.onJob,
          alsoIn: places.alsoIn,
          submitted: places.submittedAt && client ? { client, at: places.submittedAt } : null,
        };
      });
    },

    // shortcut: no paging; the ranked table (AIV-P1-034) shows the first 7 in the browser, page here past ~500 applicants.
    async listApplicationsForJob(ctx: WorkspaceContext, jobId: string): Promise<ApplicationListItem[]> {
      // An ungranted job is hidden by the jobs module's row-level security: not found, so nothing says it exists.
      const job = await jobResource(ctx, jobId);
      if (!job) throw new IntakeError('job_not_found');
      await authorize(ctx, 'candidate.view', job);
      const rows = await storeFor(ctx.tx).listForJob(ctx.workspaceId, jobId);
      const people = await displayNames(ctx.tx, ctx.workspaceId, [...new Set(rows.map((r) => r.personId))]);
      const names = new Map(people.map((p) => [p.id, p.displayName]));
      return rows.map((r) => ({ ...r, displayName: names.get(r.personId) ?? null }));
    },

    async listNewApplications(ctx: WorkspaceContext, jobId: string): Promise<NewApplication[]> {
      // As listApplicationsForJob: an ungranted job is not found, so nothing says it exists.
      const job = await jobResource(ctx, jobId);
      if (!job) throw new IntakeError('job_not_found');
      await authorize(ctx, 'candidate.view', job);
      const rows = await storeFor(ctx.tx).listNewForJob(ctx.workspaceId, jobId);
      const people = await displayNames(ctx.tx, ctx.workspaceId, [...new Set(rows.map((r) => r.personId))]);
      const names = new Map(people.map((p) => [p.id, p.displayName]));
      return rows.map((r) => ({ ...r, displayName: names.get(r.personId) ?? null }));
    },

    async countApplications(ctx: WorkspaceContext, jobId: string): Promise<number> {
      // As listApplicationsForJob: an ungranted job is not found, so a count never says it exists.
      const job = await jobResource(ctx, jobId);
      if (!job) throw new IntakeError('job_not_found');
      await authorize(ctx, 'candidate.view', job);
      return storeFor(ctx.tx).countForJob(ctx.workspaceId, jobId);
    },

    async latestBatch(ctx: WorkspaceContext, jobId: string): Promise<{ cvs: number; personIds: string[] } | null> {
      // As listApplicationsForJob: an ungranted job is not found, so nothing says it exists.
      const job = await jobResource(ctx, jobId);
      if (!job) throw new IntakeError('job_not_found');
      await authorize(ctx, 'candidate.view', job);
      return storeFor(ctx.tx).latestBatch(ctx.workspaceId, jobId);
    },

    async addLink(ctx: WorkspaceContext, applicationId: string, url: string): Promise<{ sourceId: string }> {
      const store = storeFor(ctx.tx);
      const application = await store.findApplication(ctx.workspaceId, applicationId);
      if (!application) throw new IntakeError('application_not_found');
      // The job comes from the stored application, never the request: a job the context cannot see is refused.
      const job = await jobResource(ctx, application.jobId);
      if (!job) throw new ForbiddenError();
      await authorize(ctx, 'application.add_link', job);
      const source: ApplicationSource = {
        id: newId(),
        workspaceId: ctx.workspaceId,
        applicationId,
        source: 'recruiter',
        receivedAt: now(),
        fileIds: [],
        links: [url],
        githubLogin: null,
        cvHash: null,
        // shortcut: an application from before batches (AIV-P1-104) has none, so its new links are stored but not read; backfill a system batch if pilot data needs it.
        batchId: await store.batchOfApplication(ctx.workspaceId, applicationId),
        applyKey: null,
        applicantConsented: await store.hasApplicantConsent(ctx.workspaceId, applicationId),
      };
      await store.insertSource(source);
      await publishApplicationReceived(ctx.tx, source);
      return { sourceId: source.id };
    },

    async chooseForInterview(
      ctx: WorkspaceContext,
      raw: ChooseForInterviewInput,
      { connector, alongside }: ChooseOptions = {},
    ): Promise<ChooseForInterviewResult> {
      if (!interviews) throw new Error('Choosing for interview is not wired in this app');
      const input = chooseForInterviewInputSchema.parse(raw);
      const reason = input.reason.trim();
      if (!reason || reason.length > CHOICE_REASON_MAX) throw new IntakeError('reason_required');
      // Another workspace's job, or one the member is not granted, is not found: nothing says it exists.
      const job = await jobResource(ctx, input.jobId);
      if (!job) throw new IntakeError('job_not_found');
      // Admins and recruiters on the job; hiring owners and interviewers are refused (ForbiddenError, 403).
      await authorize(ctx, 'interview.schedule', job);
      const store = storeFor(ctx.tx);
      const applications: Application[] = [];
      for (const id of new Set(input.applicationIds)) {
        const application = await store.findApplication(ctx.workspaceId, id);
        // SAFETY: every application must be this job's; one from another job refuses the whole choice, writing nothing.
        if (application?.jobId !== job.jobId) throw new IntakeError('not_on_job');
        applications.push(application);
      }
      const changes: StageChange[] = [];
      const chosen: ChooseForInterviewResult['chosen'] = [];
      const skipped: string[] = [];
      // shortcut: a `withdrawn` application can be chosen too; no command withdraws one yet. Refuse it here when one does.
      for (const application of applications) {
        // SAFETY: someone already chosen gets no second Round 1 interview, and a recorded decision (Round 2 shortlist,
        // not advanced) is never reversed by a new choice (AIV-P2-012). moveStage is conditional, so a concurrent choice
        // of the same person, or the decision consumer moving them meanwhile, also lands here.
        if (
          chosenOrDecided(application.stage) ||
          !(await store.moveStage(ctx.workspaceId, application.id, application.stage, 'interview', {
            kind: 'user',
            userId: ctx.userId,
            reason,
          }))
        ) {
          skipped.push(application.id);
          continue;
        }
        const { interviewId } = await interviews.createInterview(ctx, {
          applicationId: application.id,
          round: 1,
          interviewerUserId: ctx.userId,
        });
        chosen.push({ applicationId: application.id, interviewId });
        changes.push({
          applicationId: application.id,
          jobId: job.jobId,
          from: application.stage,
          to: 'interview',
          interviewId,
          reason,
          ...(connector && { connector }),
        });
      }
      await alongside?.(chosen);
      // The last statements before commit (AGENTS.md 3.6). Nothing here contacts the candidate (AGENTS.md 1.5).
      for (const change of changes) await auditStageChanged(ctx, change);
      return { chosen, skipped };
    },

    async moveFromInbox(ctx: WorkspaceContext, raw: MoveFromInboxInput): Promise<MoveFromInboxResult> {
      const input = moveFromInboxInputSchema.parse(raw);
      const store = storeFor(ctx.tx);
      const applications: Application[] = [];
      for (const id of new Set(input.applicationIds)) {
        const application = await store.findApplication(ctx.workspaceId, id);
        // Another workspace's application is not found (RLS): the whole move is refused, writing nothing.
        if (!application) throw new IntakeError('application_not_found');
        applications.push(application);
      }
      // SAFETY: every job is authorised before anything moves; one ungranted job refuses the whole move (403).
      for (const jobId of new Set(applications.map((a) => a.jobId))) {
        const job = await jobResource(ctx, jobId);
        if (!job) throw new IntakeError('job_not_found');
        await authorize(ctx, 'application.triage', job);
      }
      const changes: StageChange[] = [];
      const skipped: MoveFromInboxResult['skipped'] = [];
      for (const application of applications) {
        // Conditional on the stage read above, so a concurrent move or withdrawal lands here, never moved twice.
        const moved =
          NOT_YET_ASSESSED.includes(application.stage) &&
          (await store.moveStage(ctx.workspaceId, application.id, application.stage, input.to, {
            kind: 'user',
            userId: ctx.userId,
            reason: INBOX_MOVE_REASON[input.to],
          }));
        // shortcut: the reason comes from the stage read above, so one withdrawn between that read and the move says
        // "moved"; re-read the stage here once a command withdraws applications.
        if (!moved) {
          skipped.push({
            applicationId: application.id,
            reason: application.stage === 'withdrawn' ? 'withdrawn' : 'moved',
          });
          continue;
        }
        changes.push({
          applicationId: application.id,
          jobId: application.jobId,
          from: application.stage,
          to: input.to,
          reason: INBOX_MOVE_REASON[input.to],
        });
      }
      // The last statements before commit (AGENTS.md 3.6). Nothing here contacts the candidate (AGENTS.md 1.5).
      for (const change of changes) await auditStageChanged(ctx, change);
      return { moved: changes.map((c) => c.applicationId), skipped };
    },

    /** The demo seed's reset (AIV-P2-001): admins; refuses unless the workspace is flagged synthetic. */
    async purgeSyntheticApplications(ctx: WorkspaceContext): Promise<void> {
      await authorize(ctx, 'workspace.settings');
      if (!(await isSyntheticWorkspace(ctx))) throw new IntakeError('not_synthetic');
      await storeFor(ctx.tx).deleteAll(ctx.workspaceId);
    },
  };
}
