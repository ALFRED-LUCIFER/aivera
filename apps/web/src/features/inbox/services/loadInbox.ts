import { worthYourTime } from '@credalent/assessment';
import { log } from '@credalent/observability';
import { unstable_rethrow } from 'next/navigation';
import { needsPerson } from '@/features/mcp/domain/progress.ts';
import { getAssessment } from '@/server/assessment';
import { getEvidence } from '@/server/evidence';
import { getIntake } from '@/server/intake';
import { getJobs } from '@/server/jobs';
import { inActiveWorkspace } from '@/server/workspace';
import { toInbox, type InboxData, type InboxJob } from '../domain/inbox.ts';

/**
 * The Inbox (AIV-P1-021): each open job's applications not yet assessed, with their first passes, folded into one row
 * per person. Only the active workspace's jobs and people are read: the request context sets the workspace, and
 * row-level security and each contract's job scope hold it (ADR-005). Null with no workspace. `needsLook`: also read
 * each job's CV statuses for "CV needs a look" (AIV-P1-267); the Inbox page asks for it, the sidebar's count does not.
 */
export async function loadInbox({ needsLook = false } = {}): Promise<InboxData | null> {
  const result = await inActiveWorkspace(async (ctx) => {
    const jobs = (await getJobs().listJobs(ctx)).filter((job) => job.stage !== 'closed');
    const loaded: InboxJob[] = [];
    // shortcut: two reads per open job (three, and the whole read twice, on the Inbox page: the sidebar's count reads it
    // without CV statuses), and every new application is read at once (the client pages through them 25 at a time), on
    // every full load of the recruiter app since the sidebar counts it; add one cross-job, cursor-paged read to intake and
    // assessment (and a count-only read for the sidebar) when a workspace runs dozens of open jobs or thousands of new
    // applications.
    for (const job of jobs) {
      const applications = await getIntake().listNewApplications(ctx, job.id);
      // AIV-P1-267: whose CV a person must read, for "CV needs a look", linked from Add CVs.
      const statuses = needsLook
        ? await getEvidence().listCvStatuses(ctx, job.id, [...new Set(applications.map((a) => a.personId))])
        : [];
      loaded.push({
        id: job.id,
        title: job.title,
        applications,
        firstPasses: await getAssessment().listFirstPasses(ctx, job.id),
        needsLook: new Set(statuses.filter(needsPerson).map((s) => s.candidateId)),
      });
    }
    return loaded;
  });
  return result && toInbox(result.value, worthYourTime, new Date());
}

/** The sidebar's "Inbox 20": how many are worth your time today; null when it cannot be read (the page says why). */
// shortcut: counted when the shell renders, so it is stale until the next full load, as the Interviews count is.
export async function countWorthYourTime(load: typeof loadInbox): Promise<number | null> {
  try {
    return (await load())?.worth.length ?? null;
  } catch (error) {
    // Next's redirect (no session) and 403 signals pass through.
    unstable_rethrow(error);
    log.error({ area: 'inbox', 'error.type': error instanceof Error ? error.name : 'unknown' }, 'count failed');
    return null;
  }
}
