import { useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  changeOwnerSchema,
  ownerChangePreview,
  type ChangeOwnerView,
  type OwnerChange,
} from '../domain/hiringOwner.ts';
import * as actions from '../services/changeHiringOwner.ts';

/**
 * The admin's "Change hiring owner" dialog (AIV-P1-097): the pick, the reason, the preview of who gains and loses
 * access, and Confirm, the only thing that writes. A failed save keeps the choice and reason so the admin can try again.
 * Until the admin edits it, the reason is the current `defaultReason` (AIV-P1-290).
 */
export function useChangeOwnerController(
  jobId: string,
  change: OwnerChange,
  defaultReason = '',
  services = actions,
): ChangeOwnerView {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [ownerId, setOwnerId] = useState('');
  // Null until the admin edits it: the field then reads the current default (AIV-P1-290).
  const [typed, setTyped] = useState<string | null>(null);
  const reason = typed ?? defaultReason;
  const [done, setDone] = useState(false);

  return {
    open,
    onOpenChange: (next: boolean) => {
      setOpen(next);
      if (!next) return;
      setDone(false);
      if (!typed?.trim()) setTyped(null);
    },
    ownerId,
    onOwnerChange: setOwnerId,
    reason,
    onReasonChange: setTyped,
    preview: ownerChangePreview(change, ownerId),
    canConfirm: changeOwnerSchema.safeParse({ jobId, ownerId, reason }).success && ownerId !== change.currentUserId,
    done,
    async onConfirm() {
      const result = await services.changeHiringOwner({ jobId, ownerId, reason });
      // Rejecting shows the card's "nothing was changed" message and keeps the dialog open.
      if (!result.ok) throw new Error(result.error);
      setOpen(false);
      setOwnerId('');
      setTyped(null);
      setDone(true);
      router.refresh();
    },
  };
}
