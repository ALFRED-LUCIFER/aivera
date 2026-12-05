import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { recordHireSchema, type HireView, type PackPage } from '../domain/pack.ts';
import * as actions from '../services/recordHire.ts';

/**
 * "Record hire" on a decided pack (AIV-P2-032): the recruiter opens the preview for one advanced member, gives the
 * required reason and confirms; confirm is the only thing that writes. A refused or failed record keeps the preview and
 * the reason; once recorded, the page is read again and shows who recorded the hire and when. Each preview's reason
 * starts from the editable `defaultReason` (AIV-P1-290).
 */
export function useRecordHireController(
  { packId }: Pick<PackPage, 'packId'>,
  defaultReason = '',
  services: Pick<typeof actions, 'recordHire'> = actions,
): HireView {
  const router = useRouter();
  const [choosing, setChoosing] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [edited, setEdited] = useState(false);
  const [reasonChecked, setReasonChecked] = useState(false);
  const [error, setError] = useState<HireView['error']>(null);
  const reasonValid = recordHireSchema.shape.reason.safeParse(reason).success;

  return {
    choosing,
    onOpen(candidateId) {
      setChoosing(candidateId);
      setReason(defaultReason);
      setEdited(false);
      setReasonChecked(false);
      setError(null);
    },
    onCancel: () => setChoosing(null),
    reason,
    onReasonChange(next) {
      setReason(next);
      setEdited(true);
    },
    onReasonBlur: () => setReasonChecked((now) => now || edited),
    reasonError: reasonChecked && !reasonValid,
    error,
    async onConfirm() {
      if (!choosing) return false;
      if (!reasonValid) {
        setReasonChecked(true);
        return false;
      }
      const result = await services.recordHire({ packId, candidateId: choosing, reason });
      if (!result.ok) {
        setError(result.error === 'recorded' ? 'recorded' : 'failed');
        // Rejecting shows the card's "Nothing was recorded" message and keeps the preview open.
        throw new Error(result.error);
      }
      setChoosing(null);
      router.refresh();
      return true;
    },
  };
}
