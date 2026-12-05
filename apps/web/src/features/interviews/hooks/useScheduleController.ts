import { useTimeZone } from '@credalent/i18n/react';
import { meetingUrlSchema } from '@credalent/interviews';
import { useState } from 'react';
import type { InterviewRow } from '../domain/interviews.ts';
import type { InvitationDraft, InvitationError } from '../domain/invitation.ts';
import {
  scheduleProblem,
  zonedParts,
  zonedToUtc,
  type InterviewerOption,
  type ScheduleError,
  type ScheduleView,
} from '../domain/schedule.ts';
import { sendInterviewInvitation } from '../services/interviewInvitation.ts';
import { scheduleInterview } from '../services/scheduleInterview.ts';

type Services = {
  scheduleInterview: typeof scheduleInterview;
  sendInterviewInvitation?: typeof sendInterviewInvitation;
};

/**
 * The Schedule dialog on the Interviews page (AIV-P2-007): date and time in the viewer's time zone, the interviewer,
 * and Save, the only thing that writes. A refusal or clash keeps the dialog open with what was entered. Where email can
 * be sent (`canInvite`), a saved time turns the dialog into the candidate's invitation preview (AIV-P2-090): "Send
 * invitation" sends it, "Not now" closes with nothing sent.
 */
export function useScheduleController(
  interviewers: InterviewerOption[],
  services: Services = { scheduleInterview },
  canInvite = false,
): ScheduleView {
  const timeZone = useTimeZone();
  const [row, setRow] = useState<InterviewRow | null>(null);
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [interviewerUserId, setInterviewer] = useState('');
  const [panel, setPanel] = useState<string[]>([]);
  const [meetingUrl, setMeetingUrl] = useState('');
  const [error, setError] = useState<ScheduleError | null>(null);
  const [clashAt, setClashAt] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState<ScheduleView['done']>(null);
  const [invitation, setInvitation] = useState<InvitationDraft | null>(null);
  const [invitationError, setInvitationError] = useState<InvitationError | null>(null);
  const close = (outcome: ScheduleView['done']) => {
    setRow(null);
    setInvitation(null);
    setDone(outcome);
  };
  const edited =
    <T>(set: (value: T) => void) =>
    (value: T) => {
      set(value);
      setError(null);
      setClashAt(null);
    };

  return {
    interviewers,
    row,
    onOpen(opened) {
      setRow(opened);
      // The hiring owner who said they will join (AIV-P1-282): on the panel, at the first time that suits them; the
      // recruiter confirms by scheduling.
      const join = opened.ownerJoin;
      const first = join?.times[0] ? zonedParts(join.times[0].start, timeZone) : null;
      setDate(first?.date ?? '');
      setTime(first?.time ?? '');
      setInterviewer(opened.interviewerUserId);
      setPanel(join?.userId && join.userId !== opened.interviewerUserId ? [join.userId] : []);
      setMeetingUrl('');
      setError(null);
      setClashAt(null);
      setDone(null);
      setInvitation(null);
      setInvitationError(null);
    },
    // Closing the preview is "Not now": the interview stays scheduled and nothing is sent.
    onClose: () => (invitation ? close('scheduled') : setRow(null)),
    date,
    onDateChange: edited(setDate),
    time,
    onTimeChange: edited(setTime),
    timeZone,
    interviewerUserId,
    onInterviewerChange: edited(setInterviewer),
    panel,
    onPanelToggle: edited((userId: string) =>
      setPanel((now) => (now.includes(userId) ? now.filter((id) => id !== userId) : [...now, userId])),
    ),
    meetingUrl,
    onMeetingUrlChange: edited(setMeetingUrl),
    error,
    clashAt,
    pending,
    async onSave(keepClash = false) {
      if (!row) return;
      const at = zonedToUtc(date, time, timeZone);
      const problem = scheduleProblem(at, interviewerUserId, new Date());
      if (problem || !at) {
        setError(problem ?? 'pastTime');
        return;
      }
      const link = meetingUrl.trim();
      // The server's own rule, so a refused link never leaves the browser.
      if (link && !meetingUrlSchema.safeParse(link).success) {
        setError('linkRefused');
        return;
      }
      setPending(true);
      try {
        const result = await services.scheduleInterview({
          interviewId: row.id,
          scheduledAt: at.toISOString(),
          interviewerUserId,
          // The first interviewer is never also on the panel.
          panel: panel.filter((id) => id !== interviewerUserId),
          keepClash,
          ...(link && { meetingUrl: link }),
        });
        if (result.ok) {
          // The action's revalidatePath brings the new time; no second refresh here.
          if (!canInvite) close('scheduled');
          else
            setInvitation({
              interviewId: row.id,
              candidate: row.candidate,
              job: row.job,
              round: row.round,
              roundName: row.roundName,
              interviewer: interviewers.find((option) => option.value === interviewerUserId)?.label ?? '',
              scheduledAt: at.toISOString(),
              competencies: row.competencies,
            });
        } else if (result.error === 'clash') setClashAt(result.clashAt);
        else setError(result.error);
      } catch {
        setError('failed');
      } finally {
        setPending(false);
      }
    },
    done,
    canInvite,
    invitation,
    invitationError,
    async onSendInvitation() {
      if (!invitation) return false;
      setInvitationError(null);
      const send = services.sendInterviewInvitation ?? sendInterviewInvitation;
      const result = await send({ interviewId: invitation.interviewId, scheduledAt: invitation.scheduledAt });
      if (result.ok) {
        close('sent');
        return true;
      }
      // A refusal is shown in the card, which is ready again at once.
      setInvitationError(result.error);
      return false;
    },
    onNotNow: () => close('scheduled'),
  };
}
