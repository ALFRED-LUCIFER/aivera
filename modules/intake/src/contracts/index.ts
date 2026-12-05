// The only public surface of @credalent/intake (ADR-002).
import type { Tx } from '@credalent/db';
import type { EventDefinition } from '@credalent/db/outbox';
import type { WorkspaceContext } from '@credalent/workspaces';
import { z } from 'zod';
import type { CvCheck } from '../domain/application.ts';
import type {
  ApplicationListItem,
  CheckBatchInput,
  ChooseForInterviewInput,
  ChooseForInterviewResult,
  ChooseOptions,
  MoveFromInboxInput,
  MoveFromInboxResult,
  NewApplication,
  ReceiveApplicationInput,
  ReceiveApplicationResult,
  ReceiveBatchInput,
  ReceiveCareersApplicationInput,
} from '../application/applications.ts';
import type { SheetImportView } from '../application/sheetImports.ts';
import type { SheetMapping } from '../domain/sheet.ts';

export {
  CHOICE_REASON_MAX,
  chosenOrDecided,
  IntakeError,
  MAX_BATCH_ARRIVALS,
  MAX_INBOX_MOVE,
  PERSONAL_DATA_FIELDS,
  SOURCES,
  STAGES,
} from '../domain/application.ts';
export type { CvCheck, Source, Stage } from '../domain/application.ts';
export { MAX_SHEET_ROWS, SHEET_FIELDS } from '../domain/sheet.ts';
export type { SheetField, SheetMapping, SheetStatus, SheetUnreadable } from '../domain/sheet.ts';
export type { SheetImportView, SheetRowView } from '../application/sheetImports.ts';
export type {
  ApplicationListItem,
  CheckBatchInput,
  ChooseForInterviewInput,
  ChooseForInterviewResult,
  ChooseOptions,
  InterviewPorts,
  MoveFromInboxInput,
  MoveFromInboxResult,
  NewApplication,
  ReceiveApplicationInput,
  ReceiveApplicationResult,
  ReceiveBatchInput,
  ReceiveCareersApplicationInput,
} from '../application/applications.ts';

/**
 * Written to `intake.outbox` in the transaction that records an arrival or a member's link; evidence ingestion
 * consumes it on the `evidence` queue and reads every GitHub repository link (AIV-P1-076). Strict and
 * opaque ids only, so a link or a name in the payload is refused (AGENTS.md 1.2, 3.1).
 */
export const ApplicationReceivedV1 = {
  type: 'ApplicationReceived.v1',
  payload: z.strictObject({ applicationId: z.uuid(), sourceId: z.uuid() }),
} satisfies EventDefinition<{ applicationId: string; sourceId: string }>;

/**
 * Written to `intake.outbox` when a recruiter starts a sheet import and when they confirm its mapping (AIV-P1-103); the
 * worker reads the sheet, or its rows and CV links. Strict and opaque ids only: no sheet value in the payload.
 */
export const SheetImportRequestedV1 = {
  type: 'SheetImportRequested.v1',
  payload: z.strictObject({ sheetImportId: z.uuid() }),
} satisfies EventDefinition<{ sheetImportId: string }>;

