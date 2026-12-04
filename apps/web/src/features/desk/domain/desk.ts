import {
  ageInDays,
  calendarDay,
  daysBetween,
  oldestFirst,
  paceOf,
  type MonthlyTarget,
  type Pace,
} from '@credalent/insights';
import type { DeskJob, JobStage, NextDeadline, RubricApproval, RubricToApprove } from '@credalent/jobs';

// My desk (AIV-P2-016 to AIV-P2-018). The rules (age, order, pace, target) are the insights module's; this file shapes
// the facts the loader read into what the page shows.

/** Every queue item: the job it holds up ('' for none), since when, and its age in calendar days (0 is "Today"). */
type Queued = { key: string; job: string; since: Date; age: number };

/** The "Send again" preview of an undelivered evidence request (AIV-P1-170), as its controller hands it out. */
export type ResendView = {
  /** The row whose preview is open; null when none is. */
  opened: Extract<YouItem, { kind: 'undelivered' }> | null;
  /** The last request sent again, for its success line; null before one. */
  done: { candidate: string | null } | null;
  /** Requests sent again from this page: their rows leave at once. */
  sent: readonly string[];
  onOpen: (item: Extract<YouItem, { kind: 'undelivered' }>) => void;
  onCancel: () => void;
  /** Sends it again; rejects when nothing was sent, so the preview says so. */
  onConfirm: () => Promise<void>;
};

/** Something holding a role up until the member acts (AIV-P2-017). */
export type YouItem = Queued &
  (
    | { kind: 'rubric'; jobId: string; version: number; returned: boolean }
    | { kind: 'ownerRubric'; jobId: string; version: number }
    | { kind: 'pack'; jobId: string; packId: string; members: number }
    | {
        kind: 'scorecard';
        interviewId: string;
        /** Null for an applicant not yet named. */
        candidate: string | null;
        round: number;
        /** ISO time; null while not scheduled. */
        scheduledAt: string | null;
        today: boolean;
      }
    | { kind: 'triage'; count: number }
    /** An evidence request whose email was not delivered (AIV-P1-170): "Send again" after a preview. */
    | {
        kind: 'undelivered';
        requestId: string;
        /** Null for an applicant not yet named. */
        candidate: string | null;
        failure: 'failed' | 'bounced';
        /** The message as the candidate was sent it, shown in the preview. */
        message: string;
      }
  );

/** What Credalent chases for the member, or another person holds (AIV-P2-017, AIV-P1-014). */
export type OthersItem = Queued &
  (
    | {
        kind: 'approval';
        jobId: string;
        version: number;
        /** The hiring owner, by title in the workspace or else by name; null when the job has none. */
        owner: Owner | null;
        /** Approved by the hiring owner in the past week. */
        done: boolean;
      }
    | {
        kind: 'evidence';
        candidateId: string;
        jobId: string;
        /** Null for an applicant not yet named. */
        candidate: string | null;
        reminders: number;
      }
    | { kind: 'evidenceGroup'; jobId: string; count: number; opened: number }
    /** A shortlist link the member shared, still waiting on the client (AIV-P2-015). */
    | { kind: 'client'; shareId: string; client: string; href: string }
  );

/** A hiring owner as the desk names them: their title in the workspace ("VP Engineering", `titled`), else their name. */
export type Owner = { name: string; titled: boolean };

/** One of the member's client links on My desk (AIV-P2-015): the job, the client and the pack it opens. */
export type ClientLinkItem = { shareId: string; job: string; client: string; href: string };

/** A queue item before its age is known. */
export type Unaged<T> = T extends unknown ? Omit<T, 'age'> : never;

/** One row of "Jobs by pace" (AIV-P2-018). */
export type PaceRow = {
  jobId: string;
  job: string;
  daysOpen: number;
  stage: JobStage;
  daysInStage: number;
  deadline: NextDeadline | null;
  /** Calendar days from today to the deadline; null with none. */
  dueIn: number | null;
  pace: Pace;
};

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

/** What My desk shows. `target` and `pace` are null for the roles that do not see them (they span every job). */
export type Desk = {
  summary: { today: Date; jobs: number; you: number; others: number };
  target: MonthlyTarget | null;
  you: YouItem[];
  others: OthersItem[];
  pace: PaceRow[] | null;
  /** Null for a role that sends no evidence requests. */
  answered: AnsweredItem[] | null;
  /** The member's client links the client has answered (AIV-P2-015): "Client decisions received". */
  clientsReceived: ClientLinkItem[];
  /** Admins and recruiters add jobs (`job.create`); the server refuses the rest. */
  canAddJob: boolean;
  /** Admins set the monthly target in Settings (`workspace.settings`). */
  canSetTarget: boolean;
};

/** Oldest first (insights' `oldestFirst`), each with its age on `now` in `timeZone`. */
export const byAge = <T extends { since: Date; job: string }>(items: readonly T[], now: Date, timeZone: string) =>
  oldestFirst(items).map((item) => ({ ...item, age: ageInDays(item.since, now, timeZone) }));

