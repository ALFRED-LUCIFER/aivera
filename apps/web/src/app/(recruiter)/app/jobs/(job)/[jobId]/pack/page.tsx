import { notFound } from 'next/navigation';
import { loadBranding } from '@/features/branding';
import { loadSendShortlist } from '@/features/decision-pack/services/loadSendShortlist.ts';
import { jobPageMetadata } from '../metadata.ts';
import { SendShortlistClient } from './SendShortlistClient.tsx';

export const generateMetadata = jobPageMetadata('pack');

// The job's Decision tab, rebuilt as Simple mode's "Send the shortlist" (AIV-P1-268, board S.6): the three steps, the
// latest send and the earlier shortlists. Admins and recruiters on the job; anyone else gets the 403 page.
export default async function JobPackPage({ params }: PageProps<'/app/jobs/[jobId]/pack'>) {
  const { jobId } = await params;
  const [page, branding] = await Promise.all([loadSendShortlist(jobId), loadBranding()]);
  // No workspace: the recruiter layout shows the create-workspace page instead.
  if (!page || !branding) return null;
  if (page === 'notFound') notFound();
  return <SendShortlistClient page={page} branding={branding} />;
}
