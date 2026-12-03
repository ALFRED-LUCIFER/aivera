import type { RubricApproval, RubricToApprove } from '@credalent/jobs';

/** A rubric approval on My desk (AIV-P1-014): waiting with the hiring owner, or done once approved. */
export type ApprovalItem = {
  jobId: string;
  job: string;
  version: number;
  /** The owner's title in the workspace ("Head of Engineering"), else their name; null when the job has none. */
  owner: string | null;
  done: boolean;
};

/** Waiting items first, each group in the jobs' order. `owners` resolves hiring owner ids to what the desk calls them. */
export const approvalItems = (rows: RubricApproval[], owners: ReadonlyMap<string, string>): ApprovalItem[] =>
  rows
    .map((r) => ({
      jobId: r.jobId,
      job: r.title,
      version: r.version,
      owner: (r.hiringOwnerUserId && owners.get(r.hiringOwnerUserId)) || null,
      done: r.status === 'approved',
    }))
    .toSorted((a, b) => Number(a.done) - Number(b.done));

/** A rubric waiting for the recruiter's own approval on My desk (AIV-P1-084, ADR-014). */
export type ToApproveItem = { jobId: string; job: string; version: number; returned: boolean };

/**
 * A candidate answered the member's evidence request and what they sent has been read (AIV-P1-042): "Sara Al Qahtani
 * answered your evidence request", with how many of their files the malware scan refused.
 */
export type AnsweredItem = {
  requestId: string;
  /** Null for an applicant not yet named. */
  candidate: string | null;
  job: string;
  href: string;
  refused: number;
};

/**
 * What My desk shows: rubrics waiting for you (null when you are not one who approves drafts), answered evidence
 * requests (null for a role that sends none), then what waits on others.
 */
export type Desk = {
  toApprove: ToApproveItem[] | null;
  answered: AnsweredItem[] | null;
  approvals: ApprovalItem[];
  /** The member's client links (AIV-P2-015): answered, and still waiting on the client while the link is active. */
  clients: { received: ClientLinkItem[]; waiting: ClientLinkItem[] };
};

/** One of the member's client links on My desk (AIV-P2-015): the job, the client and the pack it opens. */
export type ClientLinkItem = { shareId: string; job: string; client: string; href: string };

/** In the jobs' order, as `listRubricsToApprove` returns them. */
export const toApproveItems = (rows: RubricToApprove[]): ToApproveItem[] =>
  rows.map((r) => ({ jobId: r.jobId, job: r.title, version: r.version, returned: r.status === 'returned' }));
