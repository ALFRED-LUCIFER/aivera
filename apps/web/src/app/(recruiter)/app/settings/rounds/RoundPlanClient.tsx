'use client';

import { RoundPlanEditor } from '@/features/round-plan/components/RoundPlanEditor.tsx';
import type { RoundPlanData } from '@/features/round-plan/domain/roundPlan.ts';
import { useRoundPlanController } from '@/features/round-plan/hooks/useRoundPlanController.ts';

/** The round plan editor (AIV-P2-096), on a job's Interviews tab and on Settings for the workspace default. */
export function RoundPlanClient(data: RoundPlanData) {
  return <RoundPlanEditor view={useRoundPlanController(data)} />;
}
