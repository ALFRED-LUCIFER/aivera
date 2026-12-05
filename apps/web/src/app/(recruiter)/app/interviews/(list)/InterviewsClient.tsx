'use client';

import { InterviewsList } from '@/features/interviews/components/InterviewsList.tsx';
import type { InterviewsData } from '@/features/interviews/domain/interviews.ts';
import { useInterviewsController } from '@/features/interviews/hooks/useInterviewsController.ts';
import { useMeetingLinkController } from '@/features/interviews/hooks/useMeetingLinkController.ts';
import { usePanelController } from '@/features/interviews/hooks/usePanelController.ts';
import { usePlanNextController } from '@/features/interviews/hooks/usePlanNextController.ts';
import { useScheduleController } from '@/features/interviews/hooks/useScheduleController.ts';
import { useStartController } from '@/features/interviews/hooks/useStartController.ts';
import { useTranslations } from '@credalent/i18n/react';
import { Button } from '@credalent/ui';
import type { ReactNode } from 'react';
import { InviteOwnerDialog, useInviteOwnerController } from '@/features/members';

/** `empty` stands in for the table while there is no interview at all (a job's Interviews tab, AIV-P1-165 §12). */
export function InterviewsClient({ empty, ...data }: InterviewsData & { empty?: ReactNode }) {
  const schedule = useScheduleController(data.interviewers ?? [], undefined, data.canInvite);
  const start = useStartController();
  const planNext = usePlanNextController();
  const meetingLink = useMeetingLinkController();
  const panel = usePanelController();
  const t = useTranslations('members.owner');
  // A guest interviewer is invited as a job-scoped interviewer who signs in (owner's option (b), AIV-P1-281).
  const guest = useInviteOwnerController(schedule.row?.jobId ?? '', t('guestReason'), 'interviewer');
  return (
    <InterviewsList
      view={{
        ...useInterviewsController(data),
        schedule: data.interviewers && schedule,
        // Who may schedule may set the link (AIV-P1-197); the interviews module decides again.
        meetingLink: data.interviewers && meetingLink,
        // Adding an interviewer or marking one not taking part (AIV-P1-281): who may schedule.
        panel: data.interviewers && panel,
        start,
        planNext,
      }}
      empty={empty}
      guest={
        schedule.row && (
          <InviteOwnerDialog
            guest
            view={guest}
            jobTitle={schedule.row.job}
            outbound={data.canInvite}
            trigger={
              <Button type="button" variant="secondary" className="self-start">
                {t('guestTitle')}
              </Button>
            }
          />
        )
      }
    />
  );
}
