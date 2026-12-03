// A decision pack: a selection of one job's candidates, each with a snapshot of their assessment when the pack was
// prepared, and the hiring owner's decision per candidate (AIV-P2-009). A person decides; nothing here advances,
// rejects or contacts anyone (AGENTS.md 1.5).

/** `draft` is not written: a pack is created ready, with its members, and the ranking adds to a ready one (AIV-P2-010). */
export const STATUSES = ['draft', 'ready', 'decided'] as const;
export type PackStatus = (typeof STATUSES)[number];

/** The hiring owner's decision. */
export const DECISIONS = ['advance', 'hold', 'do_not_advance'] as const;
export type DecisionValue = (typeof DECISIONS)[number];

export const NAME_MAX = 120;
export const NOTE_MAX = 1000;

export type DecisionPack = {
  id: string;
  workspaceId: string;
  jobId: string;
  /** The job's approved rubric version when the pack was prepared; every member's snapshot is on it. */
  rubricVersionId: string;
  /** "Round 2 shortlist: Senior AI Engineer". */
  name: string;
  preparedBy: string;
  preparedAt: Date;
  status: PackStatus;
  /** Made in a synthetic workspace (AIV-P2-089): only a workspace whose every pack is synthetic can be purged. */
  synthetic?: boolean;
};

/** One candidate in a pack. Written once and never changed: the scores are those in front of the hiring owner. */
export type PackMember = {
  workspaceId: string;
  packId: string;
  /** The candidates module's opaque person id. */
  candidateId: string;
  /** The assessment module's stored result this snapshot was taken from. */
  assessmentId: string;
  backedScore: number;
  /** "up to N if claims hold". */
  upperBound: number;
  /** The order in the pack, from 0. */
  position: number;
  /** Who added the member and when (AIV-P1-139); null on members added before these were stored. */
  addedBy: string | null;
  addedAt: Date | null;
};

export type Decision = {
  workspaceId: string;
  packId: string;
  candidateId: string;
  decision: DecisionValue;
  decidedBy: string;
  decidedAt: Date;
  /** Why: required, and written to the audit log with the decision. */
  note: string;
};

/**
 * A hire the hiring owner recorded (AIV-P2-032) for a member they advanced on the pack: the hire completes. It contacts
 * nobody (AGENTS.md 1.5). shortcut: one opening per job, so recording a hire completes it; count openings when jobs
 * stores a position count.
 */
export type Hire = {
  workspaceId: string;
  packId: string;
  jobId: string;
  candidateId: string;
  recordedBy: string;
  recordedAt: Date;
  /** Why: required, and written to the audit log with the hire. */
  note: string;
};

/**
 * Who may record a pack's decisions: the member named on the job as its hiring owner, while they are a hiring owner or
 * an admin (owner decision (b), AIV-P1-165: a solo recruiter names themselves, as `approvesAs` lets them approve the
 * rubric). The role and job grant are checked by `decision.record` first; this narrows it, so a recruiter, an admin not
 * named on the job, or another hiring owner on the job may not decide.
 * shortcut: no delegated authority; nothing in the workspace model records a delegation yet, add it here when one does.
 */
export const mayDecide = (user: { userId: string; role: string }, job: { hiringOwnerUserId: string | null }) =>
  (user.role === 'hiring_owner' || user.role === 'admin') && job.hiringOwnerUserId === user.userId;

/** The entries to add: each candidate once, first mention wins, and none already in the pack. */
export function newMembers<T extends { candidateId: string }>(inPack: readonly string[], adding: readonly T[]): T[] {
  const seen = new Set(inPack);
  return adding.filter((m) => !seen.has(m.candidateId) && seen.add(m.candidateId));
}

/** Whether `decided` names every member exactly once and nobody else. */
export const coversMembers = (members: readonly string[], decided: readonly string[]) =>
  decided.length === members.length &&
  new Set(decided).size === decided.length &&
  members.every((id) => decided.includes(id));

const MESSAGES = {
  job_not_found: 'Job not found',
  pack_not_found: 'Decision pack not found',
  rubric_not_approved: "Approve the job's rubric before preparing a decision pack.",
  candidate_not_assessed: 'Every candidate in a pack needs an assessment on the approved rubric.',
  pack_decided: 'The decisions on this pack are already recorded.',
  pack_not_ready: 'This pack is not ready for decisions.',
  decisions_incomplete: 'Record one decision for every candidate in the pack.',
  not_synthetic: 'Only a synthetic workspace can be purged.',
  not_a_member: 'This candidate is not in the decision pack.',
  share_not_found: 'Client link not found',
  raw_data_in_view: 'A client view may not carry a file link or a contact detail.',
  not_advanced: 'Only a candidate advanced on this pack can be recorded as hired.',
  hire_recorded: 'A hire is already recorded on this job.',
} as const;

export type PackErrorCode = keyof typeof MESSAGES;

/** A refused pack operation. The message never repeats the refused value (AGENTS.md 1.2). */
export class PackError extends Error {
  readonly code: PackErrorCode;
  constructor(code: PackErrorCode) {
    super(MESSAGES[code]);
    this.name = 'PackError';
    this.code = code;
  }
}
