'use client';

import { EvidenceMatrix } from '@/features/job-evidence/components/EvidenceMatrix.tsx';
import type { JobEvidenceData } from '@/features/job-evidence/domain/jobEvidence.ts';
import { useEvidenceMatrixController } from '@/features/job-evidence/hooks/useEvidenceMatrixController.ts';

export function JobEvidence(data: Extract<JobEvidenceData, { status: 'ready' }>) {
  return <EvidenceMatrix view={useEvidenceMatrixController(data)} />;
}
