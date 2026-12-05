import { MEETING_URL_MAX, PANEL_MAX } from '@credalent/interviews';
import { z } from 'zod';
import type { InterviewRow } from './interviews.ts';
import type { InvitationDraft, InvitationError } from './invitation.ts';

// AIV-P2-007: giving an interview its time and interviewer from the Interviews page; the candidate's invitation is a
// separate, confirmed step (AIV-P2-090).

/** A person the dialog offers as interviewer: their user id and name. */
export type InterviewerOption = { value: string; label: string };

/** What the dialog posts; the time is the UTC instant of the date and time the person chose in their time zone. */
export const scheduleSchema = z.strictObject({
  interviewId: z.uuid(),
  scheduledAt: z.iso.datetime(),
  interviewerUserId: z.uuid(),
  /** The round's other interviewers, each with an interview of their own at the same time (AIV-P1-281). */
  panel: z.array(z.uuid()).max(PANEL_MAX).optional(),
  keepClash: z.boolean(),
  /** The call's link (AIV-P1-197); the interviews module's meetingUrlSchema decides. One past the bound so it refuses. */
  meetingUrl: z
    .string()
    .max(MEETING_URL_MAX + 1)
    .nullable()
    .optional(),
});
export type ScheduleInput = z.infer<typeof scheduleSchema>;

export type ScheduleError =
  'pastTime' | 'noInterviewer' | 'notOnJob' | 'hasDraft' | 'changed' | 'failed' | 'linkRefused' | 'onPanel';
export type ScheduleResult =
  | { ok: true }
  | { ok: false; error: ScheduleError }
  /** The interviewer already has an interview within the hour of `clashAt` (ISO); nothing was written. */
  | { ok: false; error: 'clash'; clashAt: string };

/**
 * The UTC instant of a wall-clock `date` (YYYY-MM-DD) and `time` (HH:MM) in `timeZone`, or null when either is
 * missing or malformed. Two passes settle a daylight-saving offset; the Gulf has none.
 */
export function zonedToUtc(date: string, time: string, timeZone: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return null;
  const wall = new Date(`${date}T${time}:00.000Z`);
  if (Number.isNaN(wall.getTime())) return null;
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
  });
  const offset = (at: Date) => {
    const part = (type: string) => Number(format.formatToParts(at).find((p) => p.type === type)?.value);
    return Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute')) - at.getTime();
  };
  const first = new Date(wall.getTime() - offset(wall));
  return new Date(wall.getTime() - offset(first));
}

/** The wall-clock date (YYYY-MM-DD) and time (HH:MM) of a UTC instant in `timeZone`, as the dialog's fields take them. */
export function zonedParts(iso: string, timeZone: string): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(new Date(iso));
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return { date: `${part('year')}-${part('month')}-${part('day')}`, time: `${part('hour')}:${part('minute')}` };
}

/** What the dialog says before posting: an interviewer and a future time are required ("Validation" scenario). */
export function scheduleProblem(at: Date | null, interviewerUserId: string, now: Date): ScheduleError | null {
  if (!interviewerUserId) return 'noInterviewer';
  if (!at || at <= now) return 'pastTime';
  return null;
}

export type ScheduleView = {
  interviewers: InterviewerOption[];
  /** The interview the dialog is open for; null while closed. */
  row: InterviewRow | null;
  onOpen: (row: InterviewRow) => void;
  onClose: () => void;
  date: string;
  onDateChange: (date: string) => void;
  time: string;
  onTimeChange: (time: string) => void;
  timeZone: string;
  interviewerUserId: string;
  onInterviewerChange: (userId: string) => void;
  /** The round's other interviewers (AIV-P1-281): ticked people besides `interviewerUserId`. */
  panel: string[];
  onPanelToggle: (userId: string) => void;
  /** The optional meeting link (AIV-P1-197). */
  meetingUrl: string;
  onMeetingUrlChange: (url: string) => void;
  error: ScheduleError | null;
  /** ISO time of the interviewer's other interview, while the clash warning shows. */
  clashAt: string | null;
  pending: boolean;
  /** Posts the dialog; `keepClash` after the person chose "Keep this time". */
  onSave: (keepClash?: boolean) => Promise<void>;
  /** A schedule saved since the page loaded, with its invitation `sent` or not (`scheduled`): the success line shows. */
  done: 'scheduled' | 'sent' | null;
  /** Whether email can be sent here (OUTBOUND): the dialog then offers the candidate's invitation after saving. */
  canInvite: boolean;
  /** The candidate's invitation preview, once the time is saved where email can be sent (AIV-P2-090). */
  invitation: InvitationDraft | null;
  /** Why the last "Send invitation" sent nothing. */
  invitationError: InvitationError | null;
  /** "Send invitation": resolves false when it was refused (shown as `invitationError`). */
  onSendInvitation: () => Promise<boolean>;
  /** "Not now": the interview stays scheduled; nothing is sent. */
  onNotNow: () => void;
};
