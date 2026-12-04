'use client';

import { useEffect } from 'react';
import { useFeedbackController } from '@/features/ai-feedback';
import { MeetingSummary } from '@/features/interview-summary/components/MeetingSummary.tsx';
import type { SummaryPanel } from '@/features/interview-summary/domain/summary.ts';
import { useSummaryController } from '@/features/interview-summary/hooks/useSummaryController.ts';

/**
 * The meeting-summary panel under the scorecard's competencies (AIV-P1-115), filling the scorecard's draft
 * (AIV-P2-097); says when its preview card opens or closes, and while it is busy.
 */
export function MeetingSummaryClient({
  data,
  scorecard,
  onProposalsOpen,
  onBusy,
}: {
  data: SummaryPanel;
  scorecard: Parameters<typeof useSummaryController>[1];
  onProposalsOpen: (open: boolean) => void;
  /** Says while a request of the panel (a fill above all) is running, so the page does not leave mid-fill. */
  onBusy: (busy: boolean) => void;
}) {
  const view = useSummaryController(data, scorecard);
  const feedback = useFeedbackController();
  const open = view.panel.summary?.status === 'proposed';
  useEffect(() => onProposalsOpen(open), [open, onProposalsOpen]);
  useEffect(() => onBusy(view.busy), [view.busy, onBusy]);
  return <MeetingSummary view={{ ...view, feedback: view.panel.canRateAi ? feedback : undefined }} />;
}
