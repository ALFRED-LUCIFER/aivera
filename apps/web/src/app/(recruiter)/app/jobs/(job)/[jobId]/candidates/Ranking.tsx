'use client';

import type { FollowUpPolicy } from '@credalent/evidence';
import { useTranslations } from '@credalent/i18n/react';
import { useSearchParams } from 'next/navigation';
import { useEffect } from 'react';
import { useCvRetryController } from '@/features/evidence-profile';
import { EvidenceRequestPreview } from '@/features/evidence-requests/components/EvidenceRequestPreview.tsx';
import { useEvidenceRequestController } from '@/features/evidence-requests/hooks/useEvidenceRequestController.ts';
import { MatchChart } from '@/features/ranking/components/MatchChart.tsx';
import { RankingTable } from '@/features/ranking/components/RankingTable.tsx';
import { SimpleSummary } from '@/features/ranking/components/SimpleSummary.tsx';
import { SkillPanel } from '@/features/ranking/components/SkillPanel.tsx';
import { scoredAtOf, type RankingData } from '@/features/ranking/domain/ranking.ts';
import { MAX_REQUEST, parseSelected } from '@/features/ranking/domain/selection.ts';
import { useChooseController } from '@/features/ranking/hooks/useChooseController.ts';
import { useDuplicatesController } from '@/features/ranking/hooks/useDuplicatesController.ts';
import { usePackController } from '@/features/ranking/hooks/usePackController.ts';
import { useRankingController } from '@/features/ranking/hooks/useRankingController.ts';
import { dropInviteFromUrl } from '@/features/ranking/services/selectionUrl.ts';

export function Ranking({
  canSendEvidence,
  followUpPolicy,
  ...data
}: RankingData & { canSendEvidence: boolean; followUpPolicy: FollowUpPolicy }) {
  const t = useTranslations('ranking');
  const view = useRankingController(data);
  const clearSelection = () => view.selection?.onSelectedIdsChange([]);
  // My desk's "Invite all N" (AIV-P1-266) opens the preview for those of the job's applications: nothing changes until a
  // person confirms with a reason.
  const invite = parseSelected(useSearchParams().get('invite'), data.rows);
  const choose = useChooseController(data, t('choose.defaultReason'), clearSelection, undefined, invite);
  useEffect(dropInviteFromUrl, []);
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
  // The drafts are the selected people's, in rank order; nothing is sent until a person confirms (AGENTS.md 1.5).
  const openRequest =
    data.bulkActions.includes('requestEvidence') && data.jobTitle !== undefined
      ? (rows: typeof data.rows) => request.onOpen(rows.map((row) => ({ candidateId: row.personId, name: row.name })))
      : undefined;
  // "No top 3 yet" (AIV-P1-277): the first candidates with nothing backed, as many as one request preview takes.
  // shortcut: at most MAX_REQUEST at a time; asking every candidate at once is AIV-P2-119 (#989).
  // The other previews close first, as the bulk bar does, so the view never has two Confirm buttons.
  const requestUnbacked =
    openRequest &&
    (() => {
      choose.onCancel();
      pack.onCancel();
      void openRequest(data.rows.filter((row) => row.score?.backedScore === 0).slice(0, MAX_REQUEST));
    });

  // AIV-P1-263, board S.3: the counts and top 3, the chart beside the selected candidate's panel, then the table.
  // Deviation: the board runs the panel beside the table too; here it sits beside the chart only, so the table keeps
  // its full width and has no sideways scroll at 1280 (AIV-P1-165 §9).
  return (
    <div className="flex flex-col gap-6 self-stretch">
      {!data.awaitingRubric && data.rows.length > 0 && (
        <SimpleSummary
          jobId={data.jobId}
          rows={data.rows}
          compareTopHref={view.compareTopHref}
          onInvite={onInvite}
          onRequestEvidence={requestUnbacked}
          skills={data.skills}
        />
      )}
      {anyScored && (
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(300px,360px)]">
          <MatchChart rows={data.rows} />
          <aside>
            <SkillPanel rows={data.rows} personId={view.panelId} jobId={data.jobId} onInvite={onInvite} />
          </aside>
        </div>
      )}
      <RankingTable
        view={view}
        duplicates={duplicates}
        choose={canChoose ? choose : undefined}
        pack={data.bulkActions.includes('addToPack') ? pack : undefined}
        request={
          openRequest
            ? {
                onPreview: (ids) => openRequest(data.rows.filter((row) => ids.includes(row.id))),
                onCancel: request.onCancel,
                preview: <EvidenceRequestPreview view={request} />,
              }
            : undefined
        }
        // A row offers "Try again" only where the server put a retry on its CV (admins and recruiters).
        retry={retry}
      />
    </div>
  );
}
