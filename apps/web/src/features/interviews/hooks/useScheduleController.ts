import { useTimeZone } from '@credalent/i18n/react';
import { meetingUrlSchema } from '@credalent/interviews';
import { useState } from 'react';
import type { InterviewRow } from '../domain/interviews.ts';
import {
  scheduleProblem,
  zonedToUtc,
  type InterviewerOption,
  type ScheduleError,
  type ScheduleView,
} from '../domain/schedule.ts';
import * as actions from '../services/scheduleInterview.ts';

/**
 * The Schedule dialog on the Interviews page (AIV-P2-007): date and time in the viewer's time zone, the interviewer,
 * and Save, the only thing that writes. A refusal or clash keeps the dialog open with what was entered.
 */
export function useScheduleController(
  interviewers: InterviewerOption[],
  services: Pick<typeof actions, 'scheduleInterview'> = actions,
): ScheduleView {
  const timeZone = useTimeZone();
  const [row, setRow] = useState<InterviewRow | null>(null);
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [interviewerUserId, setInterviewer] = useState('');
  const [meetingUrl, setMeetingUrl] = useState('');
  const [error, setError] = useState<ScheduleError | null>(null);
  const [clashAt, setClashAt] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);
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
      setDate('');
      setTime('');
      setInterviewer(opened.interviewerUserId);
      setMeetingUrl('');
      setError(null);
      setClashAt(null);
      setDone(false);
    },
    onClose: () => setRow(null),
    date,
    onDateChange: edited(setDate),
    time,
    onTimeChange: edited(setTime),
    timeZone,
    interviewerUserId,
    onInterviewerChange: edited(setInterviewer),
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
          keepClash,
          ...(link && { meetingUrl: link }),
        });
        if (result.ok) {
          // The action's revalidatePath brings the new time; no second refresh here.
          setRow(null);
          setDone(true);
        } else if (result.error === 'clash') setClashAt(result.clashAt);
        else setError(result.error);
      } catch {
        setError('failed');
      } finally {
        setPending(false);
      }
    },
    done,
  };
}
