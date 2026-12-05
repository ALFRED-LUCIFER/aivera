'use client';

import { WaitingOnYou } from '@/features/desk/components/WaitingOnYou.tsx';
import type { YouItem } from '@/features/desk/domain/desk.ts';
import { useResendController } from '@/features/desk/hooks/useResendController.ts';

/** "Waiting on you" with its "Send again" preview for evidence requests not delivered (AIV-P1-170). */
export function DeskWaitingOnYou({ items }: { items: YouItem[] }) {
  return <WaitingOnYou items={items} resend={useResendController()} />;
}
