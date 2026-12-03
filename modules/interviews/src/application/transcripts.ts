// A call transcript kept by speaker and time (AIV-P2-099): stored only with the candidate's consent, read only by who
// holds the scorecard, and its lines purged after the retention period. Nothing here scores or changes evidence.
import type { Tx } from '@credalent/db';
import type { WorkspaceContext } from '@credalent/workspaces';
import { InterviewError } from '../domain/interview.ts';
import {
  keptLines,
  purgeAfter,
  transcriptionWindow,
  transcriptLinesSchema,
  type ConsentAnswer,
  type Transcript,
  type TranscriptLine,
} from '../domain/transcript.ts';
import { draftOpen, scorecardHolder, type Ports } from './interviews.ts';

/** The transcripts store over one workspace-scoped transaction. Every method filters by `workspaceId`. */
export type TranscriptStore = {
  insert(transcript: Transcript, lines: readonly TranscriptLine[]): Promise<void>;
  /** The interview's newest transcript. */
  latest(workspaceId: string, interviewId: string): Promise<Transcript | null>;
  find(workspaceId: string, transcriptId: string): Promise<Transcript | null>;
  /** The transcript's lines in order; none once purged. */
  lines(workspaceId: string, transcriptId: string): Promise<TranscriptLine[]>;
  /** The candidate's consent answers for the interview (AIV-P1-200), any order. */
  consentAnswers(workspaceId: string, interviewId: string): Promise<ConsentAnswer[]>;
  /**
   * Claims every transcript past `purge_after` and not yet purged (sets `purged_at`), deletes their lines, and returns
   * each with the number of lines deleted. A second run finds nothing to claim.
   */
  purgeDue(workspaceId: string, now: Date): Promise<{ transcriptId: string; lines: number }[]>;
};

export type TranscriptPorts = Pick<Ports, 'storeFor' | 'authorize' | 'jobResource' | 'newId' | 'now'> & {
  transcriptsFor(tx: Tx): TranscriptStore;
};

/** The interview's transcript as who holds the scorecard reads it: its lines, none once purged. */
export type TranscriptView = Pick<Transcript, 'id' | 'createdAt' | 'purgeAfter' | 'purgedAt'> & {
  lines: TranscriptLine[];
};

export function transcriptUseCases(ports: TranscriptPorts) {
  // SAFETY: the transcript is the call's raw words: only who holds the scorecard (its interviewer or a workspace admin,
  // on a job they reach) stores or reads it. A recruiter or hiring owner who is not the interviewer is refused.
  const holder = (ctx: WorkspaceContext, interviewId: string) => scorecardHolder(ports, ctx, interviewId);

  return {
    async storeTranscript(ctx: WorkspaceContext, interviewId: string, raw: unknown): Promise<{ transcriptId: string }> {
      const parsed = transcriptLinesSchema.safeParse(raw);
      if (!parsed.success) {
        const code = parsed.error.issues[0]?.message;
        throw new InterviewError(
          code === 'transcript_empty' || code === 'transcript_too_long' ? code : 'transcript_invalid',
        );
      }
      const interview = await holder(ctx, interviewId);
      draftOpen(interview);
      const store = ports.transcriptsFor(ctx.tx);
      // shortcut: the call's start is the scheduled time (no start is recorded yet); an unscheduled interview takes the
      // newest answer and cuts nothing. Use the recorded start when the live page stores one (AIV-P1-200).
      const window = transcriptionWindow(
        await store.consentAnswers(ctx.workspaceId, interviewId),
        interview.scheduledAt,
      );
      if (!window.agreed) throw new InterviewError('no_transcription_consent');
      const lines = keptLines(parsed.data, window.cutOffMs);
      if (lines.length === 0) throw new InterviewError('transcript_empty');
      const at = ports.now();
      const transcript: Transcript = {
        id: ports.newId(),
        workspaceId: ctx.workspaceId,
        interviewId,
        source: 'upload',
        createdBy: ctx.userId,
        createdAt: at,
        purgeAfter: purgeAfter(at),
        purgedAt: null,
      };
      await store.insert(transcript, lines);
      return { transcriptId: transcript.id };
    },

    async getTranscript(ctx: WorkspaceContext, interviewId: string): Promise<TranscriptView | null> {
      await holder(ctx, interviewId);
      const store = ports.transcriptsFor(ctx.tx);
      const found = await store.latest(ctx.workspaceId, interviewId);
      if (!found) return null;
      const { id, createdAt, purgeAfter: after, purgedAt } = found;
      return {
        id,
        createdAt,
        purgeAfter: after,
        purgedAt,
        lines: purgedAt ? [] : await store.lines(ctx.workspaceId, id),
      };
    },
  };
}

/**
 * The daily purge for one workspace, in its own transaction (`tx` under its RLS): deletes the lines of every transcript
 * past retention and audits each, last, with the line count and never any text. Idempotent: a second run purges
 * nothing. Cited excerpts survive: the scorecard note and the `interview_note` evidence hold copies (AIV-P2-006).
 */
export async function purgeTranscripts(
  ports: Pick<TranscriptPorts, 'transcriptsFor' | 'now'> & {
    audit(tx: Tx, workspaceId: string, entry: { transcriptId: string; lines: number }): Promise<void>;
  },
  tx: Tx,
  workspaceId: string,
): Promise<number> {
  const purged = await ports.transcriptsFor(tx).purgeDue(workspaceId, ports.now());
  for (const entry of purged) await ports.audit(tx, workspaceId, entry);
  return purged.length;
}
