import type { JobRanking } from '@credalent/assessment';
import { ageInDays, oldestFirst } from '@credalent/insights';
import { chosenOrDecided, type Stage } from '@credalent/intake';
import type { RubricApproval, RubricToApprove } from '@credalent/jobs';
import { SUGGESTIONS, suggestion, type Suggestion } from '@/features/ranking/domain/simple.ts';

// My desk in Simple mode (AIV-P1-266, board S.1; before it AIV-P2-016 to AIV-P2-018). The age and order rules are the
// insights module's, the match and suggestion Simple mode's (AIV-P1-263); this file shapes the facts the loader read
// into what the page shows. A suggestion orders attention: it rejects, contacts and hides no one (AGENTS.md 1.5).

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

/** Something that needs the member today: one action card each (AIV-P1-266, kept from AIV-P2-017). */
export type YouItem = Queued &
  /** Interview-bucket candidates not yet chosen: "Invite all N" opens the choose preview for these applications. */
  (
    | { kind: 'interview'; jobId: string; applicationIds: string[] }
    /** Evidence requests still with candidates, since the first was sent. */
    | { kind: 'proof'; jobId: string; count: number }
    | { kind: 'rubric'; jobId: string; version: number; returned: boolean }
    | { kind: 'ownerRubric'; jobId: string; version: number }
    /** A ready shortlist pack not yet shared: "{client} is waiting", or the job's name with no client. */
    | { kind: 'pack'; jobId: string; packId: string; client: string | null }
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

/** What another person holds: "Moving on its own" (AIV-P1-266; AIV-P2-017, AIV-P1-014). */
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
    /** A shortlist link the member shared, still waiting on the client (AIV-P2-015). */
    | { kind: 'client'; shareId: string; client: string; href: string }
  );

/** A hiring owner as the desk names them: their title in the workspace ("VP Engineering", `titled`), else their name. */
export type Owner = { name: string; titled: boolean };

/** One of the member's client links on My desk (AIV-P2-015): the job, the client and the pack it opens. */
export type ClientLinkItem = { shareId: string; job: string; client: string; href: string };

/** A queue item before its age is known. */
export type Unaged<T> = T extends unknown ? Omit<T, 'age'> : never;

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

/** What a job card's one next action is (AIV-P1-266), in the order `nextAction` checks. */
export type NextStep =
  | { kind: 'sendShortlist' | 'decideRound2'; packId: string }
  | { kind: 'reviewTop' | 'askProof'; count: number }
  | { kind: 'addCvs' | 'openCandidates' };

/** One card of "Your jobs" (AIV-P1-266). */
export type JobCard = {
  jobId: string;
  title: string;
  /** The agency's client; null for the team's own job, or for a role that may not list clients. */
  client: string | null;
  /** Applications to the job, from every source. */
  cvs: number;
  /** The highest backed score among its applicants ("82% best"); null with nobody assessed. */
  best: number | null;
  counts: Record<Suggestion, number>;
  next: NextStep;
};

/** What My desk shows. */
export type Desk = {
  today: Date;
  part: DayPart;
  /** The action cards, in the board's order: to interview, waiting on proof, shortlists to send, then the rest. */
  you: YouItem[];
  others: OthersItem[];
  /** Empty for a role that sends no evidence requests. */
  answered: AnsweredItem[];
  /** The member's client links the client has answered (AIV-P2-015). */
  clientsReceived: ClientLinkItem[];
  /** Null for an interviewer, who sees the candidates they interview, not a job's whole field (`permissions.ts`). */
  jobs: JobCard[] | null;
  /** Admins and recruiters add jobs and CVs (`job.create`); the server refuses the rest. */
  canAddJob: boolean;
};

/** How many things need the member today: one per action card. */
export const needsYou = (desk: Pick<Desk, 'you' | 'answered' | 'clientsReceived'>) =>
  desk.you.length + desk.answered.length + desk.clientsReceived.length;

/**
 * The action cards `needsYou` counts that one job holds up, for the Jobs list's "Needs your action" (AIV-P1-283).
 * shortcut: cards name their job by title, so two open jobs with one title share a count; carry the job id on every card
 * when a workspace reuses titles.
 */
export const needsYouFor = (desk: Pick<Desk, 'you' | 'answered' | 'clientsReceived'>, job: string) =>
  [...desk.you, ...desk.answered, ...desk.clientsReceived].filter((card) => card.job === job).length;

