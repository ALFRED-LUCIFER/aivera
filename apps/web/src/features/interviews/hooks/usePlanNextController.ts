import { useRouter } from 'next/navigation';
import { useTransition } from 'react';
import type { PlanNextView } from '../domain/interviews.ts';
import { planNextRound } from '../services/planNextRound.ts';

/** "Plan the next round" (AIV-P2-096): the action plans it, then the list reads the new interview. */
export function usePlanNextController(): PlanNextView {
  const router = useRouter();
  const [pending, start] = useTransition();
  return {
    pending,
    onPlan: (interviewId) =>
      start(async () => {
        await planNextRound(interviewId);
        router.refresh();
      }),
  };
}
