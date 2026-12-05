'use client';

import type { ComponentProps } from 'react';
import { ActionCards } from '@/features/desk/components/ActionCards.tsx';
import { useResendController } from '@/features/desk/hooks/useResendController.ts';

/** The action cards with "Send again"'s preview for evidence requests not delivered (AIV-P1-170). */
export function DeskActionCards(props: Omit<ComponentProps<typeof ActionCards>, 'resend'>) {
  return <ActionCards {...props} resend={useResendController()} />;
}
