'use client';

import type { FollowUpPolicy } from '@credalent/evidence';
import { useTranslations } from '@credalent/i18n/react';
import { useCvRetryController } from '@/features/evidence-profile';
import { EvidenceRequestPreview } from '@/features/evidence-requests/components/EvidenceRequestPreview.tsx';
import { useEvidenceRequestController } from '@/features/evidence-requests/hooks/useEvidenceRequestController.ts';
import { RankingTable } from '@/features/ranking/components/RankingTable.tsx';
import { scoredAtOf, type RankingData } from '@/features/ranking/domain/ranking.ts';
import { useChooseController } from '@/features/ranking/hooks/useChooseController.ts';
import { useDuplicatesController } from '@/features/ranking/hooks/useDuplicatesController.ts';
import { usePackController } from '@/features/ranking/hooks/usePackController.ts';
import { useRankingController } from '@/features/ranking/hooks/useRankingController.ts';

export function Ranking({
  canSendEvidence,
  followUpPolicy,
  ...data
}: RankingData & { canSendEvidence: boolean; followUpPolicy: FollowUpPolicy }) {
  const t = useTranslations('ranking');
  const view = useRankingController(data);
  const clearSelection = () => view.selection?.onSelectedIdsChange([]);
  const choose = useChooseController(data, t('choose.defaultReason'), clearSelection);
  const pack = usePackController(data, t('pack.defaultReason'), clearSelection);
  const retry = useCvRetryController(scoredAtOf(data.rows));
  const request = useEvidenceRequestController({
    jobId: data.jobId,
    jobTitle: data.jobTitle ?? '',
    canSend: canSendEvidence,
    policy: followUpPolicy,
    onSent: clearSelection,
  });
  return (
    <RankingTable
      view={view}
      duplicates={useDuplicatesController()}
      // Each offered only when the server gave this member the action (admins and recruiters, AGENTS.md 1.3).
      choose={data.bulkActions.includes('chooseForInterview') ? choose : undefined}
      pack={data.bulkActions.includes('addToPack') ? pack : undefined}
      request={
        data.bulkActions.includes('requestEvidence') && data.jobTitle !== undefined
          ? {
              // The selected applications' people, in rank order: the drafts are theirs.
              onPreview: (ids) =>
                request.onOpen(
                  data.rows
                    .filter((row) => ids.includes(row.id))
                    .map((row) => ({ candidateId: row.personId, name: row.name })),
                ),
              onCancel: request.onCancel,
              preview: <EvidenceRequestPreview view={request} />,
            }
          : undefined
      }
      // A row offers "Try again" only where the server put a retry on its CV (admins and recruiters).
      retry={retry}
    />
  );
}
