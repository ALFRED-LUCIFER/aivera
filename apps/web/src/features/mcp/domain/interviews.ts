import type { getTranslations } from '@credalent/i18n';
import { CHOICE_REASON_MAX } from '@credalent/intake';
import { MEETING_URL_MAX, type InterviewStatus, type MeetingTool } from '@credalent/interviews';
import { z } from 'zod';

// The interview tools (AIV-P1-236, AIV-P1-237, AIV-P1-247, AIV-P1-248): schemas and result text. No result carries an
// email address, a meeting link, a rating, a note or a decision: an output schema strips every field it does not name
// (ADR-021 point 1). Candidates are named by display name (ADR-021); interviewers by display name only, never email.

type T = Awaited<ReturnType<typeof getTranslations>>;
const summary = z.string();

const parts = (at: Date, timeZone: string) =>
  Object.fromEntries(
    // shortcut: English with the UAE region, as packages/i18n formats dates, until a second language ships (AIV-P5-007).
    new Intl.DateTimeFormat('en-AE', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone,
      timeZoneName: 'long',
    })
      .formatToParts(at)
      .map((part) => [part.type, part.value]),
  );

/** "Tue 8 Dec 2026, 10:00 Gulf Standard Time": an interview's time in the workspace's time zone, always named. */
export function slotText(at: Date, timeZone: string): string {
  const p = parts(at, timeZone);
  return `${p.weekday} ${p.day} ${p.month} ${p.year}, ${p.hour}:${p.minute} ${p.timeZoneName}`;
}

/** "10:30": the clock time of a clash, in the same time zone as the slot it clashes with. */
export const clockText = (at: Date, timeZone: string) => {
  const p = parts(at, timeZone);
  return `${p.hour}:${p.minute}`;
};

/** A round as the Interviews page names it: the plan's name, else "Round 1". */
export const roundText = (t: T, round: number, roundName: string | null) =>
  roundName ?? t('interviews.roundNumber', { n: round });

export const meetingToolText = (t: T, tool: MeetingTool | null) => (tool ? t(`mcp.meetingTool.${tool}`) : null);

export const interviewLink = (origin: string, interviewId: string) => `${origin}/app/interviews/${interviewId}`;

/** A time, an interviewer and the clash the preview found: the input a write is checked and confirmed against. */
const slotInput = {
  startsAt: z.iso.datetime({ offset: true }),
  interviewerId: z.uuid(),
  keepClash: z.boolean().optional(),
};

// list_interviews_to_schedule (AIV-P1-236)
export const listInterviewsToScheduleInput = z.strictObject({ jobId: z.uuid() });
export const listInterviewsToScheduleOutput = z.object({
  interviews: z.array(z.object({ id: z.uuid(), candidate: z.string(), round: z.string() })),
  interviewers: z.array(z.object({ id: z.uuid(), name: z.string() })),
  summary,
});

export function listInterviewsToScheduleResult(
  t: T,
  interviews: { id: string; candidate: string; round: string }[],
  interviewers: { id: string; name: string }[],
): z.input<typeof listInterviewsToScheduleOutput> {
  if (interviews.length === 0) return { interviews, interviewers, summary: t('mcp.interviews.toScheduleNone') };
  return {
    interviews,
    interviewers,
    summary: [
      ...interviews.map((i) => t('mcp.interviews.toSchedule', i)),
      t('mcp.interviews.interviewers', {
        names: interviewers.map((m) => t('mcp.interviews.interviewer', m)).join(', '),
      }),
    ].join('\n'),
  };
}

// schedule_interview (AIV-P1-236)
export const scheduleInterviewInput = z.strictObject({
  interviewId: z.uuid(),
  ...slotInput,
  // Checked in the preview (`meetingUrlSchema`), so a refusal names the rule, never the link.
  meetingUrl: z.string().max(MEETING_URL_MAX).optional(),
});

/** A slot as a preview shows it; `clash` the sentence, or null. */
export type ShownSlot = {
  candidate: string;
  round: string;
  when: string;
  interviewer: string;
  meetingTool: string | null;
  clash: string | null;
};
const shownSlot = z.object({
  candidate: z.string(),
  round: z.string(),
  when: z.string(),
  interviewer: z.string(),
  meetingTool: z.string().nullable(),
  clash: z.string().nullable(),
});

export const scheduleInterviewOutput = z.object({
  interview: shownSlot,
  confirmationId: z.uuid().optional(),
  link: z.url().optional(),
  summary,
});

/** The clash sentence, or null: "Rami Panel has another interview at 10:30. Schedule anyway?" */
export const clashText = (t: T, interviewer: string, clashAt: Date | null, timeZone: string) =>
  clashAt && t('mcp.interviews.clash', { interviewer, at: clockText(clashAt, timeZone) });

const slotLine = (t: T, slot: ShownSlot) =>
  slot.meetingTool
    ? t('mcp.interviews.slotOn', { when: slot.when, interviewer: slot.interviewer, tool: slot.meetingTool })
    : t('mcp.interviews.slot', { when: slot.when, interviewer: slot.interviewer });

