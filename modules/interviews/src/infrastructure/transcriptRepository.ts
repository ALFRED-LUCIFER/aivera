import type { Tx } from '@credalent/db/client';
import { and, asc, count, desc, eq, inArray, isNull, lte } from 'drizzle-orm';
import type { TranscriptStore } from '../application/transcripts.ts';
import { candidateConsents, transcriptLines, transcripts } from './schema.ts';

/**
 * The transcripts store over a workspace-scoped transaction (AIV-P2-099). The `workspace_id` filter here is the first
 * layer; row-level security on the transaction's `app.workspace_id` is the second (ADR-005).
 */
export function transcriptStore(tx: Tx): TranscriptStore {
  return {
    async insert(transcript, lines) {
      await tx.insert(transcripts).values(transcript);
      await tx.insert(transcriptLines).values(
        lines.map((line, sequence) => ({
          ...line,
          transcriptId: transcript.id,
          workspaceId: transcript.workspaceId,
          sequence,
        })),
      );
    },
    async latest(workspaceId, interviewId) {
      const [row] = await tx
        .select()
        .from(transcripts)
        .where(and(eq(transcripts.workspaceId, workspaceId), eq(transcripts.interviewId, interviewId)))
        .orderBy(desc(transcripts.createdAt), desc(transcripts.id))
        .limit(1);
      return row ?? null;
    },
    async find(workspaceId, transcriptId) {
      const [row] = await tx
        .select()
        .from(transcripts)
        .where(and(eq(transcripts.workspaceId, workspaceId), eq(transcripts.id, transcriptId)));
      return row ?? null;
    },
    async lines(workspaceId, transcriptId) {
      return tx
        .select({
          role: transcriptLines.role,
          startMs: transcriptLines.startMs,
          endMs: transcriptLines.endMs,
          text: transcriptLines.text,
        })
        .from(transcriptLines)
        .where(and(eq(transcriptLines.workspaceId, workspaceId), eq(transcriptLines.transcriptId, transcriptId)))
        .orderBy(asc(transcriptLines.sequence));
    },
    async consentAnswers(workspaceId, interviewId) {
      return tx
        .select({ transcription: candidateConsents.transcription, answeredAt: candidateConsents.answeredAt })
        .from(candidateConsents)
        .where(and(eq(candidateConsents.workspaceId, workspaceId), eq(candidateConsents.interviewId, interviewId)));
    },
    async purgeDue(workspaceId, now) {
      const claimed = await tx
        .update(transcripts)
        .set({ purgedAt: now })
        .where(
          and(eq(transcripts.workspaceId, workspaceId), isNull(transcripts.purgedAt), lte(transcripts.purgeAfter, now)),
        )
        .returning({ id: transcripts.id });
      if (claimed.length === 0) return [];
      const ids = claimed.map((c) => c.id);
      const counted = await tx
        .select({ transcriptId: transcriptLines.transcriptId, lines: count() })
        .from(transcriptLines)
        .where(and(eq(transcriptLines.workspaceId, workspaceId), inArray(transcriptLines.transcriptId, ids)))
        .groupBy(transcriptLines.transcriptId);
      await tx
        .delete(transcriptLines)
        .where(and(eq(transcriptLines.workspaceId, workspaceId), inArray(transcriptLines.transcriptId, ids)));
      return ids.map((transcriptId) => ({
        transcriptId,
        lines: counted.find((c) => c.transcriptId === transcriptId)?.lines ?? 0,
      }));
    },
  };
}
