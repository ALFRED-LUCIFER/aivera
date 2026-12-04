'use client';

import { InterviewsList } from '@/features/interviews/components/InterviewsList.tsx';
import type { InterviewsData } from '@/features/interviews/domain/interviews.ts';
import { useInterviewsController } from '@/features/interviews/hooks/useInterviewsController.ts';
import { useMeetingLinkController } from '@/features/interviews/hooks/useMeetingLinkController.ts';
import { usePlanNextController } from '@/features/interviews/hooks/usePlanNextController.ts';
import { useScheduleController } from '@/features/interviews/hooks/useScheduleController.ts';
import { useStartController } from '@/features/interviews/hooks/useStartController.ts';
import type { ReactNode } from 'react';

/** `empty` stands in for the table while there is no interview at all (a job's Interviews tab, AIV-P1-165 §12). */
export function InterviewsClient({ empty, ...data }: InterviewsData & { empty?: ReactNode }) {
  const schedule = useScheduleController(data.interviewers ?? [], undefined, data.canInvite);
  const start = useStartController();
  const planNext = usePlanNextController();
  const meetingLink = useMeetingLinkController();
  return (
    <InterviewsList
      view={{
        ...useInterviewsController(data),
        schedule: data.interviewers && schedule,
        // Who may schedule may set the link (AIV-P1-197); the interviews module decides again.
        meetingLink: data.interviewers && meetingLink,
        start,
        planNext,
      }}
      empty={empty}
    />
  );
}
