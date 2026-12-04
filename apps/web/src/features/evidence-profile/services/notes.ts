'use server';

import { CandidateError } from '@credalent/candidates';
import { log } from '@credalent/observability';
import { ForbiddenError } from '@credalent/workspaces';
import { revalidatePath } from 'next/cache';
import { forbidden, notFound, unstable_rethrow } from 'next/navigation';
import { getCandidates } from '@/server/people';
import { inActiveWorkspace } from '@/server/workspace';
import { addNoteSchema, deleteNoteSchema, type NoteResult } from '../domain/notes.ts';

// AIV-P1-208: team notes on a candidate's profile, in the active workspace. The candidates module authorises the job
// against the candidate's application (a hiring owner or interviewer only on a job they are granted), lets only the
// author delete, and audits last with the note id and job id. Logs opaque ids and error names only: never the note's
// text (AGENTS.md 1.2), which is not in the URL either: it travels in the action's body.

async function run(write: Parameters<typeof inActiveWorkspace>[0], ids: Record<string, string>): Promise<NoteResult> {
  let result;
  try {
    result = await inActiveWorkspace(write);
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ForbiddenError) forbidden();
    if (error instanceof CandidateError && error.code === 'note_body') return { ok: false, error: 'invalid' };
    if (error instanceof CandidateError) notFound();
    log.error(
      { area: 'candidates', ...ids, 'error.type': error instanceof Error ? error.name : 'unknown' },
      'candidate note write failed',
    );
    return { ok: false, error: 'failed' };
  }
  if (!result) forbidden();
  log.info({ area: 'candidates', ...ids }, 'candidate note written');
  revalidatePath('/app/candidates/[candidateId]', 'page');
  return { ok: true };
}

/** "Add note": a too-long or empty body is refused before anything runs. */
export async function addNote(input: unknown): Promise<NoteResult> {
  const parsed = addNoteSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { candidateId, jobId } = parsed.data;
  return run((ctx) => getCandidates().addNote(ctx, parsed.data), { candidateId, jobId });
}

/** "Delete" on the member's own note, once confirmed. */
export async function deleteNote(input: unknown): Promise<NoteResult> {
  const parsed = deleteNoteSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { noteId } = parsed.data;
  return run((ctx) => getCandidates().deleteNote(ctx, noteId), { noteId });
}
