import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { loadPortalPreview } from '@/features/evidence-portal/services/loadPortal.ts';
import { Portal } from '@/app/(portal)/r/[token]/Portal.tsx';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations(defaultLocale, defaultTimeZone))('portal.pageTitle') };
}

// "See what Sara will see" (AIV-P1-038): the upload page as the candidate will see it, in preview mode with nothing to
// submit. The control is the evidence module's `getRequest` (admins and recruiters; anyone else gets the 403 page), and
// a request of another job or workspace is not found; the job layout also refuses a member the job is not granted to.
export default async function PortalPreviewPage({
  params,
}: PageProps<'/app/jobs/[jobId]/requests/[requestId]/preview'>) {
  const { jobId, requestId } = await params;
  const page = await loadPortalPreview(jobId, requestId);
  // No workspace: the recruiter layout shows the create-workspace page instead.
  if (!page) return null;
  if (page === 'notFound') notFound();
  return <Portal token={null} page={page} />;
}
