'use client';

import { LiveInterview } from '@/features/scorecard/components/LiveInterview.tsx';
import type { ScorecardData } from '@/features/scorecard/domain/scorecard.ts';
import { useScorecardController } from '@/features/scorecard/hooks/useScorecardController.ts';

/** The live page's form (AIV-P1-196): the scorecard's own draft, saved by itself; submitting stays on the scorecard. */
export function LiveClient({ data }: { data: ScorecardData }) {
  const scorecard = useScorecardController(data);
  return (
    <LiveInterview
      view={{ status: 'ready', ...data, ...scorecard, previewBlock: null, onSubmit: () => undefined }}
      scorecardHref={`/app/interviews/${data.interviewId}`}
    />
  );
}
