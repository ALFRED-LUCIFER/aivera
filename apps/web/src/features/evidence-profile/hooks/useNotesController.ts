import { useState, useTransition } from 'react';
import { noteBodySchema, tooLong, type NoteRow, type NotesView } from '../domain/notes.ts';
import * as actions from '../services/notes.ts';

/**
 * The Notes panel (AIV-P1-208): the draft, "Add note" and a confirmed "Delete" on the member's own notes. The list comes
 * from the page: each action revalidates it, so the server's answer is what is shown. A refused or failed add keeps
 * the typed text.
 */
export function useNotesController(
  target: { candidateId: string; jobId: string },
  notes: NoteRow[],
  services: Pick<typeof actions, 'addNote' | 'deleteNote'> = actions,
): NotesView {
  const [draft, setDraft] = useState('');
  const [failed, setFailed] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const over = tooLong(draft);
  return {
    notes,
    draft,
    onDraftChange: setDraft,
    tooLong: over,
    pending,
    failed,
    onAdd: () => {
      if (over || !noteBodySchema.safeParse(draft).success) return;
      start(async () => {
        // A throw would reach the error boundary and take the typed note with it.
        const result = await services.addNote({ ...target, body: draft }).catch(() => ({ ok: false }) as const);
        setFailed(!result.ok);
        if (result.ok) setDraft('');
      });
    },
    confirming,
    onConfirmChange: (noteId) => !pending && setConfirming(noteId),
    onDelete: () => {
      if (!confirming) return;
      const noteId = confirming;
      start(async () => {
        const result = await services.deleteNote({ noteId }).catch(() => ({ ok: false }) as const);
        setFailed(!result.ok);
        setConfirming(null);
      });
    },
  };
}
