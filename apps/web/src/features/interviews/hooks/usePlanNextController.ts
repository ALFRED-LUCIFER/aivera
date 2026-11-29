import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import type { PlanNextOutcome, PlanNextView } from '../domain/interviews.ts';
import { planNextRound } from '../services/planNextRound.ts';

/** "Plan the next round" (AIV-P2-096): the action plans it, then the list reads the new interview. */
export function usePlanNextController(): PlanNextView {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [outcome, setOutcome] = useState<PlanNextOutcome | null>(null);
  return {
    pending,
    outcome,
    onPlan: (interviewId) =>
      start(async () => {
        setOutcome(await planNextRound(interviewId));
        router.refresh();
      }),
  };
}
