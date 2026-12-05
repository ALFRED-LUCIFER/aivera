import { UNNAMED_APPLICANT } from '@credalent/candidates';
import { log } from '@credalent/observability';
import { ForbiddenError, type WorkspaceContext } from '@credalent/workspaces';
import { unstable_rethrow } from 'next/navigation';
import { loadJobFacts } from '@/features/job-header';
import { jobProgress, toJobRow } from '@/features/jobs-list/domain/jobsList.ts';
import { getIdentity } from '@/server/auth';
import { getDecisions } from '@/server/decisions';
import { getInsights } from '@/server/insights';
import { getIntake } from '@/server/intake';
import { getInterviews } from '@/server/interviews';
import { getJobs } from '@/server/jobs';
import { getCandidates } from '@/server/people';
import { inActiveWorkspace } from '@/server/workspace';
import type { DecisionItem, Metrics, ValueDashboard } from '../domain/value.ts';

/**
 * The metrics, in a transaction of their own so a failed read leaves the rest of the page (AIV-P2-026: "We could not
 * load these metrics."). `ForbiddenError` (anyone but admins and recruiters) reaches the 403 page.
 */
async function loadMetrics(): Promise<Metrics | null> {
  try {
    const result = await inActiveWorkspace(async (ctx) => {
      const dashboard = await getInsights().getDashboard(ctx);
      const names = new Map<string, string | null>();
      for (const jobId of new Set(dashboard.thin.map((t) => t.jobId)))
        for (const a of await getIntake().listApplicationsForJob(ctx, jobId))
          names.set(a.personId, a.displayName === UNNAMED_APPLICANT ? null : a.displayName);
      return {
        ...dashboard,
        thin: dashboard.thin.map((t) => ({
          ...t,
          candidates: t.unbacked.map((candidateId) => ({ candidateId, name: names.get(candidateId) ?? null })),
        })),
      };
    });
    return result && { status: 'ready', ...result.value };
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ForbiddenError) throw error;
    log.error({ area: 'insights', 'error.type': error instanceof Error ? error.name : 'unknown' }, 'metrics failed');
    return { status: 'error' };
  }
}

/** "Complete a Round 1 scorecard": interviews whose time has passed with no scorecard submitted, with the candidate's name. */
async function scorecardsDue(ctx: WorkspaceContext, titles: ReadonlyMap<string, string>): Promise<DecisionItem[]> {
  const due = (await getInterviews().listInterviews(ctx, 'ongoing')).filter((i) => i.status === 'scorecard_due');
  const items: DecisionItem[] = [];
  // One after another: the reads share the request's transaction.
  // shortcut: one person read per interview due; batch them if a workspace has more than a few dozen due at once.
  for (const interview of due) {
    const job = titles.get(interview.jobId);
    if (!job) continue;
    const person = await getCandidates().getPerson(ctx, interview.candidateId);
    items.push({
      kind: 'scorecard',
      interviewId: interview.id,
      candidate: !person || person.displayName === UNNAMED_APPLICANT ? null : person.displayName,
      job,
      round: interview.round,
      at: interview.scheduledAt,
    });
  }
  return items;
}

/**
 * The value dashboard (AIV-P2-025 to 027): the metrics from insights, the open jobs as the Jobs list shows them (with
 * each approved job's evidence coverage), the decision packs waiting on a decision, the scorecards due and the rubrics
 * waiting for approval. Each module authorises its own read. Null with no workspace.
 */
export async function loadValue(now: Date): Promise<ValueDashboard | null> {
  const metrics = await loadMetrics();
  if (!metrics) return null;
  const result = await inActiveWorkspace(async (ctx) => {
    const open = (await getJobs().listJobsForDesk(ctx)).filter((job) => job.stage !== 'closed');
    // The job header's facts (AIV-P1-283), so an active job's stage and counts are the header's and the Jobs list's.
    const facts = await loadJobFacts(
      ctx,
      open.map((job) => job.id),
    );
    const titles = new Map(open.map((job) => [job.id, job.title]));
    const decisions: DecisionItem[] = [];
    const waitingPacks: ValueDashboard['waitingPacks'] = [];
    for (const job of open.filter((j) => j.rubric.approved)) {
      for (const pack of (await getDecisions().listPacks(ctx, job.id)).filter((p) => p.status === 'ready')) {
        waitingPacks.push({ jobId: job.id, packId: pack.id });
        decisions.push({
          kind: 'pack',
          jobId: job.id,
          packId: pack.id,
          job: job.title,
          members: pack.candidateIds.length,
        });
      }
    }
    decisions.push(...(await scorecardsDue(ctx, titles)));
    for (const job of open.filter((j) => !j.rubric.approved)) {
      const [latest] = (await getJobs().listRubricVersions(ctx, job.id)) ?? [];
      decisions.push({ kind: 'rubric', jobId: job.id, job: job.title, competencies: latest?.competencies.length ?? 0 });
    }
    return { open, facts, decisions, waitingPacks };
  });
  if (!result) return null;
  const { open, facts, decisions, waitingPacks } = result.value;
  // shortcut: one identity read per distinct hiring owner, as the Jobs list; batch it with that page's.
  const ownerIds = [...new Set(open.flatMap((job) => job.hiringOwnerUserId ?? []))];
  const owners = new Map(
    await Promise.all(
      ownerIds.map(async (id) => {
        const user = await getIdentity().getUser(id);
        return [id, user ? (user.displayName ?? user.email) : null] as const;
      }),
    ),
  );
  // Newest job first, so a job added later shows on the overview (the desk lists oldest first).
  const jobs = open.toReversed().flatMap((job) => {
    const read = facts.get(job.id);
    // The overview offers no "Needs your action" filter, so it reads no desk cards.
    if (!read) return [];
    return [
      toJobRow(
        job,
        jobProgress(job.rubric.approved, read, 0),
        owners.get(job.hiringOwnerUserId ?? '') ?? null,
        // The overview lists the jobs without the agency's Client column.
        null,
      ),
    ];
  });
  return {
    headline: { activeJobs: open.length, approved: open.filter((job) => job.rubric.approved).length, asOf: now },
    metrics,
    waitingPacks,
    decisions,
    jobs,
  };
}
