'use client';

import { useFeedbackController } from '@/features/ai-feedback';
import { SuggestedQuestions } from '@/features/evidence-profile/components/SuggestedQuestions.tsx';
import type { QuestionsView } from '@/features/evidence-profile/domain/questions.ts';
import { useQuestionsController } from '@/features/evidence-profile/hooks/useQuestionsController.ts';

/** "Needs live verification" with its "Suggest interview questions" action (AIV-P1-113) and feedback on each (AIV-P1-126). */
export function ProfileQuestions(props: {
  candidateId: string;
  jobId: string;
  initial: QuestionsView;
  canRateAi: boolean;
}) {
  const { candidateId, jobId, initial, canRateAi } = props;
  const feedback = useFeedbackController();
  return (
    <SuggestedQuestions
      {...useQuestionsController({ candidateId, jobId }, initial)}
      feedback={canRateAi ? feedback : undefined}
    />
  );
}
