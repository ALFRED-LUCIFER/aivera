import { forbidden } from 'next/navigation';
import { loadAddCvs } from '@/features/import/services/loadAddCvs.ts';
import { loadJob } from '../loadJob.ts';
import { jobPageMetadata } from '../metadata.ts';
import { ImportClient } from './ImportClient.tsx';

export const generateMetadata = jobPageMetadata('import');

// Add CVs in Simple mode (AIV-P1-267, board S.2), the job's stage once called Bring in candidates (AIV-P1-101). The job
// comes from the layout's own read (loadJob, through the member's job scope), so another workspace's job is the
// layout's 404 and an ungranted one its 403. Admins and recruiters add CVs; a granted hiring owner or interviewer gets
// the 403 page, and the add-applicants action refuses them anyway.
export default async function ImportPage({ params }: PageProps<'/app/jobs/[jobId]/import'>) {
  const loaded = await loadJob((await params).jobId);
  // No workspace, or not found or forbidden: the layout renders that instead.
  if (!loaded || 'missing' in loaded) return null;
  if (!loaded.canImport) forbidden();
  const view = await loadAddCvs(loaded.header.job.id);
  if (!view) return null;
  return (
    <ImportClient view={view} jobId={loaded.header.job.id} jobTitle={loaded.header.job.title} client={loaded.client} />
  );
}
