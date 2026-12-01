import { useRef, useState } from 'react';
import type { DeletePhase, SentModel } from '../domain/portal.ts';
import * as actions from '../services/portal.ts';

/**
 * The answered page's "Delete what I sent" (AIV-P1-042): asked, then confirmed, then made once through the link's token.
 */
export function usePortalSentController(
  token: string,
  services: Pick<typeof actions, 'deletePortalSubmission'> = actions,
): SentModel {
  const [phase, setPhase] = useState<DeletePhase>('idle');
  // A ref, not state: two presses in one tick both see the state from before.
  const busy = useRef(false);
  async function confirm() {
    if (busy.current) return;
    busy.current = true;
    setPhase('deleting');
    setPhase(await services.deletePortalSubmission(token).catch(() => 'failed' as const));
    busy.current = false;
  }
  return {
    phase,
    onAsk: () => setPhase('confirming'),
    onCancel: () => setPhase('idle'),
    onConfirm: () => void confirm(),
  };
}
