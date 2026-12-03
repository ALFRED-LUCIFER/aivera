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

const pad = (n: number) => String(n).padStart(2, '0');

/** An offset as the scorecard note and the model read it: `14:17`, or `1:02:05` past the hour. */
export function clock(ms: number): string {
  const s = Math.floor(ms / 1000);
  const [h, m, sec] = [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60];
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

const TAG: Record<SpeakerRole, string> = {
  candidate: '[CANDIDATE]',
  interviewer: '[PERSON]',
  other: '[PERSON]',
  unclear: '[UNCLEAR]',
};

/**
 * The stored lines as the model reads them (AIV-P2-101 part B): "L12 [14:17] [CANDIDATE]: words", one a line, and where
 * each line's words lie in that text, so a cited span maps back to its line.
 */
export function renderTranscript(lines: readonly TranscriptLine[]): { text: string; words: Span[] } {
  let text = '';
  const words: Span[] = [];
  lines.forEach((line, i) => {
    const head = `${i ? '\n' : ''}L${i + 1} [${clock(line.startMs)}] ${TAG[line.role]}: `;
    words.push({ start: text.length + head.length, end: text.length + head.length + line.text.length });
    text += head + line.text;
  });
  return { text, words };
}

type Span = { start: number; end: number };

/** Why a transcript finding fills nothing: "Answer led by the interviewer · not counted", "Unclear in the transcript". */
export const PROPOSAL_NOTES = ['led_by_interviewer', 'unclear'] as const;
export type ProposalNote = (typeof PROPOSAL_NOTES)[number];

const isQuestion = (line: TranscriptLine | undefined) => line?.role !== 'candidate' && line?.text.includes('?');

/**
 * What a finding citing `excerpt` (a span of `renderTranscript`'s text) may fill: `kept` with its line's time when the
 * excerpt lies inside one candidate line of at least 4 words, or one interviewer note; `led_by_interviewer` when it is
 * an interviewer's question, or a candidate's short reply ("Right.") to one; `unclear` for a short reply to no
 * question or a line with no known speaker; `dropped` for a span outside any one line's words (a label, two lines).
 */
// SAFETY: an interviewer's question or a reply it led is never credit for the candidate (AGENTS.md 1.6): decided here
// by the line's stored role, whatever the model said.
export function transcriptVerdict(
  lines: readonly TranscriptLine[],
  words: readonly Span[],
  excerpt: Span & { quote: string },
): { verdict: 'kept'; atMs: number } | { verdict: ProposalNote | 'dropped' } {
  const i = words.findIndex((w) => w.start <= excerpt.start && excerpt.end <= w.end);
  const line = lines[i];
  if (!line) return { verdict: 'dropped' };
  if (line.role === 'unclear') return { verdict: 'unclear' };
  if (isQuestion(line)) return { verdict: 'led_by_interviewer' };
  if (line.role === 'candidate' && excerpt.quote.trim().split(/\s+/).length < 4)
    return { verdict: isQuestion(lines[i - 1]) ? 'led_by_interviewer' : 'unclear' };
  return { verdict: 'kept', atMs: line.startMs };
}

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
