import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { notFound } from 'next/navigation';
import { loadDesk, needsYouFor } from '@/features/desk';
import { loadJobFacts } from '@/features/job-header';
import { jobProgress, toJobRow } from '@/features/jobs-list/domain/jobsList.ts';
import { requireScreen } from '@/features/shell/services/request.ts';
import { getIdentity } from '@/server/auth';
import { getJobs } from '@/server/jobs';
import { getWorkspaces, inActiveWorkspace } from '@/server/workspace';
import { screenMetadata } from '../../Placeholder.tsx';
import { JobsHeader } from './JobsHeader.tsx';
import { JobsListClient } from './JobsListClient.tsx';

export const generateMetadata = screenMetadata('jobs');

// Loading and error states: loading.tsx and error.tsx beside this page, inside the (list) group so /app/jobs/new and
// the job pages keep their own.
export default async function JobsPage() {
  await requireScreen('jobs');
  const t = await getTranslations(defaultLocale, defaultTimeZone);
  // Workspace and job scope come from the request context and row-level security, never from the browser (ADR-005).
  const result = await inActiveWorkspace(async (ctx) => {
    const agency = (await getWorkspaces().getWorkspace(ctx))?.type === 'agency';
    // Archived clients too: their existing jobs keep showing the client's name (AIV-P1-056).
    // Only admins and recruiters may list clients (`client.manage`); hiring owners and interviewers see no client names.
    const clients =
      agency && (ctx.role === 'admin' || ctx.role === 'recruiter') ? await getWorkspaces().listClients(ctx) : [];
    const jobs = await getJobs().listJobsForDesk(ctx);
    // The job header's facts, in the same transaction, so a row's stage and counts are the header's (AIV-P1-283).
    const facts = await loadJobFacts(
      ctx,
      jobs.map((job) => job.id),
    );
    return { jobs, facts, agency, clients, canAdd: ctx.role === 'admin' || ctx.role === 'recruiter' };
  });
  if (!result) notFound();
  const { jobs, facts, agency, clients, canAdd } = result.value;
  // "Needs your action" counts My desk's own cards (AIV-P1-283), read after the list's transaction has ended.
  // shortcut: reads the whole desk again; share one read with My desk when the Jobs list must load faster.
  const desk = await loadDesk();
  const clientName = new Map(clients.map((c) => [c.id, c.name]));
  // shortcut: one identity read per distinct hiring owner; batch it if agency workspaces list hundreds of jobs.
  const ownerIds = [...new Set(jobs.flatMap((job) => job.hiringOwnerUserId ?? []))];
  const owners = new Map(
    await Promise.all(
      ownerIds.map(async (id) => {
        const user = await getIdentity().getUser(id);
        return [id, user ? (user.displayName ?? user.email) : null] as const;
      }),
    ),
  );
  const rows = jobs.flatMap((job) => {
    const read = facts.get(job.id);
    if (!read) return [];
    const progress = jobProgress(job.rubric.approved, read, desk ? needsYouFor(desk, job.title) : 0);
    return [
      toJobRow(
        job,
        progress,
        owners.get(job.hiringOwnerUserId ?? '') ?? null,
        clientName.get(job.clientId ?? '') ?? null,
      ),
    ];
  });
  return (
    <>
      <JobsHeader title={t('shell.nav.jobs')} intro={t('jobsList.intro')} add={canAdd ? t('jobsList.add') : null} />
      <JobsListClient
        rows={rows}
        // The filter offers every active client, and an archived one while a job still names it; null for an in-house team.
        clients={
          agency
            ? clients
                .filter((c) => !c.archivedAt || jobs.some((job) => job.clientId === c.id))
                .map(({ id, name }) => ({ id, name }))
                .toSorted((a, b) => a.name.localeCompare(b.name))
            : null
        }
        canImport={canAdd}
      />
    </>
  );
}
