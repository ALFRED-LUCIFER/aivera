import { notFound } from 'next/navigation';
import { Rubric } from '@/features/rubric/components/Rubric.tsx';
import { reviewLink } from '@/features/rubric/domain/rubric.ts';
import { loadRubric } from '@/features/rubric/services/loadRubric.ts';
import { pilotMode } from '@/server/flags';
import { outboundOn } from '@/server/notifications';
import { loadJob } from '../loadJob.ts';
import { jobPageMetadata } from '../metadata.ts';
import { RubricEditable } from './RubricEditable.tsx';

export const generateMetadata = jobPageMetadata('rubric');

// Loading and error states: loading.tsx and error.tsx beside this page. Hiring owners and interviewers granted the job
// read it too; listRubricVersions checks job.view itself, not only the layout. Admins and recruiters also edit it; the
// admins and recruiters approve it, a draft directly; the job's hiring owner approves or returns a version sent to
// them (AIV-P1-014, ADR-014).
export default async function RubricPage({ params, searchParams }: PageProps<'/app/jobs/[jobId]/rubric'>) {
  const { jobId } = await params;
  const [loaded, job] = await Promise.all([loadRubric(jobId), loadJob(jobId)]);
  if (!loaded) notFound();
  if (!loaded.canEdit && !loaded.approver) return <Rubric state={{ status: 'ready', rubric: loaded.rubric }} />;
  const loadedJob = job && 'header' in job ? job : null;
  const header = loadedJob?.header;
  return (
    <RubricEditable
      jobId={jobId}
      rubric={loaded.rubric}
      hiringOwner={loadedJob?.hiringOwner ?? null}
      canEdit={loaded.canEdit}
      approver={loaded.approver}
      link={reviewLink(await searchParams)}
      outbound={outboundOn()}
      publication={{
        published: header?.job.published ?? false,
        approved: Boolean(header?.approved),
        // No "View public listing" into the candidate site while the pilot keeps it closed (AIV-P2-094).
        slug: pilotMode() ? null : (header?.publicSlug ?? null),
        descriptor: header?.job.publicDescriptor ?? null,
        competencies: loaded.rubric.approvedCompetencies,
      }}
    />
  );
}
