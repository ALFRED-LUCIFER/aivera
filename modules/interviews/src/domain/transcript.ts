// A call transcript kept by speaker and time (AIV-P2-099), under the candidate's consent and a retention rule. Pure.
// Speaker names from the file never reach here: the browser maps them to roles, and only roles are stored.
import { z } from 'zod';
import { SUMMARY_MAX_CHARS } from './summary.ts';

// shortcut: retention proposed by the agent, owner to decide (epic AIV-P1-E14), change the constant when decided
export const TRANSCRIPT_RETENTION_DAYS = 30;

/** `unclear`: a line the file gives no speaker for. */
export const SPEAKER_ROLES = ['candidate', 'interviewer', 'other', 'unclear'] as const;
export type SpeakerRole = (typeof SPEAKER_ROLES)[number];

export const LINE_TEXT_MAX = 4000;
export const TRANSCRIPT_MAX_LINES = 2000;

export type TranscriptLine = { role: SpeakerRole; startMs: number; endMs: number; text: string };

const offset = z
  .number()
  .int()
  .min(0)
  .max(24 * 3_600_000);

/** What the browser sends: at most 2,000 lines and 60,000 characters in all (the #738 bound). Messages are error codes. */
export const transcriptLinesSchema = z
  .array(
    z
      .strictObject({
        role: z.enum(SPEAKER_ROLES),
        startMs: offset,
        endMs: offset,
        text: z.string().trim().min(1).max(LINE_TEXT_MAX, 'transcript_too_long'),
      })
      .refine((line) => line.endMs >= line.startMs, 'transcript_invalid'),
  )
  .min(1, 'transcript_empty')
  .max(TRANSCRIPT_MAX_LINES, 'transcript_too_long')
  .refine((lines) => lines.reduce((n, l) => n + l.text.length, 0) <= SUMMARY_MAX_CHARS, 'transcript_too_long');

/** When a transcript stored at `at` loses its lines. */
export const purgeAfter = (at: Date) => new Date(at.getTime() + TRANSCRIPT_RETENTION_DAYS * 86_400_000);

/** One consent answer of the candidate's (AIV-P1-200): the newest one at a time is the answer in force. */
export type ConsentAnswer = { transcription: boolean; answeredAt: Date };

/**
 * Whether a transcript of the call may be kept, and up to which offset into it: the answer in force at the call's start
 * must agree, and the first withdrawal after the start cuts the transcript there. No answer counts as no.
 * `callStart` null (an interview with no time): the newest answer decides, and no line is cut.
 */
// SAFETY: consent is read here, never assumed: a missing answer, or one that says no, keeps nothing (AGENTS.md 1.2).
export function transcriptionWindow(
  answers: readonly ConsentAnswer[],
  callStart: Date | null,
): { agreed: false } | { agreed: true; cutOffMs: number | null } {
  const sorted = answers.toSorted((a, b) => a.answeredAt.getTime() - b.answeredAt.getTime());
  const start = callStart?.getTime() ?? Number.POSITIVE_INFINITY;
  const inForce = sorted.findLast((a) => a.answeredAt.getTime() <= start);
  if (!inForce?.transcription) return { agreed: false };
  const withdrawn = sorted.find((a) => a.answeredAt.getTime() > start && !a.transcription);
  return { agreed: true, cutOffMs: withdrawn ? withdrawn.answeredAt.getTime() - start : null };
}

/** The lines that end before the cut-off; all of them with none. */
export const keptLines = <T extends Pick<TranscriptLine, 'endMs'>>(lines: readonly T[], cutOffMs: number | null) =>
  cutOffMs === null ? [...lines] : lines.filter((line) => line.endMs < cutOffMs);

export type Transcript = {
  id: string;
  workspaceId: string;
  interviewId: string;
  source: 'upload' | 'teams';
  createdBy: string;
  createdAt: Date;
  purgeAfter: Date;
  purgedAt: Date | null;
};
