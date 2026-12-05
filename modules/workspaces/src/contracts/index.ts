// The only public surface of @credalent/workspaces (ADR-002).
import type { Tx } from '@credalent/db/client';
import type { MyWorkspace, Session, SwitchVia, WorkspaceContext as Context } from '../application/context.ts';
import type { ChangeRoleInput, CreateWorkspaceInput } from '../application/workspaces.ts';
import type { Action, JobResource } from '../domain/permissions.ts';
import type { GrantJobAccessInput, SetJobOwnerInput } from '../application/clients.ts';
import type { DirectorySearch, PendingApproval } from '../application/directory.ts';
import type { ChangeStatusInput } from '../application/status.ts';
import type { Branding } from '../domain/branding.ts';
import type { ConnectorChange, SettingsPatch, WorkspaceSettings } from '../domain/settings.ts';
import type { InvitationView, InviteToJobInput, InviteMemberInput, JobAccess } from '../application/invitations.ts';
import type { Invitation } from '../domain/invitation.ts';
import type {
  AiTokenUse,
  Client,
  JobGrant,
  Member,
  Role,
  Workspace,
  WorkspaceSummary,
  WorkspaceStatusFact,
  WorkspaceType,
} from '../domain/workspace.ts';

export {
  AI_DAILY_TOKEN_BUDGET,
  ROLES,
  MEMBER_STATUSES,
  MIN_REASON_LENGTH,
  STATUS_CHANGES,
  WORKSPACE_STATUSES,
  WorkspaceError,
} from '../domain/workspace.ts';
export type {
  AiTokenUse,
  Client,
  JobGrant,
  Member,
  MemberStatus,
  Role,
  StatusChange,
  Workspace,
  WorkspaceErrorCode,
  WorkspaceStatus,
  WorkspaceStatusFact,
  WorkspaceSummary,
  WorkspaceType,
} from '../domain/workspace.ts';
export type { ChangeStatusInput } from '../application/status.ts';
export type { InvitationView, InviteToJobInput, InviteMemberInput, JobAccess } from '../application/invitations.ts';
export { invitationState } from '../domain/invitation.ts';
export type { Invitation, InvitationChannel, InvitationState } from '../domain/invitation.ts';
export type { DirectorySearch, PendingApproval } from '../application/directory.ts';
export type { GrantJobAccessInput, SetJobOwnerInput } from '../application/clients.ts';
export {
  CONNECTOR_REASON_MAX,
  connectorChangeSchema,
  DEFAULT_SETTINGS,
  editableSettingsSchema,
  SETTING_BOUNDS,
  SettingsError,
  settingsPatchSchema,
} from '../domain/settings.ts';
export type {
  ConnectorChange,
  EditableSettings,
  NumberSetting,
  SettingsPatch,
  WorkspaceSettings,
} from '../domain/settings.ts';
export { ACCENTS, DEFAULT_ACCENT, brandingSchema } from '../domain/branding.ts';
export type { Accent, Branding } from '../domain/branding.ts';
export { ForbiddenError, grantsCover, JOB_SCOPED_ROLES, WorkspacePausedError } from '../domain/permissions.ts';
export type { Action, JobResource } from '../domain/permissions.ts';
export type { MyWorkspace, Session, SwitchVia } from '../application/context.ts';
export type { ChangeRoleInput, CreateWorkspaceInput } from '../application/workspaces.ts';

/** `{ userId, workspaceId, role, tx }`. Module repositories take this scoped `tx`, never the pool (AIV-P0-010). */
export type WorkspaceContext = Context<Tx>;
/**
 * Runs `work` in a short workspace-scoped transaction of its own, as the request's member (AIV-P1-169): a use case that
 * calls a model reads in one, asks with none open, and writes in another, so no pooled connection waits on the model.
 */
export type InWorkspace = <T>(work: (ctx: WorkspaceContext) => Promise<T>) => Promise<T>;

/**
 * The candidate site's way into a workspace (AIV-P3-008): an application from the apply form comes from no member, so it
 * runs as a fixed actor, not a person. Server-side only, for the one use case the apply form calls; never a way for a
 * request to name its own role.
 */
