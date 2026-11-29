import { useState, useTransition } from 'react';
import { packNoteInputSchema, refusal, type NoteView, type PackPage } from '../domain/pack.ts';
import * as actions from '../services/packFacts.ts';

/**
 * "Note for the hiring owner" on a pack (AIV-P1-174): Save is the only thing that writes. A refused or failed save keeps
 * what was typed and says why; the action's revalidation brings the stored note back to the page.
 */
export function usePackNoteController(
  pack: Pick<PackPage, 'packId' | 'note'>,
  services: Pick<typeof actions, 'setPackNote'> = actions,
): NoteView {
  const [note, setNote] = useState(pack.note ?? '');
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, start] = useTransition();
  return {
    note,
    onNoteChange(next) {
      setNote(next);
      setSaved(false);
    },
    pending,
    error,
    saved,
    onSave: () =>
      start(async () => {
        const input = { packId: pack.packId, note };
        const refused = refusal(packNoteInputSchema.safeParse(input));
        // A throw would reach the error boundary and take the typed note with it.
        const result = refused
          ? ({ ok: false, error: 'invalid', ...refused } as const)
          : await services.setPackNote(input).catch(() => ({ ok: false, error: 'failed' }) as const);
        setError(result.ok ? null : result.error === 'invalid' ? result.message : 'failed');
        setSaved(result.ok);
      }),
  };
}
