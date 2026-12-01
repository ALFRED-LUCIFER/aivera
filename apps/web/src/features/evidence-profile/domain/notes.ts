import { NOTE_MAX } from '@credalent/candidates';
import { z } from 'zod';

// AIV-P1-208: team notes on a candidate for one job. Pure; the candidates module holds the rule, the job scope and the
// audit. Notes are not evidence: nothing here reaches the score, the ranking or the AI.

export { NOTE_MAX };

/** The note body as the field holds it: 1 to 2,000 characters once trimmed. */
export const noteBodySchema = z
  .string()
  .trim()
  .min(1)
  .refine((body) => [...body].length <= NOTE_MAX);

/** Adding a note, by opaque ids; the server action validates it with the same schema (AGENTS.md 3.7). */
export const addNoteSchema = z.strictObject({ candidateId: z.uuid(), jobId: z.uuid(), body: noteBodySchema });
export const deleteNoteSchema = z.strictObject({ noteId: z.uuid() });

/** Whether a typed body is too long, so the field names the limit (never the text). */
export const tooLong = (body: string) => [...body.trim()].length > NOTE_MAX;

export type NoteResult = { ok: true } | { ok: false; error: 'invalid' | 'failed' };

/** One note as the panel lists it: its author by name (null when unknown), when, and whether it is the viewer's own. */
export type NoteRow = { id: string; body: string; authorName: string | null; at: string; mine: boolean };

/** The Notes panel, built by the controller hook; the component only renders it. */
export type NotesView = {
  notes: NoteRow[];
  draft: string;
  onDraftChange: (body: string) => void;
  /** The draft is over 2,000 characters: the field says so and nothing is sent. */
  tooLong: boolean;
  pending: boolean;
  /** The last add or delete was refused or failed: nothing changed. */
  failed: boolean;
  onAdd: () => void;
  /** The note whose "Delete" is waiting for confirmation, or null. */
  confirming: string | null;
  onConfirmChange: (noteId: string | null) => void;
  onDelete: () => void;
};