export interface CandidateSite {
  /**
   * Runs `work` in `workspaceId`'s scoped transaction with a context whose actor is `CANDIDATE_SITE_ACTOR` and whose role
   * is `recruiter` (the role the intake and candidates use cases need), so `authorize` still refuses new work while the
   * workspace is suspended, pending or rejected (`WorkspacePausedError`). `ForbiddenError` for a workspace that does not
   * exist. `workspace.synthetic` marks the people it creates (AGENTS.md 1.1). The caller has checked that the job is
   * published in this workspace.
   */
  inWorkspace<T>(
    workspaceId: string,
    work: (ctx: WorkspaceContext, workspace: { synthetic: boolean }) => Promise<T>,
  ): Promise<T>;
}

/** The audit actor of what the candidate site does on an applicant's behalf: opaque, never a member. */
export const CANDIDATE_SITE_ACTOR = '0190d4a2-0000-7000-8000-00000000ca51';

/**
 * Input plus output AI tokens per workspace and UTC day (`YYYY-MM-DD`), shared by every process (AIV-P0-033). The store
 * behind `@credalent/ai`'s daily budget; apps wire it into `createAiClient`. Server-side only: the workspace id comes from
 * the caller's checked context or job envelope, and each call runs in that workspace's scoped transaction.
 * Mirrors `@credalent/ai`'s `TokenBudgetStore` structurally, so this module needs no dependency on the AI package.
 */
export interface AiTokenBudget {
  /**
   * Tokens the workspace has spent on `day` (0 when it has made no call that day) and its daily budget in force: an
   * operator's override, or `AI_DAILY_TOKEN_BUDGET.default` (AIV-P2-038). One read, so the two agree.
   */
  spentToday(workspaceId: string, day: string): Promise<{ spent: number; limit: number }>;
  /** Adds `tokens` to the workspace's `day` in one atomic statement. */
  add(workspaceId: string, day: string, tokens: number): Promise<void>;
}

/**
 * The operator console's workspace reads (ADR-012 point 6), for `/ops`, and the owner's one-off worker jobs (the
 * re-read job, AIV-P1-182, reads `listStatuses` only). Platform facts and counts, never a member, a client or candidate
 * data. Each workspace is read inside withWorkspace(<that workspace>) as the app role, under its unchanged tenant
 * policies; the list comes from the platform directory (workspace id and created date only). `/ops` callers check the
 * platformOperator policy first; a worker job is a declared `systemConsumer`.
 */
export interface WorkspaceDirectory {
  /** Workspaces whose name contains `query` (any case; empty matches all), newest first, and how many match. */
  listSummaries(search: DirectorySearch): Promise<{ total: number; summaries: WorkspaceSummary[] }>;
  /** One workspace's facts; null when there is no such workspace. */
  getSummary(workspaceId: string): Promise<WorkspaceSummary | null>;
  /** Workspaces waiting for approval, oldest first, each with its creator's opaque user id (AIV-P2-039). */
  listPending(): Promise<PendingApproval[]>;
  /** Every workspace's opaque id, status and created date, for the console home's counts (AIV-P2-051). */
  listStatuses(): Promise<WorkspaceStatusFact[]>;
}

/**
 * The operator console's AI budget (AIV-P2-038, ADR-012), for `/ops` only. Each call runs inside
 * withWorkspace(<that workspace>) as the app role. Callers check the platformOperator policy first and pass the
 * operator's identity user id from the session.
 */
export interface AiBudgetConsole {
  /** The workspace's daily budget and its tokens on each of the `days` UTC days ending on `today`; null: no workspace. */
  usage(workspaceId: string, today: string, days: number): Promise<AiTokenUse | null>;
  /**
   * Sets the workspace's daily budget (`null`: back to the platform default) and records "ai_budget.changed" with the
   * old and new budget, the operator and the reason in the platform audit log and the workspace's, in the same
   * transaction. The database refuses a budget outside `AI_DAILY_TOKEN_BUDGET`'s bounds; `no_workspace` when there is
   * no such workspace. The next AI call reads it; calls in flight finish.
   */
  setDailyBudget(input: {
    operatorId: string;
    workspaceId: string;
    dailyBudget: number | null;
    reason: string;
  }): Promise<void>;
}