/** Every call takes the request context from `WorkspacesContract.withWorkspace` and runs in its scoped transaction. */
export interface IntakeContract {
  /**
   * Records one arrival: finds or creates the person, creates their application for the job or reuses it (a second
   * arrival adds a source), and writes `ApplicationReceived.v1`. Admins and recruiters. Throws
   * `IntakeError('job_not_found')`, writing nothing, when the job is not in the workspace.
   */
  receiveApplication(ctx: WorkspaceContext, input: ReceiveApplicationInput): Promise<ReceiveApplicationResult>;
  /**
   * One application from the candidate site's apply form (AIV-P3-008): as `receiveApplication` with source "Careers
   * page", but the arrival carries the applicant's own consent (`applicantConsented: true`), which is what lets the
   * worker read it with no import batch. A guest (`emailVerified: false`) is always a new, unmatched person (never found
   * or merged by their typed email or CV). `IntakeError('already_applied')`, writing nothing, is thrown only for the
   * same `applyKey` sent twice, or a verified person's earlier careers-page arrival on the job; never from a lookup by
   * email or CV. Throws `IntakeError('consent_required')` for anything but `true`
   * and `IntakeError('job_not_found')`. The caller is the candidate site's context, not a member: it has checked that
   * the job is published and that the workspace is the job's.
   */
  receiveCareersApplication(
    ctx: WorkspaceContext,
    input: ReceiveCareersApplicationInput,
  ): Promise<ReceiveApplicationResult>;
  /**
   * Adds the CVs of one save of "Add applicants" under one confirmation (AIV-P1-104): records the batch (who, when, job,
   * wording version, count), receives each arrival with its `batchId`, and audits `intake.batch_confirmed` last, all in
   * the caller's transaction. Admins and recruiters. Throws `IntakeError('confirmation_required')` unless
   * `rightToProcessConfirmed` is `true`, `IntakeError('batch_too_large')` past `MAX_BATCH_ARRIVALS` CVs and
   * `IntakeError('job_not_found')`, writing nothing. The worker reads only
   * arrivals that carry a batch. `batchId` is the save's idempotency key (AIV-P1-102): a batch with that id already
   * recorded throws `IntakeError('batch_already_added')`, adding nobody.
   */
  receiveBatch(
    ctx: WorkspaceContext,
    input: ReceiveBatchInput,
  ): Promise<{ batchId: string; applications: ReceiveApplicationResult[] }>;
  /**
   * The check before adding (AIV-P1-102), one entry per CV hash in order: the person the same CV file already belongs
   * to (the person `receiveBatch` would file it under), their name on the record unless still unnamed, whether they are
   * on this job, the titles of their other jobs and their latest submission to this job's client. Writes nothing, and
   * nothing is added until the recruiter confirms. Admins and recruiters (`candidate.create`; `ForbiddenError`). Throws
   * `IntakeError('job_not_found')` and a zod error for a malformed input.
   */
  checkBatch(ctx: WorkspaceContext, input: CheckBatchInput): Promise<CvCheck[]>;
  /**
   * A member adds a work link on an application: stored as a `recruiter` source and announced with
   * `ApplicationReceived.v1`, so evidence reads it when it is a GitHub repository and keeps it as a plain link
   * otherwise (AIV-P1-076). Admins and recruiters; hiring owners and interviewers on the application's job only, by
   * a grant on it or its client (`ForbiddenError`, writing nothing). Throws `IntakeError('application_not_found')`.
   */
  addLink(ctx: WorkspaceContext, applicationId: string, url: string): Promise<{ sourceId: string }>;
  /**
   * The job's applicants, newest first, each with the source of their first arrival (AIV-P1-086). Every role with
   * `candidate.view`; hiring owners and interviewers on a granted job only. Throws `IntakeError('job_not_found')` for a
   * job the context cannot see (another workspace's, or not granted), revealing nothing about its applicants.
   */
  listApplicationsForJob(ctx: WorkspaceContext, jobId: string): Promise<ApplicationListItem[]>;
  /**
   * The job's applications not yet assessed (stage `new` or `first_pass_done`), each with every arrival oldest first and
   * when it was submitted to a client, for the Inbox (AIV-P1-021). Same access and `IntakeError('job_not_found')` as
   * `listApplicationsForJob`. Writes nothing.
   */
  listNewApplications(ctx: WorkspaceContext, jobId: string): Promise<NewApplication[]>;
  /**
   * How many applications the job has, from every source, for the job header's "Bring in candidates" stage
   * (AIV-P1-101). Same access and `IntakeError('job_not_found')` as `listApplicationsForJob`.
   */
  countApplications(ctx: WorkspaceContext, jobId: string): Promise<number>;
  /**
   * The job's newest confirmed "Add CVs" batch (AIV-P1-284): how many CVs it had and the people they were filed under
   * (fewer when CVs of one person merged), or null when the job has none. Same access and
   * `IntakeError('job_not_found')` as `listApplicationsForJob`. Writes nothing.
   */
  latestBatch(ctx: WorkspaceContext, jobId: string): Promise<{ cvs: number; personIds: string[] } | null>;
  /**
   * A person chooses who to interview from the job's ranking, after a preview (AIV-P1-114): each application moves to
   * stage `interview` and gets a Round 1 interview ("structured screen") with the member as interviewer, the
   * candidate's evidence gaps to investigate and no time yet ("Not scheduled yet"). One already at `interview` is
   * skipped and gets no second interview. One `application.stage_changed` audit entry per person (from and to stage,
   * job, interview id, the reason as note) is written last, in the caller's transaction. Nobody is contacted, and
   * nobody not chosen changes (AGENTS.md 1.5). Admins and recruiters on the job (`interview.schedule`; `ForbiddenError`
   * otherwise). Throws, writing nothing: `IntakeError` `reason_required` (empty or over `CHOICE_REASON_MAX` once
   * trimmed), `job_not_found` (another workspace's or an ungranted job), `not_on_job` (any application not of this
   * job); the interviews contract's refusals; a zod error for a malformed input. From the assistant (AIV-P1-247),
   * `options.connector` is recorded on each entry as `via: connector`, and `options.alongside` runs before the entries.
   */
  chooseForInterview(
    ctx: WorkspaceContext,
    input: ChooseForInterviewInput,
    options?: ChooseOptions,
  ): Promise<ChooseForInterviewResult>;
  /**
   * A person moves applications out of the Inbox after a preview (AIV-P1-023): to `assessing` ("Assess fully") or
   * `in_pool` ("Add to talent pool"). Only an application still `new` or `first_pass_done` moves; one withdrawn or
   * moved meanwhile is returned in `skipped`, unchanged. One `application.stage_changed` audit entry per move (from and
   * to stage, job, a fixed reason) is written last, in the caller's transaction. Nobody is contacted (AGENTS.md 1.5).
   * Admins and recruiters on every job involved (`application.triage`; `ForbiddenError` otherwise). Throws, writing
   * nothing: `IntakeError` `application_not_found` (another workspace's), `job_not_found` (an ungranted job); a zod
   * error for a malformed input.
   */
  moveFromInbox(ctx: WorkspaceContext, input: MoveFromInboxInput): Promise<MoveFromInboxResult>;
  /**
   * The demo seed's reset (`pnpm db:seed --reset`): deletes the workspace's applications, sources and batches. Admins.
   * Throws `IntakeError('not_synthetic')`, deleting nothing, unless the workspace is flagged synthetic. The flag is the
   * only check: applications carry no synthetic mark of their own, so it deletes every one in a flagged workspace.
   */
  purgeSyntheticApplications(ctx: WorkspaceContext): Promise<void>;
  /**
   * Starts importing a CSV or Excel file of candidates into a job (AIV-P1-103): the worker reads its header row next
   * (`SheetImportRequested.v1`). The caller has checked that `fileId` is the member's own clean `candidate_sheet`
   * upload. Admins and recruiters. Throws `IntakeError('job_not_found')`, writing nothing.
   */
  startSheetImport(ctx: WorkspaceContext, input: { jobId: string; fileId: string }): Promise<{ sheetImportId: string }>;
  /**
   * The member's own sheet import: its status, header row, the mapping (proposed until confirmed) and, once checked,
   * its rows (a person, or a row number and its problem with no value; `on_job` for a row whose email, ignoring case, is
   * already a person with an application on this job, AIV-P1-172). Another member's, or another workspace's, is
   * `IntakeError('sheet_not_found')`.
   */
  getSheetImport(ctx: WorkspaceContext, sheetImportId: string): Promise<SheetImportView>;
  /**
   * The recruiter's mapping; the worker then reads the rows and fetches their CV links. Nobody is added. Throws
   * `IntakeError` `invalid_mapping` (a column outside the header row, used twice, or Name or Email unset) or
   * `sheet_not_ready` (not waiting for a mapping).
   */
  confirmSheetMapping(ctx: WorkspaceContext, input: { sheetImportId: string; mapping: SheetMapping }): Promise<void>;
  /**
   * "Add N people to this job": every row with a name and a valid email whose person is not already on the job (checked
   * again here, AIV-P1-172), with source `spreadsheet`, under one batch and
   * its confirmation (`receiveBatch`, audited last). Throws `IntakeError` `sheet_not_ready` (not checked yet, already
   * added, or nobody to add) and `receiveBatch`'s refusals, writing nothing.
   */
  addSheetImport(
    ctx: WorkspaceContext,
    input: { sheetImportId: string; rightToProcessConfirmed: true; wordingKey: string },
  ): Promise<{ batchId: string }>;
  // A recruiter's one-time CV upload link for a job (AIV-P1-231, ADR-021 point 1), issued to ChatGPT or Claude.
  /**
   * Admins and recruiters (`candidate.create`; `ForbiddenError`): an opaque token for the context's member, workspace and
   * job, valid 30 minutes, stored as its hash only. Throws `IntakeError('job_not_found')` when the job is not visible.
   */
  issueUploadLink(ctx: WorkspaceContext, jobId: string): Promise<{ token: string; expiresAt: Date }>;
  /** The job of the context's member's link, unused and unexpired; null for any other token (not theirs, used, expired). */
  openUploadLink(ctx: WorkspaceContext, token: string): Promise<string | null>;
  /**
   * As `openUploadLink`, and uses it: call it in the transaction that confirms the link's batch, so a failed batch leaves
   * it unused. Of two concurrent calls only one gets the job.
   */
  useUploadLink(ctx: WorkspaceContext, token: string): Promise<string | null>;
}

/**
 * Who applied to what, for the worker in the consumer's workspace-scoped transaction `tx` (AIV-P1-027: evidence mapping
 * runs per candidate and job). Server-side only; never called with a workspace id from client input.
 */
export interface ApplicationReads {
  jobsForCandidate(tx: Tx, workspaceId: string, personId: string): Promise<string[]>;
  candidatesForJob(tx: Tx, workspaceId: string, jobId: string): Promise<string[]>;
  /** Whether the person's application to the job was already submitted to a client (the first pass, AIV-P1-020). */
  submittedToClient(tx: Tx, workspaceId: string, personId: string, jobId: string): Promise<boolean>;
}
