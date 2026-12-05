import { defaultTimeZone } from '@credalent/i18n';
import { scorecardDueDays, type InterviewView } from '@credalent/interviews';
import { log } from '@credalent/observability';
import type { WorkspaceContext } from '@credalent/workspaces';
import { unstable_rethrow } from 'next/navigation';
import { getIdentity } from '@/server/auth';
import { getIntake } from '@/server/intake';
import { getInterviews } from '@/server/interviews';
import { getDecisions } from '@/server/decisions';
import { getApprovedRubricReads, getJobs } from '@/server/jobs';
import { outboundOn } from '@/server/notifications';
import { getWorkspaces, inActiveWorkspace } from '@/server/workspace';
import {
  inListOrder,
  sameDay,
  withNextRounds,
  withPanels,
  type InterviewRow,
  type InterviewsData,
} from '../domain/interviews.ts';
import type { InterviewerOption } from '../domain/schedule.ts';

/**
 * Interviews as list rows: each one's candidate, job, interviewer and competencies by name. Call it only with interviews
 * the interviews contract returned for `ctx` (`listInterviews`, `getInterview`): it has authorised their jobs, which is
 * what lets the unauthorised rubric read below run. Intake and jobs check the member's job scope again themselves.
 */
export async function toInterviewRows(
  ctx: WorkspaceContext,
  interviews: InterviewView[],
  now: Date,
): Promise<InterviewRow[]> {
  type JobNames = {
    title: string;
    /** Applicant names by application id. */
    names: Map<string, string | null>;
    rubric: { id: string; names: Map<string, string> } | null;
  };
  const jobs = new Map<string, JobNames>();
  // One after another: they share the request's one transaction.
  for (const jobId of new Set(interviews.map((i) => i.jobId))) {
    const job = await getJobs().getJob(ctx, jobId);
    const applicants = await getIntake().listApplicationsForJob(ctx, jobId);
    const rubric = await getApprovedRubricReads().approvedRubric(ctx.tx, ctx.workspaceId, jobId);
    jobs.set(jobId, {
      title: job?.title ?? '',
      names: new Map(applicants.map((a) => [a.applicationId, a.displayName])),
      rubric: rubric && { id: rubric.id, names: new Map(rubric.competencies.map((c) => [c.id, c.name])) },
    });
  }
  // Named as My desk names a hiring owner: their title in the workspace, else their name.
  // shortcut: one membership and identity read per distinct interviewer; batch it past a few dozen interviewers.
  const interviewers = new Map(
    await Promise.all(
      [...new Set(interviews.map((i) => i.interviewerUserId))]
        .filter((id) => id !== ctx.userId)
        .map(async (id) => {
          const title = (await getWorkspaces().getMembership(id, ctx.workspaceId))?.title;
          const user = title ? null : await getIdentity().getUser(id);
          return [id, title || user?.displayName || user?.email || ''] as const;
        }),
    ),
  );
  return interviews.map((i) => {
    const job = jobs.get(i.jobId);
    const rubric = job?.rubric?.id === i.rubricVersionId ? job.rubric.names : null;
    return {
      id: i.id,
      candidate: job?.names.get(i.applicationId) ?? null,
      job: job?.title ?? '',
      round: i.round,
      roundName: i.roundName,
      interviewer: i.interviewerUserId === ctx.userId ? null : (interviewers.get(i.interviewerUserId) ?? ''),
      interviewerUserId: i.interviewerUserId,
      scheduledAt: i.scheduledAt?.toISOString() ?? null,
      today: !!i.scheduledAt && sameDay(i.scheduledAt, now, defaultTimeZone),
      status: i.status,
      dueDays:
        i.status === 'scorecard_due' && i.scheduledAt ? scorecardDueDays(i.scheduledAt, now, defaultTimeZone) : null,
      // shortcut: names come from the job's approved rubric now; an interview planned on a version since replaced
      // lists none. Read competencies by version when the jobs contract offers it.
      competencies: i.competencyIds.flatMap((id) => rubric?.get(id) ?? []),
      meetingUrl: i.meetingUrl,
      meetingTool: i.meetingTool,
      applicationId: i.applicationId,
      jobId: i.jobId,
      nextRound: null,
      guide: null,
      panel: null,
      ownerJoin: null,
    };
  });
}

/**
 * The hiring owner's "I'll join the interview" (AIV-P1-282) for each interview with no time yet, by interview id: the
 * newest answer on the job's shortlist links for that candidate that says so, and the job's hiring owner to pre-add.
 * shortcut: reads every pack and link of each such job; add a read by job and candidate to decisions past ~50 packs.
 */
