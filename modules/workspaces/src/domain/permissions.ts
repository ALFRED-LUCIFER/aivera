import type { JobGrant, Role, WorkspaceStatus } from './workspace.ts';

// Which roles may take each action (AIV-P0-010). A job-scoped action also needs, for a hiring owner or interviewer, a
// job grant covering the record's job (ADR-005 point 6). Screen tickets add their actions here. `reads: true` marks an
// action that changes nothing, so it stays open while the workspace is not active; every other action is refused then.
export const PERMISSIONS = {
  'job.create': { scope: 'workspace', roles: ['admin', 'recruiter'] },
  // Listing is workspace-wide; the jobs repository and row-level security narrow it to granted jobs (AIV-P1-005).
  'job.list': { reads: true, scope: 'workspace', roles: ['admin', 'recruiter', 'hiring_owner', 'interviewer'] },
  'job.view': { reads: true, scope: 'job', roles: ['admin', 'recruiter', 'hiring_owner', 'interviewer'] },
  'rubric.edit': { scope: 'job', roles: ['admin', 'recruiter'] },
  // Publishing lists the job on the candidate site (AIV-P1-015).
  'job.publish': { scope: 'job', roles: ['admin', 'recruiter'] },
  'workspace.settings': { scope: 'workspace', roles: ['admin'] },
  'client.manage': { scope: 'workspace', roles: ['admin', 'recruiter'] },
  'job_access.manage': { scope: 'workspace', roles: ['admin'] },
  'job_access.view': { reads: true, scope: 'workspace', roles: ['admin', 'recruiter'] },
  // The job's hiring owner gets that job's grant with it (AIV-P1-056); whoever adds or edits the job sets it.
  'job.assign_owner': { scope: 'workspace', roles: ['admin', 'recruiter'] },
  // Assigning or changing a job's hiring owner from the job header is the admin's alone (AIV-P1-097); adding a job
  // still sets its owner under job.assign_owner.
  'job.change_owner': { scope: 'job', roles: ['admin'] },
  // Inviting, revoking invitations and removing members (AIV-P1-003).
  'member.invite': { scope: 'workspace', roles: ['admin'] },
  // Inviting one job's hiring owner from Add a job and the job header (AIV-P1-280), or a guest interviewer from the
  // Schedule dialog (AIV-P1-281), granted that job only; the caller checks the job is the workspace's.
  'job.invite': { scope: 'workspace', roles: ['admin', 'recruiter'] },
  // Recruiters approve their jobs' rubrics; the hiring owner only what was sent to them (ADR-014, AIV-P1-083).
  'rubric.approve': { scope: 'job', roles: ['admin', 'recruiter', 'hiring_owner'] },
  // Moving a job between its five stages (AIV-P1-067); the jobs module refuses leaving "defining rubric" unapproved.
  'job.change_stage': { scope: 'job', roles: ['admin', 'recruiter'] },
  // Correcting a job's title, description and location (AIV-P1-207); never its rubric.
  'job.edit_details': { scope: 'job', roles: ['admin', 'recruiter'] },
  'candidate.create': { scope: 'workspace', roles: ['admin', 'recruiter'] },
  'candidate.view': { reads: true, scope: 'job', roles: ['admin', 'recruiter', 'hiring_owner', 'interviewer'] },
  // Every candidate's evidence by competency on one job (AIV-P1-105): not interviewers, who see the candidates they
  // interview, not the others'.
  'evidence.matrix': { reads: true, scope: 'job', roles: ['admin', 'recruiter', 'hiring_owner'] },
  // Reading where a job's evidence requests stand (AIV-P1-105): those who send them; a read, so a paused workspace keeps it.
  'evidence_request.view': { reads: true, scope: 'workspace', roles: ['admin', 'recruiter'] },
  // Duplicate applicants (AIV-P1-018): recruiters see possible duplicates and merge them; only an admin undoes a merge.
  'candidate.duplicates': { reads: true, scope: 'workspace', roles: ['admin', 'recruiter'] },
  'candidate.merge': { scope: 'workspace', roles: ['admin', 'recruiter'] },
  'candidate.unmerge': { scope: 'workspace', roles: ['admin'] },
  // Correcting the name read from a CV (AIV-P1-165), with a reason, audited.
  'candidate.rename': { scope: 'workspace', roles: ['admin', 'recruiter'] },
  // Team notes on a candidate for a job (AIV-P1-208): everyone on the job adds them; only the author deletes theirs.
  'candidate.note': { scope: 'job', roles: ['admin', 'recruiter', 'hiring_owner', 'interviewer'] },
  // Marking an AI output helpful, not helpful or corrected (AIV-P1-126): the people who act on it, not interviewers.
  'ai_feedback.record': { scope: 'job', roles: ['admin', 'recruiter', 'hiring_owner'] },
  'scorecard.submit': { scope: 'job', roles: ['admin', 'recruiter', 'hiring_owner', 'interviewer'] },
  // Interviews (AIV-P2-001): recruiters plan them; everyone on the job sees and holds them, and the interviews module
  // narrows hiring owners and interviewers to the interviews they hold, interviewers' views to their own.
  'interview.schedule': { scope: 'job', roles: ['admin', 'recruiter'] },
  // Moving new applications out of the Inbox, to full assessment or the talent pool (AIV-P1-023).
  'application.triage': { scope: 'job', roles: ['admin', 'recruiter'] },
  'interview.view': { reads: true, scope: 'job', roles: ['admin', 'recruiter', 'hiring_owner', 'interviewer'] },
  'interview.conduct': { scope: 'job', roles: ['admin', 'recruiter', 'hiring_owner', 'interviewer'] },
  // Decision packs (AIV-P2-009): recruiters prepare them and record the decisions and the hire; the hiring owner
  // reviews (AIV-P1-217, owner decision on #677).
  'pack.prepare': { scope: 'job', roles: ['admin', 'recruiter'] },
  'pack.view': { reads: true, scope: 'job', roles: ['admin', 'recruiter', 'hiring_owner'] },
  'decision.record': { scope: 'job', roles: ['admin', 'recruiter'] },
  // Workspace metrics on Main and Desk (AIV-P2-024): they count across every job, so not job-scoped roles.
  'insights.view': { reads: true, scope: 'workspace', roles: ['admin', 'recruiter'] },
  // A workspace's own baseline on the value dashboard (AIV-P2-025): the people who read the metrics.
  'insights.baseline': { scope: 'workspace', roles: ['admin', 'recruiter'] },
  // Adding a work link on a candidate's application; a GitHub repository link is then read (AIV-P1-076).
  'application.add_link': { scope: 'job', roles: ['admin', 'recruiter', 'hiring_owner', 'interviewer'] },
  // Uploading a CV or evidence file, and reading one's own upload's status (AIV-P0-016).
  'file.upload': { scope: 'workspace', roles: ['admin', 'recruiter'] },
  // Downloading a clean file: raw candidate files are for admins and recruiters; hiring owners and interviewers see
  // summaries and sources (AGENTS.md 1.9, AIV-P1-091).
  'file.download': { reads: true, scope: 'job', roles: ['admin', 'recruiter'] },
  // Asking the assistant and confirming its proposals (AIV-P2-028, AIV-P2-030): the recruiter's drawer. Each read and
  // each confirmed command is also checked by its own module, with the member's job scope.
  'assistant.ask': { scope: 'workspace', roles: ['admin', 'recruiter'] },
  // Reading one's own name, role and workspace from a connected assistant (AIV-P1-226, the MCP tool `whoami`), and
  // listing and disconnecting one's own connected apps (AIV-P1-228). Disconnect writes (a revocation and its audit
  // entry) yet stays open while the workspace is paused on purpose: it only takes access away.
  'member.self': { reads: true, scope: 'workspace', roles: ['admin', 'recruiter', 'hiring_owner', 'interviewer'] },
} as const satisfies Record<string, { scope: 'workspace' | 'job'; roles: readonly Role[]; reads?: true }>;

