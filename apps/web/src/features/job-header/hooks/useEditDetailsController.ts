import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { saveFailure } from '@/features/shell/domain/saveFailure.ts';
import { editDetailsSchema, type DetailsValues, type EditDetailsView } from '../domain/editDetails.ts';
import * as actions from '../services/editDetails.ts';

/**
 * "Edit job details" in the job header (AIV-P1-207): the form opens prefilled with the job's fields; "Save details"
 * checks the title, then saves. A failed save keeps what was typed. Opening it again starts from the saved fields.
 */
export function useEditDetailsController(
  jobId: string,
  saved: DetailsValues,
  services: Pick<typeof actions, 'editJobDetails'> = actions,
): EditDetailsView {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState(saved);
  const [titleError, setTitleError] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState<EditDetailsView['failed']>(null);
  // A ref, not state: two submits in one tick both see the state from before.
  const busy = useRef(false);

  return {
    open,
    onOpenChange(next) {
      setOpen(next);
      if (next) setValues(saved);
      setTitleError(false);
      setFailed(null);
    },
    values,
    onChange: (field, value) => setValues((now) => ({ ...now, [field]: value })),
    titleError,
    pending,
    failed,
    async onSave() {
      if (busy.current) return;
      if (!editDetailsSchema.shape.title.safeParse(values.title).success) {
        setTitleError(true);
        return;
      }
      setTitleError(false);
      setFailed(null);
      busy.current = true;
      setPending(true);
      let result;
      try {
        result = await services.editJobDetails({ jobId, ...values });
      } catch (error) {
        // A refused save (the job is no longer theirs) says so; anything else is a plain failure. The edits stay.
        return setFailed(saveFailure(error) === 'saveForbidden' ? 'saveForbidden' : 'failed');
      } finally {
        busy.current = false;
        setPending(false);
      }
      if (!result.ok) return setFailed('failed');
      setOpen(false);
      router.refresh();
    },
  };
}
