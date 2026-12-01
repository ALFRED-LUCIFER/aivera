import { notFound } from 'next/navigation';
import { loadFollowUpPolicy } from '@/features/evidence-requests/services/loadFollowUpPolicy.ts';
import { EvidenceAwaitingRubric } from '@/features/job-evidence/components/EvidenceMatrix.tsx';
import { loadJobEvidence } from '@/features/job-evidence/services/loadJobEvidence.ts';
import { outboundOn } from '@/server/notifications';
import { jobPageMetadata } from '../metadata.ts';
import { JobEvidence } from './JobEvidence.tsx';

export const generateMetadata = jobPageMetadata('evidence');

// The Evidence stage (AIV-P1-105). Loading and error states: loading.tsx and error.tsx beside this page. Assessment
// refuses interviewers and an ungranted job itself (the 403 page), not only the layout.
export default async function EvidencePage({ params }: PageProps<'/app/jobs/[jobId]/evidence'>) {
  const data = await loadJobEvidence((await params).jobId);
  // No workspace: the recruiter layout shows the create-workspace page instead.
  if (!data) return null;
  if (data === 'notFound') notFound();
  if (data.status === 'awaitingRubric') return <EvidenceAwaitingRubric />;
  // Off (the pilot), one drafted request is created by copied link and a bulk send is refused (AIV-P1-204).
  return <JobEvidence {...data} canSendEvidence={outboundOn()} followUpPolicy={await loadFollowUpPolicy()} />;
}