export type Action = keyof typeof PERMISSIONS;

/** The record's job, and the job's agency client if it has one. */
export type JobResource = { jobId: string; clientId?: string | null };

/** Roles that see only the jobs they are granted; admins and recruiters see the whole workspace. */
export const JOB_SCOPED_ROLES: readonly Role[] = ['hiring_owner', 'interviewer'];

/** A grant covers the resource when it names that job, or the job's client (so also the client's future jobs). */
export const grantsCover = (grants: Pick<JobGrant, 'jobId' | 'clientId'>[], { jobId, clientId }: JobResource) =>
  grants.some((g) => g.jobId === jobId || (!!clientId && g.clientId === clientId));

/**
 * The grant change when a job's hiring owner goes from `previous` to `next` (AIV-P1-056): the new owner gets a grant
 * on that job, the previous one loses it. Only the job grant: a client grant they hold is a separate row and stays.
 */
export const ownerGrantChange = (previous: string | null, next: string | null) => ({
  grant: next !== previous ? next : null,
  revoke: previous !== next ? previous : null,
});

/** A refused request: not a member of the workspace, or the role or job grant does not allow the action. HTTP 403. */
export class ForbiddenError extends Error {
  constructor() {
    super('Forbidden');
    this.name = 'ForbiddenError';
  }
}

/**
 * Refused because the workspace is not active (suspended by an operator, AIV-P2-037): reads stay open, new work does
 * not. A `ForbiddenError`, so every caller that maps a refusal to HTTP 403 maps this one too.
 */
export class WorkspacePausedError extends ForbiddenError {
  readonly status: WorkspaceStatus;
  constructor(status: WorkspaceStatus) {
    super();
    this.name = 'WorkspacePausedError';
    this.status = status;
  }
}

/** Whether `action` may run in a workspace with `status`: anything in an active one, only reads otherwise. */
export const allowedWhile = (status: WorkspaceStatus, action: Action) =>
  status === 'active' || 'reads' in PERMISSIONS[action];