/** Workspace ids come from the request context, never from client input (ADR-005). */
export interface WorkspacesContract {
  /** Creates the workspace, makes the creator its active admin and their active workspace, in one transaction. */
  createWorkspace(input: CreateWorkspaceInput): Promise<Workspace>;
  /** The user's active membership of the workspace; null when they are not a member, or are invited or removed. */
  getMembership(userId: string, workspaceId: string): Promise<Member | null>;
  /** Admins only; refuses to remove the last admin. Throws `WorkspaceError` (`forbidden`, `not_found`, `last_admin`). */
  changeRole(input: ChangeRoleInput): Promise<void>;

  /** Runs `fn` in the workspace's scoped transaction if the user is an active member; otherwise `ForbiddenError`. */
  withWorkspace<T>(session: Session, workspaceId: string, fn: (ctx: WorkspaceContext) => Promise<T>): Promise<T>;
  /** The context's workspace, read in its checked transaction. */
  getWorkspace(ctx: WorkspaceContext): Promise<Workspace | null>;
  /** The context's members, every status, read in its transaction. Callers authorise first. */
  listMembers(ctx: WorkspaceContext): Promise<Member[]>;
  /** Throws `ForbiddenError` unless the role allows `action`; job-scoped roles also need a grant on `resource`. */
  authorize(ctx: WorkspaceContext, action: Action, resource?: JobResource): Promise<void>;

  // Workspace type, agency clients and job grants (AIV-P0-906). Each takes the request context, refuses with
  // `ForbiddenError` by role and with `WorkspaceError` by rule, and audits every write in the same transaction.
  /** Admins. Throws `has_clients` for an agency whose clients are not all archived. */
  setWorkspaceType(ctx: WorkspaceContext, type: WorkspaceType): Promise<void>;
  /** Admins and recruiters; archived clients included. */
  listClients(ctx: WorkspaceContext): Promise<Client[]>;
  /** Admins and recruiters of an agency. Throws `not_agency`, `client_name` or `client_exists` (any letter case). */
  addClient(ctx: WorkspaceContext, name: string): Promise<Client>;
  /** Admins and recruiters. Throws `client_not_found`, `client_name` or `client_exists`. */
  renameClient(ctx: WorkspaceContext, clientId: string, name: string): Promise<void>;
  /** Admins and recruiters. Throws `client_not_found`. */
  archiveClient(ctx: WorkspaceContext, clientId: string): Promise<void>;
  /** Admins. The member must be an active hiring owner or interviewer (`grant_role`, `not_found`). Idempotent. */
  grantJobAccess(ctx: WorkspaceContext, input: GrantJobAccessInput): Promise<void>;
  /**
   * Admins and recruiters, when a job is saved with a hiring owner (AIV-P1-056): a hiring owner gets a grant on that job
   * (an admin needs none) and the previous owner loses theirs (a client grant they hold stays). Throws `owner_role`
   * unless the new owner is an active hiring owner or admin (AIV-P1-165). Audited as `job_access.granted` / `job_access.revoked`.
   */
  setJobOwner(ctx: WorkspaceContext, input: SetJobOwnerInput): Promise<void>;
  /** Admins. Takes effect on the member's next request. Idempotent. */
  revokeJobAccess(ctx: WorkspaceContext, grantId: string): Promise<void>;
  /** Admins and recruiters: every job grant in the workspace. */
  listJobGrants(ctx: WorkspaceContext): Promise<JobGrant[]>;

