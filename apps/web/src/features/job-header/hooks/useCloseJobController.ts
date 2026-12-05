import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { closeJobSchema, type CloseJobView } from '../domain/closeJob.ts';
import * as actions from '../services/closeJob.ts';

/**
 * "Close job" or "Reopen job" in the job header (AIV-P1-206): the required reason, then Confirm, the only thing that
 * writes. A confirm with no reason says so and writes nothing; a failed save keeps the reason so it can be tried again.
 * Until the person edits it, the reason is the current `defaultReason` (AIV-P1-290); cleared, it starts from the default
 * again when the dialog reopens.
 */
export function useCloseJobController(
  jobId: string,
  reopen: boolean,
  defaultReason = '',
  services = actions,
): CloseJobView {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  // Null until the person edits it: the field then reads the current default (AIV-P1-290).
  const [typed, setTyped] = useState<string | null>(null);
  const reason = typed ?? defaultReason;
  const [reasonError, setReasonError] = useState(false);

  return {
    open,
    onOpenChange(next) {
      setOpen(next);
      setReasonError(false);
      if (next && !typed?.trim()) setTyped(null);
    },
    reason,
    onReasonChange: setTyped,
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
      setTyped(null);
      router.refresh();
      return true;
    },
  };
}
