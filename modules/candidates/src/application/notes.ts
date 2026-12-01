import type { Tx } from '@credalent/db';
import { ForbiddenError, type Action, type JobResource, type WorkspaceContext } from '@credalent/workspaces';
import { noteBody, type Note } from '../domain/note.ts';
import { CandidateError } from '../domain/person.ts';

/** The notes store over one workspace-scoped transaction. Every method filters by `workspaceId`. */
export type NoteStore = {
  /** The live notes on the candidate for the job, newest first. */
  listNotes(workspaceId: string, candidateId: string, jobId: string): Promise<Note[]>;
  insertNote(workspaceId: string, note: Note): Promise<void>;
  /** A live note, or null when the workspace has none by that id or it is deleted. */
  getNote(workspaceId: string, noteId: string): Promise<Note | null>;
  /** Sets `deleted_at` and clears the body of a live note; false when it was deleted meanwhile. */
  deleteNote(workspaceId: string, noteId: string, at: Date): Promise<boolean>;
};

export type NotePorts = {
  storeFor(tx: Tx): NoteStore;
  /** The workspaces contract's `authorize`: role, and for job-scoped roles a grant on the job. */
  authorize(ctx: WorkspaceContext, action: Action, resource?: JobResource): Promise<void>;
  /** Intake's `createCandidateJobResolver`: the job the candidate applied to, as the context may see it, or null. */
  candidateJob(ctx: WorkspaceContext, candidateId: string, jobId: string): Promise<JobResource | null>;
  /** Appends `candidate_note.added` or `.deleted` to the audit log in `ctx.tx`, as the member: ids only. */
  audit(ctx: WorkspaceContext, action: 'candidate_note.added' | 'candidate_note.deleted', note: Note): Promise<void>;
  newId(): string;
  now(): Date;
};

export type AddNoteInput = { candidateId: string; jobId: string; body: string };

/**
 * Team notes on a candidate for one job (AIV-P1-208). Every call names a job, authorised against the candidate's stored
 * application, never the job id alone: a hiring owner or interviewer reaches only the jobs they are granted, and with no
 * job (the candidate did not apply to it, or another workspace's) they get `ForbiddenError` while admins and recruiters
 * get `person_not_found`.
 */
export function notesUseCases({ storeFor, authorize, candidateJob, audit, newId, now }: NotePorts) {
  const job = async (ctx: WorkspaceContext, action: Action, candidateId: string, jobId: string) => {
    const resource = await candidateJob(ctx, candidateId, jobId);
    await authorize(ctx, action, resource ?? undefined);
    if (!resource) throw new CandidateError('person_not_found');
  };
  return {
    async listNotes(ctx: WorkspaceContext, candidateId: string, jobId: string): Promise<Note[]> {
      await job(ctx, 'candidate.view', candidateId, jobId);
      return storeFor(ctx.tx).listNotes(ctx.workspaceId, candidateId, jobId);
    },

    async addNote(ctx: WorkspaceContext, input: AddNoteInput): Promise<{ noteId: string }> {
      await job(ctx, 'candidate.note', input.candidateId, input.jobId);
      const note: Note = {
        id: newId(),
        candidateId: input.candidateId,
        jobId: input.jobId,
        authorUserId: ctx.userId,
        body: noteBody(input.body),
        createdAt: now(),
      };
      await storeFor(ctx.tx).insertNote(ctx.workspaceId, note);
      // The last statement before commit (AGENTS.md 3.6).
      await audit(ctx, 'candidate_note.added', note);
      return { noteId: note.id };
    },

    async deleteNote(ctx: WorkspaceContext, noteId: string): Promise<void> {
      const store = storeFor(ctx.tx);
      const note = await store.getNote(ctx.workspaceId, noteId);
      if (!note) {
        // A job-scoped member is refused before learning whether the note exists.
        await authorize(ctx, 'candidate.note');
        throw new CandidateError('note_not_found');
      }
      await job(ctx, 'candidate.note', note.candidateId, note.jobId);
      // SAFETY: only the author deletes their note, whatever their role.
      if (note.authorUserId !== ctx.userId) throw new ForbiddenError();
      if (!(await store.deleteNote(ctx.workspaceId, noteId, now()))) throw new CandidateError('note_not_found');
      await audit(ctx, 'candidate_note.deleted', note);
    },
  };
}
