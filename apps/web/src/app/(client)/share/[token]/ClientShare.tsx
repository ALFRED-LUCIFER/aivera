'use client';

import type { ClientResponse } from '@credalent/decisions';
import { ClientPack } from '@/features/decision-pack/components/ClientPack.tsx';
import type { ClientView, ShareDates } from '@/features/decision-pack/domain/pack.ts';
import { useClientChoicesController } from '@/features/decision-pack/hooks/useClientChoicesController.ts';

/** The client's shortlist with their answers (AIV-P2-014, AIV-P1-269), kept in the controller until sent. */
export function ClientShare({
  token,
  view,
  share,
  sent,
  decided,
}: {
  token: string;
  view: ClientView;
  share: ShareDates;
  sent: { respondedAt: Date | null; responses: ClientResponse[] };
  decided: boolean;
}) {
  const choices = useClientChoicesController(
    token,
    view.members.map((m) => m.candidateId),
    sent,
  );
  return <ClientPack view={view} share={share} choices={choices} decided={decided} />;
}