  // Workspace settings (AIV-P1-051). Read at call time: a change applies to what is issued after it; links,
  // invitations and sessions already issued keep the expiry they were issued with.
  /** Every member: the stored values over the approved defaults (a workspace that changed none gets every default). */
  getSettings(ctx: WorkspaceContext): Promise<WorkspaceSettings>;
  /**
   * Admins. Validates every value against `SETTING_BOUNDS` (`SettingsError`, "clientShareLinkDays must be between 1
   * and 30", nothing saved or audited), saves, and audits `workspace.settings_changed` with each changed key's old and
   * new value, last. Returns the settings now in force; a patch that changes nothing writes nothing.
   */
  updateSettings(ctx: WorkspaceContext, patch: SettingsPatch): Promise<WorkspaceSettings>;
  /**
   * Admins (`ForbiddenError` otherwise). Turns ChatGPT and Claude (the MCP connector, ADR-021 point 2) on or off; it is
   * off by default and no settings patch changes it. The reason is required (`SettingsError`, nothing saved or audited).
   * Audits `workspace.connector_enabled` or `workspace.connector_disabled` with the reason as the note, last. Returns the
   * settings now in force; a change to the current value writes nothing (AIV-P1-227).
   */
  setConnector(ctx: WorkspaceContext, change: ConnectorChange): Promise<WorkspaceSettings>;
  // A connector write tool's preview and confirm (AIV-P1-230, ADR-021 point 3). The caller authorises the tool's action.
  /** Records a preview of `tool` with this input for the context's member; the opaque confirmationId, valid 10 minutes. */
  prepareConfirmation(ctx: WorkspaceContext, tool: string, input: unknown): Promise<string>;
  /**
   * True, and the confirmation is used, when `id` is the context's member's preview of `tool` with the same input
   * (`hashInput`), unused and unexpired; false with nothing written otherwise. Call it in the change's transaction, so a
   * change that fails leaves it unused. Of two concurrent calls only one gets true.
   */
  useConfirmation(ctx: WorkspaceContext, id: string, tool: string, input: unknown): Promise<boolean>;
  // Workspace branding (AIV-P2-077, ADR-016).
  /** Every member: the workspace's name, its logo's file id (null: none) and its accent token name (`ink` by default). */
  getBranding(ctx: WorkspaceContext): Promise<Branding>;
  /**
   * Admins (`ForbiddenError` otherwise). Validates (`SettingsError`, nothing saved or audited), saves the name, accent and
   * logo, and audits `workspace.settings_changed` with each changed key's old and new value, last. A save that changes
   * nothing writes nothing. The caller checks first that `logoFileId` is a clean `workspace_logo` file of this workspace.
   */
  saveBranding(ctx: WorkspaceContext, branding: Branding): Promise<Branding>;
  // Invitations and membership (AIV-P1-003, ADR-009). Each takes the request context except the two the invitee uses
  // before they are a member; every write is audited in the same transaction.
  /**
   * Admins. Stores the invitation (open for the `invitationDays` setting, default 7) and runs `alongside(invitation, token)` in the same transaction, before the
   * audit write: the caller queues the invitation email there with the link. Without it the channel is `link`: the admin
   * sends the returned token themselves (AIV-P1-205). Only the token's hash is kept.
   * Hiring owners and interviewers need jobs or clients (`jobs_required`), admins and recruiters take none
   * (`jobs_not_allowed`); a client must be the workspace's and not archived (`client_not_found`). Job ids are not
   * checked here: the caller passes only the workspace's jobs.
   */
  inviteMember(
    ctx: WorkspaceContext,
    input: InviteMemberInput,
    alongside?: (invitation: Invitation, token: string) => Promise<void>,
  ): Promise<{ invitation: Invitation; token: string }>;
  /**
   * Admins and recruiters: `inviteMember` with role hiring owner (AIV-P1-280, Add a job and the job header) or
   * interviewer (a guest interviewer, AIV-P1-281) and a grant to `jobId` only; `member.invited` records the job id and
   * `reason` as its note. The caller checks the job is the workspace's.
   */
  inviteToJob(
    ctx: WorkspaceContext,
    input: InviteToJobInput,
    alongside?: (invitation: Invitation, token: string) => Promise<void>,
  ): Promise<{ invitation: Invitation; token: string }>;
  /** Admins and recruiters (AIV-P1-280): the open invitations for this job's hiring owner, newest first. */
  listJobInvitations(ctx: WorkspaceContext, jobId: string): Promise<Invitation[]>;
  /**
   * Admins (AIV-P1-205). Replaces the link of an invitation neither accepted nor revoked: the old one opens nothing, the
   * expiry restarts, `invitation.link_reissued` is audited last, and the new token is returned once. Throws
   * `invitation_invalid` for an unknown, accepted or revoked invitation, or one of another workspace. With `jobId`,
   * admins and recruiters, for that job's hiring-owner invitation only (AIV-P1-280).
   */
  reissueInvitationLink(
    ctx: WorkspaceContext,
    invitationId: string,
    jobId?: string,
  ): Promise<{ invitation: Invitation; token: string }>;
  /** Admins. Invitations neither accepted nor revoked, newest first, expired ones included. */
  listInvitations(ctx: WorkspaceContext): Promise<Invitation[]>;
  /** Admins. The link stops working at once; an accepted or revoked invitation is left as it is. */
  revokeInvitation(ctx: WorkspaceContext, invitationId: string): Promise<void>;
  /** Public: the invitation behind a link and whether it is open; null when the link matches none. */
  findInvitation(token: string): Promise<InvitationView | null>;
  /**
   * The signed-in user, whose verified email must be the invited one (`invitation_email`), joins with the invited role
   * and job grants (each audited; an archived client's is skipped) and lands in the workspace, in one transaction.
   * Throws `invitation_invalid`, `already_member`, or `WorkspacePausedError` while the workspace is not active.
   */
  acceptInvitation(user: { userId: string; email: string }, token: string): Promise<{ workspaceId: string }>;
  /** Admins. The member's grants become exactly `access` (each change audited); next request onwards. */
  changeJobAccess(ctx: WorkspaceContext, userId: string, access: JobAccess): Promise<void>;
  /**
   * Admins. Removes the member, their grants and their active-workspace pointer here; refuses the last admin
   * (`last_admin`). Callers first clear the jobs the member owns (jobs `changeHiringOwner(ctx, job, null)`, as the
   * members page does), since this module does not know jobs.
   */
  removeMember(ctx: WorkspaceContext, userId: string): Promise<void>;