/** The preview (no `link`) or the scheduled interview, with the link to send its invitation in Credalent. */
export function scheduleInterviewResult(
  t: T,
  slot: ShownSlot,
  link?: string,
): z.input<typeof scheduleInterviewOutput> & { summary: string } {
  const what = t('mcp.interviews.schedule', { candidate: slot.candidate, round: slot.round });
  if (link)
    return {
      interview: slot,
      link,
      summary: [what, slotLine(t, slot), t('mcp.interviews.scheduled', { link })].join('\n'),
    };
  return { interview: slot, summary: [what, slotLine(t, slot), slot.clash].filter(Boolean).join('\n') };
}

// get_interview_links (AIV-P1-237)
export const getInterviewLinksInput = z.strictObject({ jobId: z.uuid() });
export const getInterviewLinksOutput = z.object({
  interviews: z.array(
    z.object({
      id: z.uuid(),
      candidate: z.string(),
      round: z.string(),
      status: z.string(),
      when: z.string().nullable(),
      scorecardLink: z.url(),
    }),
  ),
  packLink: z.url().nullable(),
  summary,
});

/** What the links tool says of a status; cancelled interviews are not listed. */
export type LinkedStatus = Exclude<InterviewStatus, 'cancelled'>;

export function getInterviewLinksResult(
  t: T,
  origin: string,
  interviews: readonly { id: string; candidate: string; round: string; status: LinkedStatus; when: string | null }[],
  packLink: string | null,
): z.input<typeof getInterviewLinksOutput> {
  const listed = interviews.map((i) => ({
    ...i,
    status: t(`mcp.interviews.status.${i.status}`),
    scorecardLink: interviewLink(origin, i.id),
  }));
  const lines = listed.map((i) =>
    [
      [i.candidate, i.round, i.status, i.when].filter(Boolean).join(' · '),
      t('mcp.interviews.scorecard', { round: i.round, link: i.scorecardLink }),
    ].join('\n'),
  );
  const pack = packLink && t('mcp.interviews.pack', { link: packLink });
  return {
    interviews: listed,
    packLink,
    summary: [...(lines.length ? lines : [t('mcp.interviews.none')]), pack].filter(Boolean).join('\n'),
  };
}

// choose_for_interview (AIV-P1-247): exactly one candidate per call.
export const chooseForInterviewInput = z.strictObject({
  jobId: z.uuid(),
  candidateId: z.uuid(),
  // Checked once trimmed in the preview, so an empty one gets its sentence.
  reason: z.string().max(CHOICE_REASON_MAX),
  startsAt: slotInput.startsAt.optional(),
  interviewerId: slotInput.interviewerId.optional(),
  keepClash: slotInput.keepClash,
});
export const chooseForInterviewOutput = z.object({
  candidate: z.string(),
  round: z.string(),
  reason: z.string(),
  slot: shownSlot.omit({ candidate: true, round: true }).nullable(),
  confirmationId: z.uuid().optional(),
  link: z.url().optional(),
  summary,
});

type Choice = { candidate: string; round: string; reason: string; slot: ShownSlot | null };

/** The preview (no `link`), or the choice made, with its interview's link. */
export function chooseForInterviewResult(
  t: T,
  choice: Choice,
  link?: string,
): z.input<typeof chooseForInterviewOutput> & { summary: string } {
  const { slot, ...rest } = choice;
  const shown = {
    ...rest,
    slot: slot && { when: slot.when, interviewer: slot.interviewer, meetingTool: null, clash: slot.clash },
  };
  if (link)
    return {
      ...shown,
      link,
      summary: [
        t('mcp.choose.chosen', { candidate: choice.candidate, round: choice.round }),
        slot ? slotLine(t, slot) : null,
        t(slot ? 'mcp.choose.invite' : 'mcp.choose.notScheduled', { link }),
      ]
        .filter(Boolean)
        .join('\n'),
    };
  return {
    ...shown,
    summary: [
      t('mcp.choose.preview', { candidate: choice.candidate, round: choice.round }),
      t('mcp.choose.reason', { reason: choice.reason }),
      slot ? slotLine(t, slot) : null,
      slot?.clash ?? null,
    ]
      .filter(Boolean)
      .join('\n'),
  };
}

// send_interview_invitation (AIV-P1-248)
export const sendInterviewInvitationInput = z.strictObject({ interviewId: z.uuid() });
export const sendInterviewInvitationOutput = z.object({
  interview: shownSlot.omit({ clash: true }),
  confirmationId: z.uuid().optional(),
  summary,
});

/** The preview: who and what the email is for, never the address, the meeting link or the email's text. */
export function sendInterviewInvitationResult(
  t: T,
  slot: Omit<ShownSlot, 'clash'>,
  sent = false,
): z.input<typeof sendInterviewInvitationOutput> & { summary: string } {
  const values = { candidate: slot.candidate, round: slot.round, when: slot.when, interviewer: slot.interviewer };
  if (sent) return { interview: slot, summary: t('mcp.invitation.sent', values) };
  return {
    interview: slot,
    summary: slot.meetingTool
      ? t('mcp.invitation.previewOn', { ...values, tool: slot.meetingTool })
      : t('mcp.invitation.preview', values),
  };
}
