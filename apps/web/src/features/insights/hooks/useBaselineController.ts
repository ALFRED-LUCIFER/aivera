import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { baselineErrors, type BaselineForm, type BaselineView } from '../domain/value.ts';
import * as actions from '../services/saveBaseline.ts';

const EMPTY: BaselineForm = { value: '', source: '' };

/**
 * "Add your baseline" on the North Star card (AIV-P2-025). Deviation from the ticket's React Hook Form: it is not
 * installed, so a controller hook with the same zod schema (`baselineFormSchema`) checks the two fields, as "Edit job
 * details" does (AGENTS.md 4 allows a small form); the server action and the insights contract check them again.
 * A positive number and its source, checked before anything is
 * sent; a field error saves nothing. A failed save keeps what was typed. Saved, the dialog closes and the page is read
 * again, so the card shows "Your baseline" and the recomputed pass line.
 */
export function useBaselineController(services: Pick<typeof actions, 'saveBaseline'> = actions): BaselineView {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState(EMPTY);
  const [errors, setErrors] = useState<BaselineView['errors']>({});
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  // A ref, not state: two submits in one tick both see the state from before.
  const busy = useRef(false);

  return {
    open,
    onOpenChange(next) {
      setOpen(next);
      setValues(EMPTY);
      setErrors({});
      setFailed(false);
    },
    values,
    onChange: (field, value) => setValues((now) => ({ ...now, [field]: value })),
    errors,
    pending,
    failed,
    async onSave() {
      if (busy.current) return;
      const found = baselineErrors(values);
      setErrors(found);
      setFailed(false);
      if (Object.keys(found).length > 0) return;
      busy.current = true;
      setPending(true);
      try {
        const result = await services.saveBaseline(values);
        if (!result.ok) return setFailed(true);
      } catch {
        return setFailed(true);
      } finally {
        busy.current = false;
        setPending(false);
      }
      setOpen(false);
      router.refresh();
    },
  };
}

/** "Try again" when the metrics could not be read: the page is read again. */
export function useRetry() {
  const router = useRouter();
  return () => router.refresh();
}
