'use client';

import type { FollowUpPolicy } from '@credalent/evidence';
import { useTranslations } from '@credalent/i18n/react';
import { Button } from '@credalent/ui';
import { useRouter } from 'next/navigation';
import { EvidenceRequestPreview } from '@/features/evidence-requests/components/EvidenceRequestPreview.tsx';
import { useEvidenceRequestController } from '@/features/evidence-requests/hooks/useEvidenceRequestController.ts';
import { ActiveJobs } from '@/features/insights/components/ActiveJobs.tsx';
import { DecisionsNeeded } from '@/features/insights/components/DecisionsNeeded.tsx';
import { NorthStarCard } from '@/features/insights/components/NorthStarCard.tsx';
import { SupportingMetrics } from '@/features/insights/components/SupportingMetrics.tsx';
import { ThinEvidence } from '@/features/insights/components/ThinEvidence.tsx';
import { ValueLegend } from '@/features/insights/components/ValueLegend.tsx';
import { nextStep, thinKey, type ThinRow, type ValueDashboard } from '@/features/insights/domain/value.ts';
import { useBaselineController, useRetry } from '@/features/insights/hooks/useBaselineController.ts';

type Sending = { canSend: boolean; policy: FollowUpPolicy };

/**
 * A thin competency's "Draft evidence request" (AIV-P2-027): the evidence requests feature's own preview, for the
 * top-ranked candidates its real work does not back yet. Opening drafts the messages; nothing is sent until the
 * recruiter confirms in the preview ("Not sent yet").
 */
function ThinDraft({ row, canSend, policy }: Sending & { row: ThinRow }) {
  const t = useTranslations('value.thin');
  const router = useRouter();
  const request = useEvidenceRequestController({
    jobId: row.jobId,
    jobTitle: row.jobTitle,
    canSend,
    policy,
    onSent: router.refresh,
  });
  return (
    <>
      <Button
        size="compact"
        disabled={row.candidates.length === 0}
        aria-label={t('draftLabel', { competency: row.name, job: row.jobTitle })}
        onClick={() => void request.onOpen(row.candidates)}
      >
        {t('draft')}
      </Button>
      {request.status !== 'idle' && (
        <div className="basis-full">
          <EvidenceRequestPreview view={request} />
        </div>
      )}
    </>
  );
}

/** The value dashboard below its header (the legend, the cards and the tables), with its interactive parts: the baseline dialog, the metrics' "Try again" and each thin row's draft. */
export function ValueClient({
  data,
  canSendEvidence,
  followUpPolicy,
}: {
  data: ValueDashboard;
  canSendEvidence: boolean;
  followUpPolicy: FollowUpPolicy;
}) {
  const baseline = useBaselineController();
  const onRetry = useRetry();
  const { metrics } = data;
  const ready = metrics.status === 'ready' ? metrics : null;
  return (
    <div className="flex flex-col gap-6">
      <ValueLegend />
      <div className="flex flex-wrap items-stretch gap-6">
        {ready && <NorthStarCard reading={ready.northStar} passLine={ready.passLine} baseline={baseline} />}
        <SupportingMetrics
          view={
            ready
              ? {
                  status: 'ready',
                  rows: ready.supporting.map((reading) => ({
                    reading,
                    next: nextStep(reading, {
                      declined: ready.declined,
                      thin: ready.thin.length,
                      waitingPacks: data.waitingPacks,
                    }),
                  })),
                }
              : { status: 'error', onRetry }
          }
        />
      </div>
      <div className="flex flex-wrap items-start gap-6">
        <DecisionsNeeded items={data.decisions} />
        <ThinEvidence
          rows={ready?.thin ?? null}
          drafts={
            new Map(
              ready?.thin.map((row) => [
                thinKey(row),
                <ThinDraft key={thinKey(row)} row={row} canSend={canSendEvidence} policy={followUpPolicy} />,
              ]),
            )
          }
        />
      </div>
      <ActiveJobs rows={data.jobs} canImport />
    </div>
  );
}
