import type { DuplicateResolution } from '@credalent/evidence';
import { useState, useTransition } from 'react';
import type { DuplicateView } from '../domain/duplicates.ts';
import * as actions from '../services/resolveDuplicate.ts';

/**
 * "Resolve" on an "Also submitted by another applicant" note (AIV-P1-133): pick one reason, then Confirm, the only
 * thing that writes; Cancel writes nothing. A refused or failed confirm keeps the dialog open with the reason picked.
 * The action's revalidation brings "Resolved: <reason>" to the page.
 */
export function useDuplicateController(services: Pick<typeof actions, 'resolveDuplicate'> = actions): DuplicateView {
  const [flagId, setFlagId] = useState<string | null>(null);
  const [resolution, setResolution] = useState<DuplicateResolution | null>(null);
  const [failed, setFailed] = useState(false);
  const [pending, start] = useTransition();
  return {
    flagId,
    onOpenChange(id, open) {
      if (pending) return;
      setFlagId(open ? id : null);
      setResolution(null);
      setFailed(false);
    },
    resolution,
    onResolutionChange: setResolution,
    pending,
    failed,
    onConfirm: () =>
      start(async () => {
        if (!flagId || !resolution) return;
        // A throw would reach the error boundary and close the dialog with nothing said.
        const result = await services.resolveDuplicate({ flagId, resolution }).catch(() => ({ ok: false }));
        setFailed(!result.ok);
        if (result.ok) setFlagId(null);
      }),
  };
}
