'use client';

import type { FollowUpPolicy } from '@credalent/evidence';
import { useRouter } from 'next/navigation';
import { EvidenceRequestPreview } from '@/features/evidence-requests/components/EvidenceRequestPreview.tsx';
import { useEvidenceRequestController } from '@/features/evidence-requests/hooks/useEvidenceRequestController.ts';
import { EvidenceMatrix } from '@/features/job-evidence/components/EvidenceMatrix.tsx';
import { draftReady, type JobEvidenceData } from '@/features/job-evidence/domain/jobEvidence.ts';
import { useEvidenceMatrixController } from '@/features/job-evidence/hooks/useEvidenceMatrixController.ts';

export function JobEvidence({
  canSendEvidence,
  followUpPolicy,
  ...data
}: Extract<JobEvidenceData, { status: 'ready' }> & { canSendEvidence: boolean; followUpPolicy: FollowUpPolicy }) {
  const router = useRouter();
  const view = useEvidenceMatrixController(data);
  // "Request evidence from N" (AIV-P1-107): the ranking's and profile's own preview and send, never a second copy.
  const request = useEvidenceRequestController({
    jobId: data.jobId,
    jobTitle: data.jobTitle ?? '',
    canSend: canSendEvidence,
    policy: followUpPolicy,
    // The request column and the count re-read the sent requests.
    onSent: router.refresh,
  });
  const drafted = draftReady(data.rows);
  return (
    <EvidenceMatrix
      view={view}
      // Only where the server let this member read requests (admins and recruiters, AGENTS.md 1.3).
      request={
        data.requests && data.jobTitle !== null
          ? {
              count: drafted.length,
              onPreview: () => request.onOpen(drafted.map((row) => ({ candidateId: row.personId, name: row.name }))),
              preview: <EvidenceRequestPreview view={request} />,
            }
          : undefined
      }
    />
  );
}
