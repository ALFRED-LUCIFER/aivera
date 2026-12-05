import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { closeJobSchema, type CloseJobView } from '../domain/closeJob.ts';
import * as actions from '../services/closeJob.ts';

/**
 * "Close job" or "Reopen job" in the job header (AIV-P1-206): the required reason, then Confirm, the only thing that
 * writes. A confirm with no reason says so and writes nothing; a failed save keeps the reason so it can be tried again.
 * An empty reason starts from `defaultReason` when the dialog opens (AIV-P1-290).
 */
export function useCloseJobController(
  jobId: string,
  reopen: boolean,
  defaultReason = '',
  services = actions,
): CloseJobView {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState(false);

  return {
    open,
    onOpenChange(next) {
      setOpen(next);
      setReasonError(false);
      if (next && !reason.trim()) setReason(defaultReason);
    },
    reason,
    onReasonChange: setReason,
    reasonError,
    async onConfirm() {
      if (!closeJobSchema.shape.reason.safeParse(reason).success) {
        setReasonError(true);
        return false;
      }
      const result = await services.closeJob({ jobId, reopen, reason });
      // Rejecting shows the card's "nothing was changed" message and keeps the dialog open.
      if (!result.ok) throw new Error(result.error);
      setOpen(false);
      setReason('');
      router.refresh();
      return true;
    },
  };
}
