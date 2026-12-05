'use client';

import type { BrandingView } from '@/features/branding/domain/branding.ts';
import { SendShortlist } from '@/features/decision-pack/components/SendShortlist.tsx';
import type { SendPage } from '@/features/decision-pack/domain/send.ts';
import { useSendShortlistController } from '@/features/decision-pack/hooks/useSendShortlistController.ts';

/** "Send the shortlist" (AIV-P1-268): the draft and the sent card live in the controller. */
export function SendShortlistClient({ page, branding }: { page: SendPage; branding: BrandingView }) {
  return <SendShortlist page={page} view={useSendShortlistController(page)} branding={branding} />;
}
