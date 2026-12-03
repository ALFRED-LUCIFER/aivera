'use client';

import { DecisionPack } from '@/features/decision-pack/components/DecisionPack.tsx';
import type { ClientLinks, PackPage } from '@/features/decision-pack/domain/pack.ts';
import { useMemberFactsController } from '@/features/decision-pack/hooks/useMemberFactsController.ts';
import { useNameSelfController } from '@/features/decision-pack/hooks/useNameSelfController.ts';
import { usePackNoteController } from '@/features/decision-pack/hooks/usePackNoteController.ts';
import { useRecordDecisionsController } from '@/features/decision-pack/hooks/useRecordDecisionsController.ts';
import { useShareController } from '@/features/decision-pack/hooks/useShareController.ts';
import { useRecordHireController } from '@/features/decision-pack/hooks/useRecordHireController.ts';

/**
 * The decision pack with "Record the decision" (AIV-P2-012): the hiring owner's choices live in the controller, and an
 * admin on a job with no hiring owner can name themselves first (AIV-P1-165). Admins and recruiters write the note for
 * the hiring owner and what they know about each member (AIV-P1-174). Once decided, the hiring owner records the hire
 * (AIV-P2-032).
 */
export function PackClient({ pack, links = null }: { pack: PackPage; links?: ClientLinks | null }) {
  const record = useRecordDecisionsController(pack);
  const nameSelf = useNameSelfController(pack.jobId);
  const note = usePackNoteController(pack);
  const facts = useMemberFactsController(pack);
  const share = useShareController(pack);
  const hire = useRecordHireController(pack);
  return (
    <DecisionPack
      view={{ status: 'ready', pack }}
      record={record}
      hire={hire}
      nameSelf={nameSelf}
      note={note}
      facts={facts}
      share={links ? { view: share, links } : undefined}
    />
  );
}