async function ownerJoins(ctx: WorkspaceContext, interviews: InterviewView[]) {
  const joins = new Map<string, NonNullable<InterviewRow['ownerJoin']>>();
  for (const jobId of new Set(interviews.map((i) => i.jobId))) {
    const owner = (await getJobs().getJob(ctx, jobId))?.hiringOwnerUserId ?? null;
    const said = new Map<string, NonNullable<InterviewRow['ownerJoin']>>();
    for (const pack of await getDecisions().listPacks(ctx, jobId))
      for (const link of await getDecisions().listShares(ctx, pack.id))
        for (const r of link.responses)
          if (r.willJoin && !said.has(r.candidateId))
            said.set(r.candidateId, { client: link.clientName, userId: owner, times: r.times });
    for (const i of interviews.filter((each) => each.jobId === jobId)) {
      const join = said.get(i.candidateId);
      if (join) joins.set(i.id, join);
    }
  }
  return joins;
}

/**
 * The round names of each job's plan with a completed interview, for "Plan the next round" (AIV-P2-096); read through
 * `getRoundPlan`, which authorises the job again. Only for admins and recruiters, who may plan rounds.
 */
async function nextRoundPlans(ctx: WorkspaceContext, completed: InterviewView[]) {
  const plans = new Map<string, (string | null)[]>();
  for (const jobId of new Set(completed.map((i) => i.jobId))) {
    const plan = await getInterviews().getRoundPlan(ctx, jobId);
    if (plan)
      plans.set(
        jobId,
        plan.rounds.map((r) => r.name),
      );
  }
  return plans;
}

/**
 * The active members a recruiter may pick as interviewer, by name (AIV-P2-007). The module refuses one the job does
 * not grant, so the dialog says "The interviewer must be an active member who can see this job" for them.
 */
async function interviewerOptions(ctx: WorkspaceContext): Promise<InterviewerOption[]> {
  const members = (await getWorkspaces().listMembers(ctx)).filter((m) => m.status === 'active');
  // shortcut: one identity read per member; a batch read in identity when a workspace has more than a handful.
  const options = await Promise.all(
    members.map(async ({ userId }) => {
      const user = await getIdentity().getUser(userId, ctx);
      return user && { value: userId, label: user.displayName ?? user.email };
    }),
  );
  return options.filter((o) => o !== null).toSorted((a, b) => a.label.localeCompare(b.label));
}

/**
 * The Interviews page (AIV-P2-002): the ongoing and completed interviews the member may see, through `listInterviews`,
 * which checks `interview.view`, the member's job scope and, for an interviewer, that the interview is theirs. Null
 * with no workspace. The summary counts are of what this member sees. With `jobId`, that job's interviews only: the
 * job's Interviews tab (AIV-P1-165 §12), whose layout has already checked the member may see the job.
 */
// shortcut: reads every interview the member may see, then keeps one job's; filter by job in the contract past ~500.
export async function loadInterviews(jobId?: string): Promise<InterviewsData | null> {
  const now = new Date();
  const result = await inActiveWorkspace(async (ctx) => {
    const list = async (filter: 'ongoing' | 'completed') => {
      const interviews = await getInterviews().listInterviews(ctx, filter);
      return jobId ? interviews.filter((i) => i.jobId === jobId) : interviews;
    };
    const completed = await list('completed');
    const guides = await getInterviews().guideStatuses(ctx);
    const open = await list('ongoing');
    const waiting = open.filter((i) => i.status === 'to_schedule');
    const ongoing = (await toInterviewRows(ctx, open, now)).map((r) => ({
      ...r,
      guide: guides.get(r.id) ?? null,
    }));
    const held = await toInterviewRows(ctx, completed, now);
    const joins = ctx.role === 'admin' || ctx.role === 'recruiter' ? await ownerJoins(ctx, waiting) : new Map();
    const plans = ctx.role === 'admin' || ctx.role === 'recruiter' ? await nextRoundPlans(ctx, completed) : new Map();
    const all = [...ongoing, ...held];
    return {
      // "2 of 3 scorecards in" on a round with several interviewers (AIV-P1-281).
      ongoing: inListOrder(withPanels(ongoing, all)).map((r) => ({ ...r, ownerJoin: joins.get(r.id) ?? null })),
      completed: withNextRounds(withPanels(held, all), all, plans),
      people: new Set(completed.map((i) => i.candidateId)).size,
      jobs: new Set(completed.map((i) => i.jobId)).size,
      interviewers: ctx.role === 'admin' || ctx.role === 'recruiter' ? await interviewerOptions(ctx) : null,
      canInvite: outboundOn(),
    };
  });
  return result && result.value;
}

/**
 * The sidebar's Interviews count: the member's ongoing interviews, the same list the page's "Ongoing" tab shows. Null
 * with no workspace, or when the read fails: the shell then shows no count rather than break every page.
 */
export async function countOngoingInterviews(): Promise<number | null> {
  try {
    const result = await inActiveWorkspace((ctx) => getInterviews().listInterviews(ctx, 'ongoing'));
    return result && result.value.length;
  } catch (error) {
    // Next's redirect (no session) and 403 signals pass through.
    unstable_rethrow(error);
    log.error({ area: 'interviews', 'error.type': error instanceof Error ? error.name : 'unknown' }, 'count failed');
    return null;
  }
}
