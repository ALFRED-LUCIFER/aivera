'use client';

import type { FollowUpPolicy } from '@credalent/evidence';
import { useRouter } from 'next/navigation';
import { EvidenceRequestPreview } from '@/features/evidence-requests/components/EvidenceRequestPreview.tsx';
import { useEvidenceRequestController } from '@/features/evidence-requests/hooks/useEvidenceRequestController.ts';
import { EvidenceMatrix } from '@/features/job-evidence/components/EvidenceMatrix.tsx';
import { draftReady, nothingBacked, type JobEvidenceData } from '@/features/job-evidence/domain/jobEvidence.ts';
import { useEvidenceMatrixController } from '@/features/job-evidence/hooks/useEvidenceMatrixController.ts';
import { MAX_REQUEST } from '@/features/ranking/domain/selection.ts';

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
  const canRequest = data.requests && data.jobTitle !== null;
  const open = (rows: typeof data.rows) =>
    void request.onOpen(rows.map((row) => ({ candidateId: row.personId, name: row.name })));
  return (
    <EvidenceMatrix
      view={view}
      // The next step (AIV-P1-278): the first of those with nothing backed, as many as one preview takes. shortcut: at
      // most MAX_REQUEST at a time; asking everyone at once is AIV-P2-119 (#989).
      onRequestUnbacked={canRequest ? () => open(nothingBacked(data.rows).slice(0, MAX_REQUEST)) : undefined}
      // Only where the server let this member read requests (admins and recruiters, AGENTS.md 1.3).
      request={
        canRequest
          ? {
              count: drafted.length,
              onPreview: () => open(drafted),
              preview: <EvidenceRequestPreview view={request} />,
            }
          : undefined
      }
    />
  );
}