  /**
   * The user's active workspace id, re-checked against their active memberships: a pointer to one they left moves to
   * their oldest other membership; null when they belong to none.
   */
  activeWorkspace(userId: string): Promise<string | null>;
  /**
   * The user's active memberships with name, type and role, oldest first, for the workspace switcher (AIV-P1-055): the
   * named cross-workspace read keyed on the user id (ADR-005 point 4, policy member_own_read). Not a member action:
   * callers pass the user id from the session only.
   */
  listMyWorkspaces(userId: string): Promise<MyWorkspace[]>;
  /**
   * Re-checks membership; throws `ForbiddenError` and keeps the current active workspace when refused. The pointer is the
   * user's, not a device's (ADR-009): the browser and ChatGPT or Claude move together. Audited `workspace.switched` with
   * `via` (the app's switcher, or the connector's `switch_workspace`, AIV-P1-245).
   */
  switchWorkspace(session: Session, workspaceId: string, via?: SwitchVia): Promise<void>;

  // The demo seed (AIV-P0-031). Both throw `WorkspaceError('not_synthetic')` unless the workspace is flagged synthetic.
  /**
   * Admins. Adds the user as an active member with `role` and, when given, the title shown for them in the app
   * ("CPO, Payments"), without an invitation. Idempotent: an existing member keeps the title they have.
   */
  addSyntheticMember(ctx: WorkspaceContext, userId: string, role: Role, title?: string | null): Promise<void>;
  /** Admins. Deletes the workspace and its members, clients and grants; other modules purge first in `ctx.tx`. */
  purgeSyntheticWorkspace(ctx: WorkspaceContext): Promise<void>;

  /**
   * An operator suspends or reactivates a workspace (AIV-P2-037, ADR-012 point 7). Not a member action: callers check
   * the platformOperator policy first and pass the operator's id from the session. Runs inside withWorkspace(<the
   * workspace>) as the app role, never through an RLS bypass; `alongside` runs in that transaction (another module's
   * part of the change, through its contract), and both audit writes come last. Never deletes, hides or reorders a
   * candidate. Throws `WorkspaceError` (`reason_required`, `not_found`, `status_conflict`).
   */
  changeStatus(input: ChangeStatusInput, alongside?: (tx: Tx) => Promise<void>): Promise<void>;
}