export type DayPart = 'morning' | 'afternoon' | 'evening';

/** "Good morning" until 12:00, "Good afternoon" until 18:00, then "Good evening", by the hour in `timeZone`. */
export function dayPart(now: Date, timeZone: string): DayPart {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone }).format(now));
  return hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening';
}

/** What `nextAction` reads of a job. */
export type JobFacts = {
  /** A ready shortlist pack never shared; null with none. */
  shortlistToSend: string | null;
  /** A ready pack shared and waiting on the Round 2 decision; null with none. */
  round2: string | null;
  /** Interview-bucket candidates not yet chosen. */
  toInterview: number;
  verifyFirst: number;
  /** Admins and recruiters send, invite, request and add CVs; a hiring owner only decides Round 2 and looks. */
  acts: boolean;
};

/** A job's one next action (AIV-P1-266; the order is owner-confirmable). */
export function nextAction(job: JobFacts): NextStep {
  if (!job.acts) return job.round2 ? { kind: 'decideRound2', packId: job.round2 } : { kind: 'openCandidates' };
  if (job.shortlistToSend) return { kind: 'sendShortlist', packId: job.shortlistToSend };
  if (job.round2) return { kind: 'decideRound2', packId: job.round2 };
  // "Review top 3" at most, as the board reads; fewer when fewer wait.
  if (job.toInterview > 0) return { kind: 'reviewTop', count: Math.min(job.toInterview, 3) };
  if (job.verifyFirst > 0) return { kind: 'askProof', count: job.verifyFirst };
  return { kind: 'addCvs' };
}

/** A pack as `listWorkspacePacks` gives it: shared once any client link was made for it. */
export type PackFacts = { id: string; status: string; links: { active: number; expired: number; revoked: number } };
export const isShared = (p: PackFacts) => p.links.active + p.links.expired + p.links.revoked > 0;

/**
 * A job's card and its Interview-bucket applications not yet chosen, in rank order: from its ranking rows of current
 * applicants only (a person merged away keeps a result but no application), its applications and its packs.
 */
export function jobCard(
  job: { id: string; title: string; client: string | null },
  applications: readonly { applicationId: string; personId: string; stage: Stage }[],
  ranking: JobRanking | undefined,
  packs: readonly PackFacts[],
  acts: boolean,
): { card: JobCard; toInvite: string[] } {
  const byPerson = new Map(applications.map((a) => [a.personId, a]));
  const rows = ranking?.status === 'ranked' ? ranking.rows.filter((r) => byPerson.has(r.candidateId)) : [];
  const counts = Object.fromEntries(
    SUGGESTIONS.map((s) => [s, rows.filter((r) => suggestion(r) === s).length]),
  ) as Record<Suggestion, number>;
  const toInvite = rows.flatMap((r) => {
    const application = byPerson.get(r.candidateId);
    return application && suggestion(r) === 'interview' && !chosenOrDecided(application.stage)
      ? [application.applicationId]
      : [];
  });
  const ready = packs.filter((p) => p.status === 'ready');
  return {
    card: {
      jobId: job.id,
      title: job.title,
      client: job.client,
      cvs: applications.length,
      best: rows.length ? Math.max(...rows.map((r) => r.backedScore)) : null,
      counts,
      next: nextAction({
        shortlistToSend: ready.find((p) => !isShared(p))?.id ?? null,
        round2: ready.find(isShared)?.id ?? null,
        toInterview: toInvite.length,
        verifyFirst: counts.verifyFirst,
        acts,
      }),
    },
    toInvite,
  };
}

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
const WAITING_STATUSES: readonly string[] = ['sent', 'opened', 'quiet'];

/** The job's evidence requests still with candidates as one card, since the first was sent; null with none. */
export function proofItem(
  job: { id: string; title: string },
  requests: readonly { status: string; sentAt: Date | null }[],
): Unaged<YouItem> | null {
  // Answered ones are the member's to read (AIV-P1-042); drafts are not sent yet.
  const sent = requests.flatMap((r) => (WAITING_STATUSES.includes(r.status) && r.sentAt ? [r.sentAt.getTime()] : []));
  return sent.length
    ? {
        kind: 'proof',
        key: `proof-${job.id}`,
        jobId: job.id,
        job: job.title,
        count: sent.length,
        since: new Date(Math.min(...sent)),
      }
    : null;
}
