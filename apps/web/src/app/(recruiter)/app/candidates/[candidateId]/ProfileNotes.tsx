'use client';

import { NotesPanel } from '@/features/evidence-profile/components/NotesPanel.tsx';
import type { NoteRow } from '@/features/evidence-profile/domain/notes.ts';
import { useNotesController } from '@/features/evidence-profile/hooks/useNotesController.ts';

/** "Notes": the job's team notes on the candidate (AIV-P1-208). */
export function ProfileNotes(props: { candidateId: string; jobId: string; notes: NoteRow[] }) {
  const { candidateId, jobId, notes } = props;
  return <NotesPanel view={useNotesController({ candidateId, jobId }, notes)} />;
}
