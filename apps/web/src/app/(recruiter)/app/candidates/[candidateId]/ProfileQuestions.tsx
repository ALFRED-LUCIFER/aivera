'use client';

import { useFeedbackController } from '@/features/ai-feedback';
import { SuggestedQuestions } from '@/features/evidence-profile/components/SuggestedQuestions.tsx';
import type { GuideProbe, QuestionsView } from '@/features/evidence-profile/domain/questions.ts';
import { useQuestionsController } from '@/features/evidence-profile/hooks/useQuestionsController.ts';

/**
 * "Ask in the interview" (AIV-P1-264): the two weakest areas with their suggested questions and the "Suggest interview
 * questions" action (AIV-P1-113), and feedback on each (AIV-P1-126).
 */
export function ProfileQuestions(props: {
  candidateId: string;
  jobId: string;
  initial: QuestionsView;
  canRateAi: boolean;
  probes: GuideProbe[];
  /** "Ask in the interview" (AIV-P1-264): the two weakest areas against the job. */
  areas: string[];
}) {
  const { candidateId, jobId, initial, canRateAi, probes, areas } = props;
  const feedback = useFeedbackController();
  return (
    <SuggestedQuestions
      {...useQuestionsController({ candidateId, jobId }, initial)}
      feedback={canRateAi ? feedback : undefined}
      probes={probes}
      areas={areas}
    />
  );
}
