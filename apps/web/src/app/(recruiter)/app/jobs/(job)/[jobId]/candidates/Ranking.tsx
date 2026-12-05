'use client';

import type { FollowUpPolicy } from '@credalent/evidence';
import { useTranslations } from '@credalent/i18n/react';
import { useCvRetryController } from '@/features/evidence-profile';
import { EvidenceRequestPreview } from '@/features/evidence-requests/components/EvidenceRequestPreview.tsx';
import { useEvidenceRequestController } from '@/features/evidence-requests/hooks/useEvidenceRequestController.ts';
import { MatchChart } from '@/features/ranking/components/MatchChart.tsx';
import { RankingTable } from '@/features/ranking/components/RankingTable.tsx';
import { SimpleSummary } from '@/features/ranking/components/SimpleSummary.tsx';
import { SkillPanel } from '@/features/ranking/components/SkillPanel.tsx';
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
  const duplicates = useDuplicatesController();
  const request = useEvidenceRequestController({
    jobId: data.jobId,
    jobTitle: data.jobTitle ?? '',
    canSend: canSendEvidence,
    policy: followUpPolicy,
    onSent: clearSelection,
  });
  // Each offered only when the server gave this member the action (admins and recruiters, AGENTS.md 1.3).
  const canChoose = data.bulkActions.includes('chooseForInterview');
  // "Invite to interview" puts one application into the shared choose preview (AIV-P1-114): nothing changes until a
  // person confirms with a reason, and nobody is contacted.
  const onInvite = canChoose ? (id: string) => choose.onPreview([id]) : undefined;
  const anyScored = !data.awaitingRubric && data.rows.some((row) => row.score);

  // AIV-P1-263, board S.3: the counts and top 3, then the chart and the table beside the selected candidate's panel.
  return (
    <div className="flex flex-col gap-6 self-stretch">
      {!data.awaitingRubric && data.rows.length > 0 && (
        <SimpleSummary jobId={data.jobId} rows={data.rows} compareTopHref={view.compareTopHref} onInvite={onInvite} />
      )}
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(300px,360px)]">
        <div className="flex min-w-0 flex-col gap-6">
          {anyScored && <MatchChart rows={data.rows} />}
          <RankingTable
            view={view}
            duplicates={duplicates}
            choose={canChoose ? choose : undefined}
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
        </div>
        {anyScored && (
          <aside className="lg:sticky lg:top-4">
            <SkillPanel rows={data.rows} personId={view.panelId} jobId={data.jobId} onInvite={onInvite} />
          </aside>
        )}
      </div>
    </div>
  );
}