/** The rubric approvals (AIV-P1-014): waiting ones oldest first, then those the hiring owner approved this week. */
export function approvalItems(
  rows: RubricApproval[],
  owners: ReadonlyMap<string, Owner>,
  now: Date,
  timeZone: string,
): OthersItem[] {
  const ownerOf = (id: string | null) => {
    const owner = id ? owners.get(id) : undefined;
    return owner?.name ? owner : null;
  };
  const items = rows.map((r) => ({
    kind: 'approval' as const,
    key: `approval-${r.versionId}`,
    jobId: r.jobId,
    job: r.title,
    version: r.version,
    owner: ownerOf(r.hiringOwnerUserId),
    done: r.status === 'approved',
    since: r.sentAt,
  }));
  return [
    ...byAge(
      items.filter((i) => !i.done),
      now,
      timeZone,
    ),
    ...byAge(
      items.filter((i) => i.done),
      now,
      timeZone,
    ),
  ];
}

/** Rubrics waiting for the recruiter's own approval (AIV-P1-084, ADR-014). */
export const toApproveItems = (rows: RubricToApprove[]): Unaged<YouItem>[] =>
  rows.map((r) => ({
    kind: 'rubric',
    key: `rubric-${r.jobId}-${r.version}`,
    jobId: r.jobId,
    job: r.title,
    version: r.version,
    returned: r.status === 'returned',
    since: r.since,
  }));

/** Each undelivered evidence request (AIV-P1-170) as its row, since its failure; one with no job title is left out. */
export const undeliveredItems = (
  rows: { requestId: string; jobId: string; failure: 'failed' | 'bounced'; failedAt: Date; message: string }[],
  jobs: ReadonlyMap<string, string>,
  names: ReadonlyMap<string, string | null>,
): Unaged<YouItem>[] =>
  rows.flatMap((r) => {
    const job = jobs.get(r.jobId);
    return job === undefined
      ? []
      : [
          {
            kind: 'undelivered' as const,
            key: `undelivered-${r.requestId}`,
            requestId: r.requestId,
            job,
            candidate: names.get(r.requestId) ?? null,
            failure: r.failure,
            message: r.message,
            since: r.failedAt,
          },
        ];
  });

/** A request still with the candidate: sent, and neither answered nor closed. */
export const WAITING_STATUSES: readonly string[] = ['sent', 'opened', 'quiet'];

/** One waiting request on a job is its candidate's item ("Step in"); several are one item for the job. */
export function evidenceItems(
  job: { id: string; title: string },
  requests: { candidateId: string; status: string; sentAt: Date | null; followUpsSent: number }[],
  names: ReadonlyMap<string, string | null>,
): Unaged<OthersItem>[] {
  // Answered ones are the member's to read (AIV-P1-042); drafts are not sent yet.
  const waiting = requests.filter(
    (r): r is typeof r & { sentAt: Date } => WAITING_STATUSES.includes(r.status) && r.sentAt !== null,
  );
  const [only] = waiting;
  if (!only) return [];
  if (waiting.length === 1)
    return [
      {
        kind: 'evidence',
        key: `evidence-${job.id}-${only.candidateId}`,
        candidateId: only.candidateId,
        jobId: job.id,
        job: job.title,
        candidate: names.get(only.candidateId) ?? null,
        reminders: only.followUpsSent,
        since: only.sentAt,
      },
    ];
  return [
    {
      kind: 'evidenceGroup',
      key: `evidence-${job.id}`,
      jobId: job.id,
      job: job.title,
      count: waiting.length,
      opened: waiting.filter((r) => r.status !== 'sent').length,
      since: new Date(Math.min(...waiting.map((r) => r.sentAt.getTime()))),
    },
  ];
}

/** "Jobs by pace": every open job, in the jobs' order, judged by insights' `paceOf`. */
export function paceRows(
  jobs: DeskJob[],
  openRequests: ReadonlyMap<string, number>,
  now: Date,
  timeZone: string,
): PaceRow[] {
  const today = calendarDay(now, timeZone);
  return jobs
    .filter((j) => j.stage !== 'closed')
    .map((j) => {
      const daysInStage = ageInDays(j.stageChangedAt, now, timeZone);
      const deadline = j.nextDeadline;
      return {
        jobId: j.id,
        job: j.title,
        daysOpen: ageInDays(j.createdAt, now, timeZone),
        stage: j.stage,
        daysInStage,
        deadline,
        dueIn: deadline && daysBetween(today, deadline.on),
        pace: paceOf(
          {
            stage: j.stage,
            rubricApproved: j.rubric.approved,
            daysInStage,
            openRequests: openRequests.get(j.id) ?? 0,
            deadline: deadline?.on ?? null,
          },
          today,
        ),
      };
    });
}

/** Jobs closed in `today`'s month (`YYYY-MM-DD`), in `timeZone`: the target's observed figure. */
export const closedThisMonth = (jobs: { closedAt: Date | null }[], today: string, timeZone: string) =>
  jobs.filter((j) => j.closedAt && calendarDay(j.closedAt, timeZone).slice(0, 7) === today.slice(0, 7)).length;
